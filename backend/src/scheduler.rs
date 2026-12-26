use anyhow::{Context, Result, anyhow, bail};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tokio::process::Command;
use tokio_cron_scheduler::{Job, JobScheduler};
use tracing::{error, info, warn};

use crate::config::Config;
use crate::db::{acquire_advisory_lock, release_advisory_lock};
use crate::poll::run_poll;
use crate::state::AppState;

pub const BACKUP_LOCK_KEY: i64 = 7_219_003;

/// Accept standard 5-field cron (`min hour dom month dow`) and prepend the
/// zero seconds field required internally by tokio-cron-scheduler. Legacy
/// 6-field values (with seconds) are kept as-is for existing deployments.
fn normalize_cron_schedule(raw: &str) -> String {
    let fields: Vec<&str> = raw.split_whitespace().collect();
    if fields.len() == 5 {
        format!("0 {}", fields.join(" "))
    } else {
        fields.join(" ")
    }
}

pub async fn start_scheduler(state: AppState) -> Result<JobScheduler> {
    // Build and validate the backup job before creating the scheduler so an
    // invalid BACKUP_CRON fails with one clear error and no scheduler shutdown
    // noise in the logs.
    let backup_job = if state.config.backup_enabled {
        let normalized_cron = normalize_cron_schedule(&state.config.backup_cron);
        let backup_state = state.clone();
        let job = Job::new(normalized_cron.as_str(), move |_uuid, _scheduler| {
            let backup_state = backup_state.clone();
            tokio::spawn(async move {
                match run_backup(&backup_state).await {
                    Ok(path) => info!(path = %path.display(), "Scheduled backup completed"),
                    Err(err) => {
                        error!(error = %err, "Scheduled backup failed");
                        let _ = crate::poll::send_alert(
                            &backup_state,
                            &format!("HNG Stats backup failed: {err}"),
                        )
                        .await;
                    }
                }
            });
        })
        .with_context(|| {
            format!(
                "invalid BACKUP_CRON expression (expected 5-field cron: minute hour day-of-month month day-of-week): {:?}",
                state.config.backup_cron
            )
        })?;
        Some(job)
    } else {
        None
    };

    let scheduler = JobScheduler::new()
        .await
        .map_err(|e| anyhow!("failed to create scheduler: {e}"))?;

    if let Some(job) = backup_job {
        scheduler
            .add(job)
            .await
            .map_err(|e| anyhow!("failed to add backup job: {e}"))?;
    }

    scheduler
        .start()
        .await
        .map_err(|e| anyhow!("failed to start scheduler: {e}"))?;
    Ok(scheduler)
}

pub fn spawn_session_keepalive(state: AppState) {
    tokio::spawn(async move {
        let shutdown = state.shutdown.clone();
        let mut interval = tokio::time::interval(Duration::from_secs(15));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        interval.tick().await;
        loop {
            tokio::select! {
                _ = shutdown.cancelled() => break,
                _ = interval.tick() => {
                    let mut guard = state.hng_session.lock().await;
                    if let Some(session) = guard.as_mut() {
                        if let Err(err) = session.client.maintain_keepalive(Duration::from_secs(2)).await {
                            warn!(error = %err, "Persistent game session lost; will re-authenticate on next poll");
                            *guard = None;
                        }
                    }
                }
            }
        }
    });
}

pub async fn spawn_startup_poll(state: AppState) {
    if state.config.poller_enabled && state.config.fetch_on_startup {
        tokio::spawn(async move {
            match run_poll(&state, false).await {
                Ok(Some(_)) => info!("Startup poll completed"),
                Ok(None) => info!("Startup poll skipped: recent sample exists"),
                Err(crate::poll::PollError::InProgress) => {
                    info!("Startup poll skipped: poll already in progress")
                }
                Err(crate::poll::PollError::Failed(err)) => {
                    error!(error = %err, "Startup poll failed")
                }
            }
        });
    }
}

fn pg_env_from_url(url: &str) -> Result<Vec<(String, String)>> {
    let parsed = reqwest::Url::parse(url).map_err(|e| anyhow!("invalid DATABASE_URL: {e}"))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| anyhow!("DATABASE_URL is missing host"))?;
    let port = parsed.port().unwrap_or(5432).to_string();
    let user = parsed.username().to_string();
    let password = parsed.password().unwrap_or("").to_string();
    let database = parsed.path().trim_start_matches('/').to_string();
    if user.is_empty() || database.is_empty() {
        bail!("DATABASE_URL must include user and database");
    }
    Ok(vec![
        ("PGHOST".to_string(), host.to_string()),
        ("PGPORT".to_string(), port),
        ("PGUSER".to_string(), user),
        ("PGPASSWORD".to_string(), password),
        ("PGDATABASE".to_string(), database),
    ])
}

fn backup_env(state: &AppState) -> Result<Vec<(String, String)>> {
    // Use the runtime app role for backups, not the migration owner role.
    pg_env_from_url(&state.config.database_url)
}

pub async fn run_backup(state: &AppState) -> Result<PathBuf> {
    let _guard = match state.poll_guard.try_lock() {
        Ok(guard) => guard,
        Err(_) => bail!("poll/backup already in progress"),
    };
    let mut lock_conn = match acquire_advisory_lock(&state.pool, BACKUP_LOCK_KEY).await {
        Ok(conn) => conn,
        Err(err) if err.to_string() == "lock busy" => bail!("backup already in progress"),
        Err(err) => return Err(err),
    };
    let result = run_backup_inner(state).await;
    release_advisory_lock(&mut lock_conn, BACKUP_LOCK_KEY).await;
    drop(lock_conn);
    result
}

async fn run_backup_inner(state: &AppState) -> Result<PathBuf> {
    let backup_dir = state.config.backup_dir.clone();
    tokio::fs::create_dir_all(&backup_dir)
        .await
        .with_context(|| format!("creating backup directory {}", backup_dir.display()))?;
    let available = fs2::available_space(&backup_dir).unwrap_or(u64::MAX);
    if available < 10 * 1024 * 1024 {
        bail!("backup volume has less than 10MB free space");
    }

    let now = chrono::Utc::now();
    let final_path = backup_dir.join(format!("hng-stats-{}.dump", now.format("%Y%m%d-%H%M%S")));
    let temp_path = backup_dir.join(format!(
        ".tmp.{}.{}.dump",
        std::process::id(),
        now.timestamp_millis()
    ));
    let env = backup_env(state)?;

    let mut cmd = Command::new("pg_dump");
    cmd.arg("--format=custom")
        .arg("--no-owner")
        .arg("--no-privileges")
        .arg("--file")
        .arg(&temp_path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped());
    for (k, v) in env {
        cmd.env(k, v);
    }
    let output = tokio::time::timeout(Duration::from_secs(1800), cmd.output())
        .await
        .map_err(|_| anyhow!("pg_dump timed out"))?
        .context("failed to execute pg_dump")?;
    if !output.status.success() {
        let _ = tokio::fs::remove_file(&temp_path).await;
        bail!(
            "pg_dump failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    let verify = Command::new("pg_restore")
        .arg("--list")
        .arg(&temp_path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .output()
        .await
        .context("failed to execute pg_restore validation")?;
    if !verify.status.success() {
        let _ = tokio::fs::remove_file(&temp_path).await;
        bail!(
            "pg_restore validation failed: {}",
            String::from_utf8_lossy(&verify.stderr)
        );
    }

    if final_path.exists() {
        tokio::fs::remove_file(&final_path).await.ok();
    }
    tokio::fs::rename(&temp_path, &final_path)
        .await
        .context("atomic backup rename failed")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(metadata) = std::fs::metadata(&final_path) {
            let mut perms = metadata.permissions();
            perms.set_mode(0o600);
            let _ = std::fs::set_permissions(&final_path, perms);
        }
    }

    prune_old_backups(&backup_dir, state.config.backup_retention_days, &final_path).await?;
    let size = std::fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0);
    info!(path = %final_path.display(), size, "Backup written and validated");
    Ok(final_path)
}

async fn prune_old_backups(dir: &Path, retention_days: u64, newest: &Path) -> Result<u64> {
    if retention_days == 0 {
        return Ok(0);
    }
    let cutoff = SystemTime::now()
        .checked_sub(Duration::from_secs(retention_days * 86_400))
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let mut removed = 0u64;
    let mut entries = tokio::fs::read_dir(dir)
        .await
        .context("reading backup dir")?;
    while let Some(entry) = entries.next_entry().await? {
        let path = entry.path();
        if path == newest {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with("hng-stats-") || !name.ends_with(".dump") {
            continue;
        }
        let modified = entry
            .metadata()
            .await
            .ok()
            .and_then(|m| m.modified().ok())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        if modified < cutoff {
            if let Err(err) = tokio::fs::remove_file(&path).await {
                warn!(path = %path.display(), error = %err, "Failed to remove old backup");
            } else {
                removed += 1;
            }
        }
    }
    Ok(removed)
}

// Keep Config referenced for backup flag documentation.
pub const _CONFIG_BACKUP_ENABLED: fn(&Config) -> bool = |c| c.backup_enabled;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_standard_five_field_cron() {
        assert_eq!(normalize_cron_schedule("0 3 * * *"), "0 0 3 * * *");
        assert_eq!(normalize_cron_schedule("  30   2  1 * * "), "0 30 2 1 * *");
        assert_eq!(normalize_cron_schedule("0 0 3 * * *"), "0 0 3 * * *");
    }

    #[test]
    fn validates_normalized_backup_cron() {
        assert!(Job::new(normalize_cron_schedule("0 3 * * *"), |_, _| {}).is_ok());
        assert!(Job::new(normalize_cron_schedule("15 3 * * *"), |_, _| {}).is_ok());
        assert!(Job::new(normalize_cron_schedule("0 0 3 * * *"), |_, _| {}).is_ok());
        assert!(Job::new(normalize_cron_schedule("not a cron"), |_, _| {}).is_err());
    }
}
