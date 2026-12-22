-- Previous waiting aggregates summed per-hosting-center queue entries, inflating counts by ~8-10x.
-- Clear old waiting values so charts do not mix corrected and inflated samples.
UPDATE monitor_samples
SET waiting_entries = NULL,
    waiting_count = NULL,
    avg_waiting_time = NULL,
    peak_waiting_time = NULL;
