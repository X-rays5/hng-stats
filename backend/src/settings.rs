use anyhow::Result;
use futures::future::join_all;
use regex::Regex;
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::OnceLock;
use std::time::Duration;
use tokio::time::Instant;
use tracing::warn;

use crate::config::Config;
use crate::models::{ServerAddress, ServerDetails, ServerStatusSample};
use crate::net::{
    is_local_name_or_non_public_ip, is_loopback_host, is_public_ip, lookup_host_ips,
    normalize_host, parse_host_ip, validate_host_syntax,
};

pub const SETTINGS_HTTP_TIMEOUT: Duration = Duration::from_secs(5);
pub const DEFAULT_SETTINGS_URL: &str = "https://game.hng-group.com/settings.js";
const LEGACY_DEFAULT_SETTINGS_URL: &str = "http://game.hng-group.com/settings.js";
const MAX_SETTINGS_BYTES: usize = 2 * 1024 * 1024;
const MAX_SETTINGS_REDIRECTS: usize = 3;
const DISCOVERED_DNS_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Debug, Clone)]
pub struct FileServerInfo {
    pub host: String,
    pub port: u16,
    pub label: String,
    pub url: String,
    pub base_url: String,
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
    pub unique_version_filename: Option<String>,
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
        if validate_host_syntax(&host).is_err() {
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

pub fn normalize_settings_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case(LEGACY_DEFAULT_SETTINGS_URL) {
        DEFAULT_SETTINGS_URL.to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn validate_settings_url(url: &reqwest::Url) -> std::result::Result<(), String> {
    if !url.username().is_empty() || url.password().is_some() {
        return Err("settings URL must not contain credentials".to_string());
    }
    match url.scheme() {
        "https" => {}
        "http" => {
            let host = url
                .host_str()
                .filter(|value| !value.is_empty())
                .ok_or_else(|| "settings URL is missing a host".to_string())?;
            if !is_loopback_host(host) {
                return Err("remote settings URL must use https".to_string());
            }
        }
        other => {
            return Err(format!("unsupported settings URL scheme: {other}"));
        }
    }
    let host = url
        .host_str()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "settings URL is missing a host".to_string())?;
    validate_host_syntax(host).map_err(|reason| format!("invalid settings URL host: {reason}"))?;
    Ok(())
}

fn make_url(raw: &str, default_protocol: &str) -> Option<reqwest::Url> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let value = if raw.contains("://") {
        raw.to_string()
    } else {
        format!("{default_protocol}{raw}")
    };
    reqwest::Url::parse(&value).ok()
}

fn url_port(url: &reqwest::Url) -> u16 {
    url.port_or_known_default()
        .unwrap_or(if url.scheme() == "https" { 443 } else { 80 })
}

pub fn is_safe_remote_filename(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && !value.contains("..")
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

fn parse_file_servers(text: &str) -> Vec<FileServerInfo> {
    let raw = parse_assignment(text, "unique_file_servers").unwrap_or_default();
    let locale_file = parse_assignment(text, "locale_en")
        .filter(|value| is_safe_remote_filename(value))
        .unwrap_or_else(|| "HnG_Strategy_en.xml".to_string());
    let mut servers = Vec::new();
    for part in raw.split([';', ',']) {
        let value = part.trim();
        if value.is_empty() {
            continue;
        }
        let Some(base) = make_url(value, "http://") else {
            continue;
        };
        if !matches!(base.scheme(), "http" | "https") {
            continue;
        }
        if !base.username().is_empty() || base.password().is_some() {
            continue;
        }
        let Some(host) = base.host_str() else {
            continue;
        };
        if validate_host_syntax(host).is_err() || is_local_name_or_non_public_ip(host) {
            continue;
        }
        let Ok(url) = base.join(&format!("/{locale_file}")) else {
            continue;
        };
        let host = host.to_string();
        servers.push(FileServerInfo {
            host: host.clone(),
            port: url_port(&base),
            label: host,
            url: url.to_string(),
            base_url: base.as_str().trim_end_matches('/').to_string(),
        });
    }
    servers
}

fn registrable_domain(host: &str) -> Option<String> {
    let host = normalize_host(host);
    if host.is_empty() || host.parse::<IpAddr>().is_ok() {
        return None;
    }
    if host == "game.hng-group.com" {
        return Some("hng-group.com".to_string());
    }
    let parts: Vec<&str> = host.split('.').filter(|part| !part.is_empty()).collect();
    if parts.len() >= 2 {
        let tld = parts[parts.len() - 1];
        if tld.chars().any(|c| c.is_ascii_alphabetic()) {
            return Some(parts[parts.len() - 2..].join("."));
        }
    }
    None
}

fn allowed_domain_from_settings_url(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url).ok()?;
    let host = parsed.host_str()?;
    registrable_domain(host)
}

fn settings_host_allowed(host: &str, initial_host: &str, allowed_domain: Option<&str>) -> bool {
    let host = normalize_host(host);
    let initial_host = normalize_host(initial_host);
    if !host.is_empty() && host == initial_host {
        return true;
    }
    match allowed_domain {
        Some(domain) => host == domain || host.ends_with(&format!(".{domain}")),
        None => false,
    }
}

fn validate_settings_redirect_url(
    next: &reqwest::Url,
    initial_host: &str,
    allowed_domain: Option<&str>,
    initial_loopback: bool,
    previous_was_https: bool,
) -> std::result::Result<(), String> {
    if !next.username().is_empty() || next.password().is_some() {
        return Err("settings redirect must not contain credentials".to_string());
    }
    match next.scheme() {
        "https" => {}
        "http" => {
            if previous_was_https {
                return Err("settings redirect downgraded https to http".to_string());
            }
            let host = next
                .host_str()
                .filter(|value| !value.is_empty())
                .ok_or_else(|| "settings redirect is missing a host".to_string())?;
            if !initial_loopback || !is_loopback_host(host) {
                return Err("settings redirect to non-loopback http is not allowed".to_string());
            }
        }
        other => {
            return Err(format!("unsupported settings redirect scheme: {other}"));
        }
    }
    let host = next
        .host_str()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "settings redirect is missing a host".to_string())?;
    if !settings_host_allowed(host, initial_host, allowed_domain) {
        return Err(format!("settings redirect to disallowed host: {host}"));
    }
    Ok(())
}

fn validate_fetched_settings_url(
    fetched: &reqwest::Url,
    initial: &reqwest::Url,
) -> std::result::Result<(), String> {
    validate_settings_url(fetched)?;
    let initial_host = initial
        .host_str()
        .ok_or_else(|| "settings URL is missing a host".to_string())?;
    let fetched_host = fetched
        .host_str()
        .ok_or_else(|| "fetched settings URL is missing a host".to_string())?;
    if !settings_host_allowed(
        fetched_host,
        initial_host,
        allowed_domain_from_settings_url(initial.as_str()).as_deref(),
    ) {
        return Err(format!(
            "settings response came from disallowed host: {fetched_host}"
        ));
    }
    if initial.scheme() == "https" && fetched.scheme() == "http" {
        return Err("settings redirect downgraded https to http".to_string());
    }
    Ok(())
}

fn validate_settings_content(text: &str) -> std::result::Result<(), String> {
    let trimmed = text.trim_start();
    if trimmed.is_empty() {
        return Err("settings response was empty".to_string());
    }
    let prefix: String = trimmed
        .chars()
        .take(64)
        .collect::<String>()
        .to_ascii_lowercase();
    if prefix.starts_with("<!doctype") || prefix.starts_with("<html") {
        return Err("settings response looks like HTML, not settings.js".to_string());
    }
    if !assignment_regex().is_match(text) {
        return Err("settings response contained no configuration assignments".to_string());
    }
    Ok(())
}

async fn read_limited_settings_text(
    mut response: reqwest::Response,
) -> std::result::Result<String, String> {
    if let Some(length) = response.content_length() {
        if length > MAX_SETTINGS_BYTES as u64 {
            return Err(format!(
                "settings response exceeds {MAX_SETTINGS_BYTES} bytes"
            ));
        }
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("settings read failed: {e}"))?
    {
        if body.len().saturating_add(chunk.len()) > MAX_SETTINGS_BYTES {
            return Err(format!(
                "settings response exceeds {MAX_SETTINGS_BYTES} bytes"
            ));
        }
        body.extend_from_slice(&chunk);
    }
    String::from_utf8(body).map_err(|_| "settings response is not valid UTF-8".to_string())
}

fn build_settings_http_client(
    initial: &reqwest::Url,
) -> std::result::Result<reqwest::Client, String> {
    let initial_host = initial.host_str().unwrap_or_default().to_string();
    let allowed_domain = allowed_domain_from_settings_url(initial.as_str());
    let initial_loopback = is_loopback_host(&initial_host);
    let policy = reqwest::redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() >= MAX_SETTINGS_REDIRECTS {
            return attempt.error("too many settings redirects".to_string());
        }
        let previous_was_https = attempt
            .previous()
            .last()
            .map(|url| url.scheme() == "https")
            .unwrap_or(false);
        match validate_settings_redirect_url(
            attempt.url(),
            &initial_host,
            allowed_domain.as_deref(),
            initial_loopback,
            previous_was_https,
        ) {
            Ok(()) => attempt.follow(),
            Err(message) => attempt.error(message),
        }
    });
    reqwest::Client::builder()
        .user_agent("hng-stats/0.1")
        .connect_timeout(SETTINGS_HTTP_TIMEOUT)
        .timeout(SETTINGS_HTTP_TIMEOUT)
        .redirect(policy)
        .build()
        .map_err(|e| format!("failed to build settings HTTP client: {e}"))
}

async fn validate_discovered_address(addr: &ServerAddress) -> std::result::Result<(), String> {
    let host = validate_host_syntax(&addr.host)?;
    if is_local_name_or_non_public_ip(&host) {
        return Err("host is loopback, private, or link-local".to_string());
    }
    if let Some(ip) = parse_host_ip(&host) {
        if !is_public_ip(ip) {
            return Err(format!("address {ip} is not public"));
        }
        return Ok(());
    }
    let ips = lookup_host_ips(&host, addr.port, DISCOVERED_DNS_TIMEOUT).await?;
    if let Some(ip) = ips.iter().find(|ip| !is_public_ip(**ip)) {
        return Err(format!("host resolves to non-public address {ip}"));
    }
    Ok(())
}

async fn filter_discovered_addresses(addresses: Vec<ServerAddress>) -> Vec<ServerAddress> {
    let checks = addresses.into_iter().map(|addr| async move {
        match validate_discovered_address(&addr).await {
            Ok(()) => Some(addr),
            Err(reason) => {
                warn!(
                    host = %addr.host,
                    port = addr.port,
                    reason = %reason,
                    "Rejecting discovered server address"
                );
                None
            }
        }
    });
    join_all(checks).await.into_iter().flatten().collect()
}

fn parse_web_servers(text: &str, settings_url: &str) -> Vec<WebServerInfo> {
    let mut servers: Vec<WebServerInfo> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let initial_host = reqwest::Url::parse(settings_url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_string))
        .unwrap_or_default();
    let allowed_domain = allowed_domain_from_settings_url(settings_url);
    let mut add = |label: &str, url: reqwest::Url, servers: &mut Vec<WebServerInfo>| {
        if !matches!(url.scheme(), "http" | "https") {
            return;
        }
        if !url.username().is_empty() || url.password().is_some() {
            return;
        }
        let Some(host) = url.host_str() else {
            return;
        };
        if validate_host_syntax(host).is_err() || is_local_name_or_non_public_ip(host) {
            return;
        }
        if !settings_host_allowed(host, &initial_host, allowed_domain.as_deref()) {
            return;
        }
        let host = host.to_string();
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
            add("account", url, &mut servers);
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
        base_url: format!("http://{host}"),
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
    let normalized = normalize_settings_url(url);
    normalized.eq_ignore_ascii_case(DEFAULT_SETTINGS_URL)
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

#[allow(clippy::too_many_arguments)]
fn failed_discovery(
    url: &str,
    host: String,
    port: u16,
    allow_defaults: bool,
    config: &Config,
    last_game: &[ServerAddress],
    last_irc: &[ServerAddress],
    message: String,
    latency_ms: i64,
) -> SettingsDiscovery {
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
        url: url.to_string(),
        ok: false,
        latency_ms: Some(latency_ms),
        error: Some(message.clone()),
        version: None,
        unique_version_filename: None,
        game_servers,
        irc_servers,
        file_servers,
        web_servers,
        sample: ServerStatusSample {
            server_type: "settings".to_string(),
            host,
            port,
            address: url.to_string(),
            label: Some("settings.js".to_string()),
            status: "down".to_string(),
            latency_ms: Some(latency_ms),
            error: Some(message),
            ..Default::default()
        },
    }
}

pub async fn discover_settings(
    _client: &reqwest::Client,
    config: &Config,
    last: Option<&LastDiscovered>,
) -> SettingsDiscovery {
    let url = normalize_settings_url(&config.settings_url);
    let started = Instant::now();
    let allow_defaults = is_default_settings_url(&url);
    let last_game = last.map(|l| l.game_servers.as_slice()).unwrap_or(&[]);
    let last_irc = last.map(|l| l.irc_servers.as_slice()).unwrap_or(&[]);
    let parsed_url = match reqwest::Url::parse(&url) {
        Ok(parsed) => parsed,
        Err(err) => {
            let latency_ms = started.elapsed().as_millis() as i64;
            return failed_discovery(
                &url,
                String::new(),
                0,
                allow_defaults,
                config,
                last_game,
                last_irc,
                format!("invalid settings URL: {err}"),
                latency_ms,
            );
        }
    };
    let (host, port) = (
        parsed_url.host_str().unwrap_or_default().to_string(),
        url_port(&parsed_url),
    );
    if let Err(message) = validate_settings_url(&parsed_url) {
        let latency_ms = started.elapsed().as_millis() as i64;
        return failed_discovery(
            &url,
            host,
            port,
            allow_defaults,
            config,
            last_game,
            last_irc,
            message,
            latency_ms,
        );
    }
    let settings_client = match build_settings_http_client(&parsed_url) {
        Ok(client) => client,
        Err(message) => {
            let latency_ms = started.elapsed().as_millis() as i64;
            return failed_discovery(
                &url,
                host,
                port,
                allow_defaults,
                config,
                last_game,
                last_irc,
                message,
                latency_ms,
            );
        }
    };

    let result = tokio::time::timeout(SETTINGS_HTTP_TIMEOUT, async {
        let mut res = settings_client
            .get(&url)
            .header("user-agent", "hng-stats/0.1")
            .send()
            .await
            .map_err(|e| format!("settings fetch failed: {e}"))?;
        let status = res.status().as_u16() as i64;
        if !res.status().is_success() {
            return Err(format!("HTTP {status}"));
        }
        validate_fetched_settings_url(res.url(), &parsed_url)
            .map_err(|e| format!("invalid settings response URL: {e}"))?;
        let text = read_limited_settings_text(res).await?;
        validate_settings_content(&text)?;
        Ok::<(i64, String), String>((status, text))
    })
    .await;

    match result {
        Ok(Ok((http_status, text))) => {
            let latency_ms = started.elapsed().as_millis() as i64;
            let game_raw = parse_assignment(&text, "flash_dynhttp")
                .or_else(|| parse_assignment(&text, "web_entrance"))
                .unwrap_or_default();
            let irc_raw = parse_assignment(&text, "ircserver").unwrap_or_default();
            let version = parse_assignment(&text, "version");
            let unique_version_filename = parse_assignment(&text, "uniqueversionfilename")
                .filter(|value| is_safe_remote_filename(value));
            let discovered_game = filter_discovered_addresses(parse_server_list(&game_raw)).await;
            let discovered_irc = filter_discovered_addresses(parse_server_list(&irc_raw)).await;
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
                unique_version_filename,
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
                    http_status: Some(http_status),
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
            failed_discovery(
                &url,
                host,
                port,
                allow_defaults,
                config,
                last_game,
                last_irc,
                message,
                latency_ms,
            )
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

    #[test]
    fn rejects_malformed_server_list_hosts() {
        let parsed = parse_server_list(
            "user@example.com:15120, 51.68.235.145:15120, http://example.com:80, 127.0.0.1:15130",
        );
        assert_eq!(
            parsed,
            vec![
                ServerAddress {
                    host: "51.68.235.145".to_string(),
                    port: 15120
                },
                ServerAddress {
                    host: "127.0.0.1".to_string(),
                    port: 15130
                },
            ]
        );
    }

    #[test]
    fn upgrades_legacy_default_settings_url_to_https() {
        assert_eq!(
            normalize_settings_url("http://game.hng-group.com/settings.js"),
            DEFAULT_SETTINGS_URL
        );
        assert!(is_default_settings_url(
            "http://game.hng-group.com/settings.js"
        ));
        assert!(is_default_settings_url(DEFAULT_SETTINGS_URL));
    }

    #[test]
    fn validates_settings_urls() {
        let ok = [
            "https://game.hng-group.com/settings.js",
            "http://127.0.0.1:9/settings.js",
            "http://localhost/settings.js",
            "http://[::1]:9/settings.js",
        ];
        for value in ok {
            let url = reqwest::Url::parse(value).expect("url");
            assert!(validate_settings_url(&url).is_ok(), "{value}");
        }
        let rejected = [
            "http://game.hng-group.com/settings.js",
            "http://example.com/settings.js",
            "https://user:pass@game.hng-group.com/settings.js",
            "file:///etc/passwd",
            "ftp://game.hng-group.com/settings.js",
        ];
        for value in rejected {
            let url = reqwest::Url::parse(value).expect("url");
            assert!(validate_settings_url(&url).is_err(), "{value}");
        }
    }

    #[test]
    fn restricts_settings_redirects() {
        let ok = reqwest::Url::parse("https://l3.live.hng-group.com/settings.js").expect("url");
        assert!(
            validate_settings_redirect_url(
                &ok,
                "game.hng-group.com",
                Some("hng-group.com"),
                false,
                true
            )
            .is_ok()
        );

        let downgrade = reqwest::Url::parse("http://game.hng-group.com/settings.js").expect("url");
        assert!(
            validate_settings_redirect_url(
                &downgrade,
                "game.hng-group.com",
                Some("hng-group.com"),
                false,
                true
            )
            .is_err()
        );

        let other_host = reqwest::Url::parse("https://evil.example/settings.js").expect("url");
        assert!(
            validate_settings_redirect_url(
                &other_host,
                "game.hng-group.com",
                Some("hng-group.com"),
                false,
                true
            )
            .is_err()
        );

        let userinfo =
            reqwest::Url::parse("https://user@game.hng-group.com/settings.js").expect("url");
        assert!(
            validate_settings_redirect_url(
                &userinfo,
                "game.hng-group.com",
                Some("hng-group.com"),
                false,
                true
            )
            .is_err()
        );

        let loopback = reqwest::Url::parse("http://127.0.0.1:8080/settings.js").expect("url");
        assert!(validate_settings_redirect_url(&loopback, "127.0.0.1", None, true, false).is_ok());
        let loopback_https_redirect =
            reqwest::Url::parse("https://127.0.0.1/settings.js").expect("url");
        assert!(
            validate_settings_redirect_url(
                &loopback_https_redirect,
                "127.0.0.1",
                None,
                true,
                false
            )
            .is_ok()
        );
        assert!(validate_settings_redirect_url(&loopback, "127.0.0.1", None, true, true).is_err());
        let other_loopback = reqwest::Url::parse("http://localhost:8080/settings.js").expect("url");
        assert!(
            validate_settings_redirect_url(&other_loopback, "127.0.0.1", None, true, false)
                .is_err()
        );
    }

    #[test]
    fn validates_settings_content() {
        assert!(validate_settings_content("flash_dynhttp=\"51.68.235.145:15120\";").is_ok());
        assert!(validate_settings_content("").is_err());
        assert!(validate_settings_content("   \n").is_err());
        assert!(validate_settings_content("<!DOCTYPE html><html></html>").is_err());
        assert!(validate_settings_content("just text without assignments").is_err());
    }

    #[tokio::test]
    async fn filters_non_public_discovered_addresses() {
        let addresses = vec![
            ServerAddress {
                host: "127.0.0.1".to_string(),
                port: 15120,
            },
            ServerAddress {
                host: "10.0.0.5".to_string(),
                port: 15120,
            },
            ServerAddress {
                host: "192.168.1.2".to_string(),
                port: 15120,
            },
            ServerAddress {
                host: "169.254.1.1".to_string(),
                port: 15120,
            },
            ServerAddress {
                host: "0.0.0.0".to_string(),
                port: 15120,
            },
            ServerAddress {
                host: "[::1]".to_string(),
                port: 15120,
            },
            ServerAddress {
                host: "localhost".to_string(),
                port: 15120,
            },
            ServerAddress {
                host: "user@example.com".to_string(),
                port: 15120,
            },
            ServerAddress {
                host: "51.68.235.145".to_string(),
                port: 15120,
            },
            ServerAddress {
                host: "145.239.64.222".to_string(),
                port: 15130,
            },
        ];
        let filtered = filter_discovered_addresses(addresses).await;
        assert_eq!(
            filtered,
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
    }

    #[test]
    fn filters_file_and_web_servers_from_settings() {
        let settings = r#"
            locale_en="../../evil";
            uniqueversionfilename="61912d0c0c0d95b12699e7957f97b2f9a17cb496e38292fb4ce28cbcf8693d3c-1537_0";
            unique_file_servers="fs1.hng-group.com;user@files.example;127.0.0.1;10.0.0.1";
            tileserver="http://l3.live.hng-group.com/map/004";
            account_url="account.hng-group.com";
            internal="http://127.0.0.1:8080/status";
            external="http://evil.example/path";
        "#;
        let files = parse_file_servers(settings);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].host, "fs1.hng-group.com");
        assert_eq!(files[0].base_url, "http://fs1.hng-group.com");
        assert!(files[0].url.ends_with("/HnG_Strategy_en.xml"));
        assert_eq!(
            parse_assignment(settings, "uniqueversionfilename").as_deref(),
            Some("61912d0c0c0d95b12699e7957f97b2f9a17cb496e38292fb4ce28cbcf8693d3c-1537_0")
        );
        assert!(is_safe_remote_filename(
            "61912d0c0c0d95b12699e7957f97b2f9a17cb496e38292fb4ce28cbcf8693d3c-1537_0"
        ));
        assert!(!is_safe_remote_filename("../../evil"));

        let web = parse_web_servers(settings, "https://game.hng-group.com/settings.js");
        let labels: Vec<&str> = web.iter().map(|server| server.label.as_str()).collect();
        assert!(labels.contains(&"tileserver"));
        assert!(labels.contains(&"account"));
        assert!(web.iter().all(|server| {
            server.host != "127.0.0.1"
                && server.host != "evil.example"
                && server.host.ends_with("hng-group.com")
        }));
    }
}
