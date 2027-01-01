use axum::extract::{ConnectInfo, DefaultBodyLimit, FromRequestParts, Query, Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri, header};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use diesel_async::RunQueryDsl;
use futures::stream;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::convert::Infallible;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use subtle::ConstantTimeEq;
use tower_http::compression::CompressionLayer;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::trace::TraceLayer;
use tracing::warn;

use crate::armory;
use crate::cache::{CACHE_TTL_SECONDS, GENERATION_KEY, LATEST_CACHE_KEY, STATUS_CACHE_KEY};
use crate::config::Readiness;
use crate::db::{
    get_history_bounds, get_history_response, get_latest_snapshot, get_status_history,
    get_status_latest, get_status_trends, get_war_history_response, get_war_map_history, get_wars,
};
use crate::events::StatsEvent;
use crate::metrics::{Metrics, SseClientGuard};
use crate::models::{
    HistoryResponse, Snapshot, StatusLatest, StatusTrends, WarHistoryListResponse,
    WarHistoryResponse, WarMapHistoryResponse,
};
use crate::poll::{PollError, run_poll};
use crate::push::{
    PushSubscribeRequest, PushUnsubscribeRequest, delete_subscription, latest_snapshot_for_push,
    resolve_battle_state, upsert_subscription, validate_subscribe_request,
    validate_unsubscribe_request,
};
use crate::state::AppState;
use crate::wardata;

const MAX_RANGE_DAYS: i64 = 365;
const MAX_RANGE_HOURS: f64 = (MAX_RANGE_DAYS * 24) as f64;
const MAX_RANGE_MS: i64 = MAX_RANGE_DAYS * 24 * 3600 * 1000;
const MAX_FUTURE_MS: i64 = 24 * 3600 * 1000;
const HISTORY_CACHE_TTL: u64 = 90;
const HISTORY_LIMIT_PER_MINUTE: u64 = 60;
const HISTORY_CACHEABLE_HOURS: &[i64] = &[1, 6, 12, 24, 48, 72, 168, 720, 2160, 4320, 8760];
const PUSH_SUBSCRIBE_LIMIT_PER_MINUTE: u64 = 60;
const PUSH_SUBSCRIBE_CLIENT_LIMIT_PER_MINUTE: u64 = 30;
const PUSH_SUBSCRIBE_GLOBAL_LIMIT_PER_MINUTE: u64 = 120;
const SSE_MAX_CLIENTS_PER_CLIENT: usize = 4;
const SSE_MAX_CONNECTION_LIFETIME: Duration = Duration::from_secs(30 * 60);

struct ClientAddress(String);

impl<S> FromRequestParts<S> for ClientAddress
where
    S: Send + Sync,
{
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        Ok(Self(client_address_from_parts(parts)))
    }
}

fn parse_ip_header(raw: &str) -> Option<String> {
    raw.trim().parse::<IpAddr>().ok().map(|ip| ip.to_string())
}

fn is_trusted_proxy_ip(ip: IpAddr) -> bool {
    !crate::net::is_public_ip(ip)
}

fn client_address_from_parts(parts: &Parts) -> String {
    let peer_ip = parts
        .extensions
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ConnectInfo(addr)| addr.ip());
    let trust_proxy_headers = peer_ip.is_some_and(is_trusted_proxy_ip);
    if trust_proxy_headers {
        // Use the rightmost valid entry in X-Forwarded-For because the reverse
        // proxy appends the real client IP on the right; leftmost entries are
        // attacker-controlled.
        if let Some(value) = parts
            .headers
            .get("x-forwarded-for")
            .and_then(|value| value.to_str().ok())
        {
            if let Some(ip) = value.rsplit(',').find_map(parse_ip_header) {
                return ip;
            }
        }
        if let Some(ip) = parts
            .headers
            .get("x-real-ip")
            .and_then(|value| value.to_str().ok())
            .and_then(parse_ip_header)
        {
            return ip;
        }
    }
    if let Some(ip) = peer_ip {
        return ip.to_string();
    }
    "unknown".to_string()
}

struct SsePerClientGuard {
    counts: Arc<Mutex<HashMap<String, usize>>>,
    key: String,
}

impl SsePerClientGuard {
    fn try_acquire(
        counts: Arc<Mutex<HashMap<String, usize>>>,
        key: String,
        max: usize,
    ) -> Option<Self> {
        let mut guard = counts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let count = guard.entry(key.clone()).or_insert(0);
        if *count >= max {
            return None;
        }
        *count += 1;
        drop(guard);
        Some(Self { counts, key })
    }
}

impl Drop for SsePerClientGuard {
    fn drop(&mut self) {
        let mut guard = self
            .counts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(count) = guard.get_mut(&self.key) {
            if *count <= 1 {
                guard.remove(&self.key);
            } else {
                *count -= 1;
            }
        }
    }
}

fn json_error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

fn json_response<T: serde::Serialize>(
    value: T,
    status: StatusCode,
    cache_header: Option<&str>,
) -> Response {
    let mut response = (status, Json(value)).into_response();
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    if let Some(cache) = cache_header {
        if let Ok(value) = HeaderValue::from_str(cache) {
            headers.insert("x-cache", value);
        }
    }
    response
}

fn invalid_range() -> Response {
    json_error(StatusCode::BAD_REQUEST, "Invalid time range")
}

fn parse_time_range(
    params: &HashMap<String, String>,
) -> Result<(i64, i64, Option<String>), Response> {
    let now = chrono::Utc::now().timestamp_millis();
    let from_raw = params.get("from");
    let to_raw = params.get("to");
    if from_raw.is_some() || to_raw.is_some() {
        let from = from_raw
            .and_then(|v| v.parse::<i64>().ok())
            .ok_or_else(invalid_range)?;
        let to = match to_raw {
            Some(raw) => raw.parse::<i64>().map_err(|_| invalid_range())?,
            None => now,
        };
        if from < 0 || to < 0 || from >= to || to > now.saturating_add(MAX_FUTURE_MS) {
            return Err(invalid_range());
        }
        let clamped_from = from.max(to.saturating_sub(MAX_RANGE_MS));
        return Ok((clamped_from, to, None));
    }
    let hours = match params.get("hours") {
        Some(raw) => raw.parse::<f64>().map_err(|_| invalid_range())?,
        None => 24.0,
    };
    if !hours.is_finite() || hours <= 0.0 || hours > MAX_RANGE_HOURS {
        return Err(invalid_range());
    }
    let range_ms = (hours * 3_600_000.0).round() as i64;
    if range_ms <= 0 || range_ms > MAX_RANGE_MS {
        return Err(invalid_range());
    }
    // Only cache canonical preset hour ranges. Arbitrary fractional or custom
    // hour values would otherwise create unbounded Valkey cache keys.
    let rounded = hours.round();
    let cache_key =
        if (hours - rounded).abs() < 1e-9 && HISTORY_CACHEABLE_HOURS.contains(&(rounded as i64)) {
            Some(range_ms.to_string())
        } else {
            None
        };
    Ok((now.saturating_sub(range_ms), now, cache_key))
}

fn valid_war_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

async fn query_slot(state: &AppState) -> Result<tokio::sync::OwnedSemaphorePermit, Response> {
    state
        .query_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| json_error(StatusCode::TOO_MANY_REQUESTS, "Too many requests"))
}

fn request_origin(headers: &HeaderMap, uri: &Uri) -> String {
    let host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| {
            !value.is_empty()
                && value.len() <= 255
                && value.chars().all(|c| {
                    c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']' | '_')
                })
        })
        .map(str::to_string)
        .or_else(|| uri.authority().map(|authority| authority.to_string()))
        .unwrap_or_else(|| "localhost".to_string());
    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .map(str::trim)
        .filter(|value| matches!(*value, "http" | "https"))
        .or_else(|| {
            headers
                .get("x-forwarded-scheme")
                .and_then(|value| value.to_str().ok())
                .map(str::trim)
                .filter(|value| matches!(*value, "http" | "https"))
        })
        .or_else(|| {
            uri.scheme_str()
                .filter(|value| matches!(*value, "http" | "https"))
        })
        .unwrap_or("http");
    format!("{proto}://{host}")
}

async fn robots_txt(headers: HeaderMap, uri: Uri) -> Response {
    let origin = request_origin(&headers, &uri);
    let body =
        format!("User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: {origin}/sitemap.xml\n");
    (
        [
            (header::CONTENT_TYPE, "text/plain; charset=utf-8"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        body,
    )
        .into_response()
}

async fn sitemap_xml(headers: HeaderMap, uri: Uri) -> Response {
    let origin = request_origin(&headers, &uri);
    let today = chrono::Utc::now().format("%Y-%m-%d");
    let paths = [
        "/",
        "/war/overview",
        "/war/map",
        "/war/trends",
        "/war/history",
        "/war/logistics",
        "/advisor/board",
        "/advisor/commitments",
        "/advisor/manual",
        "/assault-teams",
        "/weapons",
        "/vehicles",
        "/activity",
        "/currency",
        "/servers",
    ];
    let mut body = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n",
    );
    for path in paths {
        body.push_str(&format!(
            "  <url>\n    <loc>{origin}{path}</loc>\n    <lastmod>{today}</lastmod>\n  </url>\n"
        ));
    }
    body.push_str("</urlset>\n");
    (
        [
            (header::CONTENT_TYPE, "application/xml; charset=utf-8"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        body,
    )
        .into_response()
}

async fn ard_json(headers: HeaderMap, uri: Uri) -> Response {
    let origin = request_origin(&headers, &uri);
    let host = origin.split("://").nth(1).unwrap_or("localhost");
    let body = json!({
        "specVersion": "0.91",
        "entries": [
            {
                "identifier": format!("urn:air:{host}:hng-stats:web"),
                "displayName": "HNG // Stats",
                "type": "application/agent-skills+md",
                "url": format!("{origin}/llms.txt"),
                "description": "Live Heroes & Generals war telemetry dashboard, interactive war map, war history, assault-team catalogue, weapons and vehicles catalogues, and assault deployment advisor.",
                "capabilities": ["WarStats", "WarMap", "AssaultTeamsCatalogue", "WeaponsCatalogue", "VehiclesCatalogue", "DeploymentAdvisor"],
                "representativeQueries": [
                    "Show live Heroes & Generals war stats and faction standings",
                    "Open the interactive Heroes & Generals war map",
                    "Show Heroes & Generals assault team vision, stats, and resupply costs",
                    "Compare Heroes & Generals weapon damage, DPS, TTK, and ammo stats",
                    "Show Heroes & Generals vehicle hit points, speed, mounted weapons, and repair costs",
                    "Which assault battles should I deploy my ATs to?",
                    "Show recent war history and victory point trends",
                    "Check live server status and players online"
                ]
            }
        ]
    });
    (
        [
            (header::CONTENT_TYPE, "application/json; charset=utf-8"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        body.to_string(),
    )
        .into_response()
}

async fn health() -> Json<Value> {
    Json(json!({
        "ok": true,
        "service": "hng-stats",
        "endpoints": [
            "/api/health",
            "/api/ready",
            "/api/latest",
            "/api/history",
            "/api/status/latest",
            "/api/status/history",
            "/api/status/trends",
            "/api/wars",
            "/api/wars/history",
            "/api/wars/map-history",
            "/api/push/config",
            "/api/push/subscribe",
            "/api/events",
            "/api/refresh",
            "/api/metrics",
            "/api/config",
            "/api/wardata",
            "/api/armory"
        ]
    }))
}

async fn wardata_asset(headers: HeaderMap) -> Response {
    let Some(asset) = wardata::current() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "War data not yet available",
        );
    };
    let etag = asset.etag.as_str();
    let cache_control = "public, max-age=300";
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        == Some(etag)
    {
        let mut response = StatusCode::NOT_MODIFIED.into_response();
        if let Ok(value) = HeaderValue::from_str(etag) {
            response.headers_mut().insert(header::ETAG, value);
        }
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static(cache_control),
        );
        return response;
    }
    let mut response = (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, cache_control),
        ],
        asset.body.clone(),
    )
        .into_response();
    if let Ok(value) = HeaderValue::from_str(etag) {
        response.headers_mut().insert(header::ETAG, value);
    }
    response
}

async fn armory_asset(headers: HeaderMap) -> Response {
    let Some(asset) = armory::current() else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Armory data not yet available",
        );
    };
    let etag = asset.etag.as_str();
    let cache_control = "public, max-age=300";
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        == Some(etag)
    {
        let mut response = StatusCode::NOT_MODIFIED.into_response();
        if let Ok(value) = HeaderValue::from_str(etag) {
            response.headers_mut().insert(header::ETAG, value);
        }
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static(cache_control),
        );
        return response;
    }
    let mut response = (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, cache_control),
        ],
        asset.body.clone(),
    )
        .into_response();
    if let Ok(value) = HeaderValue::from_str(etag) {
        response.headers_mut().insert(header::ETAG, value);
    }
    response
}

async fn runtime_config(State(state): State<AppState>) -> Json<Value> {
    let generation = state
        .cache
        .get_string(GENERATION_KEY)
        .await
        .unwrap_or_else(|| "0".to_string());
    let cache_key = format!("hng-stats:config:v1:{generation}");
    if let Some(cached) = state.cache.get_json::<Value>(&cache_key).await {
        return Json(cached);
    }
    let (history_from, history_to) = get_history_bounds(&state.pool)
        .await
        .unwrap_or((None, None));
    let value = json!({
        "maxRangeDays": MAX_RANGE_DAYS,
        "historyFrom": history_from,
        "historyTo": history_to
    });
    state.cache.put_json(&cache_key, &value, 300).await;
    Json(value)
}

async fn metrics(State(state): State<AppState>) -> Response {
    if !state.config.prometheus_enabled {
        return json_error(StatusCode::NOT_FOUND, "Not found");
    }
    (
        [(
            header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )],
        state.metrics.render(),
    )
        .into_response()
}

#[derive(diesel::QueryableByName)]
struct OneRow {
    #[diesel(sql_type = diesel::sql_types::Integer)]
    one: i32,
}

async fn ready(State(state): State<AppState>) -> Response {
    let database_ok = match state.pool.get().await {
        Ok(mut conn) => diesel::sql_query("SELECT 1 AS one")
            .get_result::<OneRow>(&mut conn)
            .await
            .is_ok(),
        Err(_) => false,
    };
    let valkey_ok = state.cache.ping().await.is_ok();
    let readiness = Readiness {
        ok: database_ok,
        database: if database_ok { "ok" } else { "error" },
        valkey: if valkey_ok { "ok" } else { "degraded" },
    };
    let status = if database_ok {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (status, Json(readiness)).into_response()
}

async fn latest(State(state): State<AppState>) -> Response {
    if let Some(cached) = state.cache.get_json::<Snapshot>(LATEST_CACHE_KEY).await {
        Metrics::inc(&state.metrics.cache_hits_total);
        return json_response(cached, StatusCode::OK, Some("HIT"));
    }
    Metrics::inc(&state.metrics.cache_misses_total);
    match get_latest_snapshot(&state.pool).await {
        Ok(Some(snapshot)) => {
            state
                .cache
                .put_json(LATEST_CACHE_KEY, &snapshot, CACHE_TTL_SECONDS)
                .await;
            json_response(snapshot, StatusCode::OK, Some("MISS"))
        }
        Ok(None) => json_response(Value::Null, StatusCode::OK, Some("MISS")),
        Err(err) => {
            warn!(error = %err, "latest query failed");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error")
        }
    }
}

async fn history(
    State(state): State<AppState>,
    ClientAddress(client): ClientAddress,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    if !state.cache.url().is_empty() {
        let client_digest = Sha256::digest(client.as_bytes());
        let limit_key = format!(
            "hng-stats:history:rl:{}",
            URL_SAFE_NO_PAD.encode(client_digest)
        );
        match state
            .cache
            .rate_limit_allow(&limit_key, 60, HISTORY_LIMIT_PER_MINUTE)
            .await
        {
            Ok(true) => {}
            Ok(false) => {
                return json_error(StatusCode::TOO_MANY_REQUESTS, "Too many history requests");
            }
            Err(err) => {
                warn!(error = %err, "History rate limiter unavailable; continuing");
            }
        }
    }
    let (from, to, hours_opt) = match parse_time_range(&params) {
        Ok(range) => range,
        Err(response) => return response,
    };
    let _slot = match query_slot(&state).await {
        Ok(slot) => slot,
        Err(response) => return response,
    };
    let war_id = match params.get("warId").map(|value| value.trim()) {
        None | Some("") => None,
        Some(value) if valid_war_id(value) => Some(value),
        Some(_) => return json_error(StatusCode::BAD_REQUEST, "Invalid warId"),
    };
    let generation = state
        .cache
        .get_string(GENERATION_KEY)
        .await
        .unwrap_or_else(|| "0".to_string());
    let cache_key = hours_opt.map(|range_key| {
        let war_segment = war_id
            .map(|id| format!("war-{id}"))
            .unwrap_or_else(|| "any".to_string());
        format!("hng-stats:history:v3:{range_key}:{war_segment}:{generation}")
    });
    if let Some(key) = &cache_key {
        if let Some(cached) = state.cache.get_json::<HistoryResponse>(key).await {
            Metrics::inc(&state.metrics.cache_hits_total);
            return json_response(cached, StatusCode::OK, Some("HIT"));
        }
        Metrics::inc(&state.metrics.cache_misses_total);
    }
    match get_history_response(&state.pool, from, to, war_id, 1500).await {
        Ok(response) => {
            if let Some(key) = &cache_key {
                state
                    .cache
                    .put_json(key, &response, HISTORY_CACHE_TTL)
                    .await;
            }
            json_response(response, StatusCode::OK, Some("MISS"))
        }
        Err(err) => {
            warn!(error = %err, "history query failed");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error")
        }
    }
}

async fn push_config(State(state): State<AppState>) -> Json<Value> {
    match state.push.as_ref() {
        Some(push) => Json(json!({
            "enabled": true,
            "publicKey": push.public_key(),
        })),
        None => Json(json!({
            "enabled": false,
            "publicKey": null,
        })),
    }
}

async fn push_subscribe(
    State(state): State<AppState>,
    ClientAddress(client): ClientAddress,
    Json(req): Json<PushSubscribeRequest>,
) -> Response {
    if state.push.is_none() {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Background push notifications are not configured",
        );
    }
    if let Err(err) = validate_subscribe_request(&req) {
        return json_error(StatusCode::BAD_REQUEST, &err.to_string());
    }
    if !state.cache.url().is_empty() {
        let endpoint = req.endpoint.trim();
        let endpoint_digest = Sha256::digest(endpoint.as_bytes());
        let client_digest = Sha256::digest(client.as_bytes());
        let rate_limits = [
            (
                format!(
                    "hng-stats:push:subscribe:client:{}",
                    URL_SAFE_NO_PAD.encode(client_digest)
                ),
                PUSH_SUBSCRIBE_CLIENT_LIMIT_PER_MINUTE,
            ),
            (
                "hng-stats:push:subscribe:global".to_string(),
                PUSH_SUBSCRIBE_GLOBAL_LIMIT_PER_MINUTE,
            ),
            (
                format!(
                    "hng-stats:push:subscribe:{}",
                    URL_SAFE_NO_PAD.encode(endpoint_digest)
                ),
                PUSH_SUBSCRIBE_LIMIT_PER_MINUTE,
            ),
        ];
        for (limit_key, max) in rate_limits {
            match state.cache.rate_limit_allow(&limit_key, 60, max).await {
                Ok(true) => {}
                Ok(false) => {
                    return json_error(
                        StatusCode::TOO_MANY_REQUESTS,
                        "Too many subscribe requests",
                    );
                }
                Err(err) => {
                    warn!(error = %err, "Push subscribe rate limiter unavailable");
                    return json_error(StatusCode::SERVICE_UNAVAILABLE, "Rate limiter unavailable");
                }
            }
        }
    }
    let Some(snapshot) = latest_snapshot_for_push(&state).await else {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "No live snapshot available",
        );
    };
    let Some(war_map) = snapshot.war_map.as_ref() else {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, "No live war map available");
    };
    let state_name = match resolve_battle_state(war_map, req.battlefield_id.trim()) {
        Some("ended") => {
            return json_error(StatusCode::CONFLICT, "Battle has already ended");
        }
        Some(value) => value,
        None => return json_error(StatusCode::BAD_REQUEST, "Invalid battlefieldId"),
    };
    let active_war_id = snapshot.wars.first().map(|war| war.id.as_str());
    let requested_war_id = req
        .war_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let war_id = active_war_id.or(requested_war_id);
    match upsert_subscription(
        &state.pool,
        req.endpoint.trim(),
        req.keys.p256dh.trim(),
        req.keys.auth.trim(),
        req.battlefield_id.trim(),
        req.battlefield_name.trim(),
        war_id,
        state_name,
    )
    .await
    {
        Ok(row) => json_response(
            json!({ "ok": true, "state": row.state, "battlefieldId": row.battlefield_id }),
            StatusCode::OK,
            None,
        ),
        Err(err) => {
            warn!(error = %err, "Push subscribe failed");
            let message = err.to_string();
            if message.contains("capacity reached") {
                json_error(
                    StatusCode::TOO_MANY_REQUESTS,
                    "Push subscription capacity reached",
                )
            } else if message.contains("Too many subscriptions") {
                json_error(StatusCode::TOO_MANY_REQUESTS, "Too many push subscriptions")
            } else {
                json_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Failed to store push subscription",
                )
            }
        }
    }
}

async fn push_unsubscribe(
    State(state): State<AppState>,
    Json(req): Json<PushUnsubscribeRequest>,
) -> Response {
    if let Err(err) = validate_unsubscribe_request(&req) {
        return json_error(StatusCode::BAD_REQUEST, &err.to_string());
    }
    match delete_subscription(
        &state.pool,
        req.endpoint.trim(),
        req.battlefield_id.as_deref().map(str::trim),
    )
    .await
    {
        Ok(deleted) => json_response(
            json!({ "ok": true, "deleted": deleted }),
            StatusCode::OK,
            None,
        ),
        Err(err) => {
            warn!(error = %err, "Push unsubscribe failed");
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to remove push subscription",
            )
        }
    }
}

async fn wars(State(state): State<AppState>) -> Response {
    let _slot = match query_slot(&state).await {
        Ok(slot) => slot,
        Err(response) => return response,
    };
    let generation = state
        .cache
        .get_string(GENERATION_KEY)
        .await
        .unwrap_or_else(|| "0".to_string());
    let cache_key = format!("hng-stats:wars:v1:{generation}");
    if let Some(cached) = state
        .cache
        .get_json::<WarHistoryListResponse>(&cache_key)
        .await
    {
        Metrics::inc(&state.metrics.cache_hits_total);
        return json_response(cached, StatusCode::OK, Some("HIT"));
    }
    Metrics::inc(&state.metrics.cache_misses_total);
    match get_wars(&state.pool).await {
        Ok(wars) => {
            let response = WarHistoryListResponse { wars };
            state
                .cache
                .put_json(&cache_key, &response, HISTORY_CACHE_TTL)
                .await;
            json_response(response, StatusCode::OK, Some("MISS"))
        }
        Err(err) => {
            warn!(error = %err, "wars query failed");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error")
        }
    }
}

async fn war_history(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let Some(war_id) = params
        .get("warId")
        .map(|value| value.trim())
        .filter(|value| valid_war_id(value))
    else {
        return json_error(StatusCode::BAD_REQUEST, "Missing or invalid warId");
    };
    let _slot = match query_slot(&state).await {
        Ok(slot) => slot,
        Err(response) => return response,
    };
    let generation = state
        .cache
        .get_string(GENERATION_KEY)
        .await
        .unwrap_or_else(|| "0".to_string());
    let cache_key = format!("hng-stats:war-history:v1:{war_id}:{generation}");
    if let Some(cached) = state.cache.get_json::<WarHistoryResponse>(&cache_key).await {
        Metrics::inc(&state.metrics.cache_hits_total);
        return json_response(cached, StatusCode::OK, Some("HIT"));
    }
    Metrics::inc(&state.metrics.cache_misses_total);
    match get_war_history_response(&state.pool, war_id, 1500).await {
        Ok(history) => {
            let response = WarHistoryResponse {
                war_id: war_id.to_string(),
                from: history.from,
                to: history.to,
                bucket_ms: history.bucket_ms,
                rows: history.rows,
            };
            state
                .cache
                .put_json(&cache_key, &response, HISTORY_CACHE_TTL)
                .await;
            json_response(response, StatusCode::OK, Some("MISS"))
        }
        Err(err) => {
            warn!(error = %err, "war history query failed");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error")
        }
    }
}

async fn war_map_history(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let Some(war_id) = params
        .get("warId")
        .map(|value| value.trim())
        .filter(|value| valid_war_id(value))
    else {
        return json_error(StatusCode::BAD_REQUEST, "Missing or invalid warId");
    };
    let _slot = match query_slot(&state).await {
        Ok(slot) => slot,
        Err(response) => return response,
    };
    let generation = state
        .cache
        .get_string(GENERATION_KEY)
        .await
        .unwrap_or_else(|| "0".to_string());
    let cache_key = format!("hng-stats:war-map-history:v1:{war_id}:{generation}");
    if let Some(cached) = state
        .cache
        .get_json::<WarMapHistoryResponse>(&cache_key)
        .await
    {
        Metrics::inc(&state.metrics.cache_hits_total);
        return json_response(cached, StatusCode::OK, Some("HIT"));
    }
    Metrics::inc(&state.metrics.cache_misses_total);
    match get_war_map_history(&state.pool, war_id).await {
        Ok(response) => {
            state
                .cache
                .put_json(&cache_key, &response, HISTORY_CACHE_TTL)
                .await;
            json_response(response, StatusCode::OK, Some("MISS"))
        }
        Err(err) => {
            warn!(error = %err, "war map history query failed");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error")
        }
    }
}

async fn status_latest(State(state): State<AppState>) -> Response {
    if let Some(cached) = state.cache.get_json::<StatusLatest>(STATUS_CACHE_KEY).await {
        Metrics::inc(&state.metrics.cache_hits_total);
        return json_response(cached, StatusCode::OK, Some("HIT"));
    }
    Metrics::inc(&state.metrics.cache_misses_total);
    match get_status_latest(&state.pool).await {
        Ok(status) => {
            if status.captured_at.is_some() {
                state
                    .cache
                    .put_json(STATUS_CACHE_KEY, &status, CACHE_TTL_SECONDS)
                    .await;
            }
            json_response(status, StatusCode::OK, Some("MISS"))
        }
        Err(err) => {
            warn!(error = %err, "status latest query failed");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error")
        }
    }
}

async fn status_history(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let (from, to, range_key) = match parse_time_range(&params) {
        Ok(range) => range,
        Err(response) => return response,
    };
    let address = match params.get("address").map(|value| value.trim()) {
        None | Some("") => None,
        Some(value) if value.len() <= 255 && !value.chars().any(|c| c.is_control()) => Some(value),
        Some(_) => return json_error(StatusCode::BAD_REQUEST, "Invalid address"),
    };
    let _slot = match query_slot(&state).await {
        Ok(slot) => slot,
        Err(response) => return response,
    };
    let cache_key = match range_key {
        Some(range_key) => {
            let generation = state
                .cache
                .get_string(GENERATION_KEY)
                .await
                .unwrap_or_else(|| "0".to_string());
            let address_segment = address
                .map(|value| format!("addr-{value}"))
                .unwrap_or_else(|| "all".to_string());
            Some(format!(
                "hng-stats:status-history:v1:{range_key}:{address_segment}:{generation}"
            ))
        }
        None => None,
    };
    if let Some(key) = &cache_key {
        if let Some(cached) = state.cache.get_json::<Value>(key).await {
            Metrics::inc(&state.metrics.cache_hits_total);
            return json_response(cached, StatusCode::OK, Some("HIT"));
        }
        Metrics::inc(&state.metrics.cache_misses_total);
    }
    match get_status_history(&state.pool, from, to, address).await {
        Ok(rows) => {
            let value = json!({ "from": from, "to": to, "rows": rows });
            if let Some(key) = &cache_key {
                state.cache.put_json(key, &value, HISTORY_CACHE_TTL).await;
            }
            json_response(value, StatusCode::OK, Some("MISS"))
        }
        Err(err) => {
            warn!(error = %err, "status history query failed");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error")
        }
    }
}

async fn status_trends(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let (from, to, hours_opt) = match parse_time_range(&params) {
        Ok(range) => range,
        Err(response) => return response,
    };
    let _slot = match query_slot(&state).await {
        Ok(slot) => slot,
        Err(response) => return response,
    };
    let generation = state
        .cache
        .get_string(GENERATION_KEY)
        .await
        .unwrap_or_else(|| "0".to_string());
    let cache_key =
        hours_opt.map(|range_key| format!("hng-stats:trends:v2:{range_key}:{generation}"));
    if let Some(key) = &cache_key {
        if let Some(cached) = state.cache.get_json::<StatusTrends>(key).await {
            Metrics::inc(&state.metrics.cache_hits_total);
            return json_response(cached, StatusCode::OK, Some("HIT"));
        }
        Metrics::inc(&state.metrics.cache_misses_total);
    }
    match get_status_trends(&state.pool, from, to).await {
        Ok(trends) => {
            if let Some(key) = &cache_key {
                state.cache.put_json(key, &trends, HISTORY_CACHE_TTL).await;
            }
            json_response(trends, StatusCode::OK, Some("MISS"))
        }
        Err(err) => {
            warn!(error = %err, "status trends query failed");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error")
        }
    }
}

fn bearer_authorized(headers: &HeaderMap, expected: &str) -> bool {
    if expected.is_empty() {
        return false;
    }
    let Some(value) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    else {
        return false;
    };
    let Some(token) = value.strip_prefix("Bearer ") else {
        return false;
    };
    let a = token.as_bytes();
    let b = expected.as_bytes();
    a.len() == b.len() && bool::from(a.ct_eq(b))
}

async fn refresh(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if !bearer_authorized(&headers, &state.config.refresh_token) {
        return json_error(StatusCode::FORBIDDEN, "Forbidden");
    }
    Metrics::inc(&state.metrics.refresh_requests_total);
    let limit_key = "hng-stats:refresh:rate:v1";
    match state
        .cache
        .rate_limit_allow(limit_key, 60, state.config.refresh_rate_limit_per_minute)
        .await
    {
        Ok(true) => {}
        Ok(false) => {
            Metrics::inc(&state.metrics.refresh_rate_limited_total);
            return json_error(StatusCode::TOO_MANY_REQUESTS, "Too many refresh requests");
        }
        Err(err) => {
            warn!(error = %err, "Refresh rate limiter unavailable");
            return json_error(StatusCode::SERVICE_UNAVAILABLE, "Rate limiter unavailable");
        }
    }
    let snapshot_result = if let Some(live) = state.live.as_ref() {
        match live.refresh().await {
            Ok(snapshot) => Ok(snapshot),
            Err(err) => Err(err.to_string()),
        }
    } else {
        match run_poll(&state, true).await {
            Ok(Some(snapshot)) => Ok(snapshot),
            Ok(None) => Err("Poll did not run".to_string()),
            Err(PollError::InProgress) => {
                return json_error(StatusCode::CONFLICT, "Refresh already in progress");
            }
            Err(PollError::Failed(err)) => Err(err),
        }
    };
    match snapshot_result {
        Ok(snapshot) => {
            if snapshot.ok {
                let mut response = json_response(snapshot, StatusCode::OK, None);
                response
                    .headers_mut()
                    .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
                response
            } else {
                let message = snapshot
                    .error
                    .clone()
                    .unwrap_or_else(|| "Poll failed".to_string());
                let mut response = (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "error": message, "snapshot": snapshot })),
                )
                    .into_response();
                response
                    .headers_mut()
                    .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
                response
            }
        }
        Err(err) => json_error(StatusCode::BAD_GATEWAY, &err),
    }
}

async fn events(State(state): State<AppState>, ClientAddress(client): ClientAddress) -> Response {
    let Some(client_guard) = SsePerClientGuard::try_acquire(
        state.sse_by_client.clone(),
        client,
        SSE_MAX_CLIENTS_PER_CLIENT,
    ) else {
        return json_error(StatusCode::TOO_MANY_REQUESTS, "Too many event subscribers");
    };
    let permit = match state.sse_slots.clone().try_acquire_owned() {
        Ok(permit) => permit,
        Err(_) => {
            return json_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Too many event subscribers",
            );
        }
    };
    let rx = state.events.subscribe();
    let shutdown = state.shutdown.clone();
    let guard = SseClientGuard::new(state.metrics.clone());
    let deadline = tokio::time::Instant::now() + SSE_MAX_CONNECTION_LIFETIME;
    let stream = stream::unfold(
        (rx, shutdown, guard, client_guard, permit, deadline),
        |(mut rx, shutdown, guard, client_guard, permit, deadline)| async move {
            loop {
                tokio::select! {
                    _ = shutdown.cancelled() => return None,
                    _ = tokio::time::sleep_until(deadline) => return None,
                    received = rx.recv() => {
                        match received {
                            Ok(event) => {
                                let data = serde_json::to_string(&event).unwrap_or_else(|_| "{}".to_string());
                                let sse_event = Event::default().event("stats-updated").data(data);
                                return Some((Ok::<Event, Infallible>(sse_event), (rx, shutdown, guard, client_guard, permit, deadline)));
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                                let event = StatsEvent {
                                    captured_at: 0,
                                    ok: true,
                                    kind: "snapshot".to_string(),
                                };
                                let mut data = serde_json::to_value(&event).unwrap_or_else(|_| json!({}));
                                if let Value::Object(map) = &mut data {
                                    map.insert("resync".to_string(), Value::Bool(true));
                                }
                                let sse_event = Event::default().event("stats-updated").data(data.to_string());
                                return Some((Ok::<Event, Infallible>(sse_event), (rx, shutdown, guard, client_guard, permit, deadline)));
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Closed) => return None,
                        }
                    }
                }
            }
        },
    );
    let sse = Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("heartbeat"),
    );
    (
        [
            (header::CACHE_CONTROL, "no-cache"),
            (header::HeaderName::from_static("x-accel-buffering"), "no"),
        ],
        sse,
    )
        .into_response()
}

async fn security_headers(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    headers.insert(
        HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static("camera=(), microphone=(), geolocation=()"),
    );
    headers.insert(
        HeaderName::from_static("cross-origin-opener-policy"),
        HeaderValue::from_static("same-origin"),
    );
    response
}

async fn not_found() -> Response {
    json_error(StatusCode::NOT_FOUND, "Not found")
}

async fn method_not_allowed() -> Response {
    json_error(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed")
}

pub fn build_router(state: AppState) -> Router {
    let allowed_origin = state.config.allowed_origin.trim();
    let cors = if allowed_origin == "*" {
        CorsLayer::new()
            .allow_origin(AllowOrigin::any())
            .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
            .allow_headers([header::ACCEPT, header::CONTENT_TYPE, header::AUTHORIZATION])
    } else {
        match HeaderValue::from_str(allowed_origin) {
            Ok(origin) => CorsLayer::new()
                .allow_origin(AllowOrigin::exact(origin))
                .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
                .allow_headers([header::ACCEPT, header::CONTENT_TYPE, header::AUTHORIZATION]),
            Err(_) => {
                // Do not silently widen an invalid explicit origin to "*".
                warn!(
                    allowed_origin,
                    "Invalid ALLOWED_ORIGIN; cross-origin browser requests disabled"
                );
                CorsLayer::new()
            }
        }
    };

    let api = Router::new()
        .route("/api/health", get(health))
        .route("/api/ready", get(ready))
        .route("/api/latest", get(latest))
        .route("/api/history", get(history))
        .route("/api/status/latest", get(status_latest))
        .route("/api/status/history", get(status_history))
        .route("/api/status/trends", get(status_trends))
        .route("/api/wars", get(wars))
        .route("/api/wars/history", get(war_history))
        .route("/api/wars/map-history", get(war_map_history))
        .route("/api/push/config", get(push_config))
        .route(
            "/api/push/subscribe",
            post(push_subscribe).delete(push_unsubscribe),
        )
        .route("/api/refresh", post(refresh))
        .route("/api/metrics", get(metrics))
        .route("/api/config", get(runtime_config))
        .route("/api/wardata", get(wardata_asset))
        .route("/api/armory", get(armory_asset))
        .route("/robots.txt", get(robots_txt))
        .route("/sitemap.xml", get(sitemap_xml))
        .route("/.well-known/ard.json", get(ard_json))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http())
        .with_state(state.clone());

    let event_router = Router::new()
        .route("/api/events", get(events))
        .with_state(state);

    Router::new()
        .merge(api)
        .merge(event_router)
        .layer(cors)
        .layer(middleware::from_fn(security_headers))
        .fallback(not_found)
        .method_not_allowed_fallback(method_not_allowed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect()
    }

    #[test]
    fn fractional_and_non_preset_hours_are_not_cached() {
        let one = parse_time_range(&params(&[("hours", "1")])).unwrap();
        let day = parse_time_range(&params(&[("hours", "24")])).unwrap();
        let custom_whole = parse_time_range(&params(&[("hours", "17")])).unwrap();
        let one_and_half = parse_time_range(&params(&[("hours", "1.5")])).unwrap();
        assert_eq!(one.2, Some("3600000".to_string()));
        assert_eq!(day.2, Some("86400000".to_string()));
        assert_eq!(custom_whole.2, None);
        assert_eq!(one_and_half.2, None);
        assert_eq!(one_and_half.0 + 5_400_000, one_and_half.1);
    }

    #[test]
    fn client_address_ignores_spoofed_headers_from_public_peer() {
        let req = Request::builder()
            .uri("/api/events")
            .header("x-forwarded-for", "1.2.3.4")
            .header("x-real-ip", "5.6.7.8")
            .extension(ConnectInfo(SocketAddr::from(([8, 8, 8, 8], 12345))))
            .body(())
            .unwrap();
        let (parts, _) = req.into_parts();
        assert_eq!(client_address_from_parts(&parts), "8.8.8.8");
    }

    #[test]
    fn client_address_uses_rightmost_xff_from_trusted_proxy() {
        let req = Request::builder()
            .uri("/api/events")
            .header("x-forwarded-for", "1.2.3.4, 203.0.113.9")
            .header("x-real-ip", "5.6.7.8")
            .extension(ConnectInfo(SocketAddr::from(([172, 18, 0, 5], 12345))))
            .body(())
            .unwrap();
        let (parts, _) = req.into_parts();
        assert_eq!(client_address_from_parts(&parts), "203.0.113.9");
    }

    #[test]
    fn client_address_uses_x_real_ip_from_trusted_proxy_without_xff() {
        let req = Request::builder()
            .uri("/api/events")
            .header("x-real-ip", "203.0.113.10")
            .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 12345))))
            .body(())
            .unwrap();
        let (parts, _) = req.into_parts();
        assert_eq!(client_address_from_parts(&parts), "203.0.113.10");
    }

    #[test]
    fn rejects_invalid_or_overflowing_ranges() {
        assert!(parse_time_range(&params(&[("hours", "0")])).is_err());
        assert!(parse_time_range(&params(&[("hours", "NaN")])).is_err());
        assert!(parse_time_range(&params(&[("hours", "9000")])).is_err());
        assert!(
            parse_time_range(&params(&[
                ("from", "-9223372036854775807"),
                ("to", "-9223372036850000000"),
            ]))
            .is_err()
        );
        assert!(parse_time_range(&params(&[("from", "1000"), ("to", "2000"),])).is_ok());
    }

    #[test]
    fn validates_war_ids() {
        assert!(valid_war_id("war-123_abc.1"));
        assert!(!valid_war_id(""));
        assert!(!valid_war_id("bad:key"));
        assert!(!valid_war_id(&"a".repeat(201)));
    }
}
