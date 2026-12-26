-- Make periodic war-map frame insertion idempotent and concurrency safe.
-- Each frame belongs to one time bucket per war; existing frames are treated as
-- their own bucket representative so the unique index can be built safely on
-- upgraded deployments.
ALTER TABLE war_map_frames ADD COLUMN IF NOT EXISTS bucket_start BIGINT;

UPDATE war_map_frames
SET bucket_start = captured_at
WHERE bucket_start IS NULL;

ALTER TABLE war_map_frames ALTER COLUMN bucket_start SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_war_map_frames_war_bucket
    ON war_map_frames(war_id, bucket_start);
