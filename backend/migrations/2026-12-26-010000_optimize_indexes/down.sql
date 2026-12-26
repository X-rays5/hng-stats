DROP INDEX IF EXISTS idx_server_samples_address_time;
DROP INDEX IF EXISTS idx_samples_war_captured_at;

CREATE INDEX idx_samples_captured_at ON samples(captured_at);
CREATE INDEX idx_monitor_samples_captured_at ON monitor_samples(captured_at);
CREATE INDEX idx_war_map_frames_war_time ON war_map_frames(war_id, captured_at);
CREATE INDEX idx_push_subscriptions_war_state ON push_subscriptions(war_id, state);
CREATE INDEX idx_push_subscriptions_endpoint ON push_subscriptions(endpoint);
CREATE INDEX idx_server_samples_lookup ON server_samples(server_type, address, captured_at);
