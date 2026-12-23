use anyhow::{Result, anyhow};
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tokio::time::{Duration as TokioDuration, Instant};

use crate::hng::crypto::{base64_encode, hmac_sha1, latin1_encode};
use crate::models::{IrcStats, ServerAddress, ServerStatusSample};
use crate::net::BufferedTcp;

pub const CHAT_CONNECT_TIMEOUT: Duration = Duration::from_secs(6);
pub const CHAT_AUTH_TIMEOUT: Duration = Duration::from_secs(5);
pub const CHAT_JOIN_TIMEOUT: Duration = Duration::from_millis(5500);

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

pub fn derive_irc_password(session_id: i64, session_key: &[u8]) -> String {
    let sid = session_id.to_string();
    let digest = hmac_sha1(session_key, &latin1_encode(&format!("{sid}IRC")));
    format!("{sid}::{}", base64_encode(&digest))
}

pub fn irc_channels_for_war(war_id: &str) -> Vec<(i64, String)> {
    vec![
        (1, format!("#unitedstates{war_id}")),
        (2, format!("#germany{war_id}")),
        (3, format!("#soviet{war_id}")),
    ]
}

pub struct IrcProbeResult {
    pub sample: ServerStatusSample,
    pub stats: IrcStats,
}

#[allow(clippy::too_many_arguments)]
async fn connect_and_probe(
    addr: &ServerAddress,
    irc_password: &str,
    nick: &str,
    user: &str,
    self_nicks: &[String],
    channels: &[String],
    join_channels: bool,
) -> IrcProbeResult {
    let address = format!("{}:{}", addr.host, addr.port);
    let started = Instant::now();
    let mut tcp: Option<BufferedTcp> = None;
    let mut tcp_connected = false;
    let mut authed = false;
    let mut raw_users: Option<i64> = None;
    let mut channels_formed: Option<i64> = None;
    let mut auth_error: Option<String> = None;
    let mut names: HashMap<String, HashSet<String>> = HashMap::new();
    let mut unavailable: HashSet<String> = HashSet::new();
    let mut completed_channels: HashSet<String> = HashSet::new();

    let mut conn_result: Result<()> = async {
        let mut conn = BufferedTcp::connect(&addr.host, addr.port, CHAT_CONNECT_TIMEOUT)
            .await
            .map_err(|e| anyhow!("Chat connect {address}: {e}"))?;
        tcp_connected = true;
        let send_deadline = Instant::now() + TokioDuration::from_secs(5);
        conn.write_all(format!("PASS {irc_password}\r\n").as_bytes(), send_deadline)
            .await?;
        conn.write_all(format!("NICK {nick}\r\n").as_bytes(), send_deadline)
            .await?;
        conn.write_all(
            format!("USER {user} \"anon.com\" \"0.0.0.0\" :anon\r\n").as_bytes(),
            send_deadline,
        )
        .await?;

        let mut parse_pending: HashSet<String> = channels.iter().cloned().collect();
        let mut joined = false;
        let auth_deadline =
            Instant::now() + TokioDuration::from_millis(CHAT_AUTH_TIMEOUT.as_millis() as u64);

        while Instant::now() < auth_deadline && !authed {
            let remaining = auth_deadline.saturating_duration_since(Instant::now());
            let line_deadline = Instant::now() + remaining.min(TokioDuration::from_millis(1500));
            let line = match conn.read_line(line_deadline, 65536).await {
                Ok(line) => line,
                Err(_) => continue,
            };
            let parsed = parse_irc_line(&line);
            match parsed.command.as_str() {
                "PING" => {
                    let token = parsed.params.first().cloned().unwrap_or_default();
                    conn.write_all(
                        format!("PONG :{token}\r\n").as_bytes(),
                        Instant::now() + TokioDuration::from_secs(2),
                    )
                    .await?;
                }
                "001" => {
                    authed = true;
                    if join_channels && !channels.is_empty() {
                        let join_line = format!("JOIN {}\r\n", channels.join(","));
                        conn.write_all(
                            join_line.as_bytes(),
                            Instant::now() + TokioDuration::from_secs(2),
                        )
                        .await?;
                        joined = true;
                    }
                }
                "433" => {
                    auth_error = Some("Nickname already in use".to_string());
                }
                "ERROR" => {
                    auth_error = Some(if parsed.params.is_empty() {
                        "Chat error".to_string()
                    } else {
                        parsed.params.join(" ")
                    });
                }
                "251" => {
                    if let Some(count) = parse_user_count(&line) {
                        raw_users = Some(count);
                    }
                }
                "254" => {
                    let count = parsed
                        .params
                        .get(1)
                        .or_else(|| parsed.params.first())
                        .and_then(|v| v.parse::<i64>().ok());
                    if let Some(count) = count {
                        channels_formed = Some(count);
                    }
                }
                _ => {}
            }
        }

        if !authed {
            return Err(anyhow!(
                auth_error
                    .clone()
                    .unwrap_or_else(|| "Chat authentication timed out".to_string())
            ));
        }

        if !joined {
            let deadline = Instant::now() + TokioDuration::from_millis(1800);
            while Instant::now() < deadline && raw_users.is_none() {
                let line_deadline = Instant::now()
                    + TokioDuration::from_millis(800)
                        .min(deadline.saturating_duration_since(Instant::now()));
                let line = match conn.read_line(line_deadline, 65536).await {
                    Ok(line) => line,
                    Err(_) => continue,
                };
                let parsed = parse_irc_line(&line);
                match parsed.command.as_str() {
                    "PING" => {
                        let token = parsed.params.first().cloned().unwrap_or_default();
                        conn.write_all(
                            format!("PONG :{token}\r\n").as_bytes(),
                            Instant::now() + TokioDuration::from_secs(2),
                        )
                        .await?;
                    }
                    "251" => raw_users = parse_user_count(&line),
                    "254" => {
                        let count = parsed
                            .params
                            .get(1)
                            .or_else(|| parsed.params.first())
                            .and_then(|v| v.parse::<i64>().ok());
                        if let Some(count) = count {
                            channels_formed = Some(count);
                        }
                    }
                    _ => {}
                }
            }
        } else {
            let deadline = Instant::now() + CHAT_JOIN_TIMEOUT;
            while Instant::now() < deadline {
                if raw_users.is_some() && parse_pending.is_empty() {
                    break;
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                let line_deadline = Instant::now() + remaining.min(TokioDuration::from_millis(800));
                let line = match conn.read_line(line_deadline, 65536).await {
                    Ok(line) => line,
                    Err(_) => continue,
                };
                let parsed = parse_irc_line(&line);
                match parsed.command.as_str() {
                    "PING" => {
                        let token = parsed.params.first().cloned().unwrap_or_default();
                        conn.write_all(
                            format!("PONG :{token}\r\n").as_bytes(),
                            Instant::now() + TokioDuration::from_secs(2),
                        )
                        .await?;
                    }
                    "251" => raw_users = parse_user_count(&line),
                    "254" => {
                        let count = parsed
                            .params
                            .get(1)
                            .or_else(|| parsed.params.first())
                            .and_then(|v| v.parse::<i64>().ok());
                        if let Some(count) = count {
                            channels_formed = Some(count);
                        }
                    }
                    "353" => {
                        if let Some(channel) = parsed.params.get(2).cloned() {
                            let list = parsed.params.get(3).cloned().unwrap_or_default();
                            let entry = names.entry(channel).or_default();
                            for raw_nick in list.split(' ') {
                                let cleaned = raw_nick
                                    .trim()
                                    .trim_start_matches(['~', '&', '@', '%', '+']);
                                if !cleaned.is_empty() {
                                    entry.insert(cleaned.to_string());
                                }
                            }
                        }
                    }
                    "366" => {
                        if let Some(channel) = parsed.params.get(1) {
                            parse_pending.remove(channel);
                            completed_channels.insert(channel.clone());
                        }
                    }
                    "403" | "474" | "471" | "473" => {
                        if let Some(channel) = parsed.params.get(1) {
                            unavailable.insert(channel.clone());
                            parse_pending.remove(channel);
                        }
                    }
                    _ => {}
                }
            }
        }

        let _ = conn
            .write_all(
                b"QUIT :stats\r\n",
                Instant::now() + TokioDuration::from_secs(1),
            )
            .await;
        tcp = Some(conn);
        Ok(())
    }
    .await;

    if let Err(err) = &conn_result {
        if auth_error.is_none() {
            auth_error = Some(err.to_string());
        }
        authed = false;
    }
    tcp.take();

    let channels_requested = join_channels && !channels.is_empty();
    let channels_complete = !channels_requested
        || (unavailable.is_empty() && completed_channels.len() == channels.len());
    let stats_available = authed && channels_complete;
    let self_set: HashSet<&str> = self_nicks.iter().map(String::as_str).collect();
    let mut channel_counts: HashMap<String, i64> = HashMap::new();
    if stats_available && channels_requested {
        for channel in channels {
            let users = names.get(channel);
            let mut count = users.map(|u| u.len() as i64).unwrap_or(0);
            if let Some(users) = users {
                for nick in &self_set {
                    if users.contains(*nick) {
                        count -= 1;
                    }
                }
            }
            channel_counts.insert(channel.clone(), count.max(0));
        }
    }

    let total_users = if stats_available {
        raw_users.map(|v| (v - 1).max(0))
    } else {
        None
    };
    let irc_channels_out = if stats_available {
        channels_formed
    } else {
        None
    };
    let latency_ms = started.elapsed().as_millis() as i64;
    let status = if stats_available {
        "up"
    } else if tcp_connected {
        "degraded"
    } else {
        "down"
    };
    let error = if stats_available {
        None
    } else {
        Some(auth_error.unwrap_or_else(|| {
            if channels_requested && !channels_complete {
                "Chat channel retrieval incomplete".to_string()
            } else {
                "Chat connection failed".to_string()
            }
        }))
    };

    let sample = ServerStatusSample {
        server_type: "chat".to_string(),
        host: addr.host.clone(),
        port: addr.port,
        address,
        status: status.to_string(),
        latency_ms: Some(latency_ms),
        irc_users: total_users,
        irc_channels: irc_channels_out,
        error: error.clone(),
        ..Default::default()
    };
    let stats = IrcStats {
        total_users,
        channels_formed: irc_channels_out,
        channel_counts,
        error: error.clone(),
    };
    IrcProbeResult { sample, stats }
}

fn parse_user_count(line: &str) -> Option<i64> {
    let idx = line.find("There are ")?;
    let rest = &line[idx + "There are ".len()..];
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse::<i64>().ok()
}

pub async fn probe_irc_server(
    addr: &ServerAddress,
    irc_password: &str,
    nick: &str,
    user: &str,
    self_nicks: &[String],
    channels: &[String],
    join_channels: bool,
) -> IrcProbeResult {
    connect_and_probe(
        addr,
        irc_password,
        nick,
        user,
        self_nicks,
        channels,
        join_channels,
    )
    .await
}
