use anyhow::{Context, Result, anyhow, bail};
use diesel::prelude::*;
use diesel::sql_types::{BigInt, Double, Integer, Jsonb, Nullable, SmallInt, Text};
use diesel_async::pooled_connection::AsyncDieselConnectionManager;
use diesel_async::pooled_connection::deadpool::Pool;
use diesel_async::{AsyncConnection, AsyncPgConnection, RunQueryDsl};
use diesel_migrations::{EmbeddedMigrations, MigrationHarness, embed_migrations};
use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::ops::{Deref, DerefMut};
use tracing::{info, warn};

use crate::cache::Cache;
use crate::hng::client::MonitorHostingCenter;
use crate::models::{
    FactionStats, HistoryResponse, MonitorSnapshot, ServerSampleRow, Snapshot, StatusLatest,
    StatusSummary, StatusTrendCategory, StatusTrendHttpStatus, StatusTrendPoint, StatusTrendServer,
    StatusTrends, WarHistorySummary, WarMapHistoryFrame, WarMapHistoryResponse, WarMapSnapshot,
    WarStats, empty_status_trend_categories,
};
use crate::settings::{LastDiscovered, parse_server_list};

pub const DIESEL_MIGRATIONS: EmbeddedMigrations = embed_migrations!("migrations");
pub const WAR_MAP_FRAME_INTERVAL_MS: i64 = 60 * 60 * 1000;
pub const WAR_MAP_FIRST_HOUR_MS: i64 = 60 * 60 * 1000;
pub const WAR_MAP_FIRST_HOUR_INTERVAL_MS: i64 = 5 * 60 * 1000;

fn war_first_hour_from_metadata(war: &WarStats, captured_at: i64) -> Option<bool> {
    let begin_ms = war.begin_time_ms?;
    let scale = war
        .day_cycle_time_scale
        .filter(|value| value.is_finite() && *value > 0.0)
        .unwrap_or(1.0);
    let finished = !war.winning_faction_id.is_empty() && war.winning_faction_id != "0";
    let reference_ms = if finished {
        war.end_time_ms
            .filter(|end| *end >= begin_ms)
            .unwrap_or(captured_at)
    } else {
        captured_at
    };
    let elapsed_game_ms = (reference_ms - begin_ms).max(0) as f64 * scale;
    Some(elapsed_game_ms < WAR_MAP_FIRST_HOUR_MS as f64)
}

fn war_map_frame_interval_ms(
    war: Option<&WarStats>,
    first_seen: Option<i64>,
    captured_at: i64,
) -> i64 {
    if let Some(first_hour) = war.and_then(|war| war_first_hour_from_metadata(war, captured_at)) {
        return if first_hour {
            WAR_MAP_FIRST_HOUR_INTERVAL_MS
        } else {
            WAR_MAP_FRAME_INTERVAL_MS
        };
    }
    let first_seen = first_seen.unwrap_or(captured_at);
    if captured_at < first_seen.saturating_add(WAR_MAP_FIRST_HOUR_MS) {
        WAR_MAP_FIRST_HOUR_INTERVAL_MS
    } else {
        WAR_MAP_FRAME_INTERVAL_MS
    }
}

fn war_map_frame_bucket(captured_at: i64, interval_ms: i64) -> (i64, i64) {
    let bucket_start = captured_at - captured_at.rem_euclid(interval_ms);
    (bucket_start, bucket_start + interval_ms)
}

pub type DbPool = Pool<AsyncPgConnection>;
pub type DbConnection = diesel_async::pooled_connection::deadpool::Object<AsyncPgConnection>;

pub const SAMPLE_COLUMNS: &[&str] = &[
    "captured_at",
    "ok",
    "error",
    "server_time",
    "server_version",
    "total_online",
    "players_in_war",
    "irc_users",
    "irc_channels",
    "settings_ok",
    "game_servers_total",
    "game_servers_up",
    "irc_servers_total",
    "irc_servers_up",
    "war_id",
    "war_name",
    "war_wartime",
    "war_points_needed",
    "war_winning_faction_id",
    "war_battlefield_count",
    "war_assault_team_count",
    "war_player_count",
    "war_general_count",
    "war_infantry_count",
    "war_tank_count",
    "war_plane_count",
    "war_vehicle_count",
    "us_online",
    "de_online",
    "su_online",
    "us_war_players",
    "de_war_players",
    "su_war_players",
    "us_min_players",
    "de_min_players",
    "su_min_players",
    "us_max_players",
    "de_max_players",
    "su_max_players",
    "us_victory_points",
    "de_victory_points",
    "su_victory_points",
    "us_bonus",
    "de_bonus",
    "su_bonus",
    "us_battlefields",
    "de_battlefields",
    "su_battlefields",
    "us_battles_won",
    "de_battles_won",
    "su_battles_won",
    "us_battles_lost",
    "de_battles_lost",
    "su_battles_lost",
    "us_infantry_lost",
    "de_infantry_lost",
    "su_infantry_lost",
    "us_vehicles_lost",
    "de_vehicles_lost",
    "su_vehicles_lost",
    "us_tanks_lost",
    "de_tanks_lost",
    "su_tanks_lost",
    "us_planes_lost",
    "de_planes_lost",
    "su_planes_lost",
    "us_cp_infantry",
    "de_cp_infantry",
    "su_cp_infantry",
    "us_cp_armor",
    "de_cp_armor",
    "su_cp_armor",
    "us_cp_air",
    "de_cp_air",
    "su_cp_air",
];

pub const MONITOR_COLUMNS: &[&str] = &[
    "captured_at",
    "us_major_cities",
    "de_major_cities",
    "su_major_cities",
    "monitor_us_online",
    "monitor_de_online",
    "monitor_su_online",
    "monitor_queue_size",
    "concurrent_sessions",
    "action_sessions",
    "lobby_sessions",
    "total_skirmish_missions",
    "active_skirmish_missions",
    "total_assault_missions",
    "active_assault_missions",
    "monitor_hosting_centers",
    "action_capacity_free",
    "action_capacity_busy",
    "action_capacity_reserved",
    "action_running_servers",
    "action_players",
    "waiting_entries",
    "waiting_count",
    "avg_waiting_time",
    "peak_waiting_time",
    "auto_open_training",
    "auto_running_training",
    "auto_open_capture_infantry",
    "auto_running_capture_infantry",
    "auto_open_capture_tanks",
    "auto_running_capture_tanks",
    "auto_open_capture_combined",
    "auto_running_capture_combined",
    "auto_open_assault_small",
    "auto_running_assault_small",
    "auto_open_assault",
    "auto_running_assault",
    "avg_gold_available",
    "avg_credits_available",
    "avg_warfunds_available",
    "median_gold_available",
    "median_credits_available",
    "median_warfunds_available",
];

pub const HISTORY_KEYS: &[&str] = &[
    "totalOnline",
    "playersInWar",
    "ircUsers",
    "ircChannels",
    "settingsOk",
    "gameServersTotal",
    "gameServersUp",
    "ircServersTotal",
    "ircServersUp",
    "warPlayerCount",
    "warGeneralCount",
    "warInfantryCount",
    "warTankCount",
    "warPlaneCount",
    "warVehicleCount",
    "warBattlefieldCount",
    "warAssaultTeamCount",
    "usOnline",
    "deOnline",
    "suOnline",
    "usWarPlayers",
    "deWarPlayers",
    "suWarPlayers",
    "usMinPlayers",
    "deMinPlayers",
    "suMinPlayers",
    "usMaxPlayers",
    "deMaxPlayers",
    "suMaxPlayers",
    "usVictoryPoints",
    "deVictoryPoints",
    "suVictoryPoints",
    "usBonus",
    "deBonus",
    "suBonus",
    "usBattlefields",
    "deBattlefields",
    "suBattlefields",
    "usBattlesWon",
    "deBattlesWon",
    "suBattlesWon",
    "usBattlesLost",
    "deBattlesLost",
    "suBattlesLost",
    "usInfantryLost",
    "deInfantryLost",
    "suInfantryLost",
    "usVehiclesLost",
    "deVehiclesLost",
    "suVehiclesLost",
    "usTanksLost",
    "deTanksLost",
    "suTanksLost",
    "usPlanesLost",
    "dePlanesLost",
    "suPlanesLost",
    "usCpInfantry",
    "deCpInfantry",
    "suCpInfantry",
    "usCpArmor",
    "deCpArmor",
    "suCpArmor",
    "usCpAir",
    "deCpAir",
    "suCpAir",
    "usMajorCities",
    "deMajorCities",
    "suMajorCities",
    "monitorUsOnline",
    "monitorDeOnline",
    "monitorSuOnline",
    "monitorQueueSize",
    "concurrentSessions",
    "actionSessions",
    "lobbySessions",
    "totalSkirmishMissions",
    "activeSkirmishMissions",
    "totalAssaultMissions",
    "activeAssaultMissions",
    "monitorHostingCenters",
    "actionCapacityFree",
    "actionCapacityBusy",
    "actionCapacityReserved",
    "actionRunningServers",
    "actionPlayers",
    "waitingEntries",
    "waitingCount",
    "avgWaitingTime",
    "peakWaitingTime",
    "autoOpenTraining",
    "autoRunningTraining",
    "autoOpenCaptureInfantry",
    "autoRunningCaptureInfantry",
    "autoOpenCaptureTanks",
    "autoRunningCaptureTanks",
    "autoOpenCaptureCombined",
    "autoRunningCaptureCombined",
    "autoOpenAssaultSmall",
    "autoRunningAssaultSmall",
    "autoOpenAssault",
    "autoRunningAssault",
    "avgGoldAvailable",
    "avgCreditsAvailable",
    "avgWarfundsAvailable",
    "medianGoldAvailable",
    "medianCreditsAvailable",
    "medianWarfundsAvailable",
];

pub const MIN_BUCKET_MS: i64 = 300_000;
pub const DOWNSAMPLE_MAX_POINTS: usize = 1500;
const WAR_MAP_HISTORY_MAX_FRAMES: i64 = 10_000;
const PRUNE_BATCH_SIZE: i64 = 5_000;
const PRUNE_MAX_BATCHES_PER_TABLE: usize = 10;

const APP_TABLES: &[&str] = &[
    "samples",
    "sample_raw_snapshots",
    "monitor_samples",
    "server_samples",
    "war_map_frames",
    "war_map_latest",
    "push_subscriptions",
];
const APP_SEQUENCES: &[&str] = &[
    "samples_id_seq",
    "server_samples_id_seq",
    "push_subscriptions_id_seq",
];
// Read-only tables the runtime role needs to see so `pg_dump` backups can
// include Diesel's migration bookkeeping table without granting DML on it.
const APP_READ_ONLY_TABLES: &[&str] = &["__diesel_schema_migrations"];

fn compute_bucket_ms(from: i64, to: i64, max_points: usize) -> i64 {
    let max_points = max_points.max(1) as i128;
    let range = (to as i128).saturating_sub(from as i128).max(1);
    let min_bucket = MIN_BUCKET_MS as i128;
    let denominator = (max_points * min_bucket).max(1);
    let buckets = ((range + denominator - 1) / denominator).max(1);
    buckets
        .saturating_mul(min_bucket)
        .clamp(min_bucket, i64::MAX as i128) as i64
}

fn retention_cutoff_ms(retention_days: u64) -> i64 {
    let now = chrono::Utc::now().timestamp_millis();
    let retention_ms = i64::try_from(retention_days)
        .ok()
        .and_then(|days| days.checked_mul(86_400_000))
        .unwrap_or(i64::MAX);
    now.saturating_sub(retention_ms)
}

fn validate_pg_identifier(kind: &str, value: &str) -> Result<()> {
    let bytes = value.as_bytes();
    if bytes.is_empty() || bytes.len() > 63 {
        bail!("{kind} must be 1-63 characters");
    }
    if !(bytes[0].is_ascii_alphabetic() || bytes[0] == b'_')
        || !bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'$')
    {
        bail!("{kind} contains unsupported characters");
    }
    Ok(())
}

pub fn create_pool(database_url: &str) -> Result<DbPool> {
    let manager = AsyncDieselConnectionManager::<AsyncPgConnection>::new(database_url);
    let pool = Pool::builder(manager)
        .max_size(10)
        .build()
        .map_err(|e| anyhow!("failed to build database pool: {e}"))?;
    Ok(pool)
}

pub async fn run_migrations(migrate_database_url: String) -> Result<()> {
    tokio::task::spawn_blocking(move || -> Result<()> {
        use diesel::pg::PgConnection;
        let mut conn = PgConnection::establish(&migrate_database_url)
            .map_err(|e| anyhow!("failed to connect for migrations: {e}"))?;
        diesel::RunQueryDsl::execute(
            diesel::sql_query("SELECT pg_advisory_lock(7219001)"),
            &mut conn,
        )?;
        let result: std::result::Result<(), String> =
            match conn.run_pending_migrations(DIESEL_MIGRATIONS) {
                Ok(_) => Ok(()),
                Err(e) => Err(format!("failed to run pending migrations: {e}")),
            };
        let _ = diesel::RunQueryDsl::execute(
            diesel::sql_query("SELECT pg_advisory_unlock(7219001)"),
            &mut conn,
        );
        result.map_err(|e| anyhow!(e))?;
        info!("Database migrations applied");
        Ok(())
    })
    .await
    .map_err(|e| anyhow!("migration task join failed: {e}"))??;
    Ok(())
}

fn quote_ident(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}

fn quote_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

#[derive(QueryableByName)]
struct ExistsRow {
    #[diesel(sql_type = diesel::sql_types::Bool)]
    exists: bool,
}

#[derive(QueryableByName)]
struct WarMapFrameRow {
    #[diesel(sql_type = BigInt)]
    captured_at: i64,
    #[diesel(sql_type = Jsonb)]
    war_map: Value,
}

#[derive(QueryableByName)]
struct FirstSeenRow {
    #[diesel(sql_type = Nullable<BigInt>)]
    first_seen: Option<i64>,
}

async fn record_war_map_frame(
    conn: &mut AsyncPgConnection,
    war: &WarStats,
    captured_at: i64,
    war_map: &WarMapSnapshot,
) -> Result<()> {
    let war_id = war.id.as_str();
    let war_map_json = serde_json::to_string(war_map)?;
    // Serialize frame-bucket decisions per war for the current transaction.
    // The unique (war_id, bucket_start) index is the final safety net.
    diesel::sql_query("SELECT pg_advisory_xact_lock(7219003, hashtext($1))")
        .bind::<Text, _>(war_id)
        .execute(conn)
        .await
        .map_err(|e| anyhow!("war map lock query failed: {e}"))?;

    let first_seen = diesel::sql_query(
        "SELECT MIN(captured_at) AS first_seen FROM (
             SELECT captured_at FROM war_map_frames WHERE war_id = $1
             UNION ALL
             SELECT captured_at FROM war_map_latest WHERE war_id = $1
         ) frames",
    )
    .bind::<Text, _>(war_id)
    .get_result::<FirstSeenRow>(conn)
    .await
    .map_err(|e| anyhow!("war map first seen query failed: {e}"))?
    .first_seen;
    let interval_ms = war_map_frame_interval_ms(Some(war), first_seen, captured_at);
    let (bucket_start, bucket_end) = war_map_frame_bucket(captured_at, interval_ms);
    let exists = diesel::sql_query(
        "SELECT EXISTS(
            SELECT 1 FROM war_map_frames
            WHERE war_id = $1 AND captured_at >= $2 AND captured_at < $3
        ) AS exists",
    )
    .bind::<Text, _>(war_id)
    .bind::<BigInt, _>(bucket_start)
    .bind::<BigInt, _>(bucket_end)
    .get_result::<ExistsRow>(conn)
    .await
    .map_err(|e| anyhow!("war map frame existence query failed: {e}"))?
    .exists;

    if !exists {
        diesel::sql_query(
            "INSERT INTO war_map_frames (war_id, captured_at, bucket_start, war_map)
             VALUES ($1, $2, $3, $4::jsonb)
             ON CONFLICT DO NOTHING",
        )
        .bind::<Text, _>(war_id)
        .bind::<BigInt, _>(captured_at)
        .bind::<BigInt, _>(bucket_start)
        .bind::<Text, _>(&war_map_json)
        .execute(conn)
        .await
        .map_err(|e| anyhow!("insert war map frame failed: {e}"))?;
    }

    diesel::sql_query(
        "INSERT INTO war_map_latest (war_id, captured_at, war_map)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (war_id) DO UPDATE
         SET captured_at = EXCLUDED.captured_at,
             war_map = EXCLUDED.war_map
         WHERE EXCLUDED.captured_at >= war_map_latest.captured_at",
    )
    .bind::<Text, _>(war_id)
    .bind::<BigInt, _>(captured_at)
    .bind::<Text, _>(&war_map_json)
    .execute(conn)
    .await
    .map_err(|e| anyhow!("upsert latest war map frame failed: {e}"))?;
    Ok(())
}

/// Ensure the runtime role from `DATABASE_URL` exists and has DML privileges,
/// using the migration owner connection from `MIGRATE_DATABASE_URL`.
/// This makes a compose + `.env` deployment self-contained without an init script.
pub async fn ensure_app_role(migrate_database_url: &str, app_database_url: &str) -> Result<()> {
    let migrate_url = migrate_database_url.to_string();
    let app_url = app_database_url.to_string();
    tokio::task::spawn_blocking(move || -> Result<()> {
        use diesel::pg::PgConnection;

        let app = reqwest::Url::parse(&app_url)
            .map_err(|_| anyhow!("DATABASE_URL is not a valid URL"))?;
        let migrate = reqwest::Url::parse(&migrate_url)
            .map_err(|_| anyhow!("MIGRATE_DATABASE_URL is not a valid URL"))?;
        let app_user = app.username().to_string();
        let app_password = app
            .password()
            .ok_or_else(|| anyhow!("DATABASE_URL must include a password"))?
            .to_string();
        let app_db = app.path().trim_start_matches('/').to_string();
        let migrate_user = migrate.username().to_string();
        if app_user.is_empty() || app_password.is_empty() || app_db.is_empty() {
            bail!("DATABASE_URL must include user, password, and database");
        }
        if migrate_user.is_empty() {
            bail!("MIGRATE_DATABASE_URL must include a user");
        }
        validate_pg_identifier("DATABASE_URL user", &app_user)?;
        validate_pg_identifier("DATABASE_URL database", &app_db)?;

        let mut conn = PgConnection::establish(&migrate_url)
            .map_err(|e| anyhow!("failed to connect for app role provisioning: {e}"))?;
        let app_ident = quote_ident(&app_user);
        let app_literal = quote_literal(&app_password);
        let db_ident = quote_ident(&app_db);

        conn.transaction::<(), anyhow::Error, _>(|conn| {
            diesel::RunQueryDsl::execute(
                diesel::sql_query("SELECT pg_advisory_xact_lock(7219002)"),
                conn,
            )
            .map_err(|e| anyhow!("app role lock failed: {e}"))?;

            let exists = diesel::RunQueryDsl::get_result::<ExistsRow>(
                diesel::sql_query(
                    "SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname = $1) AS exists",
                )
                .bind::<Text, _>(&app_user),
                conn,
            )
            .map_err(|e| anyhow!("app role lookup failed: {e}"))?;

            let mut statements = Vec::new();
            if exists.exists {
                statements.push(format!(
                    "ALTER ROLE {app_ident} WITH LOGIN PASSWORD {app_literal}"
                ));
            } else {
                statements.push(format!(
                    "CREATE ROLE {app_ident} LOGIN PASSWORD {app_literal}"
                ));
            }
            statements.push(format!(
                "GRANT CONNECT ON DATABASE {db_ident} TO {app_ident}"
            ));
            statements.push(format!("GRANT USAGE ON SCHEMA public TO {app_ident}"));
            for table in APP_TABLES {
                let table_ident = quote_ident(table);
                statements.push(format!(
                    "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.{table_ident} TO {app_ident}"
                ));
            }
            for table in APP_READ_ONLY_TABLES {
                let table_ident = quote_ident(table);
                statements.push(format!(
                    "REVOKE ALL ON TABLE public.{table_ident} FROM {app_ident}"
                ));
                statements.push(format!(
                    "GRANT SELECT ON TABLE public.{table_ident} TO {app_ident}"
                ));
            }
            for sequence in APP_SEQUENCES {
                let sequence_ident = quote_ident(sequence);
                statements.push(format!(
                    "GRANT USAGE, SELECT ON SEQUENCE public.{sequence_ident} TO {app_ident}"
                ));
            }

            for statement in statements {
                diesel::RunQueryDsl::execute(diesel::sql_query(statement), conn)
                    .map_err(|e| anyhow!("app role provisioning failed: {e}"))?;
            }
            Ok(())
        })?;
        info!("Application database role ensured");
        Ok(())
    })
    .await
    .map_err(|e| anyhow!("app role provisioning task join failed: {e}"))??;
    Ok(())
}

/// RAII wrapper around a pooled connection holding a session advisory lock.
/// If the holder is dropped without a confirmed unlock, the connection is
/// detached from the pool and closed so PostgreSQL releases the session lock.
pub struct AdvisoryLockGuard {
    conn: Option<DbConnection>,
    released: bool,
}

impl Deref for AdvisoryLockGuard {
    type Target = DbConnection;

    fn deref(&self) -> &Self::Target {
        self.conn.as_ref().expect("advisory lock guard connection")
    }
}

impl DerefMut for AdvisoryLockGuard {
    fn deref_mut(&mut self) -> &mut Self::Target {
        self.conn.as_mut().expect("advisory lock guard connection")
    }
}

impl Drop for AdvisoryLockGuard {
    fn drop(&mut self) {
        if !self.released {
            if let Some(conn) = self.conn.take() {
                let raw = diesel_async::pooled_connection::deadpool::Object::take(conn);
                drop(raw);
            }
        }
    }
}

pub async fn acquire_advisory_lock(pool: &DbPool, key: i64) -> Result<AdvisoryLockGuard> {
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    let locked: BoolRow = diesel::sql_query("SELECT pg_try_advisory_lock($1) AS locked")
        .bind::<BigInt, _>(key)
        .get_result(&mut conn)
        .await
        .map_err(|e| anyhow!("advisory lock query failed: {e}"))?;
    if !locked.locked {
        return Err(anyhow!("lock busy"));
    }
    Ok(AdvisoryLockGuard {
        conn: Some(conn),
        released: false,
    })
}

pub async fn release_advisory_lock(guard: &mut AdvisoryLockGuard, key: i64) {
    if guard.released {
        return;
    }
    let Some(conn) = guard.conn.as_mut() else {
        return;
    };
    match diesel::sql_query("SELECT pg_advisory_unlock($1) AS locked")
        .bind::<BigInt, _>(key)
        .get_result::<BoolRow>(conn)
        .await
    {
        Ok(_) => guard.released = true,
        Err(err) => {
            warn!(error = %err, "Advisory unlock failed; releasing all session locks");
            match diesel::sql_query("SELECT pg_advisory_unlock_all()")
                .execute(conn)
                .await
            {
                Ok(_) => guard.released = true,
                Err(err) => {
                    warn!(error = %err, "Failed to release advisory locks; closing connection");
                }
            }
        }
    }
}

#[derive(QueryableByName)]
struct BoolRow {
    #[diesel(sql_type = diesel::sql_types::Bool)]
    locked: bool,
}

#[derive(QueryableByName)]
struct RawSnapshotRow {
    #[diesel(sql_type = Jsonb)]
    raw_json: Value,
}

#[derive(QueryableByName)]
struct CapturedAtRow {
    #[diesel(sql_type = BigInt)]
    captured_at: i64,
}

#[derive(QueryableByName)]
struct HistoryJoinRow {
    #[diesel(sql_type = Jsonb)]
    base: Value,
    #[diesel(sql_type = Nullable<Jsonb>)]
    extra: Option<Value>,
}

#[derive(QueryableByName)]
struct JsonRow {
    #[diesel(sql_type = Jsonb)]
    row_json: Value,
}

#[derive(QueryableByName)]
struct WarSummaryRow {
    #[diesel(sql_type = Text)]
    war_id: String,
    #[diesel(sql_type = Nullable<Text>)]
    war_name: Option<String>,
    #[diesel(sql_type = Nullable<Text>)]
    war_wartime: Option<String>,
    #[diesel(sql_type = BigInt)]
    first_seen: i64,
    #[diesel(sql_type = BigInt)]
    last_seen: i64,
    #[diesel(sql_type = BigInt)]
    sample_count: i64,
    #[diesel(sql_type = Nullable<Integer>)]
    war_points_needed: Option<i32>,
    #[diesel(sql_type = Nullable<Text>)]
    war_winning_faction_id: Option<String>,
    #[diesel(sql_type = Nullable<Integer>)]
    war_player_count: Option<i32>,
    #[diesel(sql_type = Nullable<BigInt>)]
    war_infantry_count: Option<i64>,
    #[diesel(sql_type = Nullable<BigInt>)]
    war_vehicle_count: Option<i64>,
    #[diesel(sql_type = Nullable<BigInt>)]
    war_tank_count: Option<i64>,
    #[diesel(sql_type = Nullable<BigInt>)]
    war_plane_count: Option<i64>,
}

fn to_snake(key: &str) -> String {
    let mut out = String::with_capacity(key.len() + 4);
    for ch in key.chars() {
        if ch.is_ascii_uppercase() {
            out.push('_');
            out.push(ch.to_ascii_lowercase());
        } else {
            out.push(ch);
        }
    }
    out
}

fn war_faction(factions: Option<&Vec<FactionStats>>, template_id: i64) -> Option<&FactionStats> {
    factions.and_then(|list| list.iter().find(|f| f.faction_template_id == template_id))
}

fn insert_i64(map: &mut Map<String, Value>, key: &str, value: Option<i64>) {
    map.insert(
        key.to_string(),
        value.map(Value::from).unwrap_or(Value::Null),
    );
}

fn insert_f64(map: &mut Map<String, Value>, key: &str, value: Option<f64>) {
    map.insert(
        key.to_string(),
        value
            .and_then(serde_json::Number::from_f64)
            .map(Value::Number)
            .unwrap_or(Value::Null),
    );
}

fn insert_str(map: &mut Map<String, Value>, key: &str, value: Option<&str>) {
    map.insert(
        key.to_string(),
        value
            .map(|v| Value::String(v.to_string()))
            .unwrap_or(Value::Null),
    );
}

pub fn build_sample_json(snapshot: &Snapshot) -> Value {
    let primary_war = snapshot.wars.first();
    let factions = primary_war.map(|w| &w.factions);
    let settings = snapshot
        .servers
        .iter()
        .find(|s| s.server_type == "settings");
    let game_servers: Vec<&crate::models::ServerStatusSample> = snapshot
        .servers
        .iter()
        .filter(|s| s.server_type == "game")
        .collect();
    let chat_servers: Vec<&crate::models::ServerStatusSample> = snapshot
        .servers
        .iter()
        .filter(|s| s.server_type == "chat" || s.server_type == "irc")
        .collect();
    let mut map = Map::new();
    insert_i64(&mut map, "captured_at", Some(snapshot.captured_at));
    map.insert(
        "ok".to_string(),
        Value::from(if snapshot.ok { 1 } else { 0 }),
    );
    insert_str(&mut map, "error", snapshot.error.as_deref());
    insert_str(
        &mut map,
        "server_time",
        snapshot.server.as_ref().map(|s| s.servertime.as_str()),
    );
    insert_str(
        &mut map,
        "server_version",
        snapshot.server.as_ref().map(|s| s.version.as_str()),
    );
    insert_i64(&mut map, "total_online", snapshot.total_online);
    insert_i64(&mut map, "players_in_war", snapshot.players_in_war);
    insert_i64(&mut map, "irc_users", snapshot.irc.total_users);
    insert_i64(&mut map, "irc_channels", snapshot.irc.channels_formed);
    insert_i64(
        &mut map,
        "settings_ok",
        settings.map(|s| if s.status == "up" { 1 } else { 0 }),
    );
    insert_i64(
        &mut map,
        "game_servers_total",
        Some(game_servers.len() as i64),
    );
    insert_i64(
        &mut map,
        "game_servers_up",
        Some(game_servers.iter().filter(|s| s.status == "up").count() as i64),
    );
    insert_i64(
        &mut map,
        "irc_servers_total",
        Some(chat_servers.len() as i64),
    );
    insert_i64(
        &mut map,
        "irc_servers_up",
        Some(chat_servers.iter().filter(|s| s.status == "up").count() as i64),
    );
    insert_str(&mut map, "war_id", primary_war.map(|w| w.id.as_str()));
    insert_str(&mut map, "war_name", primary_war.map(|w| w.name.as_str()));
    insert_str(
        &mut map,
        "war_wartime",
        primary_war.map(|w| w.wartime.as_str()),
    );
    insert_i64(
        &mut map,
        "war_points_needed",
        primary_war.map(|w| w.points_needed_for_victory),
    );
    insert_str(
        &mut map,
        "war_winning_faction_id",
        primary_war.map(|w| w.winning_faction_id.as_str()),
    );
    insert_i64(
        &mut map,
        "war_battlefield_count",
        primary_war.map(|w| w.battlefield_count),
    );
    insert_i64(
        &mut map,
        "war_assault_team_count",
        primary_war.map(|w| w.assault_team_count),
    );
    insert_i64(
        &mut map,
        "war_player_count",
        primary_war.map(|w| w.player_count),
    );
    insert_i64(
        &mut map,
        "war_general_count",
        primary_war.map(|w| w.general_count),
    );
    insert_i64(
        &mut map,
        "war_infantry_count",
        primary_war.map(|w| w.infantry_count),
    );
    insert_i64(
        &mut map,
        "war_tank_count",
        primary_war.map(|w| w.tank_count),
    );
    insert_i64(
        &mut map,
        "war_plane_count",
        primary_war.map(|w| w.plane_count),
    );
    insert_i64(
        &mut map,
        "war_vehicle_count",
        primary_war.map(|w| w.vehicle_count),
    );

    let prefixes = [("us", 1i64), ("de", 2i64), ("su", 3i64)];
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_online"),
            war_faction(factions, template).and_then(|f| f.irc_online),
        );
    }
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_war_players"),
            war_faction(factions, template).map(|f| f.player_count),
        );
    }
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_min_players"),
            war_faction(factions, template).map(|f| f.min_player_count),
        );
    }
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_max_players"),
            war_faction(factions, template).map(|f| f.max_player_count),
        );
    }
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_victory_points"),
            war_faction(factions, template).map(|f| f.victory_points),
        );
    }
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_bonus"),
            war_faction(factions, template).map(|f| f.bonus),
        );
    }
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_battlefields"),
            war_faction(factions, template).map(|f| f.battlefields_controlled),
        );
    }
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_battles_won"),
            war_faction(factions, template).map(|f| f.battles_won),
        );
    }
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_battles_lost"),
            war_faction(factions, template).map(|f| f.battles_lost),
        );
    }
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_infantry_lost"),
            war_faction(factions, template).map(|f| f.infantry_lost),
        );
    }
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_vehicles_lost"),
            war_faction(factions, template).map(|f| f.vehicles_lost),
        );
    }
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_tanks_lost"),
            war_faction(factions, template).map(|f| f.tanks_lost),
        );
    }
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_planes_lost"),
            war_faction(factions, template).map(|f| f.planes_lost),
        );
    }
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_cp_infantry"),
            war_faction(factions, template).map(|f| f.command_points_infantry),
        );
    }
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_cp_armor"),
            war_faction(factions, template).map(|f| f.command_points_armor),
        );
    }
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_cp_air"),
            war_faction(factions, template).map(|f| f.command_points_air),
        );
    }
    Value::Object(map)
}

pub fn build_monitor_json(snapshot: &Snapshot) -> Option<Value> {
    let primary_war = snapshot.wars.first();
    let factions = primary_war.map(|w| &w.factions);
    let monitor = snapshot.monitor.as_ref();
    if monitor.is_none() && snapshot.wars.is_empty() {
        return None;
    }
    let mut map = Map::new();
    insert_i64(&mut map, "captured_at", Some(snapshot.captured_at));
    let prefixes = [("us", 1i64), ("de", 2i64), ("su", 3i64)];
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("{prefix}_major_cities"),
            war_faction(factions, template).map(|f| f.owned_major_cities.len() as i64),
        );
    }
    let monitor_online = |template: i64| -> Option<i64> {
        monitor.map(|m| {
            m.wars
                .iter()
                .flat_map(|w| w.factions.iter())
                .filter(|f| f.faction_template_id == template)
                .map(|f| f.players_online)
                .sum()
        })
    };
    for (prefix, template) in prefixes {
        insert_i64(
            &mut map,
            &format!("monitor_{prefix}_online"),
            monitor_online(template),
        );
    }
    insert_i64(
        &mut map,
        "monitor_queue_size",
        monitor.map(|m| m.players_in_queue),
    );
    insert_i64(&mut map, "concurrent_sessions", monitor.map(|m| m.sessions));
    insert_i64(
        &mut map,
        "action_sessions",
        monitor.map(|m| m.action_sessions),
    );
    insert_i64(
        &mut map,
        "lobby_sessions",
        monitor.map(|m| m.lobby_sessions),
    );
    insert_i64(
        &mut map,
        "total_skirmish_missions",
        monitor.map(|m| m.wars.iter().map(|w| w.total_skirmish_missions).sum()),
    );
    insert_i64(
        &mut map,
        "active_skirmish_missions",
        monitor.map(|m| m.wars.iter().map(|w| w.active_skirmish_missions).sum()),
    );
    insert_i64(
        &mut map,
        "total_assault_missions",
        monitor.map(|m| m.wars.iter().map(|w| w.total_assault_missions).sum()),
    );
    insert_i64(
        &mut map,
        "active_assault_missions",
        monitor.map(|m| m.wars.iter().map(|w| w.active_assault_missions).sum()),
    );
    insert_i64(
        &mut map,
        "monitor_hosting_centers",
        monitor.map(|m| m.hosting.centers),
    );
    insert_i64(
        &mut map,
        "action_capacity_free",
        monitor.map(|m| m.hosting.free),
    );
    insert_i64(
        &mut map,
        "action_capacity_busy",
        monitor.map(|m| m.hosting.busy),
    );
    insert_i64(
        &mut map,
        "action_capacity_reserved",
        monitor.map(|m| m.hosting.reserved),
    );
    insert_i64(
        &mut map,
        "action_running_servers",
        monitor.map(|m| m.hosting.running_servers),
    );
    insert_i64(
        &mut map,
        "action_players",
        monitor.map(|m| m.hosting.players),
    );
    insert_i64(
        &mut map,
        "waiting_entries",
        monitor.map(|m| m.waiting.entries),
    );
    insert_i64(&mut map, "waiting_count", monitor.map(|m| m.waiting.count));
    insert_f64(
        &mut map,
        "avg_waiting_time",
        monitor.and_then(|m| m.waiting.avg_wait),
    );
    insert_f64(
        &mut map,
        "peak_waiting_time",
        monitor.and_then(|m| m.waiting.peak_wait),
    );
    let auto = monitor.and_then(|m| m.auto_generated.as_ref());
    insert_i64(
        &mut map,
        "auto_open_training",
        auto.map(|a| a.open_training_missions),
    );
    insert_i64(
        &mut map,
        "auto_running_training",
        auto.map(|a| a.running_training_missions),
    );
    insert_i64(
        &mut map,
        "auto_open_capture_infantry",
        auto.map(|a| a.open_capture_hold_infantry_missions),
    );
    insert_i64(
        &mut map,
        "auto_running_capture_infantry",
        auto.map(|a| a.running_capture_hold_infantry_missions),
    );
    insert_i64(
        &mut map,
        "auto_open_capture_tanks",
        auto.map(|a| a.open_capture_hold_tanks_missions),
    );
    insert_i64(
        &mut map,
        "auto_running_capture_tanks",
        auto.map(|a| a.running_capture_hold_tanks_missions),
    );
    insert_i64(
        &mut map,
        "auto_open_capture_combined",
        auto.map(|a| a.open_capture_hold_combined_missions),
    );
    insert_i64(
        &mut map,
        "auto_running_capture_combined",
        auto.map(|a| a.running_capture_hold_combined_missions),
    );
    insert_i64(
        &mut map,
        "auto_open_assault_small",
        auto.map(|a| a.open_assault_small_missions),
    );
    insert_i64(
        &mut map,
        "auto_running_assault_small",
        auto.map(|a| a.running_assault_small_missions),
    );
    insert_i64(
        &mut map,
        "auto_open_assault",
        auto.map(|a| a.open_assault_missions),
    );
    insert_i64(
        &mut map,
        "auto_running_assault",
        auto.map(|a| a.running_assault_missions),
    );
    let currency = monitor.and_then(|m| m.currency.as_ref());
    insert_f64(
        &mut map,
        "avg_gold_available",
        currency.map(|c| c.avg_gold_available as f64),
    );
    insert_f64(
        &mut map,
        "avg_credits_available",
        currency.map(|c| c.avg_credits_available as f64),
    );
    insert_f64(
        &mut map,
        "avg_warfunds_available",
        currency.map(|c| c.avg_warfunds_available as f64),
    );
    insert_f64(
        &mut map,
        "median_gold_available",
        currency.map(|c| c.median_gold_available as f64),
    );
    insert_f64(
        &mut map,
        "median_credits_available",
        currency.map(|c| c.median_credits_available as f64),
    );
    insert_f64(
        &mut map,
        "median_warfunds_available",
        currency.map(|c| c.median_warfunds_available as f64),
    );
    Some(Value::Object(map))
}

pub fn build_server_json(sample: &crate::models::ServerStatusSample) -> Value {
    let mut map = Map::new();
    insert_i64(&mut map, "captured_at", None);
    insert_str(&mut map, "server_type", Some(&sample.server_type));
    insert_str(&mut map, "host", Some(&sample.host));
    insert_i64(&mut map, "port", Some(sample.port as i64));
    insert_str(&mut map, "address", Some(&sample.address));
    insert_str(&mut map, "label", sample.label.as_deref());
    insert_str(&mut map, "status", Some(&sample.status));
    insert_i64(&mut map, "latency_ms", sample.latency_ms);
    insert_str(&mut map, "ip", sample.ip.as_deref());
    insert_str(&mut map, "country", sample.country.as_deref());
    insert_str(&mut map, "country_code", sample.country_code.as_deref());
    insert_str(&mut map, "isp", sample.isp.as_deref());
    insert_str(&mut map, "version", sample.version.as_deref());
    insert_str(&mut map, "server_time", sample.server_time.as_deref());
    insert_i64(&mut map, "online_players", sample.online_players);
    insert_i64(&mut map, "players_in_war", sample.players_in_war);
    insert_i64(&mut map, "irc_users", sample.irc_users);
    insert_i64(&mut map, "irc_channels", sample.irc_channels);
    insert_i64(&mut map, "http_status", sample.http_status);
    map.insert(
        "details_json".to_string(),
        sample
            .details
            .as_ref()
            .and_then(|d| serde_json::to_value(d).ok())
            .unwrap_or(Value::Null),
    );
    insert_str(&mut map, "error", sample.error.as_deref());
    Value::Object(map)
}

pub async fn insert_snapshot(pool: &DbPool, snapshot: &Snapshot) -> Result<()> {
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    conn.transaction(async |conn| -> Result<()> {
        let captured_at = snapshot.captured_at;
        for table in ["samples", "monitor_samples", "sample_raw_snapshots", "server_samples"] {
            let sql = format!("DELETE FROM {table} WHERE captured_at = $1");
            diesel::sql_query(sql)
                .bind::<BigInt, _>(captured_at)
                .execute(conn)
                .await
                .map_err(|e| anyhow!("delete existing {table} failed: {e}"))?;
        }

        let sample_json = serde_json::to_string(&build_sample_json(snapshot))?;
        let sample_cols = SAMPLE_COLUMNS.join(", ");
        let sample_sql = format!(
            "INSERT INTO samples ({sample_cols}) SELECT {sample_cols} FROM jsonb_populate_record(NULL::samples, $1::jsonb)"
        );
        diesel::sql_query(sample_sql)
            .bind::<Text, _>(sample_json)
            .execute(conn)
            .await
            .map_err(|e| anyhow!("insert sample failed: {e}"))?;

        let raw_json = serde_json::to_string(snapshot)?;
        diesel::sql_query("INSERT INTO sample_raw_snapshots (captured_at, ok, raw_json) VALUES ($1, $2, $3::jsonb)")
            .bind::<BigInt, _>(captured_at)
            .bind::<SmallInt, _>(if snapshot.ok { 1i16 } else { 0i16 })
            .bind::<Text, _>(raw_json)
            .execute(conn)
            .await
            .map_err(|e| anyhow!("insert raw snapshot failed: {e}"))?;

        if let Some(monitor_json) = build_monitor_json(snapshot) {
            let monitor_json = serde_json::to_string(&monitor_json)?;
            let cols = MONITOR_COLUMNS.join(", ");
            let sql = format!(
                "INSERT INTO monitor_samples ({cols}) SELECT {cols} FROM jsonb_populate_record(NULL::monitor_samples, $1::jsonb)"
            );
            diesel::sql_query(sql)
                .bind::<Text, _>(monitor_json)
                .execute(conn)
                .await
                .map_err(|e| anyhow!("insert monitor sample failed: {e}"))?;
        }

        let server_values: Vec<Value> = snapshot
            .servers
            .iter()
            .map(|sample| {
                let mut value = build_server_json(sample);
                if let Value::Object(map) = &mut value {
                    map.insert("captured_at".to_string(), Value::from(captured_at));
                }
                value
            })
            .collect();
        if !server_values.is_empty() {
            let servers_json = serde_json::to_string(&server_values)?;
            let sql = "INSERT INTO server_samples (captured_at, server_type, host, port, address, label, status, latency_ms, ip, country, country_code, isp, version, server_time, online_players, players_in_war, irc_users, irc_channels, http_status, details_json, error)
                       SELECT captured_at, server_type, host, port, address, label, status, latency_ms, ip, country, country_code, isp, version, server_time, online_players, players_in_war, irc_users, irc_channels, http_status, details_json, error
                       FROM jsonb_populate_recordset(NULL::server_samples, $1::jsonb)";
            diesel::sql_query(sql)
                .bind::<Text, _>(servers_json)
                .execute(conn)
                .await
                .map_err(|e| anyhow!("insert server samples failed: {e}"))?;
        }
        if let (Some(war), Some(war_map)) = (snapshot.wars.first(), snapshot.war_map.as_ref()) {
            record_war_map_frame(conn, war, captured_at, war_map).await?;
        }
        Ok(())
    })
    .await
}

pub async fn get_latest_snapshot(pool: &DbPool) -> Result<Option<Snapshot>> {
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    let row: Option<RawSnapshotRow> = diesel::sql_query(
        "SELECT raw_json FROM sample_raw_snapshots ORDER BY captured_at DESC LIMIT 1",
    )
    .get_result(&mut conn)
    .await
    .optional()
    .map_err(|e| anyhow!("latest snapshot query failed: {e}"))?;
    match row {
        Some(row) => Ok(Some(
            serde_json::from_value(row.raw_json).context("parse latest snapshot JSON")?,
        )),
        None => Ok(None),
    }
}

pub async fn get_latest_captured_at(pool: &DbPool) -> Result<Option<i64>> {
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    let row: Option<CapturedAtRow> =
        diesel::sql_query("SELECT captured_at FROM samples ORDER BY captured_at DESC LIMIT 1")
            .get_result(&mut conn)
            .await
            .optional()
            .map_err(|e| anyhow!("latest captured_at query failed: {e}"))?;
    Ok(row.map(|r| r.captured_at))
}

pub async fn get_last_discovered(pool: &DbPool) -> Result<Option<LastDiscovered>> {
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    let rows: Vec<RawSnapshotRow> = diesel::sql_query(
        "SELECT raw_json FROM sample_raw_snapshots WHERE ok = 1 ORDER BY captured_at DESC LIMIT 5",
    )
    .load(&mut conn)
    .await
    .map_err(|e| anyhow!("last discovered query failed: {e}"))?;
    for row in rows {
        if let Ok(snapshot) = serde_json::from_value::<Snapshot>(row.raw_json) {
            let game = parse_server_list(&snapshot.discovered.game_servers.join(","));
            let irc = parse_server_list(&snapshot.discovered.irc_servers.join(","));
            if !game.is_empty() || !irc.is_empty() {
                return Ok(Some(LastDiscovered {
                    game_servers: game,
                    irc_servers: irc,
                }));
            }
        }
    }
    Ok(None)
}

fn json_to_camel_map(value: &Value) -> BTreeMap<String, Value> {
    let mut out = BTreeMap::new();
    if let Value::Object(map) = value {
        for (key, val) in map {
            if key == "id" {
                continue;
            }
            let mapped = if key == "captured_at" {
                "ts".to_string()
            } else {
                key_to_camel(key)
            };
            out.insert(mapped, val.clone());
        }
    }
    out
}

fn key_to_camel(key: &str) -> String {
    let mut out = String::with_capacity(key.len());
    let mut upper_next = false;
    for ch in key.chars() {
        if ch == '_' {
            upper_next = true;
        } else if upper_next {
            out.push(ch.to_ascii_uppercase());
            upper_next = false;
        } else {
            out.push(ch);
        }
    }
    out
}

fn history_rows_from_join(rows: Vec<HistoryJoinRow>) -> Vec<Value> {
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let mut base = json_to_camel_map(&row.base);
        if let Some(extra) = &row.extra {
            let extra_map = json_to_camel_map(extra);
            for (k, v) in extra_map {
                if k != "ts" {
                    base.insert(k, v);
                }
            }
        }
        let ts = base.remove("ts").and_then(|v| v.as_i64()).unwrap_or(0);
        let mut object = Map::new();
        object.insert("ts".to_string(), Value::from(ts));
        for key in HISTORY_KEYS {
            object.insert((*key).to_string(), base.remove(*key).unwrap_or(Value::Null));
        }
        out.push(Value::Object(object));
    }
    out
}

#[derive(QueryableByName)]
struct CountRow {
    #[diesel(sql_type = BigInt)]
    count: i64,
}

#[derive(QueryableByName)]
struct HistoryBoundsRow {
    #[diesel(sql_type = Nullable<BigInt>)]
    earliest: Option<i64>,
    #[diesel(sql_type = Nullable<BigInt>)]
    latest: Option<i64>,
}

#[derive(QueryableByName)]
struct RawBoundsRow {
    #[diesel(sql_type = Nullable<BigInt>)]
    latest: Option<i64>,
    #[diesel(sql_type = Nullable<BigInt>)]
    latest_ok: Option<i64>,
}

async fn begin_read_only_snapshot(conn: &mut AsyncPgConnection) -> Result<()> {
    diesel::sql_query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(conn)
        .await
        .map_err(|e| anyhow!("set read-only transaction failed: {e}"))?;
    Ok(())
}

async fn query_history_count(
    conn: &mut AsyncPgConnection,
    from: i64,
    to: i64,
    war_id: Option<&str>,
) -> Result<i64> {
    let row: CountRow = if let Some(war_id) = war_id {
        diesel::sql_query(
            "SELECT COUNT(*)::bigint AS count FROM samples
             WHERE captured_at >= $1 AND captured_at <= $2 AND war_id = $3 AND ok = 1",
        )
        .bind::<BigInt, _>(from)
        .bind::<BigInt, _>(to)
        .bind::<Text, _>(war_id)
        .get_result(conn)
        .await
        .map_err(|e| anyhow!("history count query failed: {e}"))?
    } else {
        diesel::sql_query(
            "SELECT COUNT(*)::bigint AS count FROM samples
             WHERE captured_at >= $1 AND captured_at <= $2",
        )
        .bind::<BigInt, _>(from)
        .bind::<BigInt, _>(to)
        .get_result(conn)
        .await
        .map_err(|e| anyhow!("history count query failed: {e}"))?
    };
    Ok(row.count)
}

async fn load_raw_history_rows(
    conn: &mut AsyncPgConnection,
    from: i64,
    to: i64,
    war_id: Option<&str>,
) -> Result<Vec<Value>> {
    let rows: Vec<HistoryJoinRow> = if let Some(war_id) = war_id {
        diesel::sql_query(
            "SELECT to_jsonb(s) AS base, to_jsonb(m) AS extra
             FROM samples s LEFT JOIN monitor_samples m ON m.captured_at = s.captured_at
             WHERE s.captured_at >= $1 AND s.captured_at <= $2 AND s.war_id = $3 AND s.ok = 1
             ORDER BY s.captured_at ASC LIMIT 20000",
        )
        .bind::<BigInt, _>(from)
        .bind::<BigInt, _>(to)
        .bind::<Text, _>(war_id)
        .load(conn)
        .await
        .map_err(|e| anyhow!("history query failed: {e}"))?
    } else {
        diesel::sql_query(
            "SELECT to_jsonb(s) AS base, to_jsonb(m) AS extra
             FROM samples s LEFT JOIN monitor_samples m ON m.captured_at = s.captured_at
             WHERE s.captured_at >= $1 AND s.captured_at <= $2
             ORDER BY s.captured_at ASC LIMIT 20000",
        )
        .bind::<BigInt, _>(from)
        .bind::<BigInt, _>(to)
        .load(conn)
        .await
        .map_err(|e| anyhow!("history query failed: {e}"))?
    };
    Ok(history_rows_from_join(rows))
}

async fn load_bucketed_history_rows(
    conn: &mut AsyncPgConnection,
    from: i64,
    to: i64,
    war_id: Option<&str>,
    bucket_ms: i64,
) -> Result<Vec<Value>> {
    let bucket_ms = bucket_ms.max(MIN_BUCKET_MS);
    let mut columns = Vec::with_capacity(HISTORY_KEYS.len());
    for key in HISTORY_KEYS {
        let snake = to_snake(key);
        let source = if MONITOR_COLUMNS.contains(&snake.as_str())
            && !SAMPLE_COLUMNS.contains(&snake.as_str())
        {
            "m"
        } else {
            "s"
        };
        columns.push(format!(
            "AVG({source}.{snake})::double precision AS {snake}"
        ));
    }
    let war_clause = if war_id.is_some() {
        "AND s.war_id = $4 AND s.ok = 1"
    } else {
        ""
    };
    let sql = format!(
        "SELECT to_jsonb(x) AS row_json FROM (
            SELECT ((s.captured_at / $1::bigint) * $1::bigint) AS ts,
                   {columns}
            FROM samples s
            LEFT JOIN monitor_samples m ON m.captured_at = s.captured_at
            WHERE s.captured_at >= $2 AND s.captured_at <= $3 {war_clause}
            GROUP BY 1 ORDER BY 1 ASC
         ) x",
        columns = columns.join(", "),
    );
    let rows: Vec<JsonRow> = if let Some(war_id) = war_id {
        diesel::sql_query(&sql)
            .bind::<BigInt, _>(bucket_ms)
            .bind::<BigInt, _>(from)
            .bind::<BigInt, _>(to)
            .bind::<Text, _>(war_id)
            .load(conn)
            .await
            .map_err(|e| anyhow!("bucketed history query failed: {e}"))?
    } else {
        diesel::sql_query(&sql)
            .bind::<BigInt, _>(bucket_ms)
            .bind::<BigInt, _>(from)
            .bind::<BigInt, _>(to)
            .load(conn)
            .await
            .map_err(|e| anyhow!("bucketed history query failed: {e}"))?
    };
    let joined = rows
        .into_iter()
        .map(|row| HistoryJoinRow {
            base: row.row_json,
            extra: None,
        })
        .collect();
    Ok(history_rows_from_join(joined))
}

async fn get_history_response_on_conn(
    conn: &mut AsyncPgConnection,
    from: i64,
    to: i64,
    war_id: Option<&str>,
    max_points: usize,
) -> Result<HistoryResponse> {
    let max_points = max_points.max(1);
    let count = query_history_count(conn, from, to, war_id).await?;
    let max_points_i64 = i64::try_from(max_points).unwrap_or(i64::MAX);
    if count <= max_points_i64 {
        let rows = load_raw_history_rows(conn, from, to, war_id).await?;
        return Ok(downsample_history(rows, max_points));
    }
    let bucket_ms = compute_bucket_ms(from, to, max_points);
    let rows = load_bucketed_history_rows(conn, from, to, war_id, bucket_ms).await?;
    let actual_from = rows
        .first()
        .and_then(|row| row.get("ts"))
        .and_then(Value::as_i64)
        .unwrap_or(from);
    let actual_to = rows
        .last()
        .and_then(|row| row.get("ts"))
        .and_then(Value::as_i64)
        .unwrap_or(to);
    Ok(HistoryResponse {
        from: actual_from,
        to: actual_to,
        bucket_ms,
        rows,
    })
}

pub async fn get_history_response(
    pool: &DbPool,
    from: i64,
    to: i64,
    war_id: Option<&str>,
    max_points: usize,
) -> Result<HistoryResponse> {
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    conn.transaction(async |conn| -> Result<HistoryResponse> {
        begin_read_only_snapshot(conn).await?;
        get_history_response_on_conn(conn, from, to, war_id, max_points).await
    })
    .await
}

pub async fn get_history_bounds(pool: &DbPool) -> Result<(Option<i64>, Option<i64>)> {
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    let row = diesel::sql_query(
        "SELECT MIN(captured_at) AS earliest, MAX(captured_at) AS latest FROM samples",
    )
    .get_result::<HistoryBoundsRow>(&mut conn)
    .await
    .map_err(|e| anyhow!("history bounds query failed: {e}"))?;
    Ok((row.earliest, row.latest))
}

pub async fn get_war_map_history(pool: &DbPool, war_id: &str) -> Result<WarMapHistoryResponse> {
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    let rows: Vec<WarMapFrameRow> = diesel::sql_query(
        "WITH merged AS (
             SELECT DISTINCT ON (captured_at) captured_at, war_map, priority
             FROM (
                 SELECT captured_at, war_map, 0 AS priority
                 FROM war_map_frames WHERE war_id = $1
                 UNION ALL
                 SELECT captured_at, war_map, 1 AS priority
                 FROM war_map_latest WHERE war_id = $1
             ) combined
             ORDER BY captured_at ASC, priority DESC
         ),
         bounded AS (
             SELECT captured_at, war_map,
                    ROW_NUMBER() OVER (ORDER BY captured_at ASC) AS rn,
                    COUNT(*) OVER () AS total
             FROM merged
         )
         SELECT captured_at, war_map
         FROM bounded
         WHERE total <= $2 OR rn = 1 OR rn > total - ($2 - 1)
         ORDER BY captured_at ASC",
    )
    .bind::<Text, _>(war_id)
    .bind::<BigInt, _>(WAR_MAP_HISTORY_MAX_FRAMES)
    .load(&mut conn)
    .await
    .map_err(|e| anyhow!("war map history query failed: {e}"))?;

    let mut frames: Vec<WarMapHistoryFrame> = Vec::new();
    for row in rows {
        let frame = WarMapHistoryFrame {
            captured_at: row.captured_at,
            war_map: serde_json::from_value::<WarMapSnapshot>(row.war_map)
                .map_err(|e| anyhow!("decode war map frame failed: {e}"))?,
        };
        if let Some(last) = frames.last_mut() {
            if last.captured_at == frame.captured_at {
                *last = frame;
                continue;
            }
        }
        frames.push(frame);
    }
    Ok(WarMapHistoryResponse {
        war_id: war_id.to_string(),
        interval_ms: WAR_MAP_FRAME_INTERVAL_MS,
        first_hour_interval_ms: WAR_MAP_FIRST_HOUR_INTERVAL_MS,
        first_hour_ms: WAR_MAP_FIRST_HOUR_MS,
        frames,
    })
}

pub async fn get_war_history_response(
    pool: &DbPool,
    war_id: &str,
    max_points: usize,
) -> Result<HistoryResponse> {
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    let max_points = max_points.max(1);
    conn.transaction(async |conn| -> Result<HistoryResponse> {
        begin_read_only_snapshot(conn).await?;
        let bounds = diesel::sql_query(
            "SELECT MIN(captured_at) AS earliest, MAX(captured_at) AS latest
             FROM samples WHERE war_id = $1 AND ok = 1",
        )
        .bind::<Text, _>(war_id)
        .get_result::<HistoryBoundsRow>(conn)
        .await
        .map_err(|e| anyhow!("war history bounds query failed: {e}"))?;
        match (bounds.earliest, bounds.latest) {
            (Some(earliest), Some(latest)) => {
                get_history_response_on_conn(conn, earliest, latest, Some(war_id), max_points).await
            }
            _ => Ok(HistoryResponse {
                from: 0,
                to: 0,
                bucket_ms: MIN_BUCKET_MS,
                rows: Vec::new(),
            }),
        }
    })
    .await
}

pub async fn get_wars(pool: &DbPool) -> Result<Vec<WarHistorySummary>> {
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    let rows: Vec<WarSummaryRow> = diesel::sql_query(
        "SELECT war_id, war_name, war_wartime, first_seen, last_seen, sample_count,
                war_points_needed, war_winning_faction_id, war_player_count,
                war_infantry_count, war_vehicle_count, war_tank_count, war_plane_count
         FROM (
             SELECT s.war_id, s.war_name, s.war_wartime, s.war_points_needed,
                    s.war_winning_faction_id, s.war_player_count, s.war_infantry_count,
                    s.war_vehicle_count, s.war_tank_count, s.war_plane_count,
                    COUNT(*) OVER w AS sample_count,
                    MIN(s.captured_at) OVER w AS first_seen,
                    MAX(s.captured_at) OVER w AS last_seen,
                    ROW_NUMBER() OVER w AS rn
             FROM samples s
             WHERE s.ok = 1 AND s.war_id IS NOT NULL AND s.war_id <> ''
             WINDOW w AS (
                 PARTITION BY s.war_id ORDER BY s.captured_at ASC
                 ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
             )
         ) ranked
         WHERE rn = sample_count
         ORDER BY last_seen DESC
         LIMIT 200",
    )
    .load(&mut conn)
    .await
    .map_err(|e| anyhow!("wars query failed: {e}"))?;
    Ok(rows
        .into_iter()
        .map(|row| WarHistorySummary {
            war_id: row.war_id,
            war_name: row.war_name,
            wartime: row.war_wartime,
            first_seen: row.first_seen,
            last_seen: row.last_seen,
            sample_count: row.sample_count,
            points_needed_for_victory: row.war_points_needed.map(i64::from),
            winning_faction_id: row.war_winning_faction_id,
            player_count: row.war_player_count.map(i64::from),
            infantry_count: row.war_infantry_count,
            vehicle_count: row.war_vehicle_count,
            tank_count: row.war_tank_count,
            plane_count: row.war_plane_count,
        })
        .collect())
}

fn round_to(value: f64, decimals: i32) -> f64 {
    let factor = 10f64.powi(decimals);
    (value * factor).round() / factor
}

pub fn downsample_history(rows: Vec<Value>, max_points: usize) -> HistoryResponse {
    let max_points = max_points.max(1);
    let from = rows
        .first()
        .and_then(|r| r.get("ts"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let to = rows
        .last()
        .and_then(|r| r.get("ts"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    if rows.len() <= max_points {
        let normalized = rows
            .into_iter()
            .map(|row| {
                let ts = row.get("ts").cloned().unwrap_or(Value::from(0));
                let mut object = Map::new();
                object.insert("ts".to_string(), ts);
                for key in HISTORY_KEYS {
                    object.insert(
                        (*key).to_string(),
                        row.get(*key).cloned().unwrap_or(Value::Null),
                    );
                }
                Value::Object(object)
            })
            .collect();
        return HistoryResponse {
            from,
            to,
            bucket_ms: MIN_BUCKET_MS,
            rows: normalized,
        };
    }
    let first = from;
    let last = to;
    let bucket_ms = compute_bucket_ms(first, last, max_points);
    let mut buckets: BTreeMap<i64, (i64, HashMap<&'static str, f64>, HashMap<&'static str, i64>)> =
        BTreeMap::new();
    for row in &rows {
        let ts = row.get("ts").and_then(Value::as_i64).unwrap_or(0);
        let bucket = ts.saturating_sub(ts.rem_euclid(bucket_ms));
        let entry = buckets
            .entry(bucket)
            .or_insert_with(|| (0, HashMap::new(), HashMap::new()));
        entry.0 += 1;
        for key in HISTORY_KEYS {
            if let Some(value) = row.get(*key).and_then(Value::as_f64) {
                *entry.1.entry(key).or_insert(0.0) += value;
                *entry.2.entry(key).or_insert(0) += 1;
            }
        }
    }
    let mut out = Vec::new();
    for (ts, (_, sums, counts)) in buckets {
        let mut obj = Map::new();
        obj.insert("ts".to_string(), Value::from(ts));
        for key in HISTORY_KEYS {
            let count = counts.get(key).copied().unwrap_or(0);
            let value = if count > 0 {
                round_to(sums.get(key).copied().unwrap_or(0.0) / count as f64, 2)
            } else {
                0.0
            };
            if count > 0 {
                obj.insert((*key).to_string(), Value::from(value));
            } else {
                obj.insert((*key).to_string(), Value::Null);
            }
        }
        out.push(Value::Object(obj));
    }
    HistoryResponse {
        from,
        to,
        bucket_ms,
        rows: out,
    }
}

#[derive(QueryableByName)]
struct StatusServerJsonRow {
    #[diesel(sql_type = Jsonb)]
    row_json: Value,
}

pub async fn get_status_latest(pool: &DbPool) -> Result<StatusLatest> {
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    let rows: Vec<StatusServerJsonRow> = diesel::sql_query(
        "WITH latest AS (
             SELECT captured_at FROM server_samples ORDER BY captured_at DESC LIMIT 1
         )
         SELECT to_jsonb(x) AS row_json FROM (
           SELECT id, captured_at AS \"capturedAt\", server_type AS \"serverType\", host, port, address, label, status,
                  latency_ms AS \"latencyMs\", ip, country, country_code AS \"countryCode\", isp, version,
                  server_time AS \"serverTime\", online_players AS \"onlinePlayers\", players_in_war AS \"playersInWar\",
                  irc_users AS \"ircUsers\", irc_channels AS \"ircChannels\", http_status AS \"httpStatus\",
                  details_json AS details, error
           FROM server_samples WHERE captured_at = (SELECT captured_at FROM latest)
           ORDER BY CASE server_type WHEN 'game' THEN 0 WHEN 'chat' THEN 1 WHEN 'irc' THEN 1 WHEN 'file' THEN 2 WHEN 'action' THEN 3 ELSE 4 END, label, address
         ) x",
    )
    .load(&mut conn)
    .await
    .map_err(|e| anyhow!("status latest query failed: {e}"))?;
    let servers: Vec<ServerSampleRow> = rows
        .into_iter()
        .filter_map(|r| serde_json::from_value(r.row_json).ok())
        .collect();
    if servers.is_empty() {
        return Ok(StatusLatest {
            captured_at: None,
            overall_status: "unknown".to_string(),
            summary: StatusSummary::default(),
            servers: Vec::new(),
        });
    }
    let by_cat = |cat: &str| -> Vec<&ServerSampleRow> {
        servers
            .iter()
            .filter(|s| category_of(&s.server_type) == cat)
            .collect()
    };
    let up_count =
        |list: &[&ServerSampleRow]| list.iter().filter(|s| s.status == "up").count() as i64;
    let game = by_cat("game");
    let chat = by_cat("chat");
    let file = by_cat("file");
    let action = by_cat("action");
    let web = by_cat("web");
    let settings = servers
        .iter()
        .filter(|s| s.server_type == "settings")
        .collect::<Vec<_>>();
    let summary = StatusSummary {
        game_servers_total: game.len() as i64,
        game_servers_up: up_count(&game),
        chat_servers_total: chat.len() as i64,
        chat_servers_up: up_count(&chat),
        file_servers_total: file.len() as i64,
        file_servers_up: up_count(&file),
        action_servers_total: action.len() as i64,
        action_servers_up: up_count(&action),
        web_servers_total: web.len() as i64,
        web_servers_up: up_count(&web),
        settings_ok: !settings.is_empty() && settings.iter().all(|s| s.status == "up"),
    };
    let overall_status = if !game.is_empty() && game.iter().all(|s| s.status == "down") {
        "outage"
    } else if servers.iter().any(|s| s.status != "up") {
        "degraded"
    } else {
        "operational"
    };
    Ok(StatusLatest {
        captured_at: Some(servers[0].captured_at),
        overall_status: overall_status.to_string(),
        summary,
        servers,
    })
}

pub async fn get_status_history(
    pool: &DbPool,
    from: i64,
    to: i64,
    address: Option<&str>,
) -> Result<Vec<ServerSampleRow>> {
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    let base_sql = "SELECT to_jsonb(x) AS row_json FROM (
           SELECT id, captured_at AS \"capturedAt\", server_type AS \"serverType\", host, port, address, label, status,
                  latency_ms AS \"latencyMs\", ip, country, country_code AS \"countryCode\", isp, version,
                  server_time AS \"serverTime\", online_players AS \"onlinePlayers\", players_in_war AS \"playersInWar\",
                  irc_users AS \"ircUsers\", irc_channels AS \"ircChannels\", http_status AS \"httpStatus\",
                  details_json AS details, error
           FROM server_samples WHERE captured_at >= $1 AND captured_at <= $2";
    let rows: Vec<StatusServerJsonRow> = if let Some(address) = address {
        diesel::sql_query(format!(
            "{base_sql} AND address = $3 ORDER BY captured_at ASC LIMIT 20000) x"
        ))
        .bind::<BigInt, _>(from)
        .bind::<BigInt, _>(to)
        .bind::<Text, _>(address)
        .load(&mut conn)
        .await
    } else {
        diesel::sql_query(format!(
            "{base_sql} ORDER BY captured_at ASC LIMIT 20000) x"
        ))
        .bind::<BigInt, _>(from)
        .bind::<BigInt, _>(to)
        .load(&mut conn)
        .await
    }
    .map_err(|e| anyhow!("status history query failed: {e}"))?;
    Ok(rows
        .into_iter()
        .filter_map(|r| serde_json::from_value(r.row_json).ok())
        .collect())
}

fn category_of(server_type: &str) -> &'static str {
    match server_type {
        "game" => "game",
        "chat" | "irc" => "chat",
        "file" => "file",
        "action" => "action",
        _ => "web",
    }
}

fn round_one(value: Option<f64>) -> Option<f64> {
    value.map(|v| (v * 10.0).round() / 10.0)
}

#[derive(QueryableByName)]
struct BucketRow {
    #[diesel(sql_type = BigInt)]
    bucket: i64,
    #[diesel(sql_type = Text)]
    cat: String,
    #[diesel(sql_type = BigInt)]
    samples: i64,
    #[diesel(sql_type = BigInt)]
    up: i64,
    #[diesel(sql_type = Nullable<Double>)]
    latency_sum: Option<f64>,
    #[diesel(sql_type = BigInt)]
    latency_count: i64,
}

#[derive(QueryableByName)]
struct TrendServerRow {
    #[diesel(sql_type = Jsonb)]
    row_json: Value,
}

#[derive(QueryableByName)]
struct HttpStatusRow {
    #[diesel(sql_type = Text)]
    server_type: String,
    #[diesel(sql_type = Text)]
    address: String,
    #[diesel(sql_type = Nullable<Text>)]
    label: Option<String>,
    #[diesel(sql_type = Integer)]
    http_status: i32,
    #[diesel(sql_type = BigInt)]
    count: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrendServerBase {
    server_type: String,
    category: String,
    host: String,
    port: i64,
    address: String,
    label: Option<String>,
    country: Option<String>,
    country_code: Option<String>,
    ip: Option<String>,
    samples: i64,
    up_samples: i64,
    degraded_samples: i64,
    down_samples: i64,
    uptime_pct: f64,
    avg_latency_ms: Option<f64>,
    min_latency_ms: Option<f64>,
    max_latency_ms: Option<f64>,
}

fn tx_key(server_type: &str, address: &str, label: Option<&str>) -> String {
    format!("{server_type}|{address}|{}", label.unwrap_or(""))
}

pub async fn get_status_trends(pool: &DbPool, from: i64, to: i64) -> Result<StatusTrends> {
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    let bucket_ms = compute_bucket_ms(from, to, 720);
    let (bucket_rows, server_rows, http_rows) =
        conn.transaction(async |conn| -> Result<(
            Vec<BucketRow>,
            Vec<TrendServerRow>,
            Vec<HttpStatusRow>,
        )> {
            begin_read_only_snapshot(conn).await?;
            let bucket_rows: Vec<BucketRow> = diesel::sql_query(
                "SELECT (captured_at / $1) * $1 AS bucket,
                        CASE server_type WHEN 'game' THEN 'game' WHEN 'chat' THEN 'chat' WHEN 'irc' THEN 'chat'
                          WHEN 'file' THEN 'file' WHEN 'action' THEN 'action' ELSE 'web' END AS cat,
                        COUNT(*)::bigint AS samples,
                        SUM(CASE WHEN status = 'up' THEN 1 ELSE 0 END)::bigint AS up,
                        SUM(latency_ms)::double precision AS latency_sum,
                        COUNT(latency_ms)::bigint AS latency_count
                 FROM server_samples
                 WHERE captured_at >= $2 AND captured_at <= $3
                 GROUP BY bucket, cat ORDER BY bucket ASC",
            )
            .bind::<BigInt, _>(bucket_ms)
            .bind::<BigInt, _>(from)
            .bind::<BigInt, _>(to)
            .load(conn)
            .await
            .map_err(|e| anyhow!("trend bucket query failed: {e}"))?;

            let server_rows: Vec<TrendServerRow> = diesel::sql_query(
                "SELECT to_jsonb(x) AS row_json FROM (
                    SELECT server_type AS \"serverType\", CASE server_type WHEN 'game' THEN 'game' WHEN 'chat' THEN 'chat'
                             WHEN 'irc' THEN 'chat' WHEN 'file' THEN 'file' WHEN 'action' THEN 'action' ELSE 'web' END AS category,
                           host, port, address, label, MAX(country) AS country, MAX(country_code) AS \"countryCode\",
                           MAX(ip) AS ip, COUNT(*)::bigint AS samples,
                           SUM(CASE WHEN status = 'up' THEN 1 ELSE 0 END)::bigint AS \"upSamples\",
                           SUM(CASE WHEN status = 'degraded' THEN 1 ELSE 0 END)::bigint AS \"degradedSamples\",
                           SUM(CASE WHEN status = 'down' THEN 1 ELSE 0 END)::bigint AS \"downSamples\",
                           ROUND((SUM(CASE WHEN status = 'up' THEN 1 ELSE 0 END)::numeric / NULLIF(COUNT(*), 0) * 100), 1)::double precision AS \"uptimePct\",
                           ROUND(AVG(latency_ms)::numeric, 1)::double precision AS \"avgLatencyMs\",
                           MIN(latency_ms)::double precision AS \"minLatencyMs\",
                           MAX(latency_ms)::double precision AS \"maxLatencyMs\"
                    FROM server_samples WHERE captured_at >= $1 AND captured_at <= $2
                    GROUP BY server_type, host, port, address, label ORDER BY server_type, address
                ) x",
            )
            .bind::<BigInt, _>(from)
            .bind::<BigInt, _>(to)
            .load(conn)
            .await
            .map_err(|e| anyhow!("trend server query failed: {e}"))?;

            let http_rows: Vec<HttpStatusRow> = diesel::sql_query(
                "SELECT server_type, address, label, http_status, COUNT(*)::bigint AS count
                 FROM server_samples WHERE captured_at >= $1 AND captured_at <= $2 AND http_status IS NOT NULL
                 GROUP BY server_type, address, label, http_status ORDER BY http_status ASC",
            )
            .bind::<BigInt, _>(from)
            .bind::<BigInt, _>(to)
            .load(conn)
            .await
            .map_err(|e| anyhow!("trend http status query failed: {e}"))?;

            Ok((bucket_rows, server_rows, http_rows))
        })
        .await?;

    let mut points: BTreeMap<i64, (StatusTrendPoint, f64, i64)> = BTreeMap::new();
    for row in bucket_rows {
        let entry = points.entry(row.bucket).or_insert_with(|| {
            (
                StatusTrendPoint {
                    ts: row.bucket,
                    samples: 0,
                    up: 0,
                    uptime_pct: None,
                    avg_latency_ms: None,
                    categories: empty_status_trend_categories(),
                },
                0.0,
                0,
            )
        });
        let cat = row.cat.clone();
        let uptime = if row.samples > 0 {
            round_one(Some(row.up as f64 / row.samples as f64 * 100.0))
        } else {
            None
        };
        let avg = if row.latency_count > 0 {
            row.latency_sum.map(|s| s / row.latency_count as f64)
        } else {
            None
        };
        entry.0.categories.insert(
            cat,
            StatusTrendCategory {
                samples: row.samples,
                up: row.up,
                uptime_pct: uptime,
                avg_latency_ms: round_one(avg),
            },
        );
        entry.0.samples += row.samples;
        entry.0.up += row.up;
        entry.1 += row.latency_sum.unwrap_or(0.0);
        entry.2 += row.latency_count;
    }
    let mut point_list = Vec::new();
    for (_, (mut point, latency_sum, latency_count)) in points {
        point.uptime_pct = if point.samples > 0 {
            round_one(Some(point.up as f64 / point.samples as f64 * 100.0))
        } else {
            None
        };
        point.avg_latency_ms = if latency_count > 0 {
            round_one(Some(latency_sum / latency_count as f64))
        } else {
            None
        };
        point_list.push(point);
    }

    let mut server_bases: Vec<TrendServerBase> = server_rows
        .into_iter()
        .filter_map(|r| serde_json::from_value(r.row_json).ok())
        .collect();
    let mut http_map: HashMap<String, Vec<StatusTrendHttpStatus>> = HashMap::new();
    for row in http_rows {
        let key = tx_key(&row.server_type, &row.address, row.label.as_deref());
        http_map
            .entry(key)
            .or_default()
            .push(StatusTrendHttpStatus {
                status: row.http_status as i64,
                count: row.count,
            });
    }
    let servers = server_bases
        .drain(..)
        .map(|base| {
            let key = tx_key(&base.server_type, &base.address, base.label.as_deref());
            let http_statuses = http_map.remove(&key).unwrap_or_default();
            StatusTrendServer {
                server_type: base.server_type,
                category: base.category,
                host: base.host,
                port: base.port,
                address: base.address,
                label: base.label,
                country: base.country,
                country_code: base.country_code,
                ip: base.ip,
                samples: base.samples,
                up_samples: base.up_samples,
                degraded_samples: base.degraded_samples,
                down_samples: base.down_samples,
                uptime_pct: base.uptime_pct,
                avg_latency_ms: base.avg_latency_ms,
                min_latency_ms: base.min_latency_ms,
                max_latency_ms: base.max_latency_ms,
                http_statuses,
            }
        })
        .collect();

    Ok(StatusTrends {
        from,
        to,
        bucket_ms,
        points: point_list,
        servers,
    })
}

pub async fn prune_samples(pool: &DbPool, retention_days: u64) -> Result<u64> {
    if retention_days == 0 {
        return Ok(0);
    }
    let cutoff = retention_cutoff_ms(retention_days);
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    conn.transaction(async |conn| -> Result<u64> {
        let latest: CapturedAtRow =
            diesel::sql_query("SELECT COALESCE(MAX(captured_at), 0) AS captured_at FROM samples")
                .get_result(conn)
                .await
                .map_err(|e| anyhow!("prune latest sample query failed: {e}"))?;
        let keep_latest = latest.captured_at;
        let mut deleted = 0u64;
        for table in ["server_samples", "monitor_samples", "samples"] {
            let sql = format!(
                "WITH doomed AS (
                     SELECT ctid FROM {table}
                     WHERE captured_at < $1 AND captured_at < $2
                     LIMIT $3
                 )
                 DELETE FROM {table} t USING doomed WHERE t.ctid = doomed.ctid"
            );
            for _ in 0..PRUNE_MAX_BATCHES_PER_TABLE {
                let count = diesel::sql_query(&sql)
                    .bind::<BigInt, _>(cutoff)
                    .bind::<BigInt, _>(keep_latest)
                    .bind::<BigInt, _>(PRUNE_BATCH_SIZE)
                    .execute(conn)
                    .await
                    .map_err(|e| anyhow!("prune {table} failed: {e}"))?;
                deleted += count as u64;
                if (count as i64) < PRUNE_BATCH_SIZE {
                    break;
                }
            }
        }
        Ok(deleted)
    })
    .await
}

pub async fn prune_raw_snapshots(pool: &DbPool, retention_days: u64) -> Result<u64> {
    if retention_days == 0 {
        return Ok(0);
    }
    let cutoff = retention_cutoff_ms(retention_days);
    let mut conn = pool
        .get()
        .await
        .map_err(|e| anyhow!("db pool error: {e}"))?;
    conn.transaction(async |conn| -> Result<u64> {
        let mut deleted = 0u64;
        let bounds = diesel::sql_query(
            "SELECT MAX(captured_at) AS latest,
                    MAX(captured_at) FILTER (WHERE ok = 1) AS latest_ok
             FROM sample_raw_snapshots",
        )
        .get_result::<RawBoundsRow>(conn)
        .await
        .map_err(|e| anyhow!("prune raw snapshot bounds query failed: {e}"))?;
        let latest = bounds.latest.unwrap_or(0);
        let latest_ok = bounds.latest_ok.unwrap_or(0);
        let raw_sql = "WITH doomed AS (
                SELECT ctid FROM sample_raw_snapshots
                WHERE captured_at < $1
                  AND captured_at < $2
                  AND (ok = 0 OR captured_at < $3)
                LIMIT $4
            )
            DELETE FROM sample_raw_snapshots t USING doomed WHERE t.ctid = doomed.ctid";
        for _ in 0..PRUNE_MAX_BATCHES_PER_TABLE {
            let count = diesel::sql_query(raw_sql)
                .bind::<BigInt, _>(cutoff)
                .bind::<BigInt, _>(latest)
                .bind::<BigInt, _>(latest_ok)
                .bind::<BigInt, _>(PRUNE_BATCH_SIZE)
                .execute(conn)
                .await
                .map_err(|e| anyhow!("prune raw snapshots failed: {e}"))?;
            deleted += count as u64;
            if (count as i64) < PRUNE_BATCH_SIZE {
                break;
            }
        }

        // Prune old middle frames for ended/recently inactive wars while
        // preserving each war's first and last stored frame and leaving active
        // (recently updated) wars untouched. war_map_latest stays as the tiny
        // final-state pointer for each war.
        let frames_sql = "WITH doomed AS (
                SELECT f.ctid
                FROM war_map_frames f
                WHERE f.captured_at < $1
                  AND f.captured_at > (
                      SELECT MIN(f2.captured_at) FROM war_map_frames f2
                      WHERE f2.war_id = f.war_id
                  )
                  AND f.captured_at < (
                      SELECT MAX(f2.captured_at) FROM war_map_frames f2
                      WHERE f2.war_id = f.war_id
                  )
                  AND NOT EXISTS (
                      SELECT 1 FROM war_map_latest l
                      WHERE l.war_id = f.war_id AND l.captured_at >= $1
                  )
                LIMIT $2
            )
            DELETE FROM war_map_frames f USING doomed WHERE f.ctid = doomed.ctid";
        for _ in 0..PRUNE_MAX_BATCHES_PER_TABLE {
            let count = diesel::sql_query(frames_sql)
                .bind::<BigInt, _>(cutoff)
                .bind::<BigInt, _>(PRUNE_BATCH_SIZE)
                .execute(conn)
                .await
                .map_err(|e| anyhow!("prune war map frames failed: {e}"))?;
            deleted += count as u64;
            if (count as i64) < PRUNE_BATCH_SIZE {
                break;
            }
        }
        Ok(deleted)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downsample_preserves_empty_rows_and_rounds_averages() {
        let rows = vec![
            serde_json::json!({"ts": 0, "totalOnline": 10.0}),
            serde_json::json!({"ts": 300000, "totalOnline": 20.0}),
        ];
        let response = downsample_history(rows, 1500);
        assert_eq!(response.bucket_ms, MIN_BUCKET_MS);
        assert_eq!(response.rows.len(), 2);
        assert_eq!(response.rows[0]["totalOnline"], 10.0);
        assert!(response.rows[0].get("monitorQueueSize").is_some());
    }

    #[test]
    fn downsamples_when_over_limit() {
        let rows: Vec<Value> = (0..10)
            .map(|i| serde_json::json!({"ts": i * 300000, "totalOnline": i}))
            .collect();
        let response = downsample_history(rows, 5);
        assert!(response.bucket_ms >= MIN_BUCKET_MS);
        assert!(response.rows.len() <= 5);
    }

    #[test]
    fn camel_case_key_conversion() {
        assert_eq!(key_to_camel("us_cp_infantry"), "usCpInfantry");
        assert_eq!(key_to_camel("monitor_queue_size"), "monitorQueueSize");
    }

    #[test]
    fn missing_chat_counts_are_stored_as_null() {
        let mut snapshot = Snapshot {
            captured_at: 1,
            players_in_war: None,
            wars: vec![WarStats {
                factions: vec![
                    FactionStats {
                        faction_id: "1".to_string(),
                        faction_template_id: 1,
                        irc_online: None,
                        ..Default::default()
                    },
                    FactionStats {
                        faction_id: "2".to_string(),
                        faction_template_id: 2,
                        irc_online: None,
                        ..Default::default()
                    },
                    FactionStats {
                        faction_id: "3".to_string(),
                        faction_template_id: 3,
                        irc_online: None,
                        ..Default::default()
                    },
                ],
                ..Default::default()
            }],
            ..Default::default()
        };
        let sample = build_sample_json(&snapshot);
        assert!(sample["players_in_war"].is_null());
        assert!(sample["us_online"].is_null());
        assert!(sample["de_online"].is_null());
        assert!(sample["su_online"].is_null());

        snapshot.players_in_war = Some(42);
        snapshot.wars[0].factions[0].irc_online = Some(10);
        snapshot.wars[0].factions[1].irc_online = Some(20);
        snapshot.wars[0].factions[2].irc_online = Some(12);
        let sample = build_sample_json(&snapshot);
        assert_eq!(sample["us_online"], 10);
        assert_eq!(sample["de_online"], 20);
        assert_eq!(sample["su_online"], 12);
    }

    #[test]
    fn war_map_frames_use_five_minute_buckets_for_first_hour() {
        let first_seen = 1_000_000_000i64;
        let five_minutes = WAR_MAP_FIRST_HOUR_INTERVAL_MS;
        assert_eq!(
            war_map_frame_interval_ms(None, Some(first_seen), first_seen),
            five_minutes
        );
        assert_eq!(
            war_map_frame_interval_ms(
                None,
                Some(first_seen),
                first_seen + WAR_MAP_FIRST_HOUR_MS - 1
            ),
            five_minutes
        );
        assert_eq!(
            war_map_frame_interval_ms(None, Some(first_seen), first_seen + WAR_MAP_FIRST_HOUR_MS),
            WAR_MAP_FRAME_INTERVAL_MS
        );
        let (start, end) = war_map_frame_bucket(first_seen, five_minutes);
        assert_eq!(start, first_seen - first_seen.rem_euclid(five_minutes));
        assert_eq!(end, start + five_minutes);
    }

    #[test]
    fn war_map_frame_interval_uses_war_duration_clock() {
        let begin_ms = 1_000_000_000i64;
        let war = WarStats {
            begin_time_ms: Some(begin_ms),
            day_cycle_time_scale: Some(4.0),
            winning_faction_id: "0".to_string(),
            ..Default::default()
        };
        // 15 real minutes at 4x game speed = 1 game-hour; still first hour just before.
        assert_eq!(
            war_map_frame_interval_ms(Some(&war), Some(begin_ms), begin_ms + 14 * 60 * 1000),
            WAR_MAP_FIRST_HOUR_INTERVAL_MS
        );
        assert_eq!(
            war_map_frame_interval_ms(Some(&war), Some(begin_ms), begin_ms + 15 * 60 * 1000),
            WAR_MAP_FRAME_INTERVAL_MS
        );
        // Fallback to observation window when war metadata is unavailable.
        assert_eq!(
            war_map_frame_interval_ms(None, Some(begin_ms), begin_ms + 10 * 60 * 1000),
            WAR_MAP_FIRST_HOUR_INTERVAL_MS
        );
    }

    #[test]
    fn sql_quoting_escapes_identifiers_and_literals() {
        assert_eq!(quote_ident("hng_app"), "\"hng_app\"");
        assert_eq!(quote_ident("a\"b"), "\"a\"\"b\"");
        assert_eq!(quote_literal("secret"), "'secret'");
        assert_eq!(quote_literal("a'b"), "'a''b'");
    }

    #[test]
    fn history_keys_map_to_known_columns() {
        for key in HISTORY_KEYS {
            let snake = to_snake(key);
            assert!(
                SAMPLE_COLUMNS.contains(&snake.as_str())
                    || MONITOR_COLUMNS.contains(&snake.as_str()),
                "history key {key} mapped to unknown column {snake}"
            );
        }
    }

    #[test]
    fn bucket_ms_is_clamped_and_never_overflows() {
        assert_eq!(compute_bucket_ms(0, 1, 1500), MIN_BUCKET_MS);
        assert_eq!(compute_bucket_ms(0, MIN_BUCKET_MS, 1), MIN_BUCKET_MS);
        assert_eq!(compute_bucket_ms(MIN_BUCKET_MS, 0, 1500), MIN_BUCKET_MS);
        assert_eq!(compute_bucket_ms(0, 1000, 0), MIN_BUCKET_MS);
        let extreme = compute_bucket_ms(i64::MIN, i64::MAX, 1);
        assert!(extreme > 0);
        assert!(extreme >= MIN_BUCKET_MS);
        let normal = compute_bucket_ms(0, 10 * 86_400_000, 1500);
        assert!(normal >= MIN_BUCKET_MS);
        assert!(normal % MIN_BUCKET_MS == 0);
    }

    #[test]
    fn downsample_handles_zero_max_points() {
        let rows = vec![
            serde_json::json!({"ts": 0, "totalOnline": 10.0}),
            serde_json::json!({"ts": 600000, "totalOnline": 20.0}),
        ];
        let response = downsample_history(rows, 0);
        assert!(response.bucket_ms >= MIN_BUCKET_MS);
        assert!(!response.rows.is_empty());
        assert!(response.rows.len() <= 2);
    }

    #[test]
    fn identifier_validation_rejects_unsafe_names() {
        assert!(validate_pg_identifier("role", "hng_app").is_ok());
        assert!(validate_pg_identifier("db", "hng_stats_2").is_ok());
        assert!(validate_pg_identifier("role", "").is_err());
        assert!(validate_pg_identifier("role", "1abc").is_err());
        assert!(validate_pg_identifier("role", "bad\"name").is_err());
        assert!(validate_pg_identifier("role", "a'b").is_err());
        assert!(validate_pg_identifier("role", &"a".repeat(64)).is_err());
        for table in APP_TABLES {
            assert!(validate_pg_identifier("table", table).is_ok());
        }
        for table in APP_READ_ONLY_TABLES {
            assert!(validate_pg_identifier("table", table).is_ok());
        }
        for sequence in APP_SEQUENCES {
            assert!(validate_pg_identifier("sequence", sequence).is_ok());
        }
    }

    #[test]
    fn retention_cutoff_saturates_for_huge_retention() {
        let now = chrono::Utc::now().timestamp_millis();
        let cutoff = retention_cutoff_ms(u64::MAX);
        assert!(cutoff <= now);
        assert!(retention_cutoff_ms(0) > 0);
    }
}

pub async fn cache_latest_and_status(pool: &DbPool, cache: &Cache) -> Result<()> {
    if let Some(snapshot) = get_latest_snapshot(pool).await? {
        cache
            .put_json(
                crate::cache::LATEST_CACHE_KEY,
                &snapshot,
                crate::cache::CACHE_TTL_SECONDS,
            )
            .await;
    }
    let status = get_status_latest(pool).await?;
    if status.captured_at.is_some() {
        cache
            .put_json(
                crate::cache::STATUS_CACHE_KEY,
                &status,
                crate::cache::CACHE_TTL_SECONDS,
            )
            .await;
    }
    Ok(())
}
