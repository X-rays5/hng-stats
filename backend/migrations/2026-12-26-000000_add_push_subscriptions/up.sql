CREATE TABLE push_subscriptions (
    id BIGSERIAL PRIMARY KEY,
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    battlefield_id TEXT NOT NULL,
    battlefield_name TEXT NOT NULL,
    war_id TEXT,
    state TEXT NOT NULL DEFAULT 'starting',
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    UNIQUE (endpoint, battlefield_id)
);

CREATE INDEX idx_push_subscriptions_war_state ON push_subscriptions(war_id, state);
CREATE INDEX idx_push_subscriptions_endpoint ON push_subscriptions(endpoint);
