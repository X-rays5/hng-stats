use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write as _;
use std::sync::{Arc, LazyLock, RwLock};
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use axum::body::Bytes;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use regex::Regex;
use serde::Serialize;
use serde::ser::Serializer;
use sha2::{Digest, Sha256};
use tracing::{info, warn};

use crate::hng::chunk::{Chunk, finish_chunk, parse_single_chunk};
use crate::settings::{discover_settings, is_safe_remote_filename};
use crate::state::AppState;

const MAP_SIZE: f64 = 2048.0;
const COORD_DIVISOR: f64 = 8.0;
const WARDATA_REFRESH_SECONDS: u64 = 3600;
const WARDATA_RETRY_SECONDS: u64 = 300;
const WARDATA_INITIAL_TIMEOUT_SECONDS: u64 = 30;
const WARDATA_CACHE_KEY: &str = "hng-stats:wardata:v3";
const WARDATA_CACHE_TTL_SECONDS: u64 = 7 * 24 * 3600;
pub(crate) const MAX_MANIFEST_BYTES: usize = 256 * 1024;
pub(crate) const MAX_WARDATA_FILE_BYTES: usize = 4 * 1024 * 1024;
pub(crate) const MAX_LOCALIZATION_BYTES: usize = 4 * 1024 * 1024;
const FETCH_TIMEOUT: Duration = Duration::from_secs(15);

const REQUIRED_TABLES: [&str; 13] = [
    "battlefield",
    "capital",
    "accesspoint",
    "accesspointtemplate",
    "supplyline",
    "commandnodetemplate",
    "commandnodetemplatearmyresourcetemplaterelation",
    "commandnodetemplatecharactertemplaterelation",
    "charactertemplate",
    "armyresourcecategory",
    "AssaultTeamLevel",
    "factiontemplate",
    "Pricing",
];

pub struct WardataAsset {
    pub body: Bytes,
    pub etag: String,
}

impl std::fmt::Debug for WardataAsset {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WardataAsset")
            .field("body_len", &self.body.len())
            .field("etag", &self.etag)
            .finish()
    }
}

static CURRENT: LazyLock<RwLock<Option<Arc<WardataAsset>>>> = LazyLock::new(|| RwLock::new(None));

static LAST_SIGNATURE: LazyLock<RwLock<Option<String>>> = LazyLock::new(|| RwLock::new(None));

fn build_asset(body: &str) -> WardataAsset {
    let digest = Sha256::digest(body.as_bytes());
    let etag = format!("\"{}\"", URL_SAFE_NO_PAD.encode(digest));
    WardataAsset {
        body: Bytes::copy_from_slice(body.as_bytes()),
        etag,
    }
}

pub fn current() -> Option<Arc<WardataAsset>> {
    CURRENT
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

/// Loads cached wardata from Valkey if available, performs an initial refresh
/// when necessary, and starts the periodic file-server refresher.
pub async fn initialize(state: &AppState) {
    let cached = load_cached(state).await;
    if cached {
        info!("Loaded war data from Valkey cache");
    }
    if current().is_none() {
        match tokio::time::timeout(
            Duration::from_secs(WARDATA_INITIAL_TIMEOUT_SECONDS),
            refresh_once(state),
        )
        .await
        {
            Ok(Ok(())) => {}
            Ok(Err(err)) => {
                warn!(error = %err, "Initial war data refresh failed; endpoint unavailable until retry")
            }
            Err(_) => {
                warn!("Initial war data refresh timed out; endpoint unavailable until retry")
            }
        }
    }
    let initial_delay = if cached && current().is_some() {
        Duration::from_secs(5)
    } else if current().is_some() {
        Duration::from_secs(WARDATA_REFRESH_SECONDS)
    } else {
        Duration::from_secs(WARDATA_RETRY_SECONDS)
    };
    spawn_refresher(state.clone(), initial_delay);
}

async fn load_cached(state: &AppState) -> bool {
    let Some(body) = state.cache.get_string(WARDATA_CACHE_KEY).await else {
        return false;
    };
    match serde_json::from_str::<serde_json::Value>(&body) {
        Ok(value)
            if value.get("warMap").is_some()
                && value.get("armyComposition").is_some()
                && value.get("assaultTeams").is_some() =>
        {
            let asset = Arc::new(build_asset(&body));
            let mut guard = CURRENT
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *guard = Some(asset);
            true
        }
        Ok(_) => {
            warn!("Cached war data is missing expected fields");
            false
        }
        Err(err) => {
            warn!(error = %err, "Cached war data is not valid JSON");
            false
        }
    }
}

/// Periodically refresh wardata from the game file servers advertised in
/// settings.js, keeping the last successfully loaded data on failures.
pub fn spawn_refresher(state: AppState, initial_delay: Duration) {
    tokio::spawn(async move {
        let shutdown = state.shutdown.clone();
        let mut delay = initial_delay;
        loop {
            tokio::select! {
                _ = shutdown.cancelled() => break,
                _ = tokio::time::sleep(delay) => {}
            }
            delay = match refresh_once(&state).await {
                Ok(()) => Duration::from_secs(WARDATA_REFRESH_SECONDS),
                Err(err) => {
                    warn!(error = %err, "War data refresh failed; keeping current data");
                    Duration::from_secs(WARDATA_RETRY_SECONDS)
                }
            };
        }
    });
}

async fn refresh_once(state: &AppState) -> Result<()> {
    let discovery = discover_settings(&state.http_client, &state.config, None).await;
    if !discovery.ok {
        bail!(
            "settings discovery failed: {}",
            discovery
                .error
                .unwrap_or_else(|| "unknown error".to_string())
        );
    }
    let unique_version = discovery
        .unique_version_filename
        .as_deref()
        .context("settings.js does not advertise uniqueversionfilename")?;
    let servers: Vec<&str> = discovery
        .file_servers
        .iter()
        .map(|server| server.base_url.trim_end_matches('/'))
        .filter(|url| !url.is_empty())
        .collect();
    if servers.is_empty() {
        bail!("settings.js does not advertise any file servers");
    }

    let (manifest_base, version_manifest) = fetch_from_servers(
        &state.http_client,
        &servers,
        unique_version,
        MAX_MANIFEST_BYTES,
    )
    .await?;
    let version_manifest_text =
        std::str::from_utf8(&version_manifest).context("version manifest is not valid UTF-8")?;
    let war_database_list_file = parse_war_database_list_file(version_manifest_text)?;
    let flash_resources_list_file = parse_flash_resources_list_file(version_manifest_text).ok();
    let signature = format!(
        "{unique_version}:{war_database_list_file}:{}",
        flash_resources_list_file.as_deref().unwrap_or_default()
    );
    let already_applied = {
        let guard = LAST_SIGNATURE
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.as_deref() == Some(signature.as_str())
    };
    if already_applied {
        if let Some(asset) = current() {
            if let Ok(text) = std::str::from_utf8(&asset.body) {
                state
                    .cache
                    .put_string(WARDATA_CACHE_KEY, text, WARDATA_CACHE_TTL_SECONDS)
                    .await;
            }
        }
        return Ok(());
    }

    let ordered_servers = with_preferred_server(&manifest_base, &servers);
    let list_text = fetch_from_servers(
        &state.http_client,
        &ordered_servers,
        &war_database_list_file,
        MAX_MANIFEST_BYTES,
    )
    .await?
    .1;
    let list_text =
        std::str::from_utf8(&list_text).context("WarDatabase file manifest is not valid UTF-8")?;
    let entries = parse_file_manifest(list_text);
    let mut table_data: HashMap<&'static str, Vec<u8>> = HashMap::new();
    for table in REQUIRED_TABLES {
        let (hash, expected_size) = entries
            .get(table)
            .with_context(|| format!("WarDatabase manifest is missing {table}"))?;
        let bytes = fetch_verified_file(
            &state.http_client,
            &ordered_servers,
            hash,
            *expected_size,
            table,
            MAX_WARDATA_FILE_BYTES,
        )
        .await?;
        table_data.insert(table, bytes);
    }

    let localization = match fetch_localization(
        &state.http_client,
        &ordered_servers,
        flash_resources_list_file.as_deref(),
    )
    .await
    {
        Ok(localization) => localization,
        Err(err) => {
            warn!(error = %err, "Failed to load assault-team localization; using internal names");
            Localization::default()
        }
    };

    let war_map = build_war_map(&table_data)?;
    let army_composition = build_army_composition(&table_data)?;
    let assault_teams = build_assault_teams(&table_data, &localization)?;
    let payload = WardataPayload {
        war_map,
        army_composition,
        assault_teams,
    };
    let body = serde_json::to_string(&payload).context("serialize wardata payload")?;
    let new_asset = Arc::new(build_asset(&body));
    let changed = current().is_none_or(|current_asset| current_asset.etag != new_asset.etag);
    let battlefields = payload.war_map.battlefields.len();
    let connections = payload.war_map.connections.len();
    let templates = payload.army_composition.templates.len();
    let assault_team_count = payload.assault_teams.teams.len();
    if changed {
        let mut guard = CURRENT
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = Some(new_asset);
        info!(
            version = ?discovery.version,
            battlefields,
            connections,
            templates,
            assault_team_count,
            "Updated war data from game file servers"
        );
    } else {
        info!(
            version = ?discovery.version,
            battlefields,
            connections,
            templates,
            assault_team_count,
            "War data is up to date with game file servers"
        );
    }
    state
        .cache
        .put_string(WARDATA_CACHE_KEY, &body, WARDATA_CACHE_TTL_SECONDS)
        .await;
    let mut guard = LAST_SIGNATURE
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *guard = Some(signature);
    Ok(())
}

pub(crate) struct GameFilesDiscovery {
    pub(crate) servers: Vec<String>,
    pub(crate) manifest_base: String,
    pub(crate) war_database_list_file: String,
    pub(crate) flash_resources_list_file: Option<String>,
    pub(crate) signature: String,
    pub(crate) version: Option<String>,
}

pub(crate) async fn discover_game_files(state: &AppState) -> Result<GameFilesDiscovery> {
    let discovery = discover_settings(&state.http_client, &state.config, None).await;
    if !discovery.ok {
        bail!(
            "settings discovery failed: {}",
            discovery
                .error
                .unwrap_or_else(|| "unknown error".to_string())
        );
    }
    let unique_version = discovery
        .unique_version_filename
        .as_deref()
        .context("settings.js does not advertise uniqueversionfilename")?;
    let servers: Vec<String> = discovery
        .file_servers
        .iter()
        .map(|server| server.base_url.trim_end_matches('/').to_string())
        .filter(|url| !url.is_empty())
        .collect();
    if servers.is_empty() {
        bail!("settings.js does not advertise any file servers");
    }
    let server_refs: Vec<&str> = servers.iter().map(String::as_str).collect();
    let (manifest_base, version_manifest) = fetch_from_servers(
        &state.http_client,
        &server_refs,
        unique_version,
        MAX_MANIFEST_BYTES,
    )
    .await?;
    let version_manifest_text =
        std::str::from_utf8(&version_manifest).context("version manifest is not valid UTF-8")?;
    let war_database_list_file = parse_war_database_list_file(version_manifest_text)?;
    let flash_resources_list_file = parse_flash_resources_list_file(version_manifest_text).ok();
    let signature = format!(
        "{unique_version}:{war_database_list_file}:{}",
        flash_resources_list_file.as_deref().unwrap_or_default()
    );
    Ok(GameFilesDiscovery {
        servers,
        manifest_base,
        war_database_list_file,
        flash_resources_list_file,
        signature,
        version: discovery.version,
    })
}

pub(crate) async fn fetch_game_tables(
    state: &AppState,
    discovery: &GameFilesDiscovery,
    tables: &[&'static str],
) -> Result<HashMap<&'static str, Vec<u8>>> {
    let server_refs: Vec<&str> = discovery.servers.iter().map(String::as_str).collect();
    let ordered_servers = with_preferred_server(&discovery.manifest_base, &server_refs);
    let list_text = fetch_from_servers(
        &state.http_client,
        &ordered_servers,
        &discovery.war_database_list_file,
        MAX_MANIFEST_BYTES,
    )
    .await?
    .1;
    let list_text =
        std::str::from_utf8(&list_text).context("WarDatabase file manifest is not valid UTF-8")?;
    let entries = parse_file_manifest(list_text);
    let mut table_data = HashMap::new();
    for table in tables {
        let (hash, expected_size) = entries
            .get(*table)
            .with_context(|| format!("WarDatabase manifest is missing {table}"))?;
        let bytes = fetch_verified_file(
            &state.http_client,
            &ordered_servers,
            hash,
            *expected_size,
            table,
            MAX_WARDATA_FILE_BYTES,
        )
        .await?;
        table_data.insert(*table, bytes);
    }
    Ok(table_data)
}

pub(crate) async fn fetch_game_localization(
    state: &AppState,
    discovery: &GameFilesDiscovery,
) -> Result<Localization> {
    let server_refs: Vec<&str> = discovery.servers.iter().map(String::as_str).collect();
    let ordered_servers = with_preferred_server(&discovery.manifest_base, &server_refs);
    fetch_localization(
        &state.http_client,
        &ordered_servers,
        discovery.flash_resources_list_file.as_deref(),
    )
    .await
}

fn with_preferred_server(preferred: &str, servers: &[&str]) -> Vec<String> {
    let mut ordered = Vec::with_capacity(servers.len());
    ordered.push(preferred.trim_end_matches('/').to_string());
    for server in servers {
        let server = server.trim_end_matches('/');
        if server != preferred.trim_end_matches('/') {
            ordered.push(server.to_string());
        }
    }
    ordered
}

async fn fetch_verified_file(
    client: &reqwest::Client,
    servers: &[String],
    hash: &str,
    manifest_size: u64,
    label: &str,
    max_bytes: usize,
) -> Result<Vec<u8>> {
    let (expected_sha, token_size) = parse_hash_token(hash)?;
    let expected_len = if manifest_size > 0 {
        manifest_size
    } else {
        token_size
    };
    let bytes = fetch_from_servers(client, servers, hash, max_bytes)
        .await?
        .1;
    if bytes.len() as u64 != expected_len {
        bail!(
            "downloaded {label} has size {} but manifest expects {expected_len}",
            bytes.len()
        );
    }
    let actual_sha = sha256_hex(&bytes);
    if actual_sha != expected_sha {
        bail!("downloaded {label} hash mismatch: expected {expected_sha}, got {actual_sha}");
    }
    Ok(bytes)
}

async fn fetch_localization(
    client: &reqwest::Client,
    servers: &[String],
    flash_resources_list_file: Option<&str>,
) -> Result<Localization> {
    let list_file = flash_resources_list_file
        .context("version manifest does not contain a Flash_Resources list")?;
    let list_text = fetch_from_servers(client, servers, list_file, MAX_LOCALIZATION_BYTES)
        .await?
        .1;
    let list_text = std::str::from_utf8(&list_text)
        .context("Flash_Resources file manifest is not valid UTF-8")?;
    let entries = parse_file_manifest(list_text);
    let (hash, expected_size) = entries
        .get("HnG_Strategy_en.xml")
        .context("Flash_Resources manifest is missing HnG_Strategy_en.xml")?;
    let bytes = fetch_verified_file(
        client,
        servers,
        hash,
        *expected_size,
        "HnG_Strategy_en.xml",
        MAX_LOCALIZATION_BYTES,
    )
    .await?;
    let text = std::str::from_utf8(&bytes).context("HnG_Strategy_en.xml is not valid UTF-8")?;
    Ok(parse_localization_xml(text))
}

async fn fetch_from_servers(
    client: &reqwest::Client,
    servers: &[impl AsRef<str>],
    path: &str,
    max_bytes: usize,
) -> Result<(String, Vec<u8>)> {
    if !is_safe_remote_filename(path) {
        bail!("unsafe remote wardata filename: {path}");
    }
    let mut errors = Vec::new();
    for server in servers {
        let base = server.as_ref().trim_end_matches('/');
        let url = format!("{base}/{path}");
        match fetch_bytes(client, &url, max_bytes).await {
            Ok(bytes) => return Ok((base.to_string(), bytes)),
            Err(err) => errors.push(format!("{base}: {err}")),
        }
    }
    bail!("all wardata file servers failed: {}", errors.join("; "))
}

async fn fetch_bytes(client: &reqwest::Client, url: &str, max_bytes: usize) -> Result<Vec<u8>> {
    let mut response = tokio::time::timeout(
        FETCH_TIMEOUT,
        client.get(url).header("user-agent", "hng-stats/0.1").send(),
    )
    .await
    .with_context(|| format!("timed out fetching {url}"))?
    .with_context(|| format!("request failed for {url}"))?;
    if !response.status().is_success() {
        bail!("HTTP {} from {url}", response.status());
    }
    if let Some(length) = response.content_length() {
        if length > max_bytes as u64 {
            bail!("response from {url} exceeds {max_bytes} bytes");
        }
    }
    let initial_cap = response
        .content_length()
        .unwrap_or(0)
        .min(max_bytes as u64)
        .min(64 * 1024) as usize;
    let mut bytes = Vec::with_capacity(initial_cap);
    let read = tokio::time::timeout(FETCH_TIMEOUT, async {
        while let Some(chunk) = response
            .chunk()
            .await
            .with_context(|| format!("failed reading response from {url}"))?
        {
            if bytes.len().saturating_add(chunk.len()) > max_bytes {
                bail!("response from {url} exceeds {max_bytes} bytes");
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok::<(), anyhow::Error>(())
    })
    .await
    .with_context(|| format!("timed out reading {url}"))?;
    read?;
    Ok(bytes)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn parse_list_file(xml: &str, list_id: &str) -> Result<String> {
    static TAG_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"<list\b[^>]*>"#).expect("valid regex"));
    for tag in TAG_RE.find_iter(xml).map(|m| m.as_str()) {
        if xml_attribute(tag, "id").as_deref() == Some(list_id) {
            let filename = xml_attribute(tag, "uniquefile")
                .ok_or_else(|| anyhow!("{list_id} list is missing uniquefile"))?;
            if !is_safe_remote_filename(&filename) {
                bail!("unsafe {list_id} list filename");
            }
            return Ok(filename);
        }
    }
    bail!("settings version manifest does not contain a {list_id} list")
}

fn parse_war_database_list_file(xml: &str) -> Result<String> {
    parse_list_file(xml, "WarDatabase")
}

fn parse_flash_resources_list_file(xml: &str) -> Result<String> {
    parse_list_file(xml, "Flash_Resources")
}

#[derive(Default)]
pub(crate) struct Localization {
    values: HashMap<String, String>,
}

impl Localization {
    fn get(&self, key: &str) -> Option<&str> {
        self.values.get(key).map(String::as_str)
    }
}

fn parse_localization_xml(xml: &str) -> Localization {
    static DATA_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?s)<data\s+name="([^"]*)"[^>]*>\s*<value>(.*?)</value>\s*</data>"#)
            .expect("valid regex")
    });
    let mut values = HashMap::new();
    for captures in DATA_RE.captures_iter(xml) {
        let (Some(name), Some(value)) = (captures.get(1), captures.get(2)) else {
            continue;
        };
        values.insert(
            decode_xml_entities(name.as_str()),
            decode_xml_entities(value.as_str()),
        );
    }
    Localization { values }
}

fn decode_xml_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find('&') {
        out.push_str(&rest[..pos]);
        let after = &rest[pos + 1..];
        let Some(semi) = after.find(';') else {
            out.push('&');
            rest = after;
            continue;
        };
        let entity = &after[..semi];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ => {
                let code = entity
                    .strip_prefix("#x")
                    .or_else(|| entity.strip_prefix("#X"))
                    .and_then(|hex| u32::from_str_radix(hex, 16).ok())
                    .or_else(|| {
                        entity
                            .strip_prefix('#')
                            .and_then(|dec| dec.parse::<u32>().ok())
                    });
                code.and_then(char::from_u32)
            }
        };
        if let Some(ch) = decoded {
            out.push(ch);
            rest = &after[semi + 1..];
        } else {
            out.push('&');
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

fn xml_attribute(tag: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=\"");
    let start = tag.find(&needle)? + needle.len();
    let rest = &tag[start..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

fn parse_file_manifest(text: &str) -> HashMap<String, (String, u64)> {
    let mut entries = HashMap::new();
    for line in text.lines() {
        let line = line.trim();
        let Some(rest) = line.strip_prefix('"') else {
            continue;
        };
        let Some(end) = rest.find('"') else {
            continue;
        };
        let path = &rest[..end];
        let after = rest[end + 1..].trim_start_matches(',');
        let mut parts = after.split(',');
        let Some(hash) = parts.next().map(str::trim).filter(|v| !v.is_empty()) else {
            continue;
        };
        let size = parts
            .next()
            .and_then(|value| value.trim().parse::<u64>().ok())
            .unwrap_or(0);
        let name = path.rsplit('/').next().unwrap_or(path);
        entries.insert(name.to_string(), (hash.to_string(), size));
    }
    entries
}

fn parse_hash_token(token: &str) -> Result<(String, u64)> {
    let (sha, rest) = token
        .split_once('-')
        .ok_or_else(|| anyhow!("malformed wardata hash token"))?;
    if sha.len() != 64 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
        bail!("malformed wardata sha256 token");
    }
    let size = rest
        .split('_')
        .next()
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or_else(|| anyhow!("malformed wardata size token"))?;
    Ok((sha.to_ascii_lowercase(), size))
}

// ---------------------------------------------------------------------------
// WarDatabase binary parsing
// ---------------------------------------------------------------------------

#[derive(Default)]
pub(crate) struct Fields {
    varints: HashMap<u32, u64>,
    strings: HashMap<u32, String>,
    floats: HashMap<u32, f32>,
}

impl Fields {
    pub(crate) fn number(&self, number: u32) -> f64 {
        if let Some(value) = self.floats.get(&number) {
            f64::from(*value)
        } else if let Some(value) = self.varints.get(&number) {
            *value as f64
        } else {
            0.0
        }
    }

    pub(crate) fn bool_at(&self, number: u32) -> bool {
        self.uint(number) != 0
    }

    pub(crate) fn int(&self, number: u32) -> i64 {
        self.varints.get(&number).copied().unwrap_or(0) as i64
    }

    pub(crate) fn uint(&self, number: u32) -> u64 {
        self.varints.get(&number).copied().unwrap_or(0)
    }

    fn optional_int(&self, number: u32) -> Option<i64> {
        let value = self.uint(number);
        if value == 0 || value == u64::MAX {
            None
        } else {
            i64::try_from(value).ok()
        }
    }

    fn int32(&self, number: u32) -> i32 {
        self.varints.get(&number).copied().unwrap_or(0) as u32 as i32
    }

    pub(crate) fn string(&self, number: u32) -> String {
        self.strings.get(&number).cloned().unwrap_or_default()
    }

    fn float(&self, number: u32) -> f32 {
        self.floats.get(&number).copied().unwrap_or(0.0)
    }

    fn raw_json(&self) -> BTreeMap<String, serde_json::Value> {
        let mut out = BTreeMap::new();
        for (&number, &value) in &self.varints {
            if value == u64::MAX {
                continue;
            }
            out.insert(number.to_string(), serde_json::json!(value));
        }
        for (&number, value) in &self.strings {
            out.insert(number.to_string(), serde_json::Value::String(value.clone()));
        }
        for (&number, &value) in &self.floats {
            let parsed = serde_json::Number::from_f64(f64::from(value))
                .map(serde_json::Value::Number)
                .unwrap_or(serde_json::Value::Null);
            out.insert(number.to_string(), parsed);
        }
        out
    }
}

fn read_varint(buf: &[u8], cursor: &mut usize) -> Result<u64> {
    let mut result = 0u64;
    let mut shift = 0u32;
    loop {
        let Some(&byte) = buf.get(*cursor) else {
            bail!("truncated protobuf varint");
        };
        *cursor += 1;
        result |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Ok(result);
        }
        shift += 7;
        if shift > 63 {
            bail!("protobuf varint too long");
        }
    }
}

fn decode_fields(data: &[u8]) -> Result<Fields> {
    let mut fields = Fields::default();
    let mut cursor = 0usize;
    while cursor < data.len() {
        let tag = read_varint(data, &mut cursor)?;
        let number = u32::try_from(tag >> 3).map_err(|_| anyhow!("field number overflow"))?;
        let wire = (tag & 7) as u8;
        match wire {
            0 => {
                let value = read_varint(data, &mut cursor)?;
                fields.varints.insert(number, value);
            }
            1 => {
                if cursor + 8 > data.len() {
                    bail!("truncated fixed64 field");
                }
                cursor += 8;
            }
            2 => {
                let len = read_varint(data, &mut cursor)? as usize;
                let end = cursor
                    .checked_add(len)
                    .ok_or_else(|| anyhow!("length overflow"))?;
                if end > data.len() {
                    bail!("truncated length-delimited field");
                }
                fields.strings.insert(
                    number,
                    String::from_utf8_lossy(&data[cursor..end]).into_owned(),
                );
                cursor = end;
            }
            5 => {
                if cursor + 4 > data.len() {
                    bail!("truncated fixed32 field");
                }
                let arr: [u8; 4] = data[cursor..cursor + 4]
                    .try_into()
                    .map_err(|_| anyhow!("invalid fixed32 field"))?;
                fields.floats.insert(number, f32::from_le_bytes(arr));
                cursor += 4;
            }
            other => bail!("unsupported protobuf wire type {other}"),
        }
    }
    Ok(fields)
}

fn table_entries(root: &Chunk, table: &str) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    let mut stack: Vec<&Chunk> = vec![root];
    let target = table.as_bytes();
    while let Some(node) = stack.pop() {
        if node.data.as_slice() == target && !node.children.is_empty() {
            for child in &node.children {
                out.push(child.data.clone());
            }
            continue;
        }
        for child in node.children.iter().rev() {
            stack.push(child);
        }
    }
    out
}

pub(crate) fn read_table(file_data: &[u8], table: &str) -> Result<Vec<Fields>> {
    let root = finish_chunk(parse_single_chunk(file_data)?)
        .with_context(|| format!("failed to unpack {table} table"))?;
    let entries = table_entries(&root, table);
    if entries.is_empty() {
        bail!("WarDatabase table {table} is empty");
    }
    let mut decoded = Vec::with_capacity(entries.len());
    for entry in &entries {
        if entry.is_empty() {
            continue;
        }
        decoded.push(decode_fields(entry).with_context(|| format!("decode {table} row"))?);
    }
    Ok(decoded)
}

#[derive(Default)]
struct BattlefieldRaw {
    id: i64,
    name: String,
    x: f32,
    y: f32,
    gamemap: i64,
}

fn read_battlefields(file_data: &[u8]) -> Result<Vec<BattlefieldRaw>> {
    Ok(read_table(file_data, "battlefield")?
        .into_iter()
        .map(|fields| BattlefieldRaw {
            id: fields.int(1),
            name: fields.string(3),
            x: fields.float(5),
            y: fields.float(6),
            gamemap: fields.int(7),
        })
        .collect())
}

#[derive(Default)]
struct CapitalRaw {
    battlefield_id: i64,
    default_faction_template_id: i64,
    victory_points: i32,
}

fn read_capitals(file_data: &[u8]) -> Result<Vec<CapitalRaw>> {
    Ok(read_table(file_data, "capital")?
        .into_iter()
        .map(|fields| CapitalRaw {
            battlefield_id: fields.int(2),
            default_faction_template_id: fields.int(3),
            victory_points: fields.int32(4),
        })
        .collect())
}

#[derive(Default)]
struct AccessPointRaw {
    id: i64,
    template: i64,
    battlefield: i64,
}

fn read_access_points(file_data: &[u8]) -> Result<Vec<AccessPointRaw>> {
    Ok(read_table(file_data, "accesspoint")?
        .into_iter()
        .map(|fields| AccessPointRaw {
            id: fields.int(1),
            template: fields.int(3),
            battlefield: fields.int(4),
        })
        .collect())
}

fn read_access_point_templates(file_data: &[u8]) -> Result<HashMap<i64, String>> {
    Ok(read_table(file_data, "accesspointtemplate")?
        .into_iter()
        .map(|fields| (fields.int(1), fields.string(5)))
        .collect())
}

#[derive(Default)]
struct SupplyLineRaw {
    id: i64,
    access_point_1_id: i64,
    access_point_2_id: i64,
}

fn read_supply_lines(file_data: &[u8]) -> Result<Vec<SupplyLineRaw>> {
    Ok(read_table(file_data, "supplyline")?
        .into_iter()
        .map(|fields| SupplyLineRaw {
            id: fields.int(1),
            access_point_1_id: fields.int(3),
            access_point_2_id: fields.int(4),
        })
        .collect())
}

#[derive(Default)]
struct CommandNodeTemplateRaw {
    id: i64,
    name: String,
    faction_template_id: i64,
    speed_factor: f32,
    attack_radius: Option<i64>,
    transport_radius: Option<i64>,
    sort_order: i64,
    command_points: i64,
    level: i64,
    paired_template_id: Option<i64>,
    parent_template_id: Option<i64>,
    victory_warfund_bonus: i64,
    participation_warfund_bonus: i64,
    vision: i64,
    branch_character_template_id: Option<i64>,
    raw_fields: BTreeMap<String, serde_json::Value>,
}

fn read_command_node_templates(file_data: &[u8]) -> Result<Vec<CommandNodeTemplateRaw>> {
    Ok(read_table(file_data, "commandnodetemplate")?
        .into_iter()
        .map(|fields| CommandNodeTemplateRaw {
            id: fields.int(1),
            name: fields.string(2),
            faction_template_id: fields.int(3),
            speed_factor: fields.float(4),
            attack_radius: fields.optional_int(6),
            transport_radius: fields.optional_int(7),
            sort_order: fields.int(8),
            command_points: fields.int(9),
            level: fields.int(10),
            paired_template_id: fields.optional_int(11),
            parent_template_id: fields.optional_int(12),
            victory_warfund_bonus: fields.int(13),
            participation_warfund_bonus: fields.int(14),
            vision: fields.int(15) * 10,
            branch_character_template_id: fields.optional_int(16),
            raw_fields: fields.raw_json(),
        })
        .collect())
}

#[derive(Default)]
struct CommandNodeResourceRaw {
    army_resource_category_id: i64,
    command_node_template_id: i64,
    count: i64,
}

fn read_command_node_resources(file_data: &[u8]) -> Result<Vec<CommandNodeResourceRaw>> {
    Ok(
        read_table(file_data, "commandnodetemplatearmyresourcetemplaterelation")?
            .into_iter()
            .map(|fields| CommandNodeResourceRaw {
                army_resource_category_id: fields.int(2),
                command_node_template_id: fields.int(3),
                count: fields.int(4),
            })
            .collect(),
    )
}

#[derive(Default)]
struct CommandNodeCharacterRaw {
    command_node_template_id: i64,
    character_template_id: i64,
    count: i64,
}

fn read_command_node_characters(file_data: &[u8]) -> Result<Vec<CommandNodeCharacterRaw>> {
    Ok(
        read_table(file_data, "commandnodetemplatecharactertemplaterelation")?
            .into_iter()
            .map(|fields| CommandNodeCharacterRaw {
                command_node_template_id: fields.int(2),
                character_template_id: fields.int(3),
                count: fields.int(4),
            })
            .collect(),
    )
}

#[derive(Default)]
struct CharacterTemplateRaw {
    id: i64,
    name: String,
    raw_fields: BTreeMap<String, serde_json::Value>,
}

fn read_character_templates(file_data: &[u8]) -> Result<Vec<CharacterTemplateRaw>> {
    Ok(read_table(file_data, "charactertemplate")?
        .into_iter()
        .map(|fields| CharacterTemplateRaw {
            id: fields.int(1),
            name: fields.string(2),
            raw_fields: fields.raw_json(),
        })
        .collect())
}

#[derive(Default)]
struct ArmyResourceCategoryRaw {
    id: i64,
    name: String,
    personnel: bool,
    raw_fields: BTreeMap<String, serde_json::Value>,
}

fn read_army_resource_categories(file_data: &[u8]) -> Result<Vec<ArmyResourceCategoryRaw>> {
    Ok(read_table(file_data, "armyresourcecategory")?
        .into_iter()
        .map(|fields| ArmyResourceCategoryRaw {
            id: fields.int(1),
            name: fields.string(2),
            personnel: fields.int(3) == 0,
            raw_fields: fields.raw_json(),
        })
        .collect())
}

#[derive(Default)]
struct AssaultTeamLevelRaw {
    id: i64,
    level: i64,
    xp_required: i64,
    raw_fields: BTreeMap<String, serde_json::Value>,
}

fn read_assault_team_levels(file_data: &[u8]) -> Result<Vec<AssaultTeamLevelRaw>> {
    Ok(read_table(file_data, "AssaultTeamLevel")?
        .into_iter()
        .map(|fields| AssaultTeamLevelRaw {
            id: fields.int(1),
            level: fields.int(2),
            xp_required: fields.int(3),
            raw_fields: fields.raw_json(),
        })
        .collect())
}

pub(crate) struct PricingRaw {
    pub(crate) kind: String,
    pub(crate) object_id: i64,
    pub(crate) gold: f64,
    pub(crate) warfunds: f64,
    pub(crate) credits: f64,
}

pub(crate) fn read_pricing(file_data: &[u8]) -> Result<Vec<PricingRaw>> {
    Ok(read_table(file_data, "Pricing")?
        .into_iter()
        .filter_map(|fields| {
            let kind = fields.string(2);
            if kind.is_empty() {
                return None;
            }
            Some(PricingRaw {
                kind,
                object_id: fields.int(3),
                gold: smooth_price(f64::from(fields.float(4))),
                warfunds: smooth_price(f64::from(fields.float(5))),
                credits: smooth_price(f64::from(fields.float(6))),
            })
        })
        .collect())
}

fn smooth_price(value: f64) -> f64 {
    if !value.is_finite() {
        return 0.0;
    }
    (value * 10_000.0).round() / 10_000.0
}

#[derive(Default)]
pub(crate) struct FactionTemplateRaw {
    pub(crate) id: i64,
    pub(crate) name: String,
    pub(crate) tag: String,
}

pub(crate) fn read_faction_templates(file_data: &[u8]) -> Result<Vec<FactionTemplateRaw>> {
    Ok(read_table(file_data, "factiontemplate")?
        .into_iter()
        .map(|fields| FactionTemplateRaw {
            id: fields.int(1),
            name: fields.string(2),
            tag: fields.string(3),
        })
        .collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WardataPayload {
    war_map: WarMapJson,
    army_composition: ArmyCompositionJson,
    assault_teams: AssaultTeamsJson,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AssaultTeamsJson {
    teams: Vec<AssaultTeamJson>,
    factions: Vec<FactionTemplateJson>,
    character_templates: Vec<CharacterTemplateJson>,
    resource_categories: Vec<ArmyResourceCategoryJson>,
    levels: Vec<AssaultTeamLevelJson>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FactionTemplateJson {
    id: i64,
    name: String,
    tag: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CharacterTemplateJson {
    id: i64,
    name: String,
    display_name: String,
    raw_fields: BTreeMap<String, serde_json::Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ArmyResourceCategoryJson {
    id: i64,
    name: String,
    display_name: String,
    singular_name: String,
    personnel: bool,
    raw_fields: BTreeMap<String, serde_json::Value>,
}

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct CurrencyPriceJson {
    gold: f64,
    warfunds: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AssaultTeamLevelJson {
    id: i64,
    level: i64,
    xp_required: i64,
    buy_price: Option<CurrencyPriceJson>,
    raw_fields: BTreeMap<String, serde_json::Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AssaultTeamJson {
    id: i64,
    name: String,
    display_name: String,
    description: String,
    faction_template_id: i64,
    faction_name: String,
    faction_tag: String,
    speed_factor: f64,
    vision: i64,
    level: i64,
    command_points: i64,
    attack_radius: Option<i64>,
    transport_radius: Option<i64>,
    sort_order: i64,
    branch_character_template_id: Option<i64>,
    branch_name: Option<String>,
    branch_display_name: Option<String>,
    upgrade_from_id: Option<i64>,
    counterpart_id: Option<i64>,
    victory_warfund_bonus: i64,
    participation_warfund_bonus: i64,
    buy_price: Option<CurrencyPriceJson>,
    resupply_price: Option<CurrencyPriceJson>,
    soldier_resupply_rate: Option<CurrencyPriceJson>,
    vehicle_resupply_rate: Option<CurrencyPriceJson>,
    personnel_count: i64,
    vehicle_count: i64,
    deployable: bool,
    resources: Vec<AssaultTeamResourceJson>,
    characters: Vec<AssaultTeamCharacterJson>,
    raw_fields: BTreeMap<String, serde_json::Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AssaultTeamResourceJson {
    category_id: String,
    name: String,
    display_name: String,
    singular_name: String,
    personnel: bool,
    count: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AssaultTeamCharacterJson {
    character_template_id: i64,
    name: String,
    display_name: String,
    count: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WarMapJson {
    map_size: u32,
    battlefields: Vec<BattlefieldJson>,
    capitals: Vec<CapitalJson>,
    access_point_abbr: BTreeMap<String, String>,
    connections: Vec<ConnectionJson>,
}

/// Serializes whole coordinates the same way JSON.stringify does (without a
/// trailing `.0`), so generated payloads match the offline generator exactly.
struct JsNumber(f64);

impl serde::Serialize for JsNumber {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        if self.0.fract() == 0.0 && self.0 >= i64::MIN as f64 && self.0 <= i64::MAX as f64 {
            serializer.serialize_i64(self.0 as i64)
        } else {
            serializer.serialize_f64(self.0)
        }
    }
}

#[derive(Serialize)]
struct BattlefieldJson {
    id: String,
    name: String,
    x: JsNumber,
    y: JsNumber,
    gamemap: String,
    capital: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CapitalJson {
    battlefield_id: String,
    name: String,
    default_faction_template_id: i64,
    victory_points: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ConnectionJson {
    id: String,
    from: String,
    to: String,
    from_access_point_template_id: String,
    to_access_point_template_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ArmyCompositionJson {
    templates: BTreeMap<i64, CompositionTemplateJson>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CompositionTemplateJson {
    name: String,
    faction_template_id: i64,
    victory_warfund_bonus: i64,
    participation_warfund_bonus: i64,
    resources: Vec<CompositionResourceJson>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CompositionResourceJson {
    category_id: String,
    count: i64,
}

fn round_coord(value: f32) -> f64 {
    let clamped = (f64::from(value) / COORD_DIVISOR).clamp(0.0, MAP_SIZE);
    (clamped * 100.0).round() / 100.0
}

fn build_war_map(files: &HashMap<&'static str, Vec<u8>>) -> Result<WarMapJson> {
    let get = |name: &'static str| -> Result<&[u8]> {
        files
            .get(name)
            .map(Vec::as_slice)
            .with_context(|| format!("missing decoded table {name}"))
    };
    let mut battlefields_raw = read_battlefields(get("battlefield")?)?;
    battlefields_raw.reverse();
    let mut capitals_raw = read_capitals(get("capital")?)?;
    capitals_raw.reverse();
    let access_points = read_access_points(get("accesspoint")?)?;
    let access_point_templates = read_access_point_templates(get("accesspointtemplate")?)?;
    let supply_lines = read_supply_lines(get("supplyline")?)?;

    let capital_ids: HashSet<i64> = capitals_raw
        .iter()
        .map(|capital| capital.battlefield_id)
        .collect();
    let battlefield_names: HashMap<i64, String> = battlefields_raw
        .iter()
        .map(|battlefield| (battlefield.id, battlefield.name.clone()))
        .collect();
    let battlefields = battlefields_raw
        .iter()
        .map(|battlefield| BattlefieldJson {
            id: battlefield.id.to_string(),
            name: battlefield.name.clone(),
            x: JsNumber(round_coord(battlefield.x)),
            y: JsNumber(round_coord(battlefield.y)),
            gamemap: battlefield.gamemap.to_string(),
            capital: capital_ids.contains(&battlefield.id),
        })
        .collect();
    let capitals = capitals_raw
        .iter()
        .map(|capital| CapitalJson {
            battlefield_id: capital.battlefield_id.to_string(),
            name: battlefield_names
                .get(&capital.battlefield_id)
                .cloned()
                .unwrap_or_default(),
            default_faction_template_id: capital.default_faction_template_id,
            victory_points: capital.victory_points,
        })
        .collect();

    let access_points_by_id: HashMap<i64, &AccessPointRaw> = access_points
        .iter()
        .map(|access_point| (access_point.id, access_point))
        .collect();
    let mut connections = Vec::new();
    let mut used_templates: HashSet<i64> = HashSet::new();
    for supply_line in &supply_lines {
        let Some(from_access_point) = access_points_by_id.get(&supply_line.access_point_1_id)
        else {
            continue;
        };
        let Some(to_access_point) = access_points_by_id.get(&supply_line.access_point_2_id) else {
            continue;
        };
        if from_access_point.battlefield == to_access_point.battlefield
            || !battlefield_names.contains_key(&from_access_point.battlefield)
            || !battlefield_names.contains_key(&to_access_point.battlefield)
        {
            continue;
        }
        used_templates.insert(from_access_point.template);
        used_templates.insert(to_access_point.template);
        connections.push(ConnectionJson {
            id: supply_line.id.to_string(),
            from: from_access_point.battlefield.to_string(),
            to: to_access_point.battlefield.to_string(),
            from_access_point_template_id: from_access_point.template.to_string(),
            to_access_point_template_id: to_access_point.template.to_string(),
        });
    }
    let mut used_templates: Vec<i64> = used_templates.into_iter().collect();
    used_templates.sort_unstable();
    let access_point_abbr = used_templates
        .into_iter()
        .map(|template_id| {
            (
                template_id.to_string(),
                access_point_templates
                    .get(&template_id)
                    .cloned()
                    .unwrap_or_default(),
            )
        })
        .collect();

    Ok(WarMapJson {
        map_size: MAP_SIZE as u32,
        battlefields,
        capitals,
        access_point_abbr,
        connections,
    })
}

fn build_army_composition(files: &HashMap<&'static str, Vec<u8>>) -> Result<ArmyCompositionJson> {
    let get = |name: &'static str| -> Result<&[u8]> {
        files
            .get(name)
            .map(Vec::as_slice)
            .with_context(|| format!("missing decoded table {name}"))
    };
    let templates_raw = read_command_node_templates(get("commandnodetemplate")?)?;
    let relations =
        read_command_node_resources(get("commandnodetemplatearmyresourcetemplaterelation")?)?;

    let mut by_id: BTreeMap<i64, CompositionTemplateJson> = BTreeMap::new();
    for template in templates_raw {
        by_id.insert(
            template.id,
            CompositionTemplateJson {
                name: template.name,
                faction_template_id: template.faction_template_id,
                victory_warfund_bonus: template.victory_warfund_bonus,
                participation_warfund_bonus: template.participation_warfund_bonus,
                resources: Vec::new(),
            },
        );
    }
    for relation in relations {
        let Some(template) = by_id.get_mut(&relation.command_node_template_id) else {
            continue;
        };
        template.resources.push(CompositionResourceJson {
            category_id: relation.army_resource_category_id.to_string(),
            count: relation.count,
        });
    }
    for template in by_id.values_mut() {
        template
            .resources
            .sort_by_key(|resource| resource.category_id.parse::<i64>().unwrap_or(0));
    }
    Ok(ArmyCompositionJson { templates: by_id })
}

pub(crate) fn format_internal_name(raw: &str) -> String {
    let words: Vec<String> = raw
        .split('_')
        .filter(|part| !part.is_empty())
        .map(|part| {
            if part.eq_ignore_ascii_case("hq") {
                "HQ".to_string()
            } else if part.chars().count() <= 2 {
                part.to_ascii_uppercase()
            } else {
                let mut chars = part.chars();
                let Some(first) = chars.next() else {
                    return String::new();
                };
                let rest: String = chars.as_str().to_ascii_lowercase();
                format!("{}{}", first.to_ascii_uppercase(), rest)
            }
        })
        .collect();
    if words.is_empty() {
        "Unknown".to_string()
    } else {
        words.join(" ")
    }
}

pub(crate) fn localized_text(localization: &Localization, key: &str) -> Option<String> {
    localization
        .get(key)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn build_assault_teams(
    files: &HashMap<&'static str, Vec<u8>>,
    localization: &Localization,
) -> Result<AssaultTeamsJson> {
    let get = |name: &'static str| -> Result<&[u8]> {
        files
            .get(name)
            .map(Vec::as_slice)
            .with_context(|| format!("missing decoded table {name}"))
    };
    let templates_raw = read_command_node_templates(get("commandnodetemplate")?)?;
    let resource_relations =
        read_command_node_resources(get("commandnodetemplatearmyresourcetemplaterelation")?)?;
    let character_relations =
        read_command_node_characters(get("commandnodetemplatecharactertemplaterelation")?)?;
    let character_templates_raw = read_character_templates(get("charactertemplate")?)?;
    let resource_categories_raw = read_army_resource_categories(get("armyresourcecategory")?)?;
    let levels_raw = read_assault_team_levels(get("AssaultTeamLevel")?)?;
    let factions_raw = read_faction_templates(get("factiontemplate")?)?;
    let pricing_raw = read_pricing(get("Pricing")?)?;

    let mut buy_prices: HashMap<i64, CurrencyPriceJson> = HashMap::new();
    let mut soldier_rates: HashMap<i64, CurrencyPriceJson> = HashMap::new();
    let mut vehicle_rates: HashMap<i64, CurrencyPriceJson> = HashMap::new();
    let mut level_prices: HashMap<i64, CurrencyPriceJson> = HashMap::new();
    for pricing in &pricing_raw {
        let price = CurrencyPriceJson {
            gold: pricing.gold,
            warfunds: pricing.warfunds,
        };
        match pricing.kind.as_str() {
            "commandnodetemplate" => {
                buy_prices.insert(pricing.object_id, price);
            }
            "reinforceSoldier" => {
                soldier_rates.insert(pricing.object_id, price);
            }
            "reinforceVehicle" => {
                vehicle_rates.insert(pricing.object_id, price);
            }
            "assaultteamlevel" => {
                level_prices.insert(pricing.object_id, price);
            }
            _ => {}
        }
    }

    let faction_by_id: HashMap<i64, &FactionTemplateRaw> = factions_raw
        .iter()
        .map(|faction| (faction.id, faction))
        .collect();
    let mut factions: Vec<FactionTemplateJson> = factions_raw
        .iter()
        .map(|faction| FactionTemplateJson {
            id: faction.id,
            name: faction.name.clone(),
            tag: faction.tag.clone(),
        })
        .collect();
    factions.sort_by_key(|faction| faction.id);

    let mut character_templates: Vec<CharacterTemplateJson> = character_templates_raw
        .iter()
        .map(|template| {
            let display_name =
                localized_text(localization, &format!("CharacterTemplate/{}", template.id))
                    .or_else(|| {
                        localized_text(localization, &format!("TemplateNames/{}", template.name))
                    })
                    .unwrap_or_else(|| format_internal_name(&template.name));
            CharacterTemplateJson {
                id: template.id,
                name: template.name.clone(),
                display_name,
                raw_fields: template.raw_fields.clone(),
            }
        })
        .collect();
    character_templates.sort_by_key(|template| template.id);
    let character_by_id: HashMap<i64, &CharacterTemplateJson> = character_templates
        .iter()
        .map(|template| (template.id, template))
        .collect();

    let mut resource_categories: Vec<ArmyResourceCategoryJson> = resource_categories_raw
        .iter()
        .map(|category| {
            let display_name = localized_text(
                localization,
                &format!("TemplateNames/ArmyResourceCategory/{}", category.id),
            )
            .unwrap_or_else(|| format_internal_name(&category.name));
            let singular_name = localized_text(
                localization,
                &format!(
                    "TemplateNames/ArmyResourceCategory/{}_singular",
                    category.id
                ),
            )
            .unwrap_or_else(|| display_name.clone());
            ArmyResourceCategoryJson {
                id: category.id,
                name: category.name.clone(),
                display_name,
                singular_name,
                personnel: category.personnel,
                raw_fields: category.raw_fields.clone(),
            }
        })
        .collect();
    resource_categories.sort_by_key(|category| category.id);
    let category_by_id: HashMap<i64, &ArmyResourceCategoryJson> = resource_categories
        .iter()
        .map(|category| (category.id, category))
        .collect();

    let mut levels: Vec<AssaultTeamLevelJson> = levels_raw
        .iter()
        .map(|level| AssaultTeamLevelJson {
            id: level.id,
            level: level.level,
            xp_required: level.xp_required,
            buy_price: level_prices.get(&level.level).copied(),
            raw_fields: level.raw_fields.clone(),
        })
        .collect();
    levels.sort_by_key(|level| (level.level, level.id));

    let mut resources_by_command: HashMap<i64, Vec<AssaultTeamResourceJson>> = HashMap::new();
    let mut personnel_by_command: HashMap<i64, i64> = HashMap::new();
    let mut vehicles_by_command: HashMap<i64, i64> = HashMap::new();
    for relation in resource_relations {
        let Some(category) = category_by_id.get(&relation.army_resource_category_id) else {
            continue;
        };
        if category.personnel {
            *personnel_by_command
                .entry(relation.command_node_template_id)
                .or_default() += relation.count;
        } else {
            *vehicles_by_command
                .entry(relation.command_node_template_id)
                .or_default() += relation.count;
        }
        resources_by_command
            .entry(relation.command_node_template_id)
            .or_default()
            .push(AssaultTeamResourceJson {
                category_id: category.id.to_string(),
                name: category.name.clone(),
                display_name: category.display_name.clone(),
                singular_name: category.singular_name.clone(),
                personnel: category.personnel,
                count: relation.count,
            });
    }
    for resources in resources_by_command.values_mut() {
        resources.sort_by(|left, right| {
            left.category_id
                .parse::<i64>()
                .unwrap_or(0)
                .cmp(&right.category_id.parse::<i64>().unwrap_or(0))
                .then_with(|| left.name.cmp(&right.name))
        });
    }

    let mut characters_by_command: HashMap<i64, Vec<AssaultTeamCharacterJson>> = HashMap::new();
    for relation in character_relations {
        let Some(character) = character_by_id.get(&relation.character_template_id) else {
            continue;
        };
        characters_by_command
            .entry(relation.command_node_template_id)
            .or_default()
            .push(AssaultTeamCharacterJson {
                character_template_id: character.id,
                name: character.name.clone(),
                display_name: character.display_name.clone(),
                count: relation.count,
            });
    }
    for characters in characters_by_command.values_mut() {
        characters.sort_by_key(|character| character.character_template_id);
    }

    let mut teams = Vec::with_capacity(templates_raw.len());
    for template in &templates_raw {
        let faction = faction_by_id.get(&template.faction_template_id);
        let display_name = localized_text(
            localization,
            &format!(
                "TemplateNames/CommandNodeTemplate/{}",
                template.id.rem_euclid(100)
            ),
        )
        .unwrap_or_else(|| format_internal_name(&template.name));
        let description = localized_text(
            localization,
            &format!(
                "AssaultTeamScreen/PurchaseScreen/description_{}",
                template.name
            ),
        )
        .unwrap_or_default();
        let branch = template
            .branch_character_template_id
            .and_then(|id| character_by_id.get(&id).copied());
        let resources = resources_by_command
            .remove(&template.id)
            .unwrap_or_default();
        let characters = characters_by_command
            .remove(&template.id)
            .unwrap_or_default();
        let deployable = !resources.is_empty();
        let personnel_count = personnel_by_command.remove(&template.id).unwrap_or(0);
        let vehicle_count = vehicles_by_command.remove(&template.id).unwrap_or(0);
        let soldier_rate = soldier_rates.get(&template.id).copied();
        let vehicle_rate = vehicle_rates.get(&template.id).copied();
        let resupply_price = if deployable && (soldier_rate.is_some() || vehicle_rate.is_some()) {
            let soldier = soldier_rate.unwrap_or(CurrencyPriceJson {
                gold: 0.0,
                warfunds: 0.0,
            });
            let vehicle = vehicle_rate.unwrap_or(CurrencyPriceJson {
                gold: 0.0,
                warfunds: 0.0,
            });
            let personnel = personnel_count as f64;
            let vehicles = vehicle_count as f64;
            Some(CurrencyPriceJson {
                gold: (personnel * soldier.gold + vehicles * vehicle.gold).floor(),
                warfunds: (personnel * soldier.warfunds + vehicles * vehicle.warfunds).floor(),
            })
        } else {
            None
        };
        let buy_price = buy_prices.get(&template.id).copied();
        let speed_factor = (f64::from(template.speed_factor) * 100.0).round() / 100.0;
        teams.push(AssaultTeamJson {
            id: template.id,
            name: template.name.clone(),
            display_name,
            description,
            faction_template_id: template.faction_template_id,
            faction_name: faction.map(|value| value.name.clone()).unwrap_or_default(),
            faction_tag: faction.map(|value| value.tag.clone()).unwrap_or_default(),
            speed_factor,
            vision: template.vision,
            level: template.level,
            command_points: template.command_points,
            attack_radius: template.attack_radius,
            transport_radius: template.transport_radius,
            sort_order: template.sort_order,
            branch_character_template_id: template.branch_character_template_id,
            branch_name: branch.map(|value| value.name.clone()),
            branch_display_name: branch.map(|value| value.display_name.clone()),
            upgrade_from_id: template.parent_template_id,
            counterpart_id: template.paired_template_id,
            victory_warfund_bonus: template.victory_warfund_bonus,
            participation_warfund_bonus: template.participation_warfund_bonus,
            buy_price,
            resupply_price,
            soldier_resupply_rate: soldier_rate,
            vehicle_resupply_rate: vehicle_rate,
            personnel_count,
            vehicle_count,
            deployable,
            resources,
            characters,
            raw_fields: template.raw_fields.clone(),
        });
    }
    teams.sort_by(|left, right| {
        left.faction_template_id
            .cmp(&right.faction_template_id)
            .then_with(|| left.sort_order.cmp(&right.sort_order))
            .then_with(|| left.id.cmp(&right.id))
    });

    Ok(AssaultTeamsJson {
        teams,
        factions,
        character_templates,
        resource_categories,
        levels,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hng::chunk::make_chunk;
    use serde_json::Value;

    fn push_varint(out: &mut Vec<u8>, mut value: u64) {
        while value >= 0x80 {
            out.push((value as u8 & 0x7f) | 0x80);
            value >>= 7;
        }
        out.push(value as u8);
    }

    fn pb_varint(field: u32, value: u64) -> Vec<u8> {
        let mut out = Vec::new();
        push_varint(&mut out, u64::from(field << 3));
        push_varint(&mut out, value);
        out
    }

    fn pb_string(field: u32, value: &str) -> Vec<u8> {
        let mut out = Vec::new();
        push_varint(&mut out, u64::from((field << 3) | 2));
        push_varint(&mut out, value.len() as u64);
        out.extend_from_slice(value.as_bytes());
        out
    }

    fn pb_float(field: u32, value: f32) -> Vec<u8> {
        let mut out = Vec::new();
        push_varint(&mut out, u64::from((field << 3) | 5));
        out.extend_from_slice(&value.to_le_bytes());
        out
    }

    #[test]
    fn decodes_war_database_chunk_tables() {
        let battlefield_row = [
            pb_varint(1, 5),
            pb_string(3, "Example"),
            pb_float(5, 80.0),
            pb_float(6, 40.0),
            pb_varint(7, 201),
        ]
        .concat();
        let battlefield_table = make_chunk(
            b"battlefield",
            &[
                make_chunk(&battlefield_row, &[]),
                make_chunk(&battlefield_row, &[]),
            ],
        );
        let capital_row = [pb_varint(2, 5), pb_varint(3, 2), pb_varint(4, 9)].concat();
        let capital_table = make_chunk(b"capital", &[make_chunk(&capital_row, &[])]);
        let file = make_chunk(b"root", &[battlefield_table, capital_table]);

        let battlefields = read_battlefields(&file).expect("battlefield table");
        assert_eq!(battlefields.len(), 2);
        assert_eq!(battlefields[0].id, 5);
        assert_eq!(battlefields[0].name, "Example");
        assert_eq!(battlefields[0].gamemap, 201);
        assert_eq!(round_coord(80.0), 10.0);
        assert_eq!(round_coord(40.0), 5.0);

        let capitals = read_capitals(&file).expect("capital table");
        assert_eq!(capitals.len(), 1);
        assert_eq!(capitals[0].battlefield_id, 5);
        assert_eq!(capitals[0].default_faction_template_id, 2);
        assert_eq!(capitals[0].victory_points, 9);
    }

    #[tokio::test]
    #[ignore = "requires network access to HNG settings/file servers"]
    async fn remote_wardata_refresh_smoke() {
        let client = reqwest::Client::new();
        let settings = client
            .get("https://game.hng-group.com/settings.js")
            .send()
            .await
            .expect("settings")
            .text()
            .await
            .expect("settings text");
        let unique = settings
            .split("uniqueversionfilename=\"")
            .nth(1)
            .and_then(|rest| rest.split('"').next())
            .expect("uniqueversionfilename");
        let servers = ["http://fs1.hng-group.com", "http://fs2.hng-group.com"];
        let (manifest_base, version_manifest) =
            fetch_from_servers(&client, &servers, unique, MAX_MANIFEST_BYTES)
                .await
                .expect("version manifest");
        let xml = std::str::from_utf8(&version_manifest).expect("utf8");
        let list_file = parse_war_database_list_file(xml).expect("WarDatabase list");
        let (_, list_bytes) = fetch_from_servers(
            &client,
            &[manifest_base.as_str()],
            &list_file,
            MAX_MANIFEST_BYTES,
        )
        .await
        .expect("WarDatabase list");
        let entries = parse_file_manifest(std::str::from_utf8(&list_bytes).expect("utf8"));
        let mut tables: HashMap<&'static str, Vec<u8>> = HashMap::new();
        for table in REQUIRED_TABLES {
            let (hash, _) = entries.get(table).expect("table entry");
            let (sha, _) = parse_hash_token(hash).expect("hash token");
            let (_, bytes) = fetch_from_servers(
                &client,
                &[manifest_base.as_str()],
                hash,
                MAX_WARDATA_FILE_BYTES,
            )
            .await
            .expect("download table");
            assert_eq!(sha256_hex(&bytes), sha, "hash for {table}");
            tables.insert(table, bytes);
        }
        let flash_list = parse_flash_resources_list_file(xml).expect("Flash_Resources list");
        let localization = fetch_localization(
            &client,
            std::slice::from_ref(&manifest_base),
            Some(flash_list.as_str()),
        )
        .await
        .expect("localization");
        let war_map = build_war_map(&tables).expect("war map");
        let army_composition = build_army_composition(&tables).expect("army composition");
        let assault_teams = build_assault_teams(&tables, &localization).expect("assault teams");
        let body = serde_json::to_string(&WardataPayload {
            war_map,
            army_composition,
            assault_teams,
        })
        .expect("serialize");
        let parsed: Value = serde_json::from_str(&body).expect("remote wardata JSON");
        let battlefields = parsed["warMap"]["battlefields"]
            .as_array()
            .expect("battlefields")
            .len();
        let connections = parsed["warMap"]["connections"]
            .as_array()
            .expect("connections")
            .len();
        let templates = parsed["armyComposition"]["templates"]
            .as_object()
            .expect("templates")
            .len();
        let assault_team_count = parsed["assaultTeams"]["teams"]
            .as_array()
            .expect("assault teams")
            .len();
        assert!(battlefields > 1000);
        assert!(connections > 1000);
        assert!(templates > 10);
        assert!(assault_team_count >= 60);
        let infantry = parsed["assaultTeams"]["teams"]
            .as_array()
            .expect("assault teams")
            .iter()
            .find(|team| team["id"].as_i64() == Some(103))
            .expect("infantry template");
        assert_eq!(infantry["displayName"].as_str(), Some("Infantry"));
        assert!(
            infantry["description"]
                .as_str()
                .is_some_and(|text| !text.is_empty())
        );
        assert!(
            infantry["resources"]
                .as_array()
                .is_some_and(|resources| !resources.is_empty())
        );
        assert_eq!(infantry["vision"].as_i64(), Some(0));
        assert_eq!(infantry["level"].as_i64(), Some(1));
        assert_eq!(infantry["commandPoints"].as_i64(), Some(2));
        assert_eq!(infantry["personnelCount"].as_i64(), Some(90));
        assert_eq!(infantry["vehicleCount"].as_i64(), Some(0));
        assert_eq!(infantry["buyPrice"]["gold"].as_f64(), Some(51.0));
        assert_eq!(infantry["buyPrice"]["warfunds"].as_f64(), Some(14000.0));
        assert_eq!(infantry["resupplyPrice"]["gold"].as_f64(), Some(16.0));
        assert_eq!(infantry["resupplyPrice"]["warfunds"].as_f64(), Some(3600.0));
        println!(
            "remote wardata parsed: {battlefields} battlefields, {connections} connections, {templates} templates, {assault_team_count} assault teams"
        );
    }

    #[test]
    fn parses_war_database_manifest_entries() {
        let xml = r#"<uniquelists>
            <list id="Flash_Resources" uniquefile="abc-123_0"/>
            <list id="WarDatabase" uniquefile="d3fac620-7860_0"/>
        </uniquelists>"#;
        assert_eq!(
            parse_war_database_list_file(xml).expect("list filename"),
            "d3fac620-7860_0"
        );
        let manifest =
            "\"WarDatabase/battlefield\",284912aa-96864_0,96864\n\"capital\",cecccbaa-505_0,505\n";
        let entries = parse_file_manifest(manifest);
        assert_eq!(
            entries.get("battlefield"),
            Some(&("284912aa-96864_0".to_string(), 96864))
        );
        assert_eq!(
            entries.get("capital"),
            Some(&("cecccbaa-505_0".to_string(), 505))
        );
        assert!(parse_hash_token("284912aa-96864_0").is_err());
        let valid = "284912aee1f74db350af5d72ecbf0a2c58c46c16a2d74ab469e5da0d10cf3311-96864_0";
        assert_eq!(
            parse_hash_token(valid).expect("valid token"),
            (
                "284912aee1f74db350af5d72ecbf0a2c58c46c16a2d74ab469e5da0d10cf3311".to_string(),
                96864
            )
        );
        assert_eq!(
            parse_flash_resources_list_file(xml).expect("Flash_Resources list"),
            "abc-123_0"
        );
    }

    #[test]
    fn parses_localization_xml_and_decodes_entities() {
        let xml = r#"
            <resources>
              <data name="TemplateNames/CommandNodeTemplate/3">
                <value>Infantry</value>
              </data>
              <data name="AssaultTeamScreen/PurchaseScreen/description_infantry">
                <value>Infantry &amp; rifles &lt;3</value>
              </data>
              <data name="Empty"><value/></data>
            </resources>
        "#;
        let localization = parse_localization_xml(xml);
        assert_eq!(
            localization.get("TemplateNames/CommandNodeTemplate/3"),
            Some("Infantry")
        );
        assert_eq!(
            localization.get("AssaultTeamScreen/PurchaseScreen/description_infantry"),
            Some("Infantry & rifles <3")
        );
        assert_eq!(localization.get("Empty"), None);
    }

    #[test]
    fn format_internal_name_matches_game_readable_names() {
        assert_eq!(format_internal_name("hq"), "HQ");
        assert_eq!(
            format_internal_name("heavy_fighter_squadron"),
            "Heavy Fighter Squadron"
        );
        assert_eq!(
            format_internal_name("medium_tank_destroyer"),
            "Medium Tank Destroyer"
        );
        assert_eq!(format_internal_name("aa"), "AA");
        assert_eq!(format_internal_name(""), "Unknown");
    }

    #[test]
    fn builds_assault_team_catalogue_from_tables_and_localization() {
        let command_rows = [
            [
                pb_varint(1, 103),
                pb_string(2, "infantry"),
                pb_varint(3, 1),
                pb_float(4, 0.6),
                pb_varint(8, 2),
                pb_varint(9, 2),
                pb_varint(10, 1),
                pb_varint(13, 150),
                pb_varint(14, 800),
                pb_varint(16, 1),
            ]
            .concat(),
            [
                pb_varint(1, 101),
                pb_string(2, "hq"),
                pb_varint(3, 1),
                pb_varint(8, 0),
            ]
            .concat(),
        ];
        let command_table = make_chunk(
            b"commandnodetemplate",
            &[
                make_chunk(&command_rows[0], &[]),
                make_chunk(&command_rows[1], &[]),
            ],
        );
        let resource_relation_table = make_chunk(
            b"commandnodetemplatearmyresourcetemplaterelation",
            &[make_chunk(
                &[
                    pb_varint(1, 1031),
                    pb_varint(2, 1),
                    pb_varint(3, 103),
                    pb_varint(4, 90),
                ]
                .concat(),
                &[],
            )],
        );
        let character_relation_table = make_chunk(
            b"commandnodetemplatecharactertemplaterelation",
            &[make_chunk(
                &[
                    pb_varint(1, 1031),
                    pb_varint(2, 103),
                    pb_varint(3, 1),
                    pb_varint(4, 6),
                ]
                .concat(),
                &[],
            )],
        );
        let character_table = make_chunk(
            b"charactertemplate",
            &[make_chunk(
                &[pb_varint(1, 1), pb_string(2, "rifleman")].concat(),
                &[],
            )],
        );
        let resource_category_table = make_chunk(
            b"armyresourcecategory",
            &[make_chunk(
                &[pb_varint(1, 1), pb_string(2, "infantryman")].concat(),
                &[],
            )],
        );
        let level_table = make_chunk(
            b"AssaultTeamLevel",
            &[make_chunk(
                &[pb_varint(1, 1), pb_varint(2, 1), pb_varint(3, 350)].concat(),
                &[],
            )],
        );
        let faction_table = make_chunk(
            b"factiontemplate",
            &[make_chunk(
                &[
                    pb_varint(1, 1),
                    pb_string(2, "United States"),
                    pb_string(3, "US"),
                ]
                .concat(),
                &[],
            )],
        );
        let pricing_table = make_chunk(
            b"Pricing",
            &[
                make_chunk(
                    &[
                        pb_varint(1, 4172),
                        pb_string(2, "commandnodetemplate"),
                        pb_varint(3, 103),
                        pb_float(4, 51.0),
                        pb_float(5, 14000.0),
                    ]
                    .concat(),
                    &[],
                ),
                make_chunk(
                    &[
                        pb_varint(1, 4174),
                        pb_string(2, "reinforceSoldier"),
                        pb_varint(3, 103),
                        pb_float(4, 0.1778),
                        pb_float(5, 40.0),
                    ]
                    .concat(),
                    &[],
                ),
                make_chunk(
                    &[
                        pb_varint(1, 12100),
                        pb_string(2, "assaultteamlevel"),
                        pb_varint(3, 1),
                        pb_float(4, 240.0),
                        pb_float(5, 16500.0),
                    ]
                    .concat(),
                    &[],
                ),
            ],
        );
        let file = make_chunk(
            b"root",
            &[
                command_table,
                resource_relation_table,
                character_relation_table,
                character_table,
                resource_category_table,
                level_table,
                faction_table,
                pricing_table,
            ],
        );
        let mut tables: HashMap<&'static str, Vec<u8>> = HashMap::new();
        for name in [
            "commandnodetemplate",
            "commandnodetemplatearmyresourcetemplaterelation",
            "commandnodetemplatecharactertemplaterelation",
            "charactertemplate",
            "armyresourcecategory",
            "AssaultTeamLevel",
            "factiontemplate",
            "Pricing",
        ] {
            tables.insert(name, file.clone());
        }
        let localization = parse_localization_xml(
            r#"
            <resources>
              <data name="TemplateNames/CommandNodeTemplate/3"><value>Infantry</value></data>
              <data name="AssaultTeamScreen/PurchaseScreen/description_infantry"><value>Rifle infantry</value></data>
              <data name="TemplateNames/ArmyResourceCategory/1"><value>Infantry</value></data>
              <data name="TemplateNames/ArmyResourceCategory/1_singular"><value>Infantryman</value></data>
              <data name="CharacterTemplate/1"><value>Infantryman</value></data>
            </resources>
            "#,
        );
        let catalogue = build_assault_teams(&tables, &localization).expect("assault teams");
        let infantry = catalogue
            .teams
            .iter()
            .find(|team| team.id == 103)
            .expect("infantry");
        assert_eq!(infantry.display_name, "Infantry");
        assert_eq!(infantry.description, "Rifle infantry");
        assert_eq!(infantry.faction_tag, "US");
        assert_eq!(infantry.speed_factor, 0.6);
        assert_eq!(infantry.vision, 0);
        assert_eq!(infantry.level, 1);
        assert_eq!(infantry.command_points, 2);
        assert_eq!(infantry.victory_warfund_bonus, 150);
        assert_eq!(infantry.participation_warfund_bonus, 800);
        assert_euro_price(
            infantry.buy_price.as_ref().expect("buy price"),
            51.0,
            14000.0,
        );
        assert_euro_price(
            infantry.resupply_price.as_ref().expect("resupply price"),
            16.0,
            3600.0,
        );
        assert!(infantry.deployable);
        assert_eq!(infantry.personnel_count, 90);
        assert_eq!(infantry.vehicle_count, 0);
        assert_eq!(infantry.resources.len(), 1);
        assert_eq!(infantry.resources[0].display_name, "Infantry");
        assert_eq!(infantry.resources[0].count, 90);
        assert!(infantry.resources[0].personnel);
        assert_eq!(infantry.characters.len(), 1);
        assert_eq!(infantry.characters[0].display_name, "Infantryman");
        assert_eq!(infantry.characters[0].count, 6);
        assert_eq!(infantry.branch_name.as_deref(), Some("rifleman"));
        assert_eq!(catalogue.levels.len(), 1);
        assert_eq!(catalogue.levels[0].xp_required, 350);
        assert_euro_price(
            catalogue.levels[0].buy_price.as_ref().expect("level price"),
            240.0,
            16500.0,
        );
        assert_eq!(catalogue.resource_categories.len(), 1);
    }

    fn assert_euro_price(price: &CurrencyPriceJson, gold: f64, warfunds: f64) {
        assert!((price.gold - gold).abs() < 0.001, "gold {}", price.gold);
        assert!(
            (price.warfunds - warfunds).abs() < 0.001,
            "warfunds {}",
            price.warfunds
        );
    }
}
