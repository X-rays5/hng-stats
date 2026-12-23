use futures::StreamExt;
use redis::{AsyncCommands, Client};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio::sync::broadcast;
use tracing::{info, warn};

use crate::cache::EVENTS_CHANNEL;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsEvent {
    pub captured_at: i64,
    pub ok: bool,
}

#[derive(Clone)]
pub struct EventBus {
    tx: broadcast::Sender<StatsEvent>,
}

impl EventBus {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(128);
        Self { tx }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<StatsEvent> {
        self.tx.subscribe()
    }

    pub fn publish(&self, event: StatsEvent) {
        let _ = self.tx.send(event);
    }

    pub async fn publish_everywhere(&self, cache: &crate::cache::Cache, event: StatsEvent) {
        self.publish(event.clone());
        if let Ok(payload) = serde_json::to_string(&event) {
            cache.publish(EVENTS_CHANNEL, &payload).await;
        }
    }
}

impl Default for EventBus {
    fn default() -> Self {
        Self::new()
    }
}

/// Dedicated supervised Valkey Pub/Sub connection so cache operations can't block live events.
pub fn spawn_valkey_subscriber(
    url: String,
    bus: EventBus,
    shutdown: tokio_util::sync::CancellationToken,
) {
    tokio::spawn(async move {
        let client = match Client::open(url) {
            Ok(client) => client,
            Err(err) => {
                warn!(error = %err, "Invalid Valkey Pub/Sub URL; live updates use local broadcast only");
                return;
            }
        };
        let mut backoff = Duration::from_secs(1);
        loop {
            if shutdown.is_cancelled() {
                break;
            }
            let result: anyhow::Result<()> = async {
                let mut pubsub = client.get_async_pubsub().await?;
                pubsub.subscribe(EVENTS_CHANNEL).await?;
                info!("Subscribed to Valkey Pub/Sub channel {EVENTS_CHANNEL}");
                backoff = Duration::from_secs(1);
                let mut stream = pubsub.on_message();
                loop {
                    tokio::select! {
                        _ = shutdown.cancelled() => return Ok(()),
                        msg = stream.next() => {
                            match msg {
                                Some(message) => {
                                    let payload: String = message.get_payload()?;
                                    if let Ok(event) = serde_json::from_str::<StatsEvent>(&payload) {
                                        bus.publish(event);
                                    }
                                }
                                None => return Err(anyhow::anyhow!("Valkey Pub/Sub stream ended")),
                            }
                        }
                    }
                }
            }
            .await;
            if let Err(err) = result {
                warn!(error = %err, "Valkey Pub/Sub subscriber error; reconnecting");
            }
            tokio::select! {
                _ = shutdown.cancelled() => break,
                _ = tokio::time::sleep(backoff) => {}
            }
            backoff = (backoff * 2).min(Duration::from_secs(30));
        }
    });
}
