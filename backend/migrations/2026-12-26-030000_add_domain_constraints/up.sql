-- Add lightweight domain constraints without failing startup on legacy rows.
-- Constraints are added NOT VALID so new writes are checked immediately, then
-- validated only when existing data is already clean. VALIDATE takes a weak
-- lock that does not block reads or writes.

ALTER TABLE samples
    ADD CONSTRAINT samples_ok_check CHECK (ok IN (0, 1)) NOT VALID;
ALTER TABLE samples
    ADD CONSTRAINT samples_settings_ok_check
    CHECK (settings_ok IS NULL OR settings_ok IN (0, 1)) NOT VALID;
ALTER TABLE sample_raw_snapshots
    ADD CONSTRAINT sample_raw_snapshots_ok_check CHECK (ok IN (0, 1)) NOT VALID;
ALTER TABLE server_samples
    ADD CONSTRAINT server_samples_status_check
    CHECK (status IN ('up', 'degraded', 'down')) NOT VALID;
ALTER TABLE server_samples
    ADD CONSTRAINT server_samples_server_type_check
    CHECK (server_type IN ('game', 'chat', 'irc', 'action', 'settings', 'file', 'web')) NOT VALID;
ALTER TABLE push_subscriptions
    ADD CONSTRAINT push_subscriptions_state_check
    CHECK (state IN ('starting', 'running', 'ending', 'ended')) NOT VALID;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM samples WHERE ok NOT IN (0, 1)) THEN
        EXECUTE 'ALTER TABLE samples VALIDATE CONSTRAINT samples_ok_check';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM samples
        WHERE settings_ok IS NOT NULL AND settings_ok NOT IN (0, 1)
    ) THEN
        EXECUTE 'ALTER TABLE samples VALIDATE CONSTRAINT samples_settings_ok_check';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM sample_raw_snapshots WHERE ok NOT IN (0, 1)) THEN
        EXECUTE 'ALTER TABLE sample_raw_snapshots VALIDATE CONSTRAINT sample_raw_snapshots_ok_check';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM server_samples WHERE status NOT IN ('up', 'degraded', 'down')
    ) THEN
        EXECUTE 'ALTER TABLE server_samples VALIDATE CONSTRAINT server_samples_status_check';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM server_samples
        WHERE server_type NOT IN ('game', 'chat', 'irc', 'action', 'settings', 'file', 'web')
    ) THEN
        EXECUTE 'ALTER TABLE server_samples VALIDATE CONSTRAINT server_samples_server_type_check';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM push_subscriptions
        WHERE state NOT IN ('starting', 'running', 'ending', 'ended')
    ) THEN
        EXECUTE 'ALTER TABLE push_subscriptions VALIDATE CONSTRAINT push_subscriptions_state_check';
    END IF;
END $$;
