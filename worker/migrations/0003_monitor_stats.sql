-- Extended war and MonitorLoadRequest telemetry.
-- Kept out of `samples` because D1 caps a table at 100 columns.
CREATE TABLE IF NOT EXISTS monitor_samples (
  captured_at INTEGER PRIMARY KEY,
  us_major_cities INTEGER,
  de_major_cities INTEGER,
  su_major_cities INTEGER,

  monitor_us_online INTEGER,
  monitor_de_online INTEGER,
  monitor_su_online INTEGER,
  monitor_queue_size INTEGER,
  concurrent_sessions INTEGER,
  action_sessions INTEGER,
  lobby_sessions INTEGER,

  total_skirmish_missions INTEGER,
  active_skirmish_missions INTEGER,
  total_assault_missions INTEGER,
  active_assault_missions INTEGER,

  monitor_hosting_centers INTEGER,
  action_capacity_free INTEGER,
  action_capacity_busy INTEGER,
  action_capacity_reserved INTEGER,
  action_running_servers INTEGER,
  action_players INTEGER,

  waiting_entries INTEGER,
  waiting_count INTEGER,
  avg_waiting_time REAL,
  peak_waiting_time REAL,

  auto_open_training INTEGER,
  auto_running_training INTEGER,
  auto_open_capture_infantry INTEGER,
  auto_running_capture_infantry INTEGER,
  auto_open_capture_tanks INTEGER,
  auto_running_capture_tanks INTEGER,
  auto_open_capture_combined INTEGER,
  auto_running_capture_combined INTEGER,
  auto_open_assault_small INTEGER,
  auto_running_assault_small INTEGER,
  auto_open_assault INTEGER,
  auto_running_assault INTEGER,

  avg_gold_available REAL,
  avg_credits_available REAL,
  avg_warfunds_available REAL,
  median_gold_available REAL,
  median_credits_available REAL,
  median_warfunds_available REAL
);

CREATE INDEX IF NOT EXISTS idx_monitor_samples_captured_at ON monitor_samples(captured_at);
