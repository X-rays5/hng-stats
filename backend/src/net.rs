use anyhow::{Context, Result, anyhow, bail};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::{Duration, Instant, timeout, timeout_at};

use crate::hng::chunk::{Chunk, MAX_CHUNK_SIZE, finish_chunk, parse_single_chunk};

pub struct BufferedTcp {
    stream: TcpStream,
    buffer: Vec<u8>,
}

impl BufferedTcp {
    pub async fn connect(host: &str, port: u16, connect_timeout: Duration) -> Result<Self> {
        let stream = timeout(connect_timeout, TcpStream::connect((host, port)))
            .await
            .map_err(|_| anyhow!("TCP connect {host}:{port} timed out"))?
            .with_context(|| format!("TCP connect {host}:{port} failed"))?;
        let _ = stream.set_nodelay(true);
        Ok(Self {
            stream,
            buffer: Vec::with_capacity(8192),
        })
    }

    pub async fn write_all(&mut self, data: &[u8], deadline: Instant) -> Result<()> {
        timeout_at(deadline, self.stream.write_all(data))
            .await
            .map_err(|_| anyhow!("socket write timed out"))?
            .map_err(|e| anyhow!("socket write failed: {e}"))
    }

    async fn fill(&mut self, deadline: Instant) -> Result<()> {
        let mut temp = [0u8; 16 * 1024];
        let n = timeout_at(deadline, self.stream.read(&mut temp))
            .await
            .map_err(|_| anyhow!("socket read timed out"))?
            .map_err(|e| anyhow!("socket read failed: {e}"))?;
        if n == 0 {
            bail!("connection closed");
        }
        self.buffer.extend_from_slice(&temp[..n]);
        Ok(())
    }

    pub async fn read_chunk(&mut self, deadline: Instant) -> Result<Chunk> {
        loop {
            if self.buffer.len() >= 8 {
                let total = u32::from_le_bytes(
                    self.buffer[..4]
                        .try_into()
                        .map_err(|_| anyhow!("invalid chunk header"))?,
                ) as usize;
                if total < 8 || total > MAX_CHUNK_SIZE {
                    bail!("invalid chunk length {total}");
                }
                if self.buffer.len() >= total {
                    let bytes: Vec<u8> = self.buffer.drain(..total).collect();
                    let chunk = parse_single_chunk(&bytes)?;
                    return finish_chunk(chunk);
                }
            }
            self.fill(deadline).await?;
        }
    }

    pub async fn read_line(&mut self, deadline: Instant, max_bytes: usize) -> Result<String> {
        loop {
            if let Some(idx) = self.buffer.iter().position(|b| *b == b'\n') {
                let mut line: Vec<u8> = self.buffer.drain(..=idx).collect();
                line.pop();
                if line.last() == Some(&b'\r') {
                    line.pop();
                }
                return Ok(String::from_utf8_lossy(&line).into_owned());
            }
            if self.buffer.len() > max_bytes {
                bail!("line too long");
            }
            self.fill(deadline).await?;
        }
    }
}
