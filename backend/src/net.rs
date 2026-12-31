use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

use anyhow::{Context, Result, anyhow, bail};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::{Duration, Instant, timeout, timeout_at};

use crate::hng::chunk::{Chunk, MAX_CHUNK_SIZE, finish_chunk, parse_single_chunk};

pub fn normalize_host(host: &str) -> String {
    let trimmed = host.trim();
    let stripped = trimmed
        .strip_prefix('[')
        .and_then(|value| value.strip_suffix(']'))
        .unwrap_or(trimmed);
    stripped.trim_end_matches('.').to_ascii_lowercase()
}

pub fn parse_host_ip(host: &str) -> Option<IpAddr> {
    normalize_host(host).parse::<IpAddr>().ok()
}

pub fn validate_host_syntax(host: &str) -> std::result::Result<String, String> {
    let trimmed = host.trim();
    if trimmed.is_empty() {
        return Err("host is empty".to_string());
    }
    if trimmed.len() > 255 {
        return Err("host is too long".to_string());
    }
    if trimmed.contains("://") {
        return Err("host must not contain a URL scheme".to_string());
    }
    if trimmed.contains('@') {
        return Err("host must not contain userinfo".to_string());
    }
    if trimmed
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '/' | '\\' | '?' | '#'))
    {
        return Err("host contains invalid characters".to_string());
    }
    if trimmed.starts_with('[') != trimmed.ends_with(']') {
        return Err("host has unbalanced IPv6 brackets".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '[' | ']'))
    {
        return Err("host contains invalid characters".to_string());
    }
    let normalized = normalize_host(trimmed);
    if normalized.is_empty()
        || normalized == "."
        || normalized.starts_with('.')
        || normalized.contains("..")
        || normalized.starts_with('-')
        || normalized.ends_with('-')
    {
        return Err("host is malformed".to_string());
    }
    if normalized.contains(':') && normalized.parse::<Ipv6Addr>().is_err() {
        return Err("host has an invalid IPv6 address".to_string());
    }
    Ok(normalized)
}

pub fn is_public_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    let a = octets[0];
    let b = octets[1];
    let c = octets[2];
    !(a == 0
        || a == 10
        || a == 127
        || a >= 224
        || a == 255
        || (a == 100 && (b & 0xc0) == 64)
        || (a == 169 && b == 254)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 168)
        || (a == 192 && b == 0 && (c == 0 || c == 2))
        || (a == 198 && (b == 18 || b == 19))
        || (a == 198 && b == 51 && c == 100)
        || (a == 203 && b == 0 && c == 113)
        || (a == 192 && b == 88 && c == 99))
}

pub fn is_public_ipv6(ip: Ipv6Addr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return false;
    }
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_public_ipv4(mapped);
    }
    let segments = ip.segments();
    if segments[..6] == [0, 0, 0, 0, 0, 0] {
        let v4 = Ipv4Addr::from(((segments[6] as u32) << 16) | segments[7] as u32);
        return is_public_ipv4(v4);
    }
    if (segments[0] & 0xfe00) == 0xfc00
        || (segments[0] & 0xffc0) == 0xfe80
        || (segments[0] & 0xffc0) == 0xfec0
    {
        return false;
    }
    if segments[0] == 0x2001 && segments[1] == 0x0db8 {
        return false;
    }
    true
}

pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_ipv4(v4),
        IpAddr::V6(v6) => is_public_ipv6(v6),
    }
}

pub fn is_loopback_host(host: &str) -> bool {
    let normalized = normalize_host(host);
    if normalized == "localhost" || normalized.ends_with(".localhost") {
        return true;
    }
    match normalized.parse::<IpAddr>() {
        Ok(ip) => ip.is_loopback(),
        Err(_) => false,
    }
}

pub fn is_local_name_or_non_public_ip(host: &str) -> bool {
    let normalized = normalize_host(host);
    if normalized.is_empty()
        || normalized == "localhost"
        || normalized.ends_with(".localhost")
        || matches!(
            normalized.as_str(),
            "localhost.localdomain" | "ip6-localhost" | "ip6-loopback"
        )
    {
        return true;
    }
    match normalized.parse::<IpAddr>() {
        Ok(ip) => !is_public_ip(ip),
        Err(_) => false,
    }
}

pub async fn lookup_host_ips(
    host: &str,
    port: u16,
    timeout_duration: Duration,
) -> std::result::Result<Vec<IpAddr>, String> {
    if let Some(ip) = parse_host_ip(host) {
        return Ok(vec![ip]);
    }
    let normalized = normalize_host(host);
    match timeout(
        timeout_duration,
        tokio::net::lookup_host((normalized.as_str(), port)),
    )
    .await
    {
        Err(_) => Err("DNS lookup timed out".to_string()),
        Ok(Err(err)) => Err(format!("DNS lookup failed: {err}")),
        Ok(Ok(addrs)) => {
            let ips: Vec<IpAddr> = addrs.map(|addr| addr.ip()).collect();
            if ips.is_empty() {
                Err("DNS lookup returned no addresses".to_string())
            } else {
                Ok(ips)
            }
        }
    }
}

/// Async `reqwest::dns::Resolve` implementation that enforces public-only IP
/// resolution at actual connection time, eliminating both TOCTOU DNS rebinding
/// between redirect validation and connect and unbounded DNS lookup threads.
#[derive(Debug, Default)]
pub struct PublicDnsResolver;

impl Resolve for PublicDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = normalize_host(name.as_str());
        Box::pin(async move {
            if host.is_empty()
                || host == "localhost"
                || host.ends_with(".localhost")
                || host.ends_with(".local")
                || host.ends_with(".internal")
                || host.ends_with(".home.arpa")
                || matches!(
                    host.as_str(),
                    "localhost.localdomain" | "ip6-localhost" | "ip6-loopback"
                )
            {
                return Err(Box::<dyn std::error::Error + Send + Sync>::from(
                    "refusing to resolve internal hostname",
                ));
            }
            if let Some(ip) = parse_host_ip(&host) {
                if !is_public_ip(ip) {
                    return Err(Box::<dyn std::error::Error + Send + Sync>::from(
                        "refusing to connect to non-public address",
                    ));
                }
                let addrs: Addrs = Box::new(std::iter::once(SocketAddr::new(ip, 0)));
                return Ok(addrs);
            }
            let ips = lookup_host_ips(&host, 0, Duration::from_secs(5))
                .await
                .map_err(Box::<dyn std::error::Error + Send + Sync>::from)?;
            if let Some(bad) = ips.iter().find(|ip| !is_public_ip(**ip)) {
                return Err(Box::<dyn std::error::Error + Send + Sync>::from(format!(
                    "host resolves to non-public address {bad}"
                )));
            }
            let addrs: Addrs =
                Box::new(ips.into_iter().map(|ip| SocketAddr::new(ip, 0)));
            Ok(addrs)
        })
    }
}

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
