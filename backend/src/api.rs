use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use diesel_async::RunQueryDsl;
use futures::stream;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::convert::Infallible;
use std::time::Duration;
use subtle::ConstantTimeEq;
use tower_http::compression::CompressionLayer;
use tower_http::cors::{Any, CorsLayer};
use tower_http::trace::TraceLayer;
use tracing::warn;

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

const MAX_RANGE_DAYS: i64 = 365;
const MAX_RANGE_HOURS: f64 = (MAX_RANGE_DAYS * 24) as f64;
const MAX_RANGE_MS: i64 = MAX_RANGE_DAYS * 24 * 3600 * 1000;
const HISTORY_CACHE_TTL: u64 = 90;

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

fn parse_time_range(params: &HashMap<String, String>) -> Result<(i64, i64, Option<i64>), Response> {
    let now = chrono::Utc::now().timestamp_millis();
    let from_raw = params.get("from");
    let to_raw = params.get("to");
    if from_raw.is_some() || to_raw.is_some() {
        let from = from_raw
            .and_then(|v| v.parse::<i64>().ok())
            .ok_or_else(|| json_error(StatusCode::BAD_REQUEST, "Invalid time range"))?;
        let to = match to_raw {
            Some(raw) => raw
                .parse::<i64>()
                .map_err(|_| json_error(StatusCode::BAD_REQUEST, "Invalid time range"))?,
            None => now,
        };
        if from >= to {
            return Err(json_error(StatusCode::BAD_REQUEST, "Invalid time range"));
        }
        let clamped_from = from.max(to - MAX_RANGE_MS);
        return Ok((clamped_from, to, None));
    }
    let hours = match params.get("hours") {
        Some(raw) => raw
            .parse::<f64>()
            .map_err(|_| json_error(StatusCode::BAD_REQUEST, "Invalid time range"))?,
        None => 24.0,
    };
    if !hours.is_finite() || hours <= 0.0 || hours > MAX_RANGE_HOURS {
        return Err(json_error(StatusCode::BAD_REQUEST, "Invalid time range"));
    }
    let hours_i = hours as i64;
    let range_ms = (hours * 3_600_000.0) as i64;
    Ok((now - range_ms, now, Some(hours_i)))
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
            "/api/config"
        ]
    }))
}

async fn runtime_config(State(state): State<AppState>) -> Json<Value> {
    let (history_from, history_to) = get_history_bounds(&state.pool)
        .await
        .unwrap_or((None, None));
    Json(json!({
        "maxRangeDays": MAX_RANGE_DAYS,
        "historyFrom": history_from,
        "historyTo": history_to
    }))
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
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let (from, to, hours_opt) = match parse_time_range(&params) {
        Ok(range) => range,
        Err(response) => return response,
    };
    let war_id = match params.get("warId").map(|value| value.trim()) {
        None | Some("") => None,
        Some(value)
            if value.len() <= 200
                && value
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) =>
        {
            Some(value)
        }
        Some(_) => return json_error(StatusCode::BAD_REQUEST, "Invalid warId"),
    };
    let generation = state
        .cache
        .get_string(GENERATION_KEY)
        .await
        .unwrap_or_else(|| "0".to_string());
    let cache_key = hours_opt.map(|hours| {
        format!(
            "hng-stats:history:v2:{hours}:{}:{generation}",
            war_id.unwrap_or("all")
        )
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
    let war_id = active_war_id.or(req.war_id.as_deref());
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
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to store push subscription",
            )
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
        .filter(|value| !value.is_empty() && value.len() <= 200)
    else {
        return json_error(StatusCode::BAD_REQUEST, "Missing warId");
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
        .filter(|value| !value.is_empty() && value.len() <= 200)
    else {
        return json_error(StatusCode::BAD_REQUEST, "Missing warId");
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
    let (from, to, _) = match parse_time_range(&params) {
        Ok(range) => range,
        Err(response) => return response,
    };
    let address = params.get("address").map(String::as_str);
    match get_status_history(&state.pool, from, to, address).await {
        Ok(rows) => json_response(
            json!({ "from": from, "to": to, "rows": rows }),
            StatusCode::OK,
            Some("MISS"),
        ),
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
    let generation = state
        .cache
        .get_string(GENERATION_KEY)
        .await
        .unwrap_or_else(|| "0".to_string());
    let cache_key = hours_opt.map(|hours| format!("hng-stats:trends:v1:{hours}:{generation}"));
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

async fn events(State(state): State<AppState>) -> impl IntoResponse {
    let rx = state.events.subscribe();
    let shutdown = state.shutdown.clone();
    let guard = SseClientGuard::new(state.metrics.clone());
    let stream = stream::unfold(
        (rx, shutdown, guard),
        |(mut rx, shutdown, guard)| async move {
            loop {
                tokio::select! {
                    _ = shutdown.cancelled() => return None,
                    received = rx.recv() => {
                        match received {
                            Ok(event) => {
                                let data = serde_json::to_string(&event).unwrap_or_else(|_| "{}".to_string());
                                let sse_event = Event::default().event("stats-updated").data(data);
                                return Some((Ok::<Event, Infallible>(sse_event), (rx, shutdown, guard)));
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
                                return Some((Ok::<Event, Infallible>(sse_event), (rx, shutdown, guard)));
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
}

async fn not_found() -> Response {
    json_error(StatusCode::NOT_FOUND, "Not found")
}

async fn method_not_allowed() -> Response {
    json_error(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed")
}

pub fn build_router(state: AppState) -> Router {
    let cors = if state.config.allowed_origin == "*" {
        CorsLayer::new()
            .allow_origin(Any)
            .allow_methods(Any)
            .allow_headers(Any)
    } else {
        match HeaderValue::from_str(&state.config.allowed_origin) {
            Ok(origin) => CorsLayer::new()
                .allow_origin(origin)
                .allow_methods(Any)
                .allow_headers(Any),
            Err(_) => CorsLayer::new()
                .allow_origin(Any)
                .allow_methods(Any)
                .allow_headers(Any),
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
        .fallback(not_found)
        .method_not_allowed_fallback(method_not_allowed)
}
