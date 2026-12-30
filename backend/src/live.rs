use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Result, anyhow, bail};
use prost::Message;
use tokio::sync::{Mutex, mpsc, oneshot};
use tokio::time::{Instant, timeout};
use tracing::{debug, info, warn};

use crate::cache::{CACHE_TTL_SECONDS, LATEST_CACHE_KEY};
use crate::collect::{
    CollectOptions, build_monitor_snapshot, collect_snapshot, convert_mission_resources,
    convert_mission_resources_with_lines, create_error_snapshot, qualify_action_game,
    split_host_port,
};
use crate::db::{
    acquire_advisory_lock, cache_latest_and_status, insert_snapshot, prune_raw_snapshots,
    prune_samples, release_advisory_lock,
};
use crate::events::StatsEvent;
use crate::hng::chunk::{
    Chunk, build_request, chunk_cmd_id, chunk_payload, chunk_title, keepalive_payload,
};
use crate::hng::client::{
    HngSession, HostingCenterInfoData, REQUEST_TIMEOUT, convert_monitor_load, encode_varint_field,
    parse_zulu_ms,
};
use crate::hng::proto::wire::{
    Battle, Battlefieldstatus, GetMissionDetailsRequest, HostingCenterInfo, MonitorLoadRequest,
    MonitorLoadResponse, Supplylinestatus, War,
};
use crate::models::{
    ServerStatusSample, Snapshot, WarMapActionGame, WarMapBattleLine, WarMapBattleResources,
    WarMapBattlefield, WarMapFactionResources, WarMapSkirmish, WarMapSnapshot, WarMapSupplyLine,
};
use crate::poll::{POLL_LOCK_KEY, POLL_TIMEOUT, send_alert};
use crate::settings::{LastDiscovered, SettingsDiscovery, discover_settings};
use crate::state::AppState;

pub const LIVE_SUBSCRIBE_TIMEOUT: Duration = Duration::from_secs(20);
pub const LIVE_UNSUBSCRIBE_TIMEOUT: Duration = Duration::from_secs(5);
const MONITOR_DEBOUNCE: Duration = Duration::from_secs(2);
const COMMAND_POLL_SLICE: Duration = Duration::from_millis(250);
const MAX_PENDING_PUSHES: usize = 4096;

const WARMAP_VIEW: &str = "subscribewarmapview";
const RESOURCE_VIEW: &str = "subscriberesourceview";
const HOSTING_CENTER_VIEW: &str = "SubscribeHostingCenterInfoView";

pub enum LiveCommand {
    Refresh {
        reply: oneshot::Sender<Result<Snapshot>>,
    },
}

#[derive(Clone)]
pub struct LiveHandle {
    tx: mpsc::Sender<LiveCommand>,
}

impl LiveHandle {
    pub fn new(tx: mpsc::Sender<LiveCommand>) -> Self {
        Self { tx }
    }

    pub async fn refresh(&self) -> Result<Snapshot> {
        let (reply_tx, reply_rx) = oneshot::channel();
        self.tx
            .send(LiveCommand::Refresh { reply: reply_tx })
            .await
            .map_err(|_| anyhow!("live collector unavailable"))?;
        reply_rx
            .await
            .map_err(|_| anyhow!("live collector stopped"))?
    }
}

pub fn spawn_live_collector(state: AppState, rx: mpsc::Receiver<LiveCommand>) {
    tokio::spawn(async move {
        let mut collector = LiveCollector::new(state, rx);
        collector.run().await;
    });
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn table_name(node: &Chunk) -> Option<String> {
    if node.data.is_empty() || node.data.len() > 64 {
        return None;
    }
    if node.data.iter().all(|b| (0x20..=0x7e).contains(b)) {
        Some(String::from_utf8_lossy(&node.data).into_owned())
    } else {
        None
    }
}

fn parse_delete_id(data: &[u8]) -> Option<i64> {
    let bytes: [u8; 8] = data.get(..8)?.try_into().ok()?;
    Some(i64::from_le_bytes(bytes))
}

async fn write_keepalive(session: &mut HngSession) -> Result<()> {
    let deadline = Instant::now() + Duration::from_secs(5);
    let keepalive = build_request("keepalive", 0, &keepalive_payload());
    session.client.conn.write_all(&keepalive, deadline).await?;
    Ok(())
}

async fn poll_live_chunk(session: &mut HngSession, wait: Duration) -> Result<Option<Chunk>> {
    let deadline = Instant::now() + Duration::from_secs(10);
    match timeout(wait, session.client.conn.read_chunk(deadline)).await {
        Ok(Ok(chunk)) => {
            if chunk_title(&chunk) == "keepaliverequest" {
                write_keepalive(session).await?;
                Ok(None)
            } else {
                Ok(Some(chunk))
            }
        }
        Ok(Err(err)) => Err(err),
        Err(_) => Ok(None),
    }
}

/// Issue one request on a connection that may also be receiving subscription pushes.
/// Pushes are handed back to the caller so they can be applied after the request completes.
async fn request_raw(
    session: &mut HngSession,
    command: &str,
    proto: &[u8],
    timeout_duration: Duration,
) -> Result<(String, Vec<u8>, Vec<Chunk>)> {
    let cmd_id = session.client.cmd_id.wrapping_add(1);
    session.client.cmd_id = cmd_id;
    let deadline = Instant::now() + timeout_duration;
    let req = build_request(command, cmd_id, proto);
    session.client.conn.write_all(&req, deadline).await?;
    let mut pushes = Vec::new();
    loop {
        let chunk = session.client.conn.read_chunk(deadline).await?;
        let title = chunk_title(&chunk);
        if title == "keepaliverequest" {
            let keepalive = build_request("keepalive", 0, &keepalive_payload());
            session.client.conn.write_all(&keepalive, deadline).await?;
            continue;
        }
        if title == "KeyValueChangeSet" {
            if pushes.len() >= MAX_PENDING_PUSHES {
                bail!("too many pending live pushes during request");
            }
            pushes.push(chunk);
            continue;
        }
        if title == "LoginQueueUpdate" {
            continue;
        }
        if chunk_cmd_id(&chunk) == cmd_id {
            return Ok((title, chunk_payload(&chunk), pushes));
        }
    }
}

async fn subscribe_view(
    session: &mut HngSession,
    view: &'static str,
    tables: &mut LiveTables,
    hosting_centers: &mut HashMap<i64, HostingCenterInfoData>,
) -> Result<()> {
    let cmd_id = session.client.cmd_id.wrapping_add(1);
    session.client.cmd_id = cmd_id;
    let deadline = Instant::now() + LIVE_SUBSCRIBE_TIMEOUT;
    let payload = encode_varint_field(1, 0);
    session
        .client
        .conn
        .write_all(&build_request(view, cmd_id, &payload), deadline)
        .await?;
    loop {
        let chunk = session.client.conn.read_chunk(deadline).await?;
        let title = chunk_title(&chunk);
        if title == "keepaliverequest" {
            let keepalive = build_request("keepalive", 0, &keepalive_payload());
            session.client.conn.write_all(&keepalive, deadline).await?;
            continue;
        }
        if title == "KeyValueChangeSet" {
            apply_changeset(&chunk, tables, hosting_centers);
            continue;
        }
        if title == "subscriberesponse" && chunk_cmd_id(&chunk) == cmd_id {
            return Ok(());
        }
        if title == "HandlerErrorResponse" {
            bail!("{view} subscription failed");
        }
        if chunk_cmd_id(&chunk) == cmd_id {
            bail!("unexpected {view} response: {title}");
        }
    }
}

async fn unsubscribe_view(session: &mut HngSession, command: &str) -> Result<()> {
    let cmd_id = session.client.cmd_id.wrapping_add(1);
    session.client.cmd_id = cmd_id;
    let payload = encode_varint_field(1, 0);
    let deadline = Instant::now() + LIVE_UNSUBSCRIBE_TIMEOUT;
    session
        .client
        .conn
        .write_all(&build_request(command, cmd_id, &payload), deadline)
        .await?;
    loop {
        let chunk = session.client.conn.read_chunk(deadline).await?;
        let title = chunk_title(&chunk);
        if title == "keepaliverequest" {
            let keepalive = build_request("keepalive", 0, &keepalive_payload());
            session.client.conn.write_all(&keepalive, deadline).await?;
            continue;
        }
        if title == "unsubscriberesponse" && chunk_cmd_id(&chunk) == cmd_id {
            return Ok(());
        }
        if title == "HandlerErrorResponse" {
            bail!("{command} failed");
        }
        if chunk_cmd_id(&chunk) == cmd_id {
            return Ok(());
        }
    }
}

#[derive(Default)]
struct LiveTables {
    battlefields: HashMap<i64, Battlefieldstatus>,
    supply_lines: HashMap<i64, Supplylinestatus>,
    battles: HashMap<i64, Battle>,
    wars: HashMap<i64, War>,
}

impl LiveTables {
    fn reset(&mut self) {
        self.battlefields.clear();
        self.supply_lines.clear();
        self.battles.clear();
        self.wars.clear();
    }

    fn active_war_id(&self) -> Option<i64> {
        if self.wars.is_empty() {
            return None;
        }
        if self.wars.len() == 1 {
            return self.wars.keys().next().copied();
        }
        let unfinished: Vec<i64> = self
            .wars
            .values()
            .filter(|war| war.winningfactionid == 0)
            .map(|war| war.id)
            .collect();
        if !unfinished.is_empty() {
            return unfinished.into_iter().max();
        }
        self.wars.keys().copied().max()
    }

    fn active_keys(&self) -> BTreeSet<(i64, i64)> {
        self.battles
            .values()
            .filter_map(|battle| match battle.map_entity_type_id {
                1 => Some((1, battle.map_entity_id)),
                3 => Some((3, battle.id)),
                _ => None,
            })
            .collect()
    }

    fn active_battle_slots(&self) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = self
            .battles
            .values()
            .filter(|battle| battle.map_entity_type_id == 1)
            .map(|battle| (battle.id.to_string(), battle.map_entity_id.to_string()))
            .collect();
        out.sort();
        out.dedup();
        out
    }

    fn active_skirmish_slots(&self) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = self
            .battles
            .values()
            .filter(|battle| battle.map_entity_type_id == 3)
            .map(|battle| (battle.id.to_string(), battle.map_entity_id.to_string()))
            .collect();
        out.sort();
        out.dedup();
        out
    }
}

#[derive(Default, Clone, Copy)]
struct PushEffects {
    map_changed: bool,
    hosting_changed: bool,
    resource_dirty: bool,
    war_changed: bool,
}

fn apply_changeset(
    chunk: &Chunk,
    tables: &mut LiveTables,
    hosting_centers: &mut HashMap<i64, HostingCenterInfoData>,
) -> PushEffects {
    let mut effects = PushEffects::default();
    let title = chunk_title(chunk);
    let root = if title == "KeyValueChangeSet" {
        match chunk.children.first() {
            Some(node) => node,
            None => chunk,
        }
    } else {
        chunk
    };
    for action_chunk in &root.children {
        let Some(action) = table_name(action_chunk) else {
            continue;
        };
        match action.as_str() {
            "set" => {
                for table_chunk in &action_chunk.children {
                    let Some(table) = table_name(table_chunk) else {
                        continue;
                    };
                    for entry in &table_chunk.children {
                        let bytes = entry.data.as_slice();
                        match table.as_str() {
                            "battlefieldstatus" => {
                                if let Ok(status) = Battlefieldstatus::decode(bytes) {
                                    tables.battlefields.insert(status.id, status);
                                    effects.map_changed = true;
                                }
                            }
                            "supplylinestatus" => {
                                if let Ok(status) = Supplylinestatus::decode(bytes) {
                                    tables.supply_lines.insert(status.id, status);
                                    effects.map_changed = true;
                                }
                            }
                            "battle" => {
                                if let Ok(battle) = Battle::decode(bytes) {
                                    tables.battles.insert(battle.id, battle);
                                    effects.map_changed = true;
                                }
                            }
                            "war" => {
                                if let Ok(war) = War::decode(bytes) {
                                    tables.wars.insert(war.id, war);
                                    effects.war_changed = true;
                                }
                            }
                            "HostingCenterInfo" => {
                                if let Ok(info) = HostingCenterInfo::decode(bytes) {
                                    hosting_centers.insert(
                                        info.id,
                                        HostingCenterInfoData {
                                            id: info.id.to_string(),
                                            ping_service_connect: info.ping_service_connect,
                                            name: info.name,
                                        },
                                    );
                                    effects.hosting_changed = true;
                                }
                            }
                            "armyresource"
                            | "FactionResourceConsumption"
                            | "FactionResourceProduction"
                            | "FactionResourceQueue" => {
                                effects.resource_dirty = true;
                            }
                            _ => {}
                        }
                    }
                }
            }
            "delete" => {
                for table_chunk in &action_chunk.children {
                    let Some(table) = table_name(table_chunk) else {
                        continue;
                    };
                    for entry in &table_chunk.children {
                        let Some(key) = parse_delete_id(&entry.data) else {
                            continue;
                        };
                        match table.as_str() {
                            "battlefieldstatus" => {
                                if tables.battlefields.remove(&key).is_some() {
                                    effects.map_changed = true;
                                }
                            }
                            "supplylinestatus" => {
                                if tables.supply_lines.remove(&key).is_some() {
                                    effects.map_changed = true;
                                }
                            }
                            "battle" => {
                                if tables.battles.remove(&key).is_some() {
                                    effects.map_changed = true;
                                }
                            }
                            "war" => {
                                if tables.wars.remove(&key).is_some() {
                                    effects.war_changed = true;
                                }
                            }
                            "HostingCenterInfo" => {
                                if hosting_centers.remove(&key).is_some() {
                                    effects.hosting_changed = true;
                                }
                            }
                            "armyresource"
                            | "FactionResourceConsumption"
                            | "FactionResourceProduction"
                            | "FactionResourceQueue" => {
                                effects.resource_dirty = true;
                            }
                            _ => {}
                        }
                    }
                }
            }
            _ => {}
        }
    }
    effects
}

struct LiveCollector {
    state: AppState,
    cmd_rx: mpsc::Receiver<LiveCommand>,
    session: Option<HngSession>,
    session_slot: Arc<Mutex<Option<HngSession>>>,
    discovery: Option<SettingsDiscovery>,
    snapshot: Option<Snapshot>,
    tables: LiveTables,
    hosting_centers: HashMap<i64, HostingCenterInfoData>,
    battle_resources: HashMap<String, Vec<WarMapFactionResources>>,
    battle_lines: HashMap<String, Vec<WarMapBattleLine>>,
    skirmish_resources: HashMap<String, Vec<WarMapFactionResources>>,
    skirmish_action_games: BTreeMap<String, WarMapActionGame>,
    action_games: BTreeMap<String, WarMapActionGame>,
    subscriptions: Vec<&'static str>,
    next_full_refresh_at: Instant,
    last_details_refresh: Option<Instant>,
    details_due: bool,
    last_db_write: Option<Instant>,
    next_monitor_refresh_at: Option<Instant>,
    alert_throttle: Option<Instant>,
    dirty: bool,
    needs_war_refresh: bool,
    force_next_refresh: bool,
}

impl LiveCollector {
    fn new(state: AppState, cmd_rx: mpsc::Receiver<LiveCommand>) -> Self {
        let now = Instant::now();
        let initial_delay = if state.config.fetch_on_startup {
            Duration::from_secs(0)
        } else {
            Duration::from_secs(state.config.live_fallback_seconds)
        };
        Self {
            state,
            cmd_rx,
            session: None,
            session_slot: Arc::new(Mutex::new(None)),
            discovery: None,
            snapshot: None,
            tables: LiveTables::default(),
            hosting_centers: HashMap::new(),
            battle_resources: HashMap::new(),
            battle_lines: HashMap::new(),
            skirmish_resources: HashMap::new(),
            skirmish_action_games: BTreeMap::new(),
            action_games: BTreeMap::new(),
            subscriptions: Vec::new(),
            next_full_refresh_at: now + initial_delay,
            last_details_refresh: None,
            details_due: false,
            last_db_write: None,
            next_monitor_refresh_at: None,
            alert_throttle: None,
            dirty: false,
            needs_war_refresh: false,
            force_next_refresh: false,
        }
    }

    async fn run(&mut self) {
        info!("Starting live collection loop");
        loop {
            if self.state.shutdown.is_cancelled() {
                break;
            }
            while let Ok(command) = self.cmd_rx.try_recv() {
                self.handle_command(command).await;
            }

            if self.needs_war_refresh {
                self.needs_war_refresh = false;
                info!("War change detected; scheduling immediate refresh");
                self.force_next_refresh = true;
                self.next_full_refresh_at = Instant::now();
            }

            let now = Instant::now();
            if now >= self.next_full_refresh_at {
                let force = std::mem::take(&mut self.force_next_refresh);
                if let Err(err) = self.full_refresh(force).await {
                    warn!(error = %err, "Live full refresh failed");
                }
            }

            let now = Instant::now();
            if self.session.is_some() {
                self.maybe_refresh_monitor(now).await;
                if self.details_due_now(now) {
                    self.refresh_details(now).await;
                }
            }
            if self.db_write_due(Instant::now()) {
                self.flush_db().await;
            }
            self.publish_dirty().await;

            let wait = self.next_wait();
            if let Some(session) = self.session.as_mut() {
                match poll_live_chunk(session, wait).await {
                    Ok(Some(chunk)) => {
                        self.handle_incoming_chunk(chunk).await;
                    }
                    Ok(None) => {}
                    Err(err) => {
                        warn!(error = %err, "Live game connection lost");
                        self.drop_session();
                    }
                }
            } else {
                tokio::select! {
                    command = self.cmd_rx.recv() => {
                        match command {
                            Some(command) => self.handle_command(command).await,
                            None => break,
                        }
                    }
                    _ = tokio::time::sleep(wait) => {}
                }
            }
        }
        if self.snapshot.is_some() {
            self.flush_db().await;
        }
        info!("Live collection loop stopped");
    }

    async fn handle_command(&mut self, command: LiveCommand) {
        match command {
            LiveCommand::Refresh { reply } => {
                let result = self.full_refresh(true).await;
                let _ = reply.send(result);
            }
        }
    }

    fn drop_session(&mut self) {
        if let Some(session) = self.session.take() {
            session.client.close();
        }
        self.subscriptions.clear();
        self.tables.reset();
        let retry = if self.state.config.live_fallback_seconds > 30 {
            30
        } else {
            self.state.config.live_fallback_seconds
        };
        self.next_full_refresh_at = Instant::now() + Duration::from_secs(retry);
    }

    fn next_wait(&self) -> Duration {
        let now = Instant::now();
        let mut wait = COMMAND_POLL_SLICE;
        if self.next_full_refresh_at > now {
            let until_full = self.next_full_refresh_at - now;
            if until_full < wait {
                wait = until_full;
            }
        } else {
            wait = Duration::from_millis(1);
        }
        if let Some(next) = self.next_monitor_refresh_at {
            if next <= now {
                return Duration::from_millis(1);
            }
            let until_monitor = next - now;
            if until_monitor < wait {
                wait = until_monitor;
            }
        }
        if self.db_write_due(now) {
            return Duration::from_millis(1);
        }
        if self.session.is_some() && self.details_due_now(now) {
            return Duration::from_millis(1);
        }
        wait.max(Duration::from_millis(1))
    }

    fn details_due_now(&self, now: Instant) -> bool {
        if self.session.is_none() || self.snapshot.is_none() {
            return false;
        }
        if self.details_due {
            return true;
        }
        match self.last_details_refresh {
            None => true,
            Some(last) => {
                now.saturating_duration_since(last)
                    >= Duration::from_secs(self.state.config.war_details_interval_seconds)
            }
        }
    }

    fn db_write_due(&self, now: Instant) -> bool {
        if self.snapshot.is_none() {
            return false;
        }
        match self.last_db_write {
            None => true,
            Some(last) => {
                now.saturating_duration_since(last)
                    >= Duration::from_secs(self.state.config.db_write_interval_seconds)
            }
        }
    }

    fn war_table_mismatch(&self) -> bool {
        let Some(table_war_id) = self.tables.active_war_id() else {
            return false;
        };
        let Some(snapshot_war_id) = self
            .snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.wars.first())
            .and_then(|war| war.id.parse::<i64>().ok())
        else {
            return false;
        };
        table_war_id != snapshot_war_id
    }

    async fn full_refresh(&mut self, force: bool) -> Result<Snapshot> {
        let last = self.discovery.as_ref().map(|discovery| LastDiscovered {
            game_servers: discovery.game_servers.clone(),
            irc_servers: discovery.irc_servers.clone(),
        });
        let discovery =
            discover_settings(&self.state.http_client, &self.state.config, last.as_ref()).await;

        if self.session.is_some() {
            if let Err(err) = self.unsubscribe_all().await {
                warn!(error = %err, "Failed to unsubscribe live views before refresh; reconnecting");
                self.drop_session();
            }
        }

        if let Some(session) = self.session.take() {
            *self.session_slot.lock().await = Some(session);
        }

        let captured_at = now_ms();
        let options = CollectOptions {
            username: self.state.config.hng_user.clone(),
            password: self.state.config.hng_pass.clone(),
            discovery: discovery.clone(),
            cache: self.state.cache.clone(),
            http_client: self.state.http_client.clone(),
            cloudflare_api_token: self.state.config.cloudflare_api_token.clone(),
            captured_at,
            session: Some(self.session_slot.clone()),
        };
        let snapshot = match timeout(POLL_TIMEOUT, collect_snapshot(options)).await {
            Ok(snapshot) => snapshot,
            Err(_) => create_error_snapshot(
                &discovery,
                &anyhow!("live refresh timed out after {}s", POLL_TIMEOUT.as_secs()),
                captured_at,
            ),
        };

        self.session = self.session_slot.lock().await.take();
        self.discovery = Some(discovery);
        let session_alive = self.session.is_some();
        let retry_delay = if self.session.is_some() || !discovery_ok(&self.discovery) {
            Duration::from_secs(self.state.config.live_fallback_seconds)
        } else {
            Duration::from_secs(self.state.config.live_fallback_seconds.min(30))
        };
        self.next_full_refresh_at = Instant::now() + retry_delay;

        let previous_war_id = self
            .snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.wars.first())
            .map(|war| war.id.clone());
        let next_war_id = snapshot.wars.first().map(|war| war.id.clone());
        let war_changed =
            previous_war_id.is_some() && next_war_id.is_some() && previous_war_id != next_war_id;
        if war_changed {
            info!(
                previous_war = ?previous_war_id,
                next_war = ?next_war_id,
                "Primary war changed; persisting final frame of previous war"
            );
            self.flush_db().await;
        }

        self.snapshot = Some(snapshot.clone());
        self.seed_details_from_snapshot(&snapshot);
        self.needs_war_refresh = false;

        if session_alive {
            match self.subscribe_all().await {
                Ok(()) => {
                    self.last_details_refresh = Some(Instant::now());
                    self.details_due = false;
                }
                Err(err) => {
                    warn!(error = %err, "Live subscription setup failed");
                    self.drop_session();
                }
            }
        }

        if !self.needs_war_refresh {
            if force || war_changed || self.last_db_write.is_none() {
                self.flush_db().await;
            } else {
                self.write_latest_cache_and_event("live").await;
            }
        }

        info!(
            captured_at = snapshot.captured_at,
            ok = snapshot.ok,
            "Live full refresh completed"
        );
        if !snapshot.ok {
            self.maybe_alert("Live collection error", snapshot.error.as_deref())
                .await;
        }
        Ok(snapshot)
    }

    fn seed_details_from_snapshot(&mut self, snapshot: &Snapshot) {
        self.battle_resources.clear();
        self.battle_lines.clear();
        self.skirmish_resources.clear();
        self.skirmish_action_games.clear();
        self.action_games.clear();
        let Some(war_map) = snapshot.war_map.as_ref() else {
            return;
        };
        for battle in &war_map.battle_resources {
            if !battle.resources.is_empty() {
                self.battle_resources
                    .insert(battle.battlefield_id.clone(), battle.resources.clone());
                if !battle.lines.is_empty() {
                    self.battle_lines
                        .insert(battle.battlefield_id.clone(), battle.lines.clone());
                }
            }
        }
        for skirmish in &war_map.skirmishes {
            if !skirmish.battle_id.is_empty() && !skirmish.resources.is_empty() {
                self.skirmish_resources
                    .insert(skirmish.battle_id.clone(), skirmish.resources.clone());
            }
            if !skirmish.battle_id.is_empty() && skirmish.players > 0 {
                self.skirmish_action_games.insert(
                    skirmish.battle_id.clone(),
                    WarMapActionGame {
                        battlefield_id: skirmish.supply_line_id.clone(),
                        players: skirmish.players,
                        ending: skirmish.ending,
                    },
                );
            }
        }
        for game in &war_map.action_games {
            self.action_games
                .insert(game.battlefield_id.clone(), game.clone());
        }
    }

    fn apply_war_metadata_to_snapshot(&mut self) -> bool {
        let Some(active_war_id) = self.tables.active_war_id() else {
            return false;
        };
        let Some(war_row) = self.tables.wars.get(&active_war_id) else {
            return false;
        };
        let begin_time_ms = parse_zulu_ms(&war_row.begintime);
        let end_time_ms = parse_zulu_ms(&war_row.endtime);
        let day_cycle_time_scale =
            if war_row.daycycletimescale.is_finite() && war_row.daycycletimescale > 0.0 {
                Some(f64::from(war_row.daycycletimescale))
            } else {
                None
            };
        let Some(snapshot) = self.snapshot.as_mut() else {
            return false;
        };
        let Some(war) = snapshot
            .wars
            .iter_mut()
            .find(|war| war.id == active_war_id.to_string())
        else {
            return false;
        };
        let changed = war.begin_time_ms != begin_time_ms
            || war.end_time_ms != end_time_ms
            || war.day_cycle_time_scale != day_cycle_time_scale;
        war.begin_time_ms = begin_time_ms;
        war.end_time_ms = end_time_ms;
        war.day_cycle_time_scale = day_cycle_time_scale;
        changed
    }

    async fn subscribe_all(&mut self) -> Result<()> {
        self.tables.reset();
        self.hosting_centers.clear();
        self.subscriptions.clear();

        for view in [WARMAP_VIEW, RESOURCE_VIEW, HOSTING_CENTER_VIEW] {
            let Some(session) = self.session.as_mut() else {
                bail!("no game session for subscription");
            };
            subscribe_view(session, view, &mut self.tables, &mut self.hosting_centers).await?;
            self.subscriptions.push(view);
        }
        let active_war = self
            .tables
            .active_war_id()
            .and_then(|war_id| self.tables.wars.get(&war_id));
        info!(
            battlefields = self.tables.battlefields.len(),
            supply_lines = self.tables.supply_lines.len(),
            battles = self.tables.battles.len(),
            wars = self.tables.wars.len(),
            hosting_centers = self.hosting_centers.len(),
            war_id = active_war.map(|war| war.id),
            war_begin = active_war.map(|war| war.begintime.as_str()),
            war_end = active_war.map(|war| war.endtime.as_str()),
            war_day_cycle_scale = active_war.map(|war| war.daycycletimescale),
            "Live push subscriptions ready"
        );

        if self.war_table_mismatch() {
            info!(
                live_war = self.tables.active_war_id(),
                "War map subscription is for a different war; scheduling refresh"
            );
            self.needs_war_refresh = true;
            return Ok(());
        }

        self.apply_war_metadata_to_snapshot();
        self.rebuild_action_servers();
        self.rebuild_war_map(false);
        Ok(())
    }

    async fn unsubscribe_all(&mut self) -> Result<()> {
        let views = std::mem::take(&mut self.subscriptions);
        for view in views.into_iter().rev() {
            let command = match view {
                WARMAP_VIEW => "unsubscribewarmapview",
                RESOURCE_VIEW => "unsubscriberesourceview",
                HOSTING_CENTER_VIEW => "UnsubscribeHostingCenterInfoView",
                _ => continue,
            };
            let Some(session) = self.session.as_mut() else {
                break;
            };
            unsubscribe_view(session, command).await?;
        }
        Ok(())
    }

    async fn handle_incoming_chunk(&mut self, chunk: Chunk) {
        let title = chunk_title(&chunk);
        if title == "KeyValueChangeSet" {
            self.apply_live_push(chunk).await;
        } else if title == "unsubscriberesponse" || title == "subscriberesponse" {
            debug!(title = %title, "Ignoring subscription response in idle loop");
        } else {
            debug!(title = %title, "Ignoring live chunk");
        }
    }

    async fn apply_live_push(&mut self, chunk: Chunk) {
        let before = self.tables.active_keys();
        let effects = apply_changeset(&chunk, &mut self.tables, &mut self.hosting_centers);
        if self.war_table_mismatch() {
            self.needs_war_refresh = true;
            return;
        }
        let metadata_changed = if effects.war_changed {
            self.apply_war_metadata_to_snapshot()
        } else {
            false
        };
        let active_changed = before != self.tables.active_keys();

        if effects.resource_dirty && self.session.is_some() {
            self.schedule_monitor_refresh();
        }
        if effects.hosting_changed {
            self.rebuild_action_servers();
        }
        if effects.map_changed {
            self.prune_inactive_details();
            if active_changed {
                self.details_due = true;
            }
        }
        if effects.map_changed {
            self.rebuild_war_map(true);
        } else if effects.hosting_changed || metadata_changed {
            self.mark_dirty();
        }
    }

    fn schedule_monitor_refresh(&mut self) {
        let at = Instant::now() + MONITOR_DEBOUNCE;
        self.next_monitor_refresh_at = Some(match self.next_monitor_refresh_at {
            Some(existing) if existing < at => existing,
            _ => at,
        });
    }

    async fn maybe_refresh_monitor(&mut self, now: Instant) {
        let Some(due) = self.next_monitor_refresh_at else {
            return;
        };
        if now < due {
            return;
        }
        self.next_monitor_refresh_at = None;
        if let Err(err) = self.refresh_monitor().await {
            warn!(error = %err, "Live monitor refresh failed");
        }
    }

    async fn refresh_monitor(&mut self) -> Result<()> {
        let Some(session) = self.session.as_mut() else {
            return Ok(());
        };
        let request = MonitorLoadRequest { request_type: 0 }.encode_to_vec();
        let (title, payload, pushes) = request_raw(
            session,
            "MonitorLoadRequest",
            &request,
            crate::hng::client::MONITOR_LOAD_TIMEOUT,
        )
        .await?;
        if title != "MonitorLoadResponse" {
            bail!("Unexpected monitor load response: {title}");
        }
        let mut effects = PushEffects::default();
        let before = self.tables.active_keys();
        for chunk in pushes {
            let applied = apply_changeset(&chunk, &mut self.tables, &mut self.hosting_centers);
            effects.map_changed |= applied.map_changed;
            effects.hosting_changed |= applied.hosting_changed;
            effects.resource_dirty |= applied.resource_dirty;
            effects.war_changed |= applied.war_changed;
        }
        let active_changed = before != self.tables.active_keys();
        if self.war_table_mismatch() {
            self.needs_war_refresh = true;
            return Ok(());
        }
        let metadata_changed = if effects.war_changed {
            self.apply_war_metadata_to_snapshot()
        } else {
            false
        };
        let response = MonitorLoadResponse::decode(payload.as_slice())
            .map_err(|e| anyhow!("decode MonitorLoadResponse failed: {e}"))?;
        let monitor = convert_monitor_load(response);
        let built = build_monitor_snapshot(Some(monitor));
        let monitor_json_changed = self
            .snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.monitor.as_ref())
            .and_then(|existing| serde_json::to_value(existing).ok())
            != serde_json::to_value(&built).ok();
        let faction_online_changed = match (&built, self.snapshot.as_mut()) {
            (Some(monitor), Some(snapshot)) => {
                crate::collect::apply_monitor_faction_online(snapshot, monitor)
            }
            _ => false,
        };
        let monitor_changed = monitor_json_changed || faction_online_changed;
        if monitor_json_changed {
            if let Some(snapshot) = self.snapshot.as_mut() {
                snapshot.monitor = built;
            }
        }
        if effects.resource_dirty {
            self.schedule_monitor_refresh();
        }
        if effects.hosting_changed {
            self.rebuild_action_servers();
        }
        if effects.map_changed {
            self.prune_inactive_details();
            if active_changed {
                self.details_due = true;
            }
        }
        if effects.map_changed {
            self.rebuild_war_map(true);
        } else if monitor_changed || effects.hosting_changed || metadata_changed {
            self.mark_dirty();
        }
        Ok(())
    }

    async fn refresh_details(&mut self, now: Instant) {
        self.last_details_refresh = Some(now);
        self.details_due = false;
        let war = self
            .snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.wars.first())
            .cloned();
        let Some(war) = war else {
            return;
        };
        if self.session.is_none() {
            return;
        }
        let active_battles = self.tables.active_battle_slots();
        let active_skirmishes = self.tables.active_skirmish_slots();
        if active_battles.is_empty() && active_skirmishes.is_empty() {
            self.prune_inactive_details();
            self.rebuild_war_map(false);
            return;
        }

        let mut successful_battlefields: Vec<(
            String,
            Vec<WarMapFactionResources>,
            Vec<WarMapBattleLine>,
            Option<WarMapActionGame>,
        )> = Vec::new();
        let mut successful_skirmishes: Vec<(
            String,
            Vec<WarMapFactionResources>,
            Option<WarMapActionGame>,
        )> = Vec::new();
        let mut pending_pushes: Vec<Chunk> = Vec::new();

        for (battle_id, battlefield_id) in &active_battles {
            let Ok(parsed_battle_id) = battle_id.parse::<i64>() else {
                continue;
            };
            let request = GetMissionDetailsRequest {
                mission_id: 0,
                battle_id: parsed_battle_id,
            }
            .encode_to_vec();
            let Some(session) = self.session.as_mut() else {
                break;
            };
            match request_raw(
                session,
                "GetMissionDetailsRequest",
                &request,
                REQUEST_TIMEOUT,
            )
            .await
            {
                Ok((title, payload, pushes)) => {
                    pending_pushes.extend(pushes);
                    if title != "GetMissionDetailsResponse" {
                        warn!(title = %title, "Unexpected mission details response");
                        continue;
                    }
                    match crate::hng::proto::wire::GetMissionDetailsResponse::decode(
                        payload.as_slice(),
                    ) {
                        Ok(details) => {
                            let (resources, lines) =
                                convert_mission_resources_with_lines(&details, &war);
                            let game = qualify_action_game(battlefield_id, &details);
                            successful_battlefields.push((
                                battlefield_id.clone(),
                                resources,
                                lines,
                                game,
                            ));
                        }
                        Err(err) => {
                            warn!(error = %err, battle_id = %battle_id, "Decode mission details failed");
                        }
                    }
                }
                Err(err) => {
                    warn!(error = %err, battle_id = %battle_id, "Battle details query failed");
                }
            }
        }

        for (battle_id, supply_line_id) in &active_skirmishes {
            let Ok(parsed_battle_id) = battle_id.parse::<i64>() else {
                continue;
            };
            let request = GetMissionDetailsRequest {
                mission_id: 0,
                battle_id: parsed_battle_id,
            }
            .encode_to_vec();
            let Some(session) = self.session.as_mut() else {
                break;
            };
            match request_raw(
                session,
                "GetMissionDetailsRequest",
                &request,
                REQUEST_TIMEOUT,
            )
            .await
            {
                Ok((title, payload, pushes)) => {
                    pending_pushes.extend(pushes);
                    if title != "GetMissionDetailsResponse" {
                        warn!(title = %title, "Unexpected skirmish details response");
                        continue;
                    }
                    match crate::hng::proto::wire::GetMissionDetailsResponse::decode(
                        payload.as_slice(),
                    ) {
                        Ok(details) => {
                            let resources = convert_mission_resources(&details, &war);
                            let game = qualify_action_game(supply_line_id, &details);
                            successful_skirmishes.push((battle_id.clone(), resources, game));
                        }
                        Err(err) => {
                            warn!(error = %err, battle_id = %battle_id, "Decode skirmish details failed");
                        }
                    }
                }
                Err(err) => {
                    warn!(error = %err, battle_id = %battle_id, "Skirmish details query failed");
                }
            }
        }

        let before = self.tables.active_keys();
        let mut effects = PushEffects::default();
        for chunk in pending_pushes {
            let applied = apply_changeset(&chunk, &mut self.tables, &mut self.hosting_centers);
            effects.map_changed |= applied.map_changed;
            effects.hosting_changed |= applied.hosting_changed;
            effects.resource_dirty |= applied.resource_dirty;
            effects.war_changed |= applied.war_changed;
        }
        let active_changed = before != self.tables.active_keys();
        if self.war_table_mismatch() {
            self.needs_war_refresh = true;
            return;
        }
        let metadata_changed = if effects.war_changed {
            self.apply_war_metadata_to_snapshot()
        } else {
            false
        };

        let mut successful_battlefield_ids: BTreeSet<String> = BTreeSet::new();
        let mut fresh_games: BTreeMap<String, WarMapActionGame> = BTreeMap::new();
        for (battlefield_id, resources, lines, game) in successful_battlefields {
            successful_battlefield_ids.insert(battlefield_id.clone());
            if resources.is_empty() {
                self.battle_resources.remove(&battlefield_id);
                self.battle_lines.remove(&battlefield_id);
            } else {
                self.battle_resources
                    .insert(battlefield_id.clone(), resources);
                if lines.is_empty() {
                    self.battle_lines.remove(&battlefield_id);
                } else {
                    self.battle_lines.insert(battlefield_id.clone(), lines);
                }
            }
            if let Some(game) = game {
                fresh_games
                    .entry(game.battlefield_id.clone())
                    .and_modify(|existing| {
                        existing.players += game.players;
                        existing.ending = existing.ending && game.ending;
                    })
                    .or_insert(game);
            }
        }
        for battlefield_id in successful_battlefield_ids {
            self.action_games.remove(&battlefield_id);
            if let Some(game) = fresh_games.remove(&battlefield_id) {
                self.action_games.insert(battlefield_id, game);
            }
        }
        for (battle_id, resources, game) in successful_skirmishes {
            if resources.is_empty() {
                self.skirmish_resources.remove(&battle_id);
            } else {
                self.skirmish_resources.insert(battle_id.clone(), resources);
            }
            self.skirmish_action_games.remove(&battle_id);
            if let Some(game) = game {
                self.skirmish_action_games.insert(battle_id, game);
            }
        }

        if effects.resource_dirty {
            self.schedule_monitor_refresh();
        }
        if effects.hosting_changed {
            self.rebuild_action_servers();
        }
        if effects.map_changed {
            self.prune_inactive_details();
            if active_changed {
                self.details_due = true;
            }
        }
        self.prune_inactive_details();
        self.rebuild_war_map(effects.map_changed || effects.hosting_changed);
        if metadata_changed && !effects.map_changed && !effects.hosting_changed {
            self.mark_dirty();
        }
    }

    fn prune_inactive_details(&mut self) {
        let active_battlefields: BTreeSet<String> = self
            .tables
            .battles
            .values()
            .filter(|battle| battle.map_entity_type_id == 1)
            .map(|battle| battle.map_entity_id.to_string())
            .collect();
        let active_skirmishes: BTreeSet<String> = self
            .tables
            .battles
            .values()
            .filter(|battle| battle.map_entity_type_id == 3)
            .map(|battle| battle.id.to_string())
            .collect();
        self.battle_resources
            .retain(|key, _| active_battlefields.contains(key));
        self.battle_lines
            .retain(|key, _| active_battlefields.contains(key));
        self.action_games
            .retain(|key, _| active_battlefields.contains(key));
        self.skirmish_resources
            .retain(|key, _| active_skirmishes.contains(key));
        self.skirmish_action_games
            .retain(|key, _| active_skirmishes.contains(key));
    }

    fn rebuild_action_servers(&mut self) {
        let Some(snapshot) = self.snapshot.as_mut() else {
            return;
        };
        let old_actions: Vec<ServerStatusSample> = snapshot
            .servers
            .iter()
            .filter(|sample| sample.server_type == "action")
            .cloned()
            .collect();
        let mut centers: Vec<HostingCenterInfoData> =
            self.hosting_centers.values().cloned().collect();
        centers.sort_by(|a, b| {
            a.name
                .cmp(&b.name)
                .then_with(|| a.ping_service_connect.cmp(&b.ping_service_connect))
        });
        if centers.is_empty() {
            snapshot
                .servers
                .retain(|sample| sample.server_type != "action");
            return;
        }
        let mut action_samples = Vec::with_capacity(centers.len());
        for center in centers {
            let address = center.ping_service_connect.clone();
            let existing = old_actions.iter().find(|sample| {
                sample.address == address || sample.label.as_deref() == Some(center.name.as_str())
            });
            if let Some(sample) = existing {
                let mut updated = sample.clone();
                updated.address = address.clone();
                updated.label = Some(center.name.clone());
                action_samples.push(updated);
                continue;
            }
            let addr = split_host_port(&address, 25000);
            action_samples.push(ServerStatusSample {
                server_type: "action".to_string(),
                host: addr.host,
                port: addr.port,
                address,
                label: Some(center.name),
                status: "degraded".to_string(),
                error: Some("Awaiting probe".to_string()),
                ..Default::default()
            });
        }
        snapshot
            .servers
            .retain(|sample| sample.server_type != "action");
        snapshot.servers.extend(action_samples);
    }

    fn build_war_map_snapshot(&self) -> WarMapSnapshot {
        let war = self
            .snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.wars.first());
        let faction_templates: HashMap<&str, i64> = war
            .map(|war| {
                war.factions
                    .iter()
                    .map(|faction| (faction.faction_id.as_str(), faction.faction_template_id))
                    .collect()
            })
            .unwrap_or_default();
        let map_faction = |faction_id: i64| -> i64 {
            if faction_id == 0 {
                0
            } else {
                faction_templates
                    .get(faction_id.to_string().as_str())
                    .copied()
                    .unwrap_or(0)
            }
        };

        let mut battlefields: Vec<WarMapBattlefield> = self
            .tables
            .battlefields
            .values()
            .map(|status| WarMapBattlefield {
                battlefield_id: status.battlefieldid.to_string(),
                faction_template_id: map_faction(status.factionid),
            })
            .collect();
        battlefields.sort_by(|a, b| a.battlefield_id.cmp(&b.battlefield_id));
        battlefields.dedup_by(|a, b| a.battlefield_id == b.battlefield_id);

        let mut supply_lines: Vec<WarMapSupplyLine> = self
            .tables
            .supply_lines
            .values()
            .map(|status| WarMapSupplyLine {
                supply_line_id: status.supplylineid.to_string(),
                faction_template_id: map_faction(status.factionid),
            })
            .collect();
        supply_lines.sort_by(|a, b| a.supply_line_id.cmp(&b.supply_line_id));
        supply_lines.dedup_by(|a, b| a.supply_line_id == b.supply_line_id);

        let mut active_battles: Vec<String> = self
            .tables
            .battles
            .values()
            .filter(|battle| battle.map_entity_type_id == 1)
            .map(|battle| battle.map_entity_id.to_string())
            .collect();
        active_battles.sort();
        active_battles.dedup();

        let mut skirmishes: Vec<WarMapSkirmish> = self
            .tables
            .battles
            .values()
            .filter(|battle| battle.map_entity_type_id == 3)
            .map(|battle| {
                let battle_id = battle.id.to_string();
                let position = if battle.position.is_finite() {
                    f64::from(battle.position.clamp(0.0, 1.0))
                } else {
                    0.5
                };
                let action_game = self.skirmish_action_games.get(&battle_id);
                WarMapSkirmish {
                    resources: self
                        .skirmish_resources
                        .get(&battle_id)
                        .cloned()
                        .unwrap_or_default(),
                    battle_id,
                    supply_line_id: battle.map_entity_id.to_string(),
                    position,
                    excluded_faction_template_id: map_faction(battle.excluded_faction_id),
                    players: action_game.map(|game| game.players).unwrap_or(0),
                    ending: action_game.map(|game| game.ending).unwrap_or(false),
                    start: battle.start.clone(),
                    activation_time_stamp: battle.activation_time_stamp.clone(),
                    start_time_ms: parse_zulu_ms(&battle.start),
                    activation_time_ms: parse_zulu_ms(&battle.activation_time_stamp),
                }
            })
            .collect();
        skirmishes.sort_by(|a, b| {
            a.supply_line_id
                .cmp(&b.supply_line_id)
                .then_with(|| a.battle_id.cmp(&b.battle_id))
        });

        let battle_timing_by_battlefield: HashMap<
            String,
            (String, String, Option<i64>, Option<i64>),
        > = self
            .tables
            .battles
            .values()
            .filter(|battle| battle.map_entity_type_id == 1)
            .map(|battle| {
                (
                    battle.map_entity_id.to_string(),
                    (
                        battle.start.clone(),
                        battle.activation_time_stamp.clone(),
                        parse_zulu_ms(&battle.start),
                        parse_zulu_ms(&battle.activation_time_stamp),
                    ),
                )
            })
            .collect();
        let battle_resources: Vec<WarMapBattleResources> = active_battles
            .iter()
            .filter_map(|battlefield_id| {
                let resources = self.battle_resources.get(battlefield_id)?;
                let (start, activation_time_stamp, start_time_ms, activation_time_ms) =
                    battle_timing_by_battlefield
                        .get(battlefield_id)
                        .cloned()
                        .unwrap_or_default();
                Some(WarMapBattleResources {
                    battlefield_id: battlefield_id.clone(),
                    resources: resources.clone(),
                    lines: self
                        .battle_lines
                        .get(battlefield_id)
                        .cloned()
                        .unwrap_or_default(),
                    start,
                    activation_time_stamp,
                    start_time_ms,
                    activation_time_ms,
                })
            })
            .collect();

        WarMapSnapshot {
            battlefields,
            supply_lines,
            active_battles,
            battle_resources,
            skirmishes,
            action_games: self.action_games.values().cloned().collect(),
        }
    }

    fn rebuild_war_map(&mut self, force_write: bool) {
        if self.snapshot.is_none() {
            return;
        }
        if self.session.is_none() && self.tables.battles.is_empty() {
            return;
        }
        let new_map = self.build_war_map_snapshot();
        let existing_json = self
            .snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.war_map.as_ref())
            .and_then(|map| serde_json::to_value(map).ok());
        let new_json = serde_json::to_value(&new_map).ok();
        let changed = existing_json != new_json;
        if let Some(snapshot) = self.snapshot.as_mut() {
            snapshot.war_map = Some(new_map);
        }
        if force_write || changed {
            self.mark_dirty();
        }
    }

    fn mark_dirty(&mut self) {
        if let Some(snapshot) = self.snapshot.as_mut() {
            snapshot.captured_at = now_ms();
        }
        self.dirty = true;
    }

    async fn publish_dirty(&mut self) {
        if !self.dirty {
            return;
        }
        self.write_latest_cache_and_event("live").await;
    }

    async fn write_latest_cache_and_event(&mut self, kind: &str) {
        let Some(snapshot) = self.snapshot.clone() else {
            return;
        };
        self.state
            .cache
            .put_json(LATEST_CACHE_KEY, &snapshot, CACHE_TTL_SECONDS)
            .await;
        self.dirty = false;
        self.state
            .events
            .publish_everywhere(
                &self.state.cache,
                StatsEvent {
                    captured_at: snapshot.captured_at,
                    ok: snapshot.ok,
                    kind: kind.to_string(),
                },
            )
            .await;
    }

    async fn flush_db(&mut self) {
        let Some(snapshot) = self.snapshot.clone() else {
            return;
        };
        let mut lock_conn = match acquire_advisory_lock(&self.state.pool, POLL_LOCK_KEY).await {
            Ok(conn) => conn,
            Err(err) if err.to_string() == "lock busy" => {
                debug!("Skipping live DB write-through; another poll holds the lock");
                return;
            }
            Err(err) => {
                warn!(error = %err, "Failed to acquire DB write lock");
                return;
            }
        };
        let now = now_ms();
        let mut to_store = snapshot.clone();
        to_store.captured_at = now;
        let result: Result<()> = async {
            insert_snapshot(&self.state.pool, &to_store).await?;
            if let Err(err) =
                prune_samples(&self.state.pool, self.state.config.sample_retention_days).await
            {
                warn!(error = %err, "Sample pruning failed");
            }
            if let Err(err) = prune_raw_snapshots(
                &self.state.pool,
                self.state.config.raw_snapshot_retention_days,
            )
            .await
            {
                warn!(error = %err, "Raw snapshot pruning failed");
            }
            cache_latest_and_status(&self.state.pool, &self.state.cache).await?;
            self.state.cache.bump_generation().await;
            Ok(())
        }
        .await;
        release_advisory_lock(&mut lock_conn, POLL_LOCK_KEY).await;
        drop(lock_conn);

        match result {
            Ok(()) => {
                if let Some(current) = self.snapshot.as_mut() {
                    current.captured_at = to_store.captured_at;
                }
                self.last_db_write = Some(Instant::now());
                self.dirty = false;
                let ok = to_store.ok;
                self.state
                    .events
                    .publish_everywhere(
                        &self.state.cache,
                        StatsEvent {
                            captured_at: to_store.captured_at,
                            ok,
                            kind: "snapshot".to_string(),
                        },
                    )
                    .await;
                info!(
                    captured_at = to_store.captured_at,
                    "Live snapshot written through to database"
                );
            }
            Err(err) => {
                warn!(error = %err, "Live DB write-through failed");
                self.maybe_alert("HNG Stats DB write-through failed", Some(&err.to_string()))
                    .await;
            }
        }
    }

    async fn maybe_alert(&mut self, title: &str, message: Option<&str>) {
        let now = Instant::now();
        if let Some(last) = self.alert_throttle {
            if now.saturating_duration_since(last) < Duration::from_secs(300) {
                return;
            }
        }
        self.alert_throttle = Some(now);
        let message = format!("{title}: {}", message.unwrap_or("unknown error"));
        let _ = send_alert(&self.state, &message).await;
    }
}

fn discovery_ok(discovery: &Option<SettingsDiscovery>) -> bool {
    discovery.as_ref().map(|d| d.ok).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(data: Vec<u8>, children: Vec<Chunk>) -> Chunk {
        Chunk {
            data,
            children,
            total_size: 0,
        }
    }

    fn set_chunk(table: &str, entries: Vec<Vec<u8>>) -> Chunk {
        let table_entries = entries
            .into_iter()
            .map(|entry| node(entry, Vec::new()))
            .collect();
        let table_chunk = node(table.as_bytes().to_vec(), table_entries);
        let action = node(b"set".to_vec(), vec![table_chunk]);
        let title = node(b"KeyValueChangeSet".to_vec(), vec![action]);
        node(vec![0u8; 4], vec![title])
    }

    fn delete_chunk(table: &str, ids: Vec<i64>) -> Chunk {
        let table_entries = ids
            .into_iter()
            .map(|id| node(id.to_le_bytes().to_vec(), Vec::new()))
            .collect();
        let table_chunk = node(table.as_bytes().to_vec(), table_entries);
        let action = node(b"delete".to_vec(), vec![table_chunk]);
        let title = node(b"KeyValueChangeSet".to_vec(), vec![action]);
        node(vec![0u8; 4], vec![title])
    }

    #[test]
    fn applies_warmap_set_and_delete_changesets() {
        let mut tables = LiveTables::default();
        let mut hosting = HashMap::new();
        let status = Battlefieldstatus {
            id: 11,
            warid: 1,
            battlefieldid: 100,
            factionid: 2,
            defencesetupid: 0,
        }
        .encode_to_vec();
        let battle = Battle {
            id: 21,
            warid: 1,
            map_entity_id: 100,
            map_entity_type_id: 1,
            start: String::new(),
            faction_count: 2,
            excluded_faction_id: 0,
            position: 0.0,
            activation_time_stamp: String::new(),
        }
        .encode_to_vec();
        let effects = apply_changeset(
            &set_chunk("battlefieldstatus", vec![status]),
            &mut tables,
            &mut hosting,
        );
        assert!(effects.map_changed);
        assert_eq!(tables.battlefields.len(), 1);
        apply_changeset(
            &set_chunk("battle", vec![battle]),
            &mut tables,
            &mut hosting,
        );
        assert_eq!(
            tables.active_battle_slots(),
            vec![("21".to_string(), "100".to_string())]
        );

        let effects = apply_changeset(&delete_chunk("battle", vec![21]), &mut tables, &mut hosting);
        assert!(effects.map_changed);
        assert!(tables.battles.is_empty());

        let effects = apply_changeset(
            &delete_chunk("battlefieldstatus", vec![11]),
            &mut tables,
            &mut hosting,
        );
        assert!(effects.map_changed);
        assert!(tables.battlefields.is_empty());
    }

    #[test]
    fn parses_war_zulu_timestamps() {
        let expected = chrono::DateTime::parse_from_rfc3339("2026-12-22T21:08:27Z")
            .expect("rfc3339")
            .timestamp_millis();
        assert_eq!(
            parse_zulu_ms("20261222210827Z").expect("zulu timestamp"),
            expected
        );
        assert_eq!(
            parse_zulu_ms("2026/12/22 21:08:27").expect("battle start timestamp"),
            expected
        );
        assert!(parse_zulu_ms("99991231225959Z").is_none());
        assert!(parse_zulu_ms("bad").is_none());
        assert!(parse_zulu_ms("1234567890123é").is_none());
    }

    #[test]
    fn tracks_active_war_from_war_table() {
        let mut tables = LiveTables::default();
        let mut hosting = HashMap::new();
        let war_one = War {
            id: 1,
            name: "one".to_string(),
            ..Default::default()
        }
        .encode_to_vec();
        let war_two = War {
            id: 2,
            name: "two".to_string(),
            ..Default::default()
        }
        .encode_to_vec();
        apply_changeset(
            &set_chunk("war", vec![war_one, war_two]),
            &mut tables,
            &mut hosting,
        );
        assert_eq!(tables.active_war_id(), Some(2));
        let finished = War {
            id: 2,
            name: "two".to_string(),
            winningfactionid: 1,
            ..Default::default()
        }
        .encode_to_vec();
        let next = War {
            id: 3,
            name: "three".to_string(),
            ..Default::default()
        }
        .encode_to_vec();
        apply_changeset(
            &set_chunk("war", vec![finished, next]),
            &mut tables,
            &mut hosting,
        );
        assert_eq!(tables.active_war_id(), Some(3));
        apply_changeset(&delete_chunk("war", vec![3]), &mut tables, &mut hosting);
        assert_eq!(tables.active_war_id(), Some(1));
    }

    #[test]
    fn applies_hosting_and_resource_pushes() {
        let mut tables = LiveTables::default();
        let mut hosting = HashMap::new();
        let info = HostingCenterInfo {
            id: 7,
            ping_service_connect: "1.2.3.4:25000".to_string(),
            name: "hc-7".to_string(),
        }
        .encode_to_vec();
        let effects = apply_changeset(
            &set_chunk("HostingCenterInfo", vec![info]),
            &mut tables,
            &mut hosting,
        );
        assert!(effects.hosting_changed);
        assert_eq!(hosting.get(&7).map(|h| h.name.as_str()), Some("hc-7"));

        let effects = apply_changeset(
            &set_chunk("armyresource", vec![vec![1, 2, 3]]),
            &mut tables,
            &mut hosting,
        );
        assert!(effects.resource_dirty);

        let effects = apply_changeset(
            &delete_chunk("HostingCenterInfo", vec![7]),
            &mut tables,
            &mut hosting,
        );
        assert!(effects.hosting_changed);
        assert!(hosting.is_empty());
    }
}
