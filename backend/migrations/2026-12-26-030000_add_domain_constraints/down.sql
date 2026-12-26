ALTER TABLE push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_state_check;
ALTER TABLE server_samples DROP CONSTRAINT IF EXISTS server_samples_server_type_check;
ALTER TABLE server_samples DROP CONSTRAINT IF EXISTS server_samples_status_check;
ALTER TABLE sample_raw_snapshots DROP CONSTRAINT IF EXISTS sample_raw_snapshots_ok_check;
ALTER TABLE samples DROP CONSTRAINT IF EXISTS samples_settings_ok_check;
ALTER TABLE samples DROP CONSTRAINT IF EXISTS samples_ok_check;
