#![allow(
    dead_code,
    unused_imports,
    unused_mut,
    unused_assignments,
    clippy::collapsible_if,
    clippy::unnecessary_cast,
    clippy::manual_range_contains,
    clippy::too_many_arguments,
    clippy::type_complexity,
    clippy::never_loop,
    clippy::items_after_test_module
)]
#![cfg_attr(
    test,
    allow(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::panic,
        clippy::indexing_slicing
    )
)]

use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, mpsc};
use tokio_util::sync::CancellationToken;
use tracing::info;
use tracing_subscriber::FmtSubscriber;

mod api;
mod armory;
mod cache;
mod chat;
mod collect;
mod config;
mod db;
mod events;
mod geo;
mod hng;
mod live;
mod metrics;
mod models;
mod net;
mod poll;
mod push;
mod scheduler;
mod settings;
mod state;
mod wardata;

use cache::Cache;
use config::Config;
use events::EventBus;
use live::LiveHandle;
use push::PushClient;
use state::AppState;

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    let command = args.get(1).map(String::as_str);

    if command == Some("healthcheck") {
        return exit_from(run_healthcheck().await);
    }

    let env_result = dotenvy::dotenv_override();
    init_tracing();
    if let Err(err) = env_result {
        tracing::debug!(error = %err, "No .env loaded; using process environment");
    }

    let result = match command {
        Some("migrate") => run_migrate().await,
        Some("backup-once") => run_backup_once().await,
        _ => run_server().await,
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            tracing::error!(error = %err, "Fatal error");
            ExitCode::FAILURE
        }
    }
}

fn exit_from(result: Result<()>) -> ExitCode {
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("{err:#}");
            ExitCode::FAILURE
        }
    }
}

fn init_tracing() {
    let subscriber = FmtSubscriber::builder()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .finish();
    if let Err(err) = tracing::subscriber::set_global_default(subscriber) {
        eprintln!("Failed to set tracing subscriber: {err}");
    }
}

fn redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("too many redirects");
        }
        let url = attempt.url();
        if !matches!(url.scheme(), "http" | "https") {
            return attempt.error("invalid redirect scheme");
        }
        if !url.username().is_empty() || url.password().is_some() {
            return attempt.error("redirect with credentials");
        }
        let Some(host) = url.host_str() else {
            return attempt.error("redirect missing host");
        };
        let normalized = crate::net::normalize_host(host);
        let previous_host = attempt
            .previous()
            .first()
            .and_then(|u| u.host_str())
            .map(crate::net::normalize_host)
            .unwrap_or_default();
        let previous_local = previous_host == "localhost"
            || previous_host.ends_with(".localhost")
            || previous_host.ends_with(".local");
        let previous_loopback = crate::net::parse_host_ip(&previous_host)
            .is_some_and(|previous| previous.is_loopback())
            || crate::net::is_loopback_host(&previous_host);
        if let Some(ip) = crate::net::parse_host_ip(&normalized) {
            if !crate::net::is_public_ip(ip) && !previous_loopback {
                return attempt.error("redirect to non-public address");
            }
        } else if normalized == "localhost"
            || normalized.ends_with(".localhost")
            || normalized.ends_with(".local")
            || normalized.ends_with(".internal")
            || normalized.ends_with(".home.arpa")
        {
            if !previous_local {
                return attempt.error("redirect to internal host");
            }
        } else {
            let port = url.port_or_known_default().unwrap_or(443);
            match crate::net::resolve_host_ips_blocking(&normalized, port, Duration::from_secs(2)) {
                Ok(ips) => {
                    if ips.iter().any(|ip| !crate::net::is_public_ip(*ip))
                        && !previous_loopback
                        && !previous_local
                    {
                        return attempt.error("redirect host resolves to non-public address");
                    }
                }
                Err(_) => return attempt.error("redirect host could not be resolved"),
            }
        }
        attempt.follow()
    })
}

async fn build_http_client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent("hng-stats/0.1")
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(15))
        .redirect(redirect_policy())
        .build()
        .context("failed to build HTTP client")
}

async fn build_state(config: Config, live: Option<Arc<LiveHandle>>) -> Result<AppState> {
    let pool = db::create_pool(&config.database_url)?;
    let cache = Arc::new(Cache::new(config.valkey_url.clone()));
    let http_client = Arc::new(build_http_client().await?);
    let push = PushClient::new(
        config.vapid_public_key.as_deref(),
        config.vapid_private_key.as_deref(),
        config.vapid_subject.as_deref(),
    )
    .map(Arc::new);
    if push.is_some() {
        info!("Background Web Push enabled");
    }
    let config = Arc::new(config);
    let events = EventBus::new();
    let shutdown = CancellationToken::new();
    events::spawn_valkey_subscriber(config.valkey_url.clone(), events.clone(), shutdown.clone());
    Ok(AppState {
        pool,
        cache,
        config,
        http_client,
        events,
        poll_guard: Arc::new(Mutex::new(())),
        hng_session: Arc::new(Mutex::new(None)),
        shutdown,
        metrics: Arc::new(metrics::Metrics::new()),
        live,
        push,
        sse_slots: Arc::new(tokio::sync::Semaphore::new(128)),
        sse_by_client: Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
        query_slots: Arc::new(tokio::sync::Semaphore::new(32)),
    })
}

fn required_env(name: &str) -> Result<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| anyhow!("{name} is required"))
}

async fn run_migrate() -> Result<()> {
    init_tracing();
    let migrate_url = required_env("MIGRATE_DATABASE_URL")?;
    let app_url = std::env::var("DATABASE_URL")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| migrate_url.clone());
    db::run_migrations(migrate_url.clone()).await?;
    db::ensure_app_role(&migrate_url, &app_url).await?;
    info!("Database migrations and app role provisioning complete");
    Ok(())
}

async fn run_server() -> Result<()> {
    let config = Config::from_env()?;
    let migrate_url = config.migrate_database_url.clone();
    let app_url = config.database_url.clone();
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(3000);
    info!(settings_url = %config.settings_url, "Starting hng-stats backend");

    if !migrate_url.is_empty() {
        db::run_migrations(migrate_url.clone()).await?;
        db::ensure_app_role(&migrate_url, &app_url).await?;
    } else {
        info!(
            "MIGRATE_DATABASE_URL not set; skipping embedded migrations (run `hng-stats migrate` first)"
        );
    }
    let poller_enabled = config.poller_enabled;
    let (state, live_rx) = if poller_enabled {
        let (live_tx, live_rx) = mpsc::channel(16);
        let live_handle = Arc::new(LiveHandle::new(live_tx));
        let state = build_state(config, Some(live_handle)).await?;
        (state, Some(live_rx))
    } else {
        (build_state(config, None).await?, None)
    };
    let _ = tokio::join!(wardata::initialize(&state), armory::initialize(&state));
    let mut scheduler = scheduler::start_scheduler(state.clone()).await?;
    scheduler::spawn_session_keepalive(state.clone());
    if let Some(live_rx) = live_rx {
        live::spawn_live_collector(state.clone(), live_rx);
    }
    push::spawn_worker(state.clone());

    let app = api::build_router(state.clone());
    let listener = TcpListener::bind(("0.0.0.0", port))
        .await
        .with_context(|| format!("failed to bind port {port}"))?;
    info!(port, "HTTP server listening");
    let shutdown = state.shutdown.clone();
    let shutdown_for_signal = shutdown.clone();
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        wait_for_signal().await;
        shutdown_for_signal.cancel();
    })
    .await
    .context("HTTP server error")?;

    let _ = scheduler.shutdown().await;
    shutdown.cancel();
    Ok(())
}

async fn wait_for_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut terminate = match signal(SignalKind::terminate()) {
            Ok(signal) => signal,
            Err(_) => {
                let _ = tokio::signal::ctrl_c().await;
                return;
            }
        };
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = terminate.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

async fn run_backup_once() -> Result<()> {
    let config = Config::from_env()?;
    let state = build_state(config, None).await?;
    let path = scheduler::run_backup(&state).await?;
    println!("{}", path.display());
    Ok(())
}

async fn run_healthcheck() -> Result<()> {
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(3000);
    let client = build_http_client().await?;
    let response = client
        .get(format!("http://127.0.0.1:{port}/api/ready"))
        .send()
        .await
        .map_err(|e| anyhow!("healthcheck request failed: {e}"))?;
    if !response.status().is_success() {
        return Err(anyhow!("healthcheck returned HTTP {}", response.status()));
    }
    Ok(())
}
