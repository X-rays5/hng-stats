import { concatBytes, fieldBytes, firstFieldMap, utf8Encode } from "./proto";
import type { BufferedReader } from "./reader";

export interface Chunk {
  data: Uint8Array;
  children: Chunk[];
  totalSize: number;
}

function writeU32LE(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0, true);
  return out;
}

function readU32LE(buf: Uint8Array, offset: number): number {
  return new DataView(buf.buffer, buf.byteOffset + offset, 4).getUint32(0, true);
}

export function makeChunk(data: Uint8Array, children: Uint8Array[] = []): Uint8Array {
  let childBytes = 0;
  for (const c of children) childBytes += c.length;
  const total = 8 + data.length + childBytes;
  const local = 4 + data.length;
  const out = new Uint8Array(total);
  out.set(writeU32LE(total), 0);
  out.set(writeU32LE(local), 4);
  out.set(data, 8);
  let offset = 8 + data.length;
  for (const c of children) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export function buildRequest(name: string, cmdId: number, proto: Uint8Array): Uint8Array {
  const inner = makeChunk(proto);
  const sub = makeChunk(utf8Encode(name), [inner]);
  return makeChunk(writeU32LE(cmdId), [sub]);
}

export function parseChunkAt(buf: Uint8Array, offset = 0): { chunk: Chunk; nextOffset: number } {
  if (offset + 8 > buf.length) throw new Error("Truncated chunk header");
  const total = readU32LE(buf, offset);
  const local = readU32LE(buf, offset + 4);
  if (total < 8 || offset + total > buf.length) throw new Error("Invalid chunk total length");
  const dataLen = local - 4;
  if (dataLen < 0 || offset + 8 + dataLen > offset + total) throw new Error("Invalid chunk local length");
  const end = offset + total;
  const data = buf.slice(offset + 8, offset + 8 + dataLen);
  const children: Chunk[] = [];
  let childOffset = offset + 8 + dataLen;
  while (childOffset < end) {
    const parsed = parseChunkAt(buf, childOffset);
    children.push(parsed.chunk);
    childOffset = parsed.nextOffset;
  }
  if (childOffset !== end) throw new Error("Chunk children overflow");
  return { chunk: { data, children, totalSize: total }, nextOffset: end };
}

export function parseSingleChunk(buf: Uint8Array): Chunk {
  const { chunk, nextOffset } = parseChunkAt(buf, 0);
  if (nextOffset !== buf.length) throw new Error("Trailing bytes after chunk");
  return chunk;
}

function decodeText(data: Uint8Array): string {
  return new TextDecoder().decode(data);
}

async function gunzip(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream("gzip");
  const stream = new Blob([data as unknown as ArrayBuffer]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function maybeUnzipChunk(chunk: Chunk): Promise<Chunk> {
  if (chunk.children.length === 0) return chunk;
  const first = chunk.children[0];
  if (decodeText(first.data) !== "zipchunk" || first.children.length === 0) return chunk;
  const zipped = first.children[0].data;
  const map = firstFieldMap(zipped);
  const raw = map.get(1);
  if (!(raw instanceof Uint8Array)) return chunk;
  const decompressed = await gunzip(raw);
  const inner = parseSingleChunk(decompressed);
  return maybeUnzipChunk(inner);
}

export async function readChunkFromReader(reader: BufferedReader): Promise<Chunk> {
  const header = await reader.readExact(8);
  const total = readU32LE(header, 0);
  if (total < 8) throw new Error("Invalid chunk length");
  const rest = total > 8 ? await reader.readExact(total - 8) : new Uint8Array(0);
  const chunk = parseSingleChunk(concatBytes(header, rest));
  return maybeUnzipChunk(chunk);
}

export function chunkCmdId(chunk: Chunk): number {
  if (chunk.data.length < 4) return 0;
  return readU32LE(chunk.data, 0);
}

export function chunkTitle(chunk: Chunk): string {
  if (chunk.children.length === 0) return "";
  return decodeText(chunk.children[0].data);
}

export function chunkPayload(chunk: Chunk): Uint8Array {
  if (chunk.children.length === 0) return new Uint8Array(0);
  const titleChunk = chunk.children[0];
  if (titleChunk.children.length === 0) return new Uint8Array(0);
  return titleChunk.children[0].data;
}

// Re-exported for convenience when building small keepalive payloads.
export { fieldBytes };
