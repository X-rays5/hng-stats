use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Default)]
pub struct Metrics {
    pub polls_total: AtomicU64,
    pub poll_failures_total: AtomicU64,
    pub refresh_requests_total: AtomicU64,
    pub refresh_rate_limited_total: AtomicU64,
    pub cache_hits_total: AtomicU64,
    pub cache_misses_total: AtomicU64,
    pub sse_clients: AtomicU64,
}

impl Metrics {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn inc(counter: &AtomicU64) {
        counter.fetch_add(1, Ordering::Relaxed);
    }

    pub fn render(&self) -> String {
        let mut out = String::new();
        out.push_str(
            "# HELP hng_polls_total Total poll attempts\n# TYPE hng_polls_total counter\n",
        );
        out.push_str(&format!(
            "hng_polls_total {}\n",
            self.polls_total.load(Ordering::Relaxed)
        ));
        out.push_str("# HELP hng_poll_failures_total Poll attempts that completed with an error\n# TYPE hng_poll_failures_total counter\n");
        out.push_str(&format!(
            "hng_poll_failures_total {}\n",
            self.poll_failures_total.load(Ordering::Relaxed)
        ));
        out.push_str("# HELP hng_refresh_requests_total Manual refresh requests\n# TYPE hng_refresh_requests_total counter\n");
        out.push_str(&format!(
            "hng_refresh_requests_total {}\n",
            self.refresh_requests_total.load(Ordering::Relaxed)
        ));
        out.push_str("# HELP hng_refresh_rate_limited_total Manual refresh requests rejected by rate limiter\n# TYPE hng_refresh_rate_limited_total counter\n");
        out.push_str(&format!(
            "hng_refresh_rate_limited_total {}\n",
            self.refresh_rate_limited_total.load(Ordering::Relaxed)
        ));
        out.push_str(
            "# HELP hng_cache_hits_total API cache hits\n# TYPE hng_cache_hits_total counter\n",
        );
        out.push_str(&format!(
            "hng_cache_hits_total {}\n",
            self.cache_hits_total.load(Ordering::Relaxed)
        ));
        out.push_str("# HELP hng_cache_misses_total API cache misses\n# TYPE hng_cache_misses_total counter\n");
        out.push_str(&format!(
            "hng_cache_misses_total {}\n",
            self.cache_misses_total.load(Ordering::Relaxed)
        ));
        out.push_str("# HELP hng_sse_clients Current SSE clients\n# TYPE hng_sse_clients gauge\n");
        out.push_str(&format!(
            "hng_sse_clients {}\n",
            self.sse_clients.load(Ordering::Relaxed)
        ));
        out
    }
}

pub struct SseClientGuard {
    metrics: Arc<Metrics>,
}

impl SseClientGuard {
    pub fn new(metrics: Arc<Metrics>) -> Self {
        metrics.sse_clients.fetch_add(1, Ordering::Relaxed);
        Self { metrics }
    }
}

impl Drop for SseClientGuard {
    fn drop(&mut self) {
        self.metrics.sse_clients.fetch_sub(1, Ordering::Relaxed);
    }
}
