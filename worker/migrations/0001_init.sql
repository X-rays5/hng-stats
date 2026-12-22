-- H&G stats history.
-- One sample row per poll (every 5 minutes = 288 rows/day).
CREATE TABLE IF NOT EXISTS samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  captured_at INTEGER NOT NULL,
  ok INTEGER NOT NULL DEFAULT 1,
  error TEXT,

  server_time TEXT,
  server_version TEXT,
  total_online INTEGER,
  players_in_war INTEGER,
  irc_users INTEGER,
  irc_channels INTEGER,

  settings_ok INTEGER,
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
  war_infantry_count INTEGER,
  war_tank_count INTEGER,
  war_plane_count INTEGER,
  war_vehicle_count INTEGER,

  us_online INTEGER, de_online INTEGER, su_online INTEGER,
  us_war_players INTEGER, de_war_players INTEGER, su_war_players INTEGER,
  us_min_players INTEGER, de_min_players INTEGER, su_min_players INTEGER,
  us_max_players INTEGER, de_max_players INTEGER, su_max_players INTEGER,
  us_victory_points INTEGER, de_victory_points INTEGER, su_victory_points INTEGER,
  us_bonus INTEGER, de_bonus INTEGER, su_bonus INTEGER,
  us_battlefields INTEGER, de_battlefields INTEGER, su_battlefields INTEGER,
  us_battles_won INTEGER, de_battles_won INTEGER, su_battles_won INTEGER,
  us_battles_lost INTEGER, de_battles_lost INTEGER, su_battles_lost INTEGER,
  us_infantry_lost INTEGER, de_infantry_lost INTEGER, su_infantry_lost INTEGER,
  us_vehicles_lost INTEGER, de_vehicles_lost INTEGER, su_vehicles_lost INTEGER,
  us_tanks_lost INTEGER, de_tanks_lost INTEGER, su_tanks_lost INTEGER,
  us_planes_lost INTEGER, de_planes_lost INTEGER, su_planes_lost INTEGER,
  us_cp_infantry INTEGER, de_cp_infantry INTEGER, su_cp_infantry INTEGER,
  us_cp_armor INTEGER, de_cp_armor INTEGER, su_cp_armor INTEGER,
  us_cp_air INTEGER, de_cp_air INTEGER, su_cp_air INTEGER,

  raw_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_samples_captured_at ON samples(captured_at);

-- One row per probed server per poll (2 game + 1 IRC + 1 settings = ~4 rows/poll).
CREATE TABLE IF NOT EXISTS server_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  captured_at INTEGER NOT NULL,
  server_type TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  address TEXT NOT NULL,
  status TEXT NOT NULL,
  latency_ms INTEGER,
  version TEXT,
  server_time TEXT,
  online_players INTEGER,
  players_in_war INTEGER,
  irc_users INTEGER,
  irc_channels INTEGER,
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_server_samples_lookup
  ON server_samples (server_type, address, captured_at);

CREATE INDEX IF NOT EXISTS idx_server_samples_time
  ON server_samples (captured_at);
