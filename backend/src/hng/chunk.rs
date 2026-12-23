use anyhow::{Result, anyhow, bail};
use flate2::read::GzDecoder;
use prost::Message;
use std::io::Read;

use crate::hng::proto::wire::Keepalive;

pub const MAX_CHUNK_SIZE: usize = 16 * 1024 * 1024;
pub const MAX_CHUNK_DEPTH: usize = 64;
pub const MAX_CHUNK_NODES: usize = 100_000;

#[derive(Debug, Clone)]
pub struct Chunk {
    pub data: Vec<u8>,
    pub children: Vec<Chunk>,
    pub total_size: usize,
}

fn write_u32_le(value: u32) -> [u8; 4] {
    value.to_le_bytes()
}

fn read_u32_le(buf: &[u8], offset: usize) -> Result<u32> {
    let slice = buf
        .get(offset..offset + 4)
        .ok_or_else(|| anyhow!("truncated u32"))?;
    let arr: [u8; 4] = slice.try_into().map_err(|_| anyhow!("invalid u32"))?;
    Ok(u32::from_le_bytes(arr))
}

pub fn make_chunk(data: &[u8], children: &[Vec<u8>]) -> Vec<u8> {
    let child_bytes: usize = children.iter().map(Vec::len).sum();
    let total = 8 + data.len() + child_bytes;
    let local = 4 + data.len();
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(&write_u32_le(total as u32));
    out.extend_from_slice(&write_u32_le(local as u32));
    out.extend_from_slice(data);
    for child in children {
        out.extend_from_slice(child);
    }
    out
}

pub fn build_request(name: &str, cmd_id: u32, proto: &[u8]) -> Vec<u8> {
    let inner = make_chunk(proto, &[]);
    let sub = make_chunk(name.as_bytes(), &[inner]);
    make_chunk(&write_u32_le(cmd_id), &[sub])
}

pub fn keepalive_payload() -> Vec<u8> {
    Keepalive { value: 8374 }.encode_to_vec()
}

fn parse_chunk_inner(
    buf: &[u8],
    offset: usize,
    depth: usize,
    nodes: &mut usize,
) -> Result<(Chunk, usize)> {
    if depth > MAX_CHUNK_DEPTH {
        bail!("chunk nesting too deep");
    }
    *nodes += 1;
    if *nodes > MAX_CHUNK_NODES {
        bail!("too many chunk nodes");
    }
    if offset
        .checked_add(8)
        .map(|end| end > buf.len())
        .unwrap_or(true)
    {
        bail!("truncated chunk header");
    }
    let total = read_u32_le(buf, offset)? as usize;
    let local = read_u32_le(buf, offset + 4)? as usize;
    if total < 8
        || total > MAX_CHUNK_SIZE
        || offset
            .checked_add(total)
            .map(|end| end > buf.len())
            .unwrap_or(true)
    {
        bail!("invalid chunk total length");
    }
    if local < 4 {
        bail!("invalid chunk local length");
    }
    let data_len = local - 4;
    if 8usize
        .checked_add(data_len)
        .map(|v| v > total)
        .unwrap_or(true)
    {
        bail!("invalid chunk local length");
    }
    let end = offset + total;
    let data_start = offset + 8;
    let data_end = data_start + data_len;
    let data = buf[data_start..data_end].to_vec();
    let mut children = Vec::new();
    let mut child_offset = data_end;
    while child_offset < end {
        let (child, next) = parse_chunk_inner(buf, child_offset, depth + 1, nodes)?;
        children.push(child);
        child_offset = next;
    }
    if child_offset != end {
        bail!("chunk children overflow");
    }
    Ok((
        Chunk {
            data,
            children,
            total_size: total,
        },
        end,
    ))
}

pub fn parse_chunk_at(buf: &[u8], offset: usize) -> Result<(Chunk, usize)> {
    let mut nodes = 0usize;
    parse_chunk_inner(buf, offset, 0, &mut nodes)
}

pub fn parse_single_chunk(buf: &[u8]) -> Result<Chunk> {
    let (chunk, next) = parse_chunk_at(buf, 0)?;
    if next != buf.len() {
        bail!("trailing bytes after chunk");
    }
    Ok(chunk)
}

fn maybe_unzip_chunk(chunk: Chunk, depth: usize) -> Result<Chunk> {
    if depth > 16 || chunk.children.is_empty() {
        return Ok(chunk);
    }
    let first = &chunk.children[0];
    if first.data.as_slice() != b"zipchunk" || first.children.is_empty() {
        return Ok(chunk);
    }
    let zipped = &first.children[0].data;
    // field 1, wire type 2: length-delimited inner bytes; decode manually to avoid depending on a wrapper message.
    let mut idx = 0usize;
    let mut raw: Option<&[u8]> = None;
    while idx < zipped.len() {
        let (tag, next) = read_varint(zipped, idx)?;
        idx = next;
        let field = (tag >> 3) as u32;
        let wire = (tag & 7) as u32;
        if wire == 2 {
            let (len, next) = read_varint(zipped, idx)?;
            idx = next;
            let len = len as usize;
            let end = idx
                .checked_add(len)
                .ok_or_else(|| anyhow!("zipchunk length overflow"))?;
            if end > zipped.len() {
                bail!("truncated zipchunk payload");
            }
            if field == 1 && raw.is_none() {
                raw = Some(&zipped[idx..end]);
            }
            idx = end;
        } else if wire == 0 {
            let (_, next) = read_varint(zipped, idx)?;
            idx = next;
        } else {
            bail!("unsupported zipchunk field wire type");
        }
    }
    let Some(raw) = raw else {
        return Ok(chunk);
    };
    let mut decoder = GzDecoder::new(raw);
    let mut decompressed = Vec::new();
    let mut limited = (&mut decoder).take((MAX_CHUNK_SIZE + 1) as u64);
    limited.read_to_end(&mut decompressed)?;
    if decompressed.len() > MAX_CHUNK_SIZE {
        bail!("decompressed chunk too large");
    }
    let inner = parse_single_chunk(&decompressed)?;
    maybe_unzip_chunk(inner, depth + 1)
}

pub fn finish_chunk(chunk: Chunk) -> Result<Chunk> {
    maybe_unzip_chunk(chunk, 0)
}

fn read_varint(buf: &[u8], offset: usize) -> Result<(u64, usize)> {
    let mut result = 0u64;
    let mut shift = 0u32;
    let mut i = offset;
    loop {
        let b = *buf.get(i).ok_or_else(|| anyhow!("truncated varint"))?;
        i += 1;
        result |= ((b & 0x7f) as u64) << shift;
        if b & 0x80 == 0 {
            return Ok((result, i));
        }
        shift += 7;
        if shift > 63 {
            bail!("varint too long");
        }
    }
}

pub fn chunk_cmd_id(chunk: &Chunk) -> u32 {
    if chunk.data.len() < 4 {
        return 0;
    }
    let arr: [u8; 4] = match chunk.data[..4].try_into() {
        Ok(v) => v,
        Err(_) => return 0,
    };
    u32::from_le_bytes(arr)
}

pub fn chunk_title(chunk: &Chunk) -> String {
    chunk
        .children
        .first()
        .map(|c| String::from_utf8_lossy(&c.data).into_owned())
        .unwrap_or_default()
}

pub fn chunk_payload(chunk: &Chunk) -> Vec<u8> {
    chunk
        .children
        .first()
        .and_then(|title| title.children.first())
        .map(|payload| payload.data.clone())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_round_trip() {
        let proto = [0x08, 0x00];
        let req = build_request("QueryServerInfo", 1, &proto);
        let chunk = parse_single_chunk(&req).expect("chunk");
        assert_eq!(chunk_cmd_id(&chunk), 1);
        assert_eq!(chunk_title(&chunk), "QueryServerInfo");
        assert_eq!(chunk_payload(&chunk), proto);
    }
}
