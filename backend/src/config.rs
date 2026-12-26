use std::path::PathBuf;

use anyhow::{Result, anyhow};
use serde::Serialize;

#[derive(Clone)]
pub struct Config {
    pub database_url: String,
    pub migrate_database_url: String,
    pub valkey_url: String,
    pub hng_user: String,
    pub hng_pass: String,
    pub refresh_token: String,
    pub cloudflare_api_token: Option<String>,
    pub settings_url: String,
    pub game_servers: Option<String>,
    pub irc_server: Option<String>,
    pub allowed_origin: String,
    pub fetch_on_startup: bool,
    pub poller_enabled: bool,
    pub db_write_interval_seconds: u64,
    pub live_fallback_seconds: u64,
    pub war_details_interval_seconds: u64,
    pub backup_enabled: bool,
    pub backup_cron: String,
    pub backup_dir: PathBuf,
    pub backup_retention_days: u64,
    pub sample_retention_days: u64,
    pub raw_snapshot_retention_days: u64,
    pub alert_webhook_url: Option<String>,
    pub vapid_public_key: Option<String>,
    pub vapid_private_key: Option<String>,
    pub vapid_subject: Option<String>,
    pub prometheus_enabled: bool,
    pub refresh_rate_limit_per_minute: u64,
}

fn env_bool(name: &str, default: bool) -> bool {
    std::env::var(name)
        .map(|value| {
            matches!(
                value.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
        .unwrap_or(default)
}

fn non_empty(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let mut settings_url = non_empty("SETTINGS_URL")
            .unwrap_or_else(|| "https://game.hng-group.com/settings.js".to_string());
        if settings_url == "http://game.hng-group.com/settings.js" {
            // Transparently upgrade the legacy default URL still present in
            // older .env files and deployments.
            settings_url = "https://game.hng-group.com/settings.js".to_string();
        }
        validate_settings_url(&settings_url)?;
        let allowed_origin = non_empty("ALLOWED_ORIGIN").unwrap_or_else(|| "*".to_string());
        validate_allowed_origin(&allowed_origin)?;

        let hng_pass = non_empty("HNG_PASS").unwrap_or_default();
        if !hng_pass.is_ascii() {
            return Err(anyhow!(
                "HNG_PASS must be ASCII for H&G login compatibility"
            ));
        }

        // MIGRATE_DATABASE_URL is optional in server mode: Compose runs the
        // one-shot `migrate` service with the owner role, so the runtime
        // container can hold only the least-privilege app credentials.
        // Standalone deployments that still provide it keep the old
        // migrate-on-startup behavior.
        let migrate_database_url = non_empty("MIGRATE_DATABASE_URL").unwrap_or_default();
        let database_url = non_empty("DATABASE_URL")
            .or_else(|| non_empty("MIGRATE_DATABASE_URL"))
            .unwrap_or_default();

        let config = Self {
            database_url,
            migrate_database_url,
            valkey_url: non_empty("VALKEY_URL")
                .unwrap_or_else(|| "redis://valkey:6379".to_string()),
            hng_user: non_empty("HNG_USER").unwrap_or_default(),
            hng_pass,
            refresh_token: non_empty("REFRESH_TOKEN").unwrap_or_default(),
            cloudflare_api_token: non_empty("CLOUDFLARE_API_TOKEN"),
            settings_url,
            game_servers: non_empty("GAME_SERVERS"),
            irc_server: non_empty("IRC_SERVER"),
            allowed_origin,
            fetch_on_startup: env_bool("FETCH_ON_STARTUP", true),
            poller_enabled: env_bool("POLLER_ENABLED", true),
            db_write_interval_seconds: non_empty("DB_WRITE_INTERVAL_SECONDS")
                .and_then(|v| v.parse::<u64>().ok())
                .filter(|v| *v > 0)
                .unwrap_or(300),
            live_fallback_seconds: non_empty("LIVE_FALLBACK_SECONDS")
                .and_then(|v| v.parse::<u64>().ok())
                .filter(|v| *v > 0)
                .unwrap_or(300),
            war_details_interval_seconds: non_empty("WAR_DETAILS_INTERVAL_SECONDS")
                .and_then(|v| v.parse::<u64>().ok())
                .filter(|v| *v > 0)
                .unwrap_or(10),
            backup_enabled: env_bool("BACKUP_ENABLED", false),
            backup_cron: non_empty("BACKUP_CRON").unwrap_or_else(|| "0 0 3 * * *".to_string()),
            backup_dir: non_empty("BACKUP_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/backups")),
            backup_retention_days: non_empty("BACKUP_RETENTION_DAYS")
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(7),
            sample_retention_days: non_empty("SAMPLE_RETENTION_DAYS")
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(0),
            raw_snapshot_retention_days: non_empty("RAW_SNAPSHOT_RETENTION_DAYS")
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(30),
            alert_webhook_url: non_empty("ALERT_WEBHOOK_URL"),
            vapid_public_key: non_empty("VAPID_PUBLIC_KEY"),
            vapid_private_key: non_empty("VAPID_PRIVATE_KEY"),
            vapid_subject: non_empty("VAPID_SUBJECT"),
            prometheus_enabled: env_bool("PROMETHEUS_ENABLED", false),
            refresh_rate_limit_per_minute: non_empty("REFRESH_RATE_LIMIT_PER_MINUTE")
                .and_then(|v| v.parse::<u64>().ok())
                .filter(|v| *v > 0)
                .unwrap_or(10),
        };

        let missing = config.missing_required_values();
        if !missing.is_empty() {
            return Err(anyhow!(
                "Required environment variables are not set: {}",
                missing.join(", ")
            ));
        }
        Ok(config)
    }

    pub fn missing_required_values(&self) -> Vec<&'static str> {
        let mut missing = Vec::new();
        if self.database_url.is_empty() {
            missing.push("DATABASE_URL");
        }
        if self.hng_user.is_empty() {
            missing.push("HNG_USER");
        }
        if self.hng_pass.is_empty() {
            missing.push("HNG_PASS");
        }
        if self.refresh_token.is_empty() {
            missing.push("REFRESH_TOKEN");
        }
        missing
    }
}

#[derive(Serialize)]
pub struct Readiness {
    pub ok: bool,
    pub database: &'static str,
    pub valkey: &'static str,
}

fn validate_settings_url(raw: &str) -> Result<()> {
    let url =
        reqwest::Url::parse(raw).map_err(|e| anyhow!("SETTINGS_URL is not a valid URL: {e}"))?;
    let host = url
        .host_str()
        .ok_or_else(|| anyhow!("SETTINGS_URL must include a host"))?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(anyhow!("SETTINGS_URL must not include credentials"));
    }
    let loopback = matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]");
    match url.scheme() {
        "https" => Ok(()),
        "http" if loopback => Ok(()),
        "http" => Err(anyhow!(
            "SETTINGS_URL must use https:// (http is only allowed for loopback)"
        )),
        _ => Err(anyhow!("SETTINGS_URL must use https://")),
    }
}

fn validate_allowed_origin(raw: &str) -> Result<()> {
    if raw == "*" {
        return Ok(());
    }
    if raw.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(anyhow!("ALLOWED_ORIGIN contains invalid characters"));
    }
    let url = reqwest::Url::parse(raw)
        .map_err(|_| anyhow!("ALLOWED_ORIGIN must be a valid origin or *"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(anyhow!("ALLOWED_ORIGIN must use http:// or https://"));
    }
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || (url.path() != "/" && !url.path().is_empty())
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(anyhow!(
            "ALLOWED_ORIGIN must be an origin such as https://example.com"
        ));
    }
    axum::http::HeaderValue::from_str(raw)
        .map_err(|_| anyhow!("ALLOWED_ORIGIN is not a valid header value"))?;
    Ok(())
}

impl std::fmt::Debug for Config {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Config")
            .field("database_url", &"<redacted>")
            .field("migrate_database_url", &"<redacted>")
            .field("valkey_url", &"<redacted>")
            .field("hng_user", &self.hng_user)
            .field("hng_pass", &"<redacted>")
            .field("refresh_token", &"<redacted>")
            .field(
                "cloudflare_api_token",
                &self.cloudflare_api_token.as_ref().map(|_| "<redacted>"),
            )
            .field("settings_url", &self.settings_url)
            .field("game_servers", &self.game_servers)
            .field("irc_server", &self.irc_server)
            .field("allowed_origin", &self.allowed_origin)
            .field("fetch_on_startup", &self.fetch_on_startup)
            .field("poller_enabled", &self.poller_enabled)
            .field("db_write_interval_seconds", &self.db_write_interval_seconds)
            .field("live_fallback_seconds", &self.live_fallback_seconds)
            .field(
                "war_details_interval_seconds",
                &self.war_details_interval_seconds,
            )
            .field("backup_enabled", &self.backup_enabled)
            .field("backup_cron", &self.backup_cron)
            .field("backup_dir", &self.backup_dir)
            .field("backup_retention_days", &self.backup_retention_days)
            .field("sample_retention_days", &self.sample_retention_days)
            .field(
                "raw_snapshot_retention_days",
                &self.raw_snapshot_retention_days,
            )
            .field(
                "alert_webhook_url",
                &self.alert_webhook_url.as_ref().map(|_| "<redacted>"),
            )
            .field(
                "vapid_public_key",
                &self.vapid_public_key.as_ref().map(|_| "<set>"),
            )
            .field(
                "vapid_private_key",
                &self.vapid_private_key.as_ref().map(|_| "<redacted>"),
            )
            .field("vapid_subject", &self.vapid_subject)
            .finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_settings_urls() {
        assert!(validate_settings_url("https://game.hng-group.com/settings.js").is_ok());
        assert!(validate_settings_url("http://127.0.0.1:8080/settings.js").is_ok());
        assert!(validate_settings_url("http://game.hng-group.com/settings.js").is_err());
        assert!(validate_settings_url("https://user:pass@example.com/settings.js").is_err());
        assert!(validate_settings_url("ftp://example.com/settings.js").is_err());
    }

    #[test]
    fn validates_allowed_origins() {
        assert!(validate_allowed_origin("*").is_ok());
        assert!(validate_allowed_origin("https://stats.example.com").is_ok());
        assert!(validate_allowed_origin("http://localhost:8080").is_ok());
        assert!(validate_allowed_origin("https://example.com/path").is_err());
        assert!(validate_allowed_origin("not a url").is_err());
        assert!(validate_allowed_origin("https://example.com\r\n").is_err());
    }
}
