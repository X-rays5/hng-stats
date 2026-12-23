use std::time::Duration;
use tracing::{error, info, warn};

use crate::collect::{CollectOptions, collect_snapshot, create_error_snapshot};
use crate::db::{
    acquire_advisory_lock, cache_latest_and_status, get_last_discovered, get_latest_captured_at,
    insert_snapshot, prune_raw_snapshots, prune_samples, release_advisory_lock,
};
use crate::events::StatsEvent;
use crate::models::Snapshot;
use crate::settings::discover_settings;
use crate::state::AppState;

pub const POLL_LOCK_KEY: i64 = 7_219_002;
pub const POLL_TIMEOUT: Duration = Duration::from_secs(90);
const RECENT_SAMPLE_MS: i64 = 4 * 60 * 1000;

#[derive(Debug)]
pub enum PollError {
    InProgress,
    Failed(String),
}

pub async fn run_poll(state: &AppState, force: bool) -> Result<Option<Snapshot>, PollError> {
    let _guard = match state.poll_guard.try_lock() {
        Ok(guard) => guard,
        Err(_) => return Err(PollError::InProgress),
    };

    if !force {
        if let Ok(Some(last)) = get_latest_captured_at(&state.pool).await {
            let now = chrono::Utc::now().timestamp_millis();
            if now - last < RECENT_SAMPLE_MS {
                info!(
                    last_captured_at = last,
                    "Skipping poll; recent sample exists"
                );
                return Ok(None);
            }
        }
    }

    let mut lock_conn = match acquire_advisory_lock(&state.pool, POLL_LOCK_KEY).await {
        Ok(conn) => conn,
        Err(err) if err.to_string() == "lock busy" => return Err(PollError::InProgress),
        Err(err) => {
            return Err(PollError::Failed(format!(
                "failed to acquire poll lock: {err}"
            )));
        }
    };

    let result = run_poll_inner(state).await;
    release_advisory_lock(&mut lock_conn, POLL_LOCK_KEY).await;
    drop(lock_conn);

    match result {
        Ok(snapshot) => Ok(Some(snapshot)),
        Err(err) => {
            error!(error = %err, "Poll failed");
            let _ = send_alert(state, &format!("HNG Stats poll failed: {err}")).await;
            Err(PollError::Failed(err.to_string()))
        }
    }
}

async fn run_poll_inner(state: &AppState) -> anyhow::Result<Snapshot> {
    crate::metrics::Metrics::inc(&state.metrics.polls_total);
    let last_discovered = get_last_discovered(&state.pool).await.ok().flatten();
    let discovery =
        discover_settings(&state.http_client, &state.config, last_discovered.as_ref()).await;
    let captured_at = chrono::Utc::now().timestamp_millis();

    let discovery_for_error = discovery.clone();
    let options = CollectOptions {
        username: state.config.hng_user.clone(),
        password: state.config.hng_pass.clone(),
        discovery,
        cache: state.cache.clone(),
        http_client: state.http_client.clone(),
        cloudflare_api_token: state.config.cloudflare_api_token.clone(),
        captured_at,
        session: Some(state.hng_session.clone()),
    };
    let snapshot = match tokio::time::timeout(POLL_TIMEOUT, collect_snapshot(options)).await {
        Ok(snapshot) => snapshot,
        Err(_) => {
            let err = anyhow::anyhow!("poll timed out after {}s", POLL_TIMEOUT.as_secs());
            create_error_snapshot(&discovery_for_error, &err, captured_at)
        }
    };

    insert_snapshot(&state.pool, &snapshot).await?;
    if let Err(err) = prune_samples(&state.pool, state.config.sample_retention_days).await {
        warn!(error = %err, "Sample pruning failed");
    }
    if let Err(err) =
        prune_raw_snapshots(&state.pool, state.config.raw_snapshot_retention_days).await
    {
        warn!(error = %err, "Raw snapshot pruning failed");
    }
    cache_latest_and_status(&state.pool, &state.cache).await?;
    state.cache.bump_generation().await;
    state
        .events
        .publish_everywhere(
            &state.cache,
            StatsEvent {
                captured_at: snapshot.captured_at,
                ok: snapshot.ok,
                kind: "snapshot".to_string(),
            },
        )
        .await;

    if !snapshot.ok {
        crate::metrics::Metrics::inc(&state.metrics.poll_failures_total);
        let message = snapshot
            .error
            .clone()
            .unwrap_or_else(|| "unknown poll error".to_string());
        warn!(error = %message, "Poll completed with error snapshot");
        let _ = send_alert(state, &format!("HNG Stats poll error: {message}")).await;
    } else {
        info!(
            captured_at = snapshot.captured_at,
            total_online = snapshot.total_online,
            players_in_war = snapshot.players_in_war,
            servers = snapshot.servers.len(),
            "Poll completed"
        );
    }
    Ok(snapshot)
}

pub async fn send_alert(state: &AppState, message: &str) -> anyhow::Result<()> {
    let Some(url) = &state.config.alert_webhook_url else {
        return Ok(());
    };
    let is_discord =
        url.contains("discord.com/api/webhooks") || url.contains("discordapp.com/api/webhooks");
    let payload = if is_discord {
        serde_json::json!({ "content": message })
    } else {
        serde_json::json!({ "message": message })
    };
    let _ = tokio::time::timeout(
        Duration::from_secs(5),
        state.http_client.post(url).json(&payload).send(),
    )
    .await;
    Ok(())
}
