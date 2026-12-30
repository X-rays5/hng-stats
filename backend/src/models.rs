use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServerAddress {
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameServerInfo {
    #[serde(default)]
    pub servertime: String,
    #[serde(default)]
    pub players_in_war: i64,
    #[serde(default)]
    pub onlineplayers: i64,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub metrics_url: String,
    #[serde(default)]
    pub redshift_url: String,
    #[serde(default)]
    pub engage_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FactionStats {
    pub faction_id: String,
    pub faction_template_id: i64,
    pub faction_tag: String,
    pub victory_points: i64,
    pub player_count: i64,
    pub min_player_count: i64,
    pub max_player_count: i64,
    pub player_online_count_from_game: i64,
    pub irc_online: Option<i64>,
    pub bonus: i64,
    pub command_points_infantry: i64,
    pub command_points_armor: i64,
    pub command_points_air: i64,
    pub battlefields_controlled: i64,
    pub battles_won: i64,
    pub battles_lost: i64,
    pub infantry_lost: i64,
    pub vehicles_lost: i64,
    pub tanks_lost: i64,
    pub planes_lost: i64,
    pub owned_major_cities: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WarStats {
    pub id: String,
    pub name: String,
    pub wartime: String,
    pub points_needed_for_victory: i64,
    pub winning_faction_id: String,
    pub battlefield_count: i64,
    pub assault_team_count: i64,
    pub player_count: i64,
    pub general_count: i64,
    pub infantry_count: i64,
    pub tank_count: i64,
    pub plane_count: i64,
    pub vehicle_count: i64,
    pub sequel_war_id: String,
    pub factions: Vec<FactionStats>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub begin_time_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_time_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub day_cycle_time_scale: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct IrcStats {
    pub total_users: Option<i64>,
    pub channels_formed: Option<i64>,
    pub channel_counts: HashMap<String, i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ServerDetails {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub free: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub busy: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reserved: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub running_servers: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub players: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ServerStatusSample {
    #[serde(rename = "type")]
    pub server_type: String,
    pub host: String,
    pub port: u16,
    pub address: String,
    pub label: Option<String>,
    pub status: String,
    pub latency_ms: Option<i64>,
    pub ip: Option<String>,
    pub country: Option<String>,
    pub country_code: Option<String>,
    pub isp: Option<String>,
    pub version: Option<String>,
    pub server_time: Option<String>,
    pub online_players: Option<i64>,
    pub players_in_war: Option<i64>,
    pub irc_users: Option<i64>,
    pub irc_channels: Option<i64>,
    pub http_status: Option<i64>,
    pub details: Option<ServerDetails>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MonitorWarFaction {
    pub faction_template_id: i64,
    pub players_online: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MonitorResource {
    pub faction_template_id: i64,
    pub army_resource_category_id: String,
    pub count: i64,
    pub hq: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MonitorWarSummary {
    pub name: String,
    pub factions: Vec<MonitorWarFaction>,
    pub resources: Vec<MonitorResource>,
    pub total_skirmish_missions: i64,
    pub active_skirmish_missions: i64,
    pub total_assault_missions: i64,
    pub active_assault_missions: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MonitorAutoGeneratedSummary {
    pub open_training_missions: i64,
    pub running_training_missions: i64,
    pub open_capture_hold_infantry_missions: i64,
    pub running_capture_hold_infantry_missions: i64,
    pub open_capture_hold_tanks_missions: i64,
    pub running_capture_hold_tanks_missions: i64,
    pub open_capture_hold_combined_missions: i64,
    pub running_capture_hold_combined_missions: i64,
    pub open_assault_small_missions: i64,
    pub running_assault_small_missions: i64,
    pub open_assault_missions: i64,
    pub running_assault_missions: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MonitorCurrencySummary {
    pub avg_gold_available: i64,
    pub avg_credits_available: i64,
    pub avg_warfunds_available: i64,
    pub median_gold_available: i64,
    pub median_credits_available: i64,
    pub median_warfunds_available: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MonitorHostingSummary {
    pub centers: i64,
    pub free: i64,
    pub busy: i64,
    pub reserved: i64,
    pub running_servers: i64,
    pub players: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MonitorWaitingSummary {
    pub entries: i64,
    pub count: i64,
    pub avg_wait: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MonitorSnapshot {
    pub players_in_queue: i64,
    pub sessions: i64,
    pub action_sessions: i64,
    pub lobby_sessions: i64,
    pub wars: Vec<MonitorWarSummary>,
    pub hosting: MonitorHostingSummary,
    pub waiting: MonitorWaitingSummary,
    pub auto_generated: Option<MonitorAutoGeneratedSummary>,
    pub currency: Option<MonitorCurrencySummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredServers {
    pub game_servers: Vec<String>,
    pub irc_servers: Vec<String>,
    pub file_servers: Vec<String>,
    pub web_servers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WarMapBattlefield {
    pub battlefield_id: String,
    pub faction_template_id: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WarMapActionGame {
    pub battlefield_id: String,
    pub players: i64,
    pub ending: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WarMapSupplyLine {
    pub supply_line_id: String,
    pub faction_template_id: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WarMapAssaultTeamCount {
    pub command_node_template_id: i64,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WarMapResourceCount {
    pub army_resource_category_id: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WarMapFactionResources {
    pub faction_template_id: i64,
    #[serde(default)]
    pub assault_team_count: i64,
    #[serde(default)]
    pub assault_teams: Vec<WarMapAssaultTeamCount>,
    #[serde(default)]
    pub resources: Vec<WarMapResourceCount>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WarMapBattleLine {
    pub access_point_template_id: String,
    #[serde(default)]
    pub resources: Vec<WarMapFactionResources>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WarMapBattleResources {
    pub battlefield_id: String,
    pub resources: Vec<WarMapFactionResources>,
    #[serde(default)]
    pub lines: Vec<WarMapBattleLine>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub start: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub activation_time_stamp: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_time_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activation_time_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WarMapSkirmish {
    pub battle_id: String,
    pub supply_line_id: String,
    pub position: f64,
    #[serde(default)]
    pub excluded_faction_template_id: i64,
    #[serde(default)]
    pub resources: Vec<WarMapFactionResources>,
    /// Players currently on an action server for this skirmish (0 when none).
    #[serde(default)]
    pub players: i64,
    /// True when the skirmish action game has entered its ending phase.
    #[serde(default)]
    pub ending: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub start: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub activation_time_stamp: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_time_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activation_time_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WarMapSnapshot {
    pub battlefields: Vec<WarMapBattlefield>,
    #[serde(default)]
    pub supply_lines: Vec<WarMapSupplyLine>,
    pub active_battles: Vec<String>,
    #[serde(default)]
    pub battle_resources: Vec<WarMapBattleResources>,
    #[serde(default)]
    pub skirmishes: Vec<WarMapSkirmish>,
    pub action_games: Vec<WarMapActionGame>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub captured_at: i64,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub discovered: DiscoveredServers,
    pub server: Option<GameServerInfo>,
    pub total_online: Option<i64>,
    pub players_in_war: Option<i64>,
    pub irc: IrcStats,
    pub wars: Vec<WarStats>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub monitor: Option<MonitorSnapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub war_map: Option<WarMapSnapshot>,
    pub servers: Vec<ServerStatusSample>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryResponse {
    pub from: i64,
    pub to: i64,
    pub bucket_ms: i64,
    pub rows: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WarHistorySummary {
    pub war_id: String,
    pub war_name: Option<String>,
    pub wartime: Option<String>,
    pub first_seen: i64,
    pub last_seen: i64,
    pub sample_count: i64,
    pub points_needed_for_victory: Option<i64>,
    pub winning_faction_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub player_count: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub infantry_count: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vehicle_count: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tank_count: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plane_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WarHistoryListResponse {
    pub wars: Vec<WarHistorySummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WarHistoryResponse {
    pub war_id: String,
    pub from: i64,
    pub to: i64,
    pub bucket_ms: i64,
    pub rows: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WarMapHistoryFrame {
    pub captured_at: i64,
    pub war_map: WarMapSnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WarMapHistoryResponse {
    pub war_id: String,
    pub interval_ms: i64,
    pub first_hour_interval_ms: i64,
    pub first_hour_ms: i64,
    pub frames: Vec<WarMapHistoryFrame>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ServerSampleRow {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<i64>,
    pub captured_at: i64,
    pub server_type: String,
    pub host: String,
    pub port: i64,
    pub address: String,
    pub label: Option<String>,
    pub status: String,
    pub latency_ms: Option<i64>,
    pub ip: Option<String>,
    pub country: Option<String>,
    pub country_code: Option<String>,
    pub isp: Option<String>,
    pub version: Option<String>,
    pub server_time: Option<String>,
    pub online_players: Option<i64>,
    pub players_in_war: Option<i64>,
    pub irc_users: Option<i64>,
    pub irc_channels: Option<i64>,
    pub http_status: Option<i64>,
    pub details: Option<Value>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StatusSummary {
    pub game_servers_total: i64,
    pub game_servers_up: i64,
    pub chat_servers_total: i64,
    pub chat_servers_up: i64,
    pub file_servers_total: i64,
    pub file_servers_up: i64,
    pub action_servers_total: i64,
    pub action_servers_up: i64,
    pub web_servers_total: i64,
    pub web_servers_up: i64,
    pub settings_ok: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StatusLatest {
    pub captured_at: Option<i64>,
    pub overall_status: String,
    pub summary: StatusSummary,
    pub servers: Vec<ServerSampleRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StatusTrendCategory {
    pub samples: i64,
    pub up: i64,
    pub uptime_pct: Option<f64>,
    pub avg_latency_ms: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusTrendPoint {
    pub ts: i64,
    pub samples: i64,
    pub up: i64,
    pub uptime_pct: Option<f64>,
    pub avg_latency_ms: Option<f64>,
    pub categories: HashMap<String, StatusTrendCategory>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusTrendHttpStatus {
    pub status: i64,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusTrendServer {
    pub server_type: String,
    pub category: String,
    pub host: String,
    pub port: i64,
    pub address: String,
    pub label: Option<String>,
    pub country: Option<String>,
    pub country_code: Option<String>,
    pub ip: Option<String>,
    pub samples: i64,
    pub up_samples: i64,
    pub degraded_samples: i64,
    pub down_samples: i64,
    pub uptime_pct: f64,
    pub avg_latency_ms: Option<f64>,
    pub min_latency_ms: Option<f64>,
    pub max_latency_ms: Option<f64>,
    pub http_statuses: Vec<StatusTrendHttpStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusTrends {
    pub from: i64,
    pub to: i64,
    pub bucket_ms: i64,
    pub points: Vec<StatusTrendPoint>,
    pub servers: Vec<StatusTrendServer>,
}

pub fn empty_status_trend_categories() -> HashMap<String, StatusTrendCategory> {
    let mut categories = HashMap::new();
    for key in ["game", "chat", "file", "action", "web"] {
        categories.insert(key.to_string(), StatusTrendCategory::default());
    }
    categories
}
