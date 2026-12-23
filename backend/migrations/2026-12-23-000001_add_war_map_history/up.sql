-- Compact, permanent war-map evolution frames. Periodic frames are stored at
-- hourly resolution; the latest frame is upserted on every poll and kept until
-- the war ends, so the first and last map state are always preserved even when
-- raw snapshots are pruned.
CREATE TABLE war_map_frames (
    war_id TEXT NOT NULL,
    captured_at BIGINT NOT NULL,
    war_map JSONB NOT NULL,
    PRIMARY KEY (war_id, captured_at)
);

CREATE INDEX idx_war_map_frames_war_time ON war_map_frames(war_id, captured_at);

CREATE TABLE war_map_latest (
    war_id TEXT PRIMARY KEY,
    captured_at BIGINT NOT NULL,
    war_map JSONB NOT NULL
);
