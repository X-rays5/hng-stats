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
const WARDATA_CACHE_KEY: &str = "hng-stats:wardata:v1";
const WARDATA_CACHE_TTL_SECONDS: u64 = 7 * 24 * 3600;
const MAX_MANIFEST_BYTES: usize = 256 * 1024;
const MAX_WARDATA_FILE_BYTES: usize = 4 * 1024 * 1024;
const FETCH_TIMEOUT: Duration = Duration::from_secs(15);

const REQUIRED_TABLES: [&str; 7] = [
    "battlefield",
    "capital",
    "accesspoint",
    "accesspointtemplate",
    "supplyline",
    "commandnodetemplate",
    "commandnodetemplatearmyresourcetemplaterelation",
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
        Ok(value) if value.get("warMap").is_some() && value.get("armyComposition").is_some() => {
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
    let signature = format!("{unique_version}:{war_database_list_file}");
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
        let (expected_sha, token_size) = parse_hash_token(hash)?;
        let expected_len = if *expected_size > 0 {
            *expected_size
        } else {
            token_size
        };
        let bytes = fetch_from_servers(
            &state.http_client,
            &ordered_servers,
            hash,
            MAX_WARDATA_FILE_BYTES,
        )
        .await?
        .1;
        if bytes.len() as u64 != expected_len {
            bail!(
                "downloaded {table} has size {} but manifest expects {expected_len}",
                bytes.len()
            );
        }
        let actual_sha = sha256_hex(&bytes);
        if actual_sha != expected_sha {
            bail!("downloaded {table} hash mismatch: expected {expected_sha}, got {actual_sha}");
        }
        table_data.insert(table, bytes);
    }

    let war_map = build_war_map(&table_data)?;
    let army_composition = build_army_composition(&table_data)?;
    let payload = WardataPayload {
        war_map,
        army_composition,
    };
    let body = serde_json::to_string(&payload).context("serialize wardata payload")?;
    let new_asset = Arc::new(build_asset(&body));
    let changed = current().is_none_or(|current_asset| current_asset.etag != new_asset.etag);
    let battlefields = payload.war_map.battlefields.len();
    let connections = payload.war_map.connections.len();
    let templates = payload.army_composition.templates.len();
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
            "Updated war data from game file servers"
        );
    } else {
        info!(
            version = ?discovery.version,
            battlefields,
            connections,
            templates,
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
    let response = tokio::time::timeout(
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
    let bytes = tokio::time::timeout(FETCH_TIMEOUT, response.bytes())
        .await
        .with_context(|| format!("timed out reading {url}"))?
        .with_context(|| format!("failed reading response from {url}"))?;
    if bytes.len() > max_bytes {
        bail!("response from {url} exceeds {max_bytes} bytes");
    }
    Ok(bytes.to_vec())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn parse_war_database_list_file(xml: &str) -> Result<String> {
    static TAG_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"<list\b[^>]*>"#).expect("valid regex"));
    for tag in TAG_RE.find_iter(xml).map(|m| m.as_str()) {
        if xml_attribute(tag, "id").as_deref() == Some("WarDatabase") {
            let filename = xml_attribute(tag, "uniquefile")
                .ok_or_else(|| anyhow!("WarDatabase list is missing uniquefile"))?;
            if !is_safe_remote_filename(&filename) {
                bail!("unsafe WarDatabase list filename");
            }
            return Ok(filename);
        }
    }
    bail!("settings version manifest does not contain a WarDatabase list")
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
struct Fields {
    varints: HashMap<u32, u64>,
    strings: HashMap<u32, String>,
    floats: HashMap<u32, f32>,
}

impl Fields {
    fn int(&self, number: u32) -> i64 {
        self.varints.get(&number).copied().unwrap_or(0) as i64
    }

    fn int32(&self, number: u32) -> i32 {
        self.varints.get(&number).copied().unwrap_or(0) as u32 as i32
    }

    fn string(&self, number: u32) -> String {
        self.strings.get(&number).cloned().unwrap_or_default()
    }

    fn float(&self, number: u32) -> f32 {
        self.floats.get(&number).copied().unwrap_or(0.0)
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

fn read_table(file_data: &[u8], table: &str) -> Result<Vec<Fields>> {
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
    victory_warfund_bonus: i64,
    participation_warfund_bonus: i64,
}

fn read_command_node_templates(file_data: &[u8]) -> Result<Vec<CommandNodeTemplateRaw>> {
    Ok(read_table(file_data, "commandnodetemplate")?
        .into_iter()
        .map(|fields| CommandNodeTemplateRaw {
            id: fields.int(1),
            name: fields.string(2),
            faction_template_id: fields.int(3),
            victory_warfund_bonus: fields.int(13),
            participation_warfund_bonus: fields.int(14),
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WardataPayload {
    war_map: WarMapJson,
    army_composition: ArmyCompositionJson,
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
        let war_map = build_war_map(&tables).expect("war map");
        let army_composition = build_army_composition(&tables).expect("army composition");
        let body = serde_json::to_string(&WardataPayload {
            war_map,
            army_composition,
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
        assert!(battlefields > 1000);
        assert!(connections > 1000);
        assert!(templates > 10);
        println!(
            "remote wardata parsed: {battlefields} battlefields, {connections} connections, {templates} templates"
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
    }
}
