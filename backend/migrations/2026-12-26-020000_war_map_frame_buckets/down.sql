DROP INDEX IF EXISTS uq_war_map_frames_war_bucket;
ALTER TABLE war_map_frames DROP COLUMN IF EXISTS bucket_start;
