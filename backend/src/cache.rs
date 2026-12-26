use anyhow::Result;
use redis::aio::ConnectionManager;
use redis::{AsyncCommands, Client};
use serde::Serialize;
use serde::de::DeserializeOwned;
use std::time::Duration;
use tokio::sync::Mutex;
use tokio::time::timeout;
use tracing::warn;

pub const LATEST_CACHE_KEY: &str = "hng-stats:latest:v1";
pub const STATUS_CACHE_KEY: &str = "hng-stats:status:latest:v1";
pub const GENERATION_KEY: &str = "hng-stats:generation:v1";
pub const EVENTS_CHANNEL: &str = "hng:events:stats-updated";
pub const CACHE_TTL_SECONDS: u64 = 600;
pub const CACHE_OP_TIMEOUT: Duration = Duration::from_millis(750);

pub struct Cache {
    url: String,
    manager: Mutex<Option<ConnectionManager>>,
    retry_after: std::sync::Mutex<Option<std::time::Instant>>,
}

impl Cache {
    pub fn new(url: String) -> Self {
        Self {
            url,
            manager: Mutex::new(None),
            retry_after: std::sync::Mutex::new(None),
        }
    }

    pub fn disabled() -> Self {
        Self {
            url: String::new(),
            manager: Mutex::new(None),
            retry_after: std::sync::Mutex::new(None),
        }
    }

    pub fn url(&self) -> &str {
        &self.url
    }

    fn circuit_open(&self) -> bool {
        if let Ok(guard) = self.retry_after.lock() {
            if let Some(until) = *guard {
                return std::time::Instant::now() < until;
            }
        }
        false
    }

    fn trip_circuit(&self) {
        if let Ok(mut guard) = self.retry_after.lock() {
            *guard = Some(std::time::Instant::now() + std::time::Duration::from_secs(5));
        }
    }

    fn close_circuit(&self) {
        if let Ok(mut guard) = self.retry_after.lock() {
            *guard = None;
        }
    }

    async fn connection(&self) -> Option<ConnectionManager> {
        if self.url.is_empty() || self.circuit_open() {
            return None;
        }
        let mut guard = self.manager.lock().await;
        if self.circuit_open() {
            return None;
        }
        if let Some(manager) = guard.as_ref() {
            return Some(manager.clone());
        }
        let client = match Client::open(self.url.clone()) {
            Ok(client) => client,
            Err(err) => {
                warn!(error = %err, "Invalid Valkey URL");
                self.trip_circuit();
                return None;
            }
        };
        match timeout(self.timeout(), ConnectionManager::new(client)).await {
            Ok(Ok(manager)) => {
                *guard = Some(manager.clone());
                self.close_circuit();
                Some(manager)
            }
            Ok(Err(err)) => {
                warn!(error = %err, "Failed to connect to Valkey");
                self.trip_circuit();
                None
            }
            Err(_) => {
                warn!("Valkey connect timed out");
                self.trip_circuit();
                None
            }
        }
    }

    fn timeout(&self) -> Duration {
        CACHE_OP_TIMEOUT
    }

    pub async fn get_string(&self, key: &str) -> Option<String> {
        let mut manager = self.connection().await?;
        match timeout(self.timeout(), manager.get::<_, Option<String>>(key)).await {
            Ok(Ok(value)) => value,
            Ok(Err(err)) => {
                warn!(key, error = %err, "Valkey get failed");
                None
            }
            Err(_) => {
                warn!(key, "Valkey get timed out");
                None
            }
        }
    }

    pub async fn get_json<T: DeserializeOwned>(&self, key: &str) -> Option<T> {
        let raw = self.get_string(key).await?;
        match serde_json::from_str::<T>(&raw) {
            Ok(value) => Some(value),
            Err(err) => {
                warn!(key, error = %err, "Valkey JSON parse failed");
                None
            }
        }
    }

    pub async fn put_string(&self, key: &str, value: &str, ttl_seconds: u64) {
        let Some(mut manager) = self.connection().await else {
            return;
        };
        let ttl = ttl_seconds.max(60);
        match timeout(self.timeout(), manager.set_ex::<_, _, ()>(key, value, ttl)).await {
            Ok(Ok(())) => {}
            Ok(Err(err)) => warn!(key, error = %err, "Valkey put failed"),
            Err(_) => warn!(key, "Valkey put timed out"),
        }
    }

    pub async fn put_json<T: Serialize>(&self, key: &str, value: &T, ttl_seconds: u64) {
        let Ok(raw) = serde_json::to_string(value) else {
            warn!(key, "Failed to serialize value for Valkey");
            return;
        };
        self.put_string(key, &raw, ttl_seconds).await;
    }

    pub async fn publish(&self, channel: &str, payload: &str) {
        let Some(mut manager) = self.connection().await else {
            return;
        };
        match timeout(
            self.timeout(),
            manager.publish::<_, _, i64>(channel, payload),
        )
        .await
        {
            Ok(Ok(_)) => {}
            Ok(Err(err)) => warn!(channel, error = %err, "Valkey publish failed"),
            Err(_) => warn!(channel, "Valkey publish timed out"),
        }
    }

    pub async fn bump_generation(&self) -> Option<u64> {
        let mut manager = self.connection().await?;
        match timeout(
            self.timeout(),
            manager.incr::<_, _, u64>(GENERATION_KEY, 1u64),
        )
        .await
        {
            Ok(Ok(value)) => Some(value),
            _ => None,
        }
    }

    pub async fn rate_limit_allow(
        &self,
        key: &str,
        window_secs: u64,
        max: u64,
    ) -> Result<bool, String> {
        let Some(mut manager) = self.connection().await else {
            return Err("valkey unavailable".to_string());
        };
        // Atomic increment + TTL so a partial failure cannot leave a key without expiry.
        const SCRIPT: &str = r#"
            local count = redis.call('INCR', KEYS[1])
            if count == 1 then
                redis.call('EXPIRE', KEYS[1], ARGV[1])
            end
            return count
        "#;
        let count: u64 = match timeout(
            self.timeout(),
            redis::cmd("EVAL")
                .arg(SCRIPT)
                .arg(1)
                .arg(key)
                .arg(window_secs)
                .query_async(&mut manager),
        )
        .await
        {
            Ok(Ok(value)) => value,
            Ok(Err(err)) => return Err(err.to_string()),
            Err(_) => return Err("rate limiter timed out".to_string()),
        };
        Ok(count <= max)
    }

    pub async fn ping(&self) -> Result<(), String> {
        let Some(mut manager) = self.connection().await else {
            return Err("valkey unavailable".to_string());
        };
        match timeout(
            self.timeout(),
            redis::cmd("PING").query_async::<String>(&mut manager),
        )
        .await
        {
            Ok(Ok(_)) => Ok(()),
            Ok(Err(err)) => Err(err.to_string()),
            Err(_) => Err("timeout".to_string()),
        }
    }
}
