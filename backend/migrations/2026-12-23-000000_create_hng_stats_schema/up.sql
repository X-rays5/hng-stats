CREATE TABLE samples (
    id BIGSERIAL PRIMARY KEY,
    captured_at BIGINT NOT NULL UNIQUE,
    ok SMALLINT NOT NULL DEFAULT 1,
    error TEXT,

    server_time TEXT,
    server_version TEXT,
    total_online INTEGER,
    players_in_war INTEGER,
    irc_users INTEGER,
    irc_channels INTEGER,

    settings_ok SMALLINT,
    game_servers_total INTEGER,
    game_servers_up INTEGER,
    irc_servers_total INTEGER,
    irc_servers_up INTEGER,

    war_id TEXT,
    war_name TEXT,
    war_wartime TEXT,
    war_points_needed INTEGER,
    war_winning_faction_id TEXT,
    war_battlefield_count INTEGER,
    war_assault_team_count INTEGER,
    war_player_count INTEGER,
    war_general_count INTEGER,
    war_infantry_count BIGINT,
    war_tank_count BIGINT,
    war_plane_count BIGINT,
    war_vehicle_count BIGINT,

    us_online INTEGER,
    de_online INTEGER,
    su_online INTEGER,
    us_war_players INTEGER,
    de_war_players INTEGER,
    su_war_players INTEGER,
    us_min_players INTEGER,
    de_min_players INTEGER,
    su_min_players INTEGER,
    us_max_players INTEGER,
    de_max_players INTEGER,
    su_max_players INTEGER,
    us_victory_points INTEGER,
    de_victory_points INTEGER,
    su_victory_points INTEGER,
    us_bonus INTEGER,
    de_bonus INTEGER,
    su_bonus INTEGER,
    us_battlefields INTEGER,
    de_battlefields INTEGER,
    su_battlefields INTEGER,
    us_battles_won BIGINT,
    de_battles_won BIGINT,
    su_battles_won BIGINT,
    us_battles_lost BIGINT,
    de_battles_lost BIGINT,
    su_battles_lost BIGINT,
    us_infantry_lost BIGINT,
    de_infantry_lost BIGINT,
    su_infantry_lost BIGINT,
    us_vehicles_lost BIGINT,
    de_vehicles_lost BIGINT,
    su_vehicles_lost BIGINT,
    us_tanks_lost BIGINT,
    de_tanks_lost BIGINT,
    su_tanks_lost BIGINT,
    us_planes_lost BIGINT,
    de_planes_lost BIGINT,
    su_planes_lost BIGINT,
    us_cp_infantry INTEGER,
    de_cp_infantry INTEGER,
    su_cp_infantry INTEGER,
    us_cp_armor INTEGER,
    de_cp_armor INTEGER,
    su_cp_armor INTEGER,
    us_cp_air INTEGER,
    de_cp_air INTEGER,
    su_cp_air INTEGER
);

CREATE INDEX idx_samples_captured_at ON samples(captured_at);

CREATE TABLE sample_raw_snapshots (
    captured_at BIGINT PRIMARY KEY,
    ok SMALLINT NOT NULL DEFAULT 1,
    raw_json JSONB NOT NULL
);

CREATE INDEX idx_sample_raw_snapshots_ok ON sample_raw_snapshots(ok, captured_at DESC);

CREATE TABLE monitor_samples (
    captured_at BIGINT PRIMARY KEY,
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
    avg_waiting_time DOUBLE PRECISION,
    peak_waiting_time DOUBLE PRECISION,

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

    avg_gold_available DOUBLE PRECISION,
    avg_credits_available DOUBLE PRECISION,
    avg_warfunds_available DOUBLE PRECISION,
    median_gold_available DOUBLE PRECISION,
    median_credits_available DOUBLE PRECISION,
    median_warfunds_available DOUBLE PRECISION
);

CREATE INDEX idx_monitor_samples_captured_at ON monitor_samples(captured_at);

CREATE TABLE server_samples (
    id BIGSERIAL PRIMARY KEY,
    captured_at BIGINT NOT NULL,
    server_type TEXT NOT NULL,
    host TEXT NOT NULL,
    port INTEGER NOT NULL,
    address TEXT NOT NULL,
    label TEXT,
    status TEXT NOT NULL,
    latency_ms INTEGER,
    ip TEXT,
    country TEXT,
    country_code TEXT,
    isp TEXT,
    version TEXT,
    server_time TEXT,
    online_players INTEGER,
    players_in_war INTEGER,
    irc_users INTEGER,
    irc_channels INTEGER,
    http_status INTEGER,
    details_json JSONB,
    error TEXT
);

CREATE INDEX idx_server_samples_time ON server_samples(captured_at);
CREATE INDEX idx_server_samples_lookup ON server_samples(server_type, address, captured_at);
