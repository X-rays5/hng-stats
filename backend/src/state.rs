use std::collections::HashMap;
use std::sync::{Arc, Mutex as StdMutex};
use tokio::sync::{Mutex, Semaphore};
use tokio_util::sync::CancellationToken;

use crate::cache::Cache;
use crate::config::Config;
use crate::db::DbPool;
use crate::events::EventBus;
use crate::hng::client::HngSession;
use crate::live::LiveHandle;
use crate::metrics::Metrics;
use crate::push::PushClient;

#[derive(Clone)]
pub struct AppState {
    pub pool: DbPool,
    pub cache: Arc<Cache>,
    pub config: Arc<Config>,
    pub http_client: Arc<reqwest::Client>,
    pub events: EventBus,
    pub poll_guard: Arc<Mutex<()>>,
    pub hng_session: Arc<Mutex<Option<HngSession>>>,
    pub shutdown: CancellationToken,
    pub metrics: Arc<Metrics>,
    pub live: Option<Arc<LiveHandle>>,
    pub push: Option<Arc<PushClient>>,
    pub sse_slots: Arc<Semaphore>,
    pub sse_by_client: Arc<StdMutex<HashMap<String, usize>>>,
    pub query_slots: Arc<Semaphore>,
}
