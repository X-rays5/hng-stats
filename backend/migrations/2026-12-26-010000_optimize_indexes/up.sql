-- Remove indexes that duplicate primary-key/unique indexes or are unused by
-- current queries, and add indexes for the hot war/history/server lookups.

DROP INDEX IF EXISTS idx_samples_captured_at;
DROP INDEX IF EXISTS idx_monitor_samples_captured_at;
DROP INDEX IF EXISTS idx_war_map_frames_war_time;
DROP INDEX IF EXISTS idx_push_subscriptions_endpoint;
DROP INDEX IF EXISTS idx_push_subscriptions_war_state;
DROP INDEX IF EXISTS idx_server_samples_lookup;

CREATE INDEX IF NOT EXISTS idx_samples_war_captured_at
    ON samples(war_id, captured_at)
    WHERE ok = 1 AND war_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_server_samples_address_time
    ON server_samples(address, captured_at);
