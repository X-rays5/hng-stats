use anyhow::Result;
use regex::Regex;
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::Duration;
use tokio::time::Instant;

use crate::config::Config;
use crate::models::{ServerAddress, ServerDetails, ServerStatusSample};

pub const SETTINGS_HTTP_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone)]
pub struct FileServerInfo {
    pub host: String,
    pub port: u16,
    pub label: String,
    pub url: String,
}

#[derive(Debug, Clone)]
pub struct WebServerInfo {
    pub label: String,
    pub host: String,
    pub port: u16,
    pub url: String,
}

#[derive(Debug, Clone, Default)]
pub struct SettingsDiscovery {
    pub url: String,
    pub ok: bool,
    pub latency_ms: Option<i64>,
    pub error: Option<String>,
    pub version: Option<String>,
    pub game_servers: Vec<ServerAddress>,
    pub irc_servers: Vec<ServerAddress>,
    pub file_servers: Vec<FileServerInfo>,
    pub web_servers: Vec<WebServerInfo>,
    pub sample: ServerStatusSample,
}

pub fn parse_server_list(value: &str) -> Vec<ServerAddress> {
    let mut out = Vec::new();
    for part in value.split(',') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Some(idx) = trimmed.rfind(':') else {
            continue;
        };
        if idx == 0 {
            continue;
        }
        let host = trimmed[..idx].trim().to_string();
        let Ok(port) = trimmed[idx + 1..].trim().parse::<u16>() else {
            continue;
        };
        if host.is_empty() || port == 0 {
            continue;
        }
        out.push(ServerAddress { host, port });
    }
    out
}

pub fn address_to_string(addr: &ServerAddress) -> String {
    format!("{}:{}", addr.host, addr.port)
}

fn assignment_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?m)^\s*([A-Za-z0-9_]+)\s*=\s*"([^"]*)""#).expect("valid regex")
    })
}

fn parse_assignment(text: &str, key: &str) -> Option<String> {
    for cap in assignment_regex().captures_iter(text) {
        if cap.get(1).map(|m| m.as_str()) == Some(key) {
            return cap.get(2).map(|m| m.as_str().to_string());
        }
    }
    None
}

fn parse_all_assignments(text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for cap in assignment_regex().captures_iter(text) {
        if let (Some(k), Some(v)) = (cap.get(1), cap.get(2)) {
            out.insert(k.as_str().to_string(), v.as_str().to_string());
        }
    }
    out
}

fn make_url(raw: &str, default_protocol: &str) -> Option<reqwest::Url> {
    let value = if raw.contains("://") {
        raw.to_string()
    } else {
        format!("{default_protocol}{raw}")
    };
    reqwest::Url::parse(&value).ok()
}

fn url_port(url: &reqwest::Url) -> u16 {
    url.port_or_known_default().unwrap_or(80)
}

fn parse_file_servers(text: &str) -> Vec<FileServerInfo> {
    let raw = parse_assignment(text, "unique_file_servers").unwrap_or_default();
    let locale_file =
        parse_assignment(text, "locale_en").unwrap_or_else(|| "HnG_Strategy_en.xml".to_string());
    let mut servers = Vec::new();
    for part in raw.split([';', ',']) {
        let value = part.trim();
        if value.is_empty() {
            continue;
        }
        let Some(base) = make_url(value, "http://") else {
            continue;
        };
        let Ok(url) = base.join(&format!("/{locale_file}")) else {
            continue;
        };
        servers.push(FileServerInfo {
            host: base.host_str().unwrap_or_default().to_string(),
            port: url_port(&base),
            label: base.host_str().unwrap_or_default().to_string(),
            url: url.to_string(),
        });
    }
    servers
}

fn allowed_domain_from_settings_url(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url).ok()?;
    let host = parsed.host_str()?;
    if host == "game.hng-group.com" {
        return Some("hng-group.com".to_string());
    }
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() >= 2 {
        Some(parts[parts.len() - 2..].join("."))
    } else {
        Some(host.to_string())
    }
}

fn parse_web_servers(text: &str, settings_url: &str) -> Vec<WebServerInfo> {
    let mut servers: Vec<WebServerInfo> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut add = |label: &str, url: reqwest::Url, servers: &mut Vec<WebServerInfo>| {
        let host = url.host_str().unwrap_or_default().to_string();
        let port = url_port(&url);
        let key = format!("{host}:{port}");
        if seen.insert(key) {
            servers.push(WebServerInfo {
                label: label.to_string(),
                host,
                port,
                url: url.to_string(),
            });
        }
    };

    if let Some(raw) = parse_assignment(text, "tileserver") {
        if let Some(url) = make_url(&raw, "http://") {
            add("tileserver", url, &mut servers);
        }
    }
    if let Some(raw) = parse_assignment(text, "account_url") {
        if let Some(url) = make_url(&raw, "https://") {
            let login_url = format!(
                "{}://{}{}",
                url.scheme(),
                url.host_str().unwrap_or_default(),
                {
                    let p = url.path();
                    if p == "/" || p.is_empty() {
                        "/".to_string()
                    } else {
                        p.to_string()
                    }
                }
            );
            if let Ok(url) = reqwest::Url::parse(&login_url) {
                add("account", url, &mut servers);
            }
        }
    }

    let known_keys: std::collections::HashSet<&str> = [
        "flash_dynhttp",
        "web_entrance",
        "ircserver",
        "unique_file_servers",
        "tileserver",
        "account_url",
        "uniqueversionfilename",
        "uniqueflashfile",
    ]
    .into_iter()
    .collect();
    let allowed_domain = allowed_domain_from_settings_url(settings_url);
    let url_re = Regex::new(r#"https?://[^\s;"']+"#).expect("valid url regex");
    let host_re = Regex::new(r#"(?i)[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?"#).expect("valid host regex");
    for (key, value) in parse_all_assignments(text) {
        if known_keys.contains(key.as_str()) || key.starts_with("locale_") {
            continue;
        }
        let mut matched: Vec<String> = url_re
            .find_iter(&value)
            .map(|m| m.as_str().to_string())
            .collect();
        if matched.is_empty() {
            for m in host_re.find_iter(&value) {
                matched.push(format!("http://{}", m.as_str()));
            }
        }
        for raw in matched {
            let Some(url) = make_url(&raw, "http://") else {
                continue;
            };
            if !matches!(url.scheme(), "http" | "https") {
                continue;
            }
            if let Some(domain) = &allowed_domain {
                let host = url.host_str().unwrap_or_default();
                if host != domain && !host.ends_with(&format!(".{domain}")) {
                    continue;
                }
            }
            add(&key, url, &mut servers);
        }
    }
    servers
}

fn default_game_servers() -> Vec<ServerAddress> {
    vec![
        ServerAddress {
            host: "51.68.235.145".to_string(),
            port: 15120,
        },
        ServerAddress {
            host: "145.239.64.222".to_string(),
            port: 15130,
        },
    ]
}

fn default_irc_servers() -> Vec<ServerAddress> {
    vec![ServerAddress {
        host: "irc.hng-group.com".to_string(),
        port: 16667,
    }]
}

fn default_file_servers() -> Vec<FileServerInfo> {
    [
        "fs1.hng-group.com",
        "fs2.hng-group.com",
        "fs3.hng-group.com",
        "fs4.hng-group.com",
        "fs5.hng-group.com",
        "fs6.hng-group.com",
    ]
    .into_iter()
    .map(|host| FileServerInfo {
        host: host.to_string(),
        port: 80,
        label: host.to_string(),
        url: format!("http://{host}/HnG_Strategy_en.xml"),
    })
    .collect()
}

fn default_web_servers() -> Vec<WebServerInfo> {
    vec![
        WebServerInfo {
            label: "tileserver".to_string(),
            host: "l3.live.hng-group.com".to_string(),
            port: 80,
            url: "http://l3.live.hng-group.com/map/004".to_string(),
        },
        WebServerInfo {
            label: "account".to_string(),
            host: "account.hng-group.com".to_string(),
            port: 443,
            url: "https://account.hng-group.com/".to_string(),
        },
    ]
}

fn is_default_settings_url(url: &str) -> bool {
    url == "http://game.hng-group.com/settings.js"
}

#[derive(Debug, Clone, Default)]
pub struct LastDiscovered {
    pub game_servers: Vec<ServerAddress>,
    pub irc_servers: Vec<ServerAddress>,
}

fn choose_addresses(
    env_value: &Option<String>,
    discovered: &[ServerAddress],
    last: &[ServerAddress],
    defaults: &[ServerAddress],
    allow_defaults: bool,
) -> Vec<ServerAddress> {
    if let Some(env) = env_value {
        let parsed = parse_server_list(env);
        if !parsed.is_empty() {
            return parsed;
        }
    }
    if !discovered.is_empty() {
        return discovered.to_vec();
    }
    if !last.is_empty() {
        return last.to_vec();
    }
    if allow_defaults {
        defaults.to_vec()
    } else {
        Vec::new()
    }
}

pub async fn discover_settings(
    client: &reqwest::Client,
    config: &Config,
    last: Option<&LastDiscovered>,
) -> SettingsDiscovery {
    let url = config.settings_url.clone();
    let parsed_url = reqwest::Url::parse(&url).ok();
    let (host, port) = parsed_url
        .as_ref()
        .map(|u| (u.host_str().unwrap_or_default().to_string(), url_port(u)))
        .unwrap_or_else(|| (String::new(), 80));
    let started = Instant::now();
    let allow_defaults = is_default_settings_url(&url);
    let last_game = last.map(|l| l.game_servers.as_slice()).unwrap_or(&[]);
    let last_irc = last.map(|l| l.irc_servers.as_slice()).unwrap_or(&[]);

    let result = tokio::time::timeout(SETTINGS_HTTP_TIMEOUT, async {
        let res = client
            .get(&url)
            .header("user-agent", "hng-stats/0.1")
            .send()
            .await
            .map_err(|e| format!("settings fetch failed: {e}"))?;
        let status = res.status().as_u16() as i64;
        if !res.status().is_success() {
            return Err(format!("HTTP {status}"));
        }
        let text = res
            .text()
            .await
            .map_err(|e| format!("settings read failed: {e}"))?;
        Ok::<(i64, String), String>((status, text))
    })
    .await;

    match result {
        Ok(Ok((_http_status, text))) => {
            let latency_ms = started.elapsed().as_millis() as i64;
            let game_raw = parse_assignment(&text, "flash_dynhttp")
                .or_else(|| parse_assignment(&text, "web_entrance"))
                .unwrap_or_default();
            let irc_raw = parse_assignment(&text, "ircserver").unwrap_or_default();
            let version = parse_assignment(&text, "version");
            let discovered_game = parse_server_list(&game_raw);
            let discovered_irc = parse_server_list(&irc_raw);
            let discovered_files = parse_file_servers(&text);
            let discovered_web = parse_web_servers(&text, &url);

            let game_servers = choose_addresses(
                &config.game_servers,
                &discovered_game,
                last_game,
                &default_game_servers(),
                allow_defaults,
            );
            let irc_servers = choose_addresses(
                &config.irc_server,
                &discovered_irc,
                last_irc,
                &default_irc_servers(),
                allow_defaults,
            );
            let file_servers = if !discovered_files.is_empty() {
                discovered_files
            } else if allow_defaults {
                default_file_servers()
            } else {
                Vec::new()
            };
            let web_servers = if !discovered_web.is_empty() {
                discovered_web
            } else if allow_defaults {
                default_web_servers()
            } else {
                Vec::new()
            };

            SettingsDiscovery {
                url: url.clone(),
                ok: true,
                latency_ms: Some(latency_ms),
                error: None,
                version: version.clone(),
                game_servers,
                irc_servers,
                file_servers,
                web_servers,
                sample: ServerStatusSample {
                    server_type: "settings".to_string(),
                    host,
                    port,
                    address: url.clone(),
                    label: Some("settings.js".to_string()),
                    status: "up".to_string(),
                    latency_ms: Some(latency_ms),
                    version,
                    http_status: Some(200),
                    details: Some(ServerDetails {
                        url: Some(url),
                        ..Default::default()
                    }),
                    error: None,
                    ..Default::default()
                },
            }
        }
        other => {
            let latency_ms = started.elapsed().as_millis() as i64;
            let message = match other {
                Ok(Err(message)) => message,
                Err(_) => "settings fetch timed out".to_string(),
                Ok(Ok(_)) => "settings fetch failed".to_string(),
            };
            let game_servers = choose_addresses(
                &config.game_servers,
                &[],
                last_game,
                &default_game_servers(),
                allow_defaults,
            );
            let irc_servers = choose_addresses(
                &config.irc_server,
                &[],
                last_irc,
                &default_irc_servers(),
                allow_defaults,
            );
            let file_servers = if allow_defaults {
                default_file_servers()
            } else {
                Vec::new()
            };
            let web_servers = if allow_defaults {
                default_web_servers()
            } else {
                Vec::new()
            };
            SettingsDiscovery {
                url: url.clone(),
                ok: false,
                latency_ms: Some(latency_ms),
                error: Some(message.clone()),
                version: None,
                game_servers,
                irc_servers,
                file_servers,
                web_servers,
                sample: ServerStatusSample {
                    server_type: "settings".to_string(),
                    host,
                    port,
                    address: url,
                    label: Some("settings.js".to_string()),
                    status: "down".to_string(),
                    latency_ms: Some(latency_ms),
                    error: Some(message),
                    ..Default::default()
                },
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_server_list() {
        assert_eq!(
            parse_server_list("51.68.235.145:15120, 145.239.64.222:15130"),
            vec![
                ServerAddress {
                    host: "51.68.235.145".to_string(),
                    port: 15120
                },
                ServerAddress {
                    host: "145.239.64.222".to_string(),
                    port: 15130
                },
            ]
        );
        assert!(parse_server_list("").is_empty());
    }
}
