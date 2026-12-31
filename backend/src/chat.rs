use anyhow::{Result, anyhow};
use std::time::Duration;
use tokio::time::{Duration as TokioDuration, Instant};

use crate::models::{IrcStats, ServerAddress, ServerStatusSample};
use crate::net::BufferedTcp;

pub const CHAT_CONNECT_TIMEOUT: Duration = Duration::from_secs(6);

#[derive(Debug, Clone)]
pub struct IrcLine {
    pub prefix: Option<String>,
    pub command: String,
    pub params: Vec<String>,
}

pub fn parse_irc_line(line: &str) -> IrcLine {
    let mut rest = line;
    let mut prefix = None;
    if let Some(stripped) = rest.strip_prefix(':') {
        match stripped.find(' ') {
            Some(sp) => {
                prefix = Some(stripped[..sp].to_string());
                rest = &stripped[sp + 1..];
            }
            None => {
                return IrcLine {
                    prefix: Some(stripped.to_string()),
                    command: String::new(),
                    params: Vec::new(),
                };
            }
        }
    }
    let mut pieces = rest.splitn(2, ' ');
    let command = pieces.next().unwrap_or("").to_uppercase();
    let tail = pieces.next().unwrap_or("");
    let mut params = Vec::new();
    let mut i = 0usize;
    let bytes = tail.as_bytes();
    while i < bytes.len() {
        while i < bytes.len() && bytes[i] == b' ' {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        if bytes[i] == b':' {
            params.push(tail[i + 1..].to_string());
            break;
        }
        let mut j = i;
        while j < bytes.len() && bytes[j] != b' ' {
            j += 1;
        }
        params.push(tail[i..j].to_string());
        i = j + 1;
    }
    IrcLine {
        prefix,
        command,
        params,
    }
}

pub struct IrcProbeResult {
    pub sample: ServerStatusSample,
    pub stats: IrcStats,
}

/// Probes chat server reachability without transmitting game session
/// credentials over the server's plain-text IRC protocol.
pub async fn probe_irc_server(addr: &ServerAddress) -> IrcProbeResult {
    let address = format!("{}:{}", addr.host, addr.port);
    let started = Instant::now();
    let result: Result<()> = async {
        let mut conn = BufferedTcp::connect(&addr.host, addr.port, CHAT_CONNECT_TIMEOUT)
            .await
            .map_err(|err| anyhow!("Chat connect {address}: {err}"))?;
        let _ = conn
            .write_all(
                b"QUIT :stats\r\n",
                Instant::now() + TokioDuration::from_secs(1),
            )
            .await;
        Ok(())
    }
    .await;
    let connected = result.is_ok();
    let latency_ms = started.elapsed().as_millis() as i64;
    let error = result.err().map(|err| err.to_string());
    let sample = ServerStatusSample {
        server_type: "chat".to_string(),
        host: addr.host.clone(),
        port: addr.port,
        address,
        status: if connected { "up" } else { "down" }.to_string(),
        latency_ms: Some(latency_ms),
        error: error.clone(),
        ..Default::default()
    };
    let stats = IrcStats {
        error,
        ..Default::default()
    };
    IrcProbeResult { sample, stats }
}
