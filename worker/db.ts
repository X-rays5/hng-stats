import { parseServerList } from "./settings";
import type {
  Env,
  FactionStats,
  HistoryRow,
  ServerAddress,
  ServerHealth,
  ServerKind,
  ServerSampleRow,
  Snapshot,
} from "./types";

const SAMPLE_COLUMNS = [
  "captured_at", "ok", "error",
  "server_time", "server_version", "total_online", "players_in_war", "irc_users", "irc_channels",
  "settings_ok", "game_servers_total", "game_servers_up", "irc_servers_total", "irc_servers_up",
  "war_id", "war_name", "war_wartime", "war_points_needed", "war_winning_faction_id",
  "war_battlefield_count", "war_assault_team_count", "war_player_count", "war_general_count",
  "war_infantry_count", "war_tank_count", "war_plane_count", "war_vehicle_count",
  "us_online", "de_online", "su_online",
  "us_war_players", "de_war_players", "su_war_players",
  "us_min_players", "de_min_players", "su_min_players",
  "us_max_players", "de_max_players", "su_max_players",
  "us_victory_points", "de_victory_points", "su_victory_points",
  "us_bonus", "de_bonus", "su_bonus",
  "us_battlefields", "de_battlefields", "su_battlefields",
  "us_battles_won", "de_battles_won", "su_battles_won",
  "us_battles_lost", "de_battles_lost", "su_battles_lost",
  "us_infantry_lost", "de_infantry_lost", "su_infantry_lost",
  "us_vehicles_lost", "de_vehicles_lost", "su_vehicles_lost",
  "us_tanks_lost", "de_tanks_lost", "su_tanks_lost",
  "us_planes_lost", "de_planes_lost", "su_planes_lost",
  "us_cp_infantry", "de_cp_infantry", "su_cp_infantry",
  "us_cp_armor", "de_cp_armor", "su_cp_armor",
  "us_cp_air", "de_cp_air", "su_cp_air",
  "raw_json",
] as const;

const SAMPLE_INSERT_SQL = `INSERT INTO samples (${SAMPLE_COLUMNS.join(", ")}) VALUES (${SAMPLE_COLUMNS.map(() => "?").join(", ")})`;

// D1 caps a table at 100 columns, so the extended/event data lives in a second table keyed by captured_at.
const EXTRA_COLUMNS = [
  "captured_at",
  "us_major_cities", "de_major_cities", "su_major_cities",
  "monitor_us_online", "monitor_de_online", "monitor_su_online",
  "monitor_queue_size", "concurrent_sessions", "action_sessions", "lobby_sessions",
  "total_skirmish_missions", "active_skirmish_missions", "total_assault_missions", "active_assault_missions",
  "monitor_hosting_centers", "action_capacity_free", "action_capacity_busy", "action_capacity_reserved",
  "action_running_servers", "action_players",
  "waiting_entries", "waiting_count", "avg_waiting_time", "peak_waiting_time",
  "auto_open_training", "auto_running_training",
  "auto_open_capture_infantry", "auto_running_capture_infantry",
  "auto_open_capture_tanks", "auto_running_capture_tanks",
  "auto_open_capture_combined", "auto_running_capture_combined",
  "auto_open_assault_small", "auto_running_assault_small",
  "auto_open_assault", "auto_running_assault",
  "avg_gold_available", "avg_credits_available", "avg_warfunds_available",
  "median_gold_available", "median_credits_available", "median_warfunds_available",
] as const;

const EXTRA_INSERT_SQL = `INSERT OR REPLACE INTO monitor_samples (${EXTRA_COLUMNS.join(", ")}) VALUES (${EXTRA_COLUMNS.map(() => "?").join(", ")})`;

const SERVER_INSERT_SQL = `INSERT INTO server_samples (
  captured_at, server_type, host, port, address, label, status, latency_ms,
  ip, country, country_code, isp, version, server_time, online_players, players_in_war,
  irc_users, irc_channels, http_status, details_json, error
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const PREFIXES = [
  ["us", 1],
  ["de", 2],
  ["su", 3],
] as const;

function factionFor(warFactions: FactionStats[] | undefined, templateId: number): FactionStats | undefined {
  return warFactions?.find((f) => f.factionTemplateId === templateId);
}

function buildSampleValues(snapshot: Snapshot): unknown[] {
  const primaryWar = snapshot.wars[0] ?? null;
  const factions = primaryWar?.factions;
  const settings = snapshot.servers.find((s) => s.type === "settings");
  const gameServers = snapshot.servers.filter((s) => s.type === "game");
  const ircServers = snapshot.servers.filter((s) => s.type === "chat" || (s.type as string) === "irc");

  const values: unknown[] = [
    snapshot.capturedAt,
    snapshot.ok ? 1 : 0,
    snapshot.error ?? null,
    snapshot.server?.servertime ?? null,
    snapshot.server?.version ?? null,
    snapshot.totalOnline,
    snapshot.playersInWar,
    snapshot.irc.totalUsers,
    snapshot.irc.channelsFormed,
    settings ? (settings.status === "up" ? 1 : 0) : null,
    gameServers.length,
    gameServers.filter((s) => s.status === "up").length,
    ircServers.length,
    ircServers.filter((s) => s.status === "up").length,
    primaryWar?.id ?? null,
    primaryWar?.name ?? null,
    primaryWar?.wartime ?? null,
    primaryWar?.pointsNeededForVictory ?? null,
    primaryWar?.winningFactionId ?? null,
    primaryWar?.battlefieldCount ?? null,
    primaryWar?.assaultTeamCount ?? null,
    primaryWar?.playerCount ?? null,
    primaryWar?.generalCount ?? null,
    primaryWar?.infantryCount ?? null,
    primaryWar?.tankCount ?? null,
    primaryWar?.planeCount ?? null,
    primaryWar?.vehicleCount ?? null,
  ];

  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.ircOnline ?? null);
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.playerCount ?? null);
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.minPlayerCount ?? null);
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.maxPlayerCount ?? null);
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.victoryPoints ?? null);
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.bonus ?? null);
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.battlefieldsControlled ?? null);
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.battlesWon ?? null);
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.battlesLost ?? null);
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.infantryLost ?? null);
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.vehiclesLost ?? null);
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.tanksLost ?? null);
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.planesLost ?? null);
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.commandPointsInfantry ?? null);
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.commandPointsArmor ?? null);
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.commandPointsAir ?? null);
  values.push(JSON.stringify(snapshot));
  if (values.length !== SAMPLE_COLUMNS.length) {
    throw new Error(`Internal sample column mismatch: ${values.length} values vs ${SAMPLE_COLUMNS.length} columns`);
  }
  return values;
}

export function buildExtraValues(snapshot: Snapshot): unknown[] | null {
  const primaryWar = snapshot.wars[0] ?? null;
  const factions = primaryWar?.factions;
  const monitor = snapshot.monitor ?? null;
  if (!monitor && snapshot.wars.length === 0) return null;

  const values: unknown[] = [snapshot.capturedAt];
  for (const [, templateId] of PREFIXES) values.push(factionFor(factions, templateId)?.ownedMajorCities.length ?? null);

  const monitorOnline = (templateId: number): number | null => {
    if (!monitor) return null;
    return monitor.wars.reduce(
      (sum, w) => sum + (w.factions.find((f) => f.factionTemplateId === templateId)?.playersOnline ?? 0),
      0,
    );
  };
  for (const [, templateId] of PREFIXES) values.push(monitorOnline(templateId));
  values.push(monitor?.playersInQueue ?? null);
  values.push(monitor?.sessions ?? null);
  values.push(monitor?.actionSessions ?? null);
  values.push(monitor?.lobbySessions ?? null);
  values.push(monitor ? monitor.wars.reduce((s, w) => s + w.totalSkirmishMissions, 0) : null);
  values.push(monitor ? monitor.wars.reduce((s, w) => s + w.activeSkirmishMissions, 0) : null);
  values.push(monitor ? monitor.wars.reduce((s, w) => s + w.totalAssaultMissions, 0) : null);
  values.push(monitor ? monitor.wars.reduce((s, w) => s + w.activeAssaultMissions, 0) : null);
  values.push(monitor?.hosting.centers ?? null);
  values.push(monitor?.hosting.free ?? null);
  values.push(monitor?.hosting.busy ?? null);
  values.push(monitor?.hosting.reserved ?? null);
  values.push(monitor?.hosting.runningServers ?? null);
  values.push(monitor?.hosting.players ?? null);
  values.push(monitor?.waiting.entries ?? null);
  values.push(monitor?.waiting.count ?? null);
  values.push(monitor?.waiting.avgWait ?? null);
  values.push(monitor?.waiting.peakWait ?? null);
  const auto = monitor?.autoGenerated ?? null;
  values.push(auto?.openTrainingMissions ?? null);
  values.push(auto?.runningTrainingMissions ?? null);
  values.push(auto?.openCaptureHoldInfantryMissions ?? null);
  values.push(auto?.runningCaptureHoldInfantryMissions ?? null);
  values.push(auto?.openCaptureHoldTanksMissions ?? null);
  values.push(auto?.runningCaptureHoldTanksMissions ?? null);
  values.push(auto?.openCaptureHoldCombinedMissions ?? null);
  values.push(auto?.runningCaptureHoldCombinedMissions ?? null);
  values.push(auto?.openAssaultSmallMissions ?? null);
  values.push(auto?.runningAssaultSmallMissions ?? null);
  values.push(auto?.openAssaultMissions ?? null);
  values.push(auto?.runningAssaultMissions ?? null);
  const currency = monitor?.currency ?? null;
  values.push(currency?.avgGoldAvailable ?? null);
  values.push(currency?.avgCreditsAvailable ?? null);
  values.push(currency?.avgWarfundsAvailable ?? null);
  values.push(currency?.medianGoldAvailable ?? null);
  values.push(currency?.medianCreditsAvailable ?? null);
  values.push(currency?.medianWarfundsAvailable ?? null);
  if (values.length !== EXTRA_COLUMNS.length) {
    throw new Error(`Internal monitor column mismatch: ${values.length} values vs ${EXTRA_COLUMNS.length} columns`);
  }
  return values;
}

export async function insertSnapshot(db: D1Database, snapshot: Snapshot): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  statements.push(db.prepare(SAMPLE_INSERT_SQL).bind(...buildSampleValues(snapshot)));
  const extraValues = buildExtraValues(snapshot);
  if (extraValues) statements.push(db.prepare(EXTRA_INSERT_SQL).bind(...extraValues));
  for (const s of snapshot.servers) {
    statements.push(
      db.prepare(SERVER_INSERT_SQL).bind(
        snapshot.capturedAt,
        s.type,
        s.host,
        s.port,
        s.address,
        s.label ?? null,
        s.status,
        s.latencyMs ?? null,
        s.ip ?? null,
        s.country ?? null,
        s.countryCode ?? null,
        s.isp ?? null,
        s.version ?? null,
        s.serverTime ?? null,
        s.onlinePlayers ?? null,
        s.playersInWar ?? null,
        s.ircUsers ?? null,
        s.ircChannels ?? null,
        s.httpStatus ?? null,
        s.details ? JSON.stringify(s.details) : null,
        s.error ?? null,
      ),
    );
  }
  await db.batch(statements);
}

export async function getLatestSnapshot(db: D1Database): Promise<Snapshot | null> {
  const row = await db
    .prepare("SELECT raw_json FROM samples ORDER BY captured_at DESC, id DESC LIMIT 1")
    .first<{ raw_json: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.raw_json) as Snapshot;
  } catch {
    return null;
  }
}

export async function getLatestCapturedAt(db: D1Database): Promise<number | null> {
  const row = await db.prepare("SELECT captured_at FROM samples ORDER BY captured_at DESC, id DESC LIMIT 1").first<{
    captured_at: number;
  }>();
  return row ? Number(row.captured_at) : null;
}

export async function getLastDiscovered(
  db: D1Database,
): Promise<{ gameServers: ServerAddress[]; ircServers: ServerAddress[] } | null> {
  const rows = await db
    .prepare("SELECT raw_json FROM samples WHERE ok = 1 ORDER BY captured_at DESC, id DESC LIMIT 5")
    .all<{ raw_json: string }>();
  for (const row of rows.results ?? []) {
    try {
      const snap = JSON.parse(row.raw_json) as Snapshot;
      const game = parseServerList((snap.discovered?.gameServers ?? []).join(","));
      const irc = parseServerList((snap.discovered?.ircServers ?? []).join(","));
      if (game.length > 0 || irc.length > 0) return { gameServers: game, ircServers: irc };
    } catch {
      // try older row
    }
  }
  return null;
}

const BASE_HISTORY_KEYS = [
  "totalOnline", "playersInWar", "ircUsers", "ircChannels",
  "settingsOk", "gameServersTotal", "gameServersUp", "ircServersTotal", "ircServersUp",
  "warPlayerCount", "warGeneralCount", "warInfantryCount", "warTankCount", "warPlaneCount", "warVehicleCount",
  "warBattlefieldCount", "warAssaultTeamCount",
  "usOnline", "deOnline", "suOnline",
  "usWarPlayers", "deWarPlayers", "suWarPlayers",
  "usMinPlayers", "deMinPlayers", "suMinPlayers",
  "usMaxPlayers", "deMaxPlayers", "suMaxPlayers",
  "usVictoryPoints", "deVictoryPoints", "suVictoryPoints",
  "usBonus", "deBonus", "suBonus",
  "usBattlefields", "deBattlefields", "suBattlefields",
  "usBattlesWon", "deBattlesWon", "suBattlesWon",
  "usBattlesLost", "deBattlesLost", "suBattlesLost",
  "usInfantryLost", "deInfantryLost", "suInfantryLost",
  "usVehiclesLost", "deVehiclesLost", "suVehiclesLost",
  "usTanksLost", "deTanksLost", "suTanksLost",
  "usPlanesLost", "dePlanesLost", "suPlanesLost",
  "usCpInfantry", "deCpInfantry", "suCpInfantry",
  "usCpArmor", "deCpArmor", "suCpArmor",
  "usCpAir", "deCpAir", "suCpAir",
] as const;

const EXTRA_HISTORY_KEYS = [
  "usMajorCities", "deMajorCities", "suMajorCities",
  "monitorUsOnline", "monitorDeOnline", "monitorSuOnline",
  "monitorQueueSize", "concurrentSessions", "actionSessions", "lobbySessions",
  "totalSkirmishMissions", "activeSkirmishMissions", "totalAssaultMissions", "activeAssaultMissions",
  "monitorHostingCenters", "actionCapacityFree", "actionCapacityBusy", "actionCapacityReserved",
  "actionRunningServers", "actionPlayers",
  "waitingEntries", "waitingCount", "avgWaitingTime", "peakWaitingTime",
  "autoOpenTraining", "autoRunningTraining",
  "autoOpenCaptureInfantry", "autoRunningCaptureInfantry",
  "autoOpenCaptureTanks", "autoRunningCaptureTanks",
  "autoOpenCaptureCombined", "autoRunningCaptureCombined",
  "autoOpenAssaultSmall", "autoRunningAssaultSmall",
  "autoOpenAssault", "autoRunningAssault",
  "avgGoldAvailable", "avgCreditsAvailable", "avgWarfundsAvailable",
  "medianGoldAvailable", "medianCreditsAvailable", "medianWarfundsAvailable",
] as const;

function toSnake(key: string): string {
  return key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

const HISTORY_KEYS = [...BASE_HISTORY_KEYS, ...EXTRA_HISTORY_KEYS] as const;

const BASE_HISTORY_SELECT = `SELECT captured_at AS ts, ${BASE_HISTORY_KEYS.map((k) => `${toSnake(k)} AS ${k}`).join(", ")}
FROM samples
WHERE captured_at >= ? AND captured_at <= ?
ORDER BY captured_at ASC
LIMIT 20000`;

const EXTRA_HISTORY_SELECT = `SELECT captured_at AS ts, ${EXTRA_HISTORY_KEYS.map((k) => `${toSnake(k)} AS ${k}`).join(", ")}
FROM monitor_samples
WHERE captured_at >= ? AND captured_at <= ?
ORDER BY captured_at ASC
LIMIT 20000`;

function mapBaseHistoryRow(row: Record<string, unknown>): HistoryRow {
  const out: Record<string, unknown> = { ts: Number(row.ts) };
  for (const key of BASE_HISTORY_KEYS) {
    const v = row[key];
    out[key] = v === null || v === undefined ? null : Number(v);
  }
  for (const key of EXTRA_HISTORY_KEYS) out[key] = null;
  return out as unknown as HistoryRow;
}

function applyExtraHistoryRow(target: HistoryRow, row: Record<string, unknown>): void {
  const out = target as unknown as Record<string, unknown>;
  for (const key of EXTRA_HISTORY_KEYS) {
    const v = row[key];
    out[key] = v === null || v === undefined ? null : Number(v);
  }
}

export async function getHistoryRows(db: D1Database, from: number, to: number): Promise<HistoryRow[]> {
  const [baseRes, extraRes] = await Promise.all([
    db.prepare(BASE_HISTORY_SELECT).bind(from, to).all<Record<string, unknown>>(),
    db.prepare(EXTRA_HISTORY_SELECT).bind(from, to).all<Record<string, unknown>>(),
  ]);
  const rows = (baseRes.results ?? []).map(mapBaseHistoryRow);
  if ((extraRes.results ?? []).length > 0) {
    const byTs = new Map<number, HistoryRow>();
    for (const row of rows) byTs.set(row.ts, row);
    for (const extra of extraRes.results ?? []) {
      const target = byTs.get(Number(extra.ts));
      if (target) applyExtraHistoryRow(target, extra);
    }
  }
  return rows;
}

export function downsampleHistory(rows: HistoryRow[], maxPoints = 1500): { rows: HistoryRow[]; bucketMs: number } {
  if (rows.length <= maxPoints) return { rows, bucketMs: 300000 };
  const first = rows[0].ts;
  const last = rows[rows.length - 1].ts;
  const range = Math.max(1, last - first);
  const bucketMs = Math.max(300000, Math.ceil(range / maxPoints / 300000) * 300000);
  const buckets = new Map<number, { count: number; sums: Record<string, number>; present: Record<string, number> }>();
  for (const row of rows) {
    const bucket = Math.floor(row.ts / bucketMs) * bucketMs;
    let entry = buckets.get(bucket);
    if (!entry) {
      entry = { count: 0, sums: {}, present: {} };
      buckets.set(bucket, entry);
    }
    entry.count++;
    for (const key of HISTORY_KEYS) {
      const value = row[key];
      if (value === null || value === undefined) continue;
      entry.sums[key] = (entry.sums[key] ?? 0) + value;
      entry.present[key] = (entry.present[key] ?? 0) + 1;
    }
  }
  const out: HistoryRow[] = [];
  for (const [ts, entry] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    const obj: Record<string, unknown> = { ts };
    for (const key of HISTORY_KEYS) {
      const count = entry.present[key] ?? 0;
      obj[key] = count > 0 ? Math.round((entry.sums[key] / count) * 100) / 100 : null;
    }
    out.push(obj as unknown as HistoryRow);
  }
  return { rows: out, bucketMs };
}

function parseDetails(value: unknown): ServerSampleRow["details"] {
  if (typeof value !== "string" || !value) return null;
  try {
    return JSON.parse(value) as ServerSampleRow["details"];
  } catch {
    return null;
  }
}

function mapServerRow(row: Record<string, unknown>): ServerSampleRow {
  return {
    id: row.id === undefined ? undefined : Number(row.id),
    capturedAt: Number(row.captured_at),
    serverType: String(row.server_type) as ServerSampleRow["serverType"],
    host: String(row.host),
    port: Number(row.port),
    address: String(row.address),
    label: row.label === null || row.label === undefined ? null : String(row.label),
    status: String(row.status) as ServerHealth,
    latencyMs: row.latency_ms === null || row.latency_ms === undefined ? null : Number(row.latency_ms),
    ip: row.ip === null || row.ip === undefined ? null : String(row.ip),
    country: row.country === null || row.country === undefined ? null : String(row.country),
    countryCode: row.country_code === null || row.country_code === undefined ? null : String(row.country_code),
    isp: row.isp === null || row.isp === undefined ? null : String(row.isp),
    version: row.version === null || row.version === undefined ? null : String(row.version),
    serverTime: row.server_time === null || row.server_time === undefined ? null : String(row.server_time),
    onlinePlayers: row.online_players === null || row.online_players === undefined ? null : Number(row.online_players),
    playersInWar: row.players_in_war === null || row.players_in_war === undefined ? null : Number(row.players_in_war),
    ircUsers: row.irc_users === null || row.irc_users === undefined ? null : Number(row.irc_users),
    ircChannels: row.irc_channels === null || row.irc_channels === undefined ? null : Number(row.irc_channels),
    httpStatus: row.http_status === null || row.http_status === undefined ? null : Number(row.http_status),
    details: parseDetails(row.details_json),
    error: row.error === null || row.error === undefined ? null : String(row.error),
  };
}

export type ServerCategory = "game" | "chat" | "file" | "action" | "web";

export function categoryOf(serverType: string): ServerCategory {
  switch (serverType) {
    case "game":
      return "game";
    case "chat":
    case "irc":
      return "chat";
    case "file":
      return "file";
    case "action":
      return "action";
    default:
      return "web";
  }
}

export interface StatusSummary {
  gameServersTotal: number;
  gameServersUp: number;
  chatServersTotal: number;
  chatServersUp: number;
  fileServersTotal: number;
  fileServersUp: number;
  actionServersTotal: number;
  actionServersUp: number;
  webServersTotal: number;
  webServersUp: number;
  settingsOk: boolean;
}

export interface StatusLatest {
  capturedAt: number | null;
  overallStatus: "operational" | "degraded" | "outage" | "unknown";
  summary: StatusSummary;
  servers: ServerSampleRow[];
}

const SERVER_SELECT_COLUMNS = `id, captured_at, server_type, host, port, address, label, status, latency_ms,
  ip, country, country_code, isp, version, server_time, online_players, players_in_war, irc_users, irc_channels,
  http_status, details_json, error`;

export async function getStatusLatest(db: D1Database): Promise<StatusLatest> {
  const rows = await db
    .prepare(
      `SELECT ${SERVER_SELECT_COLUMNS}
       FROM server_samples
       WHERE captured_at = (SELECT MAX(captured_at) FROM server_samples)
       ORDER BY CASE server_type
         WHEN 'game' THEN 0
         WHEN 'chat' THEN 1
         WHEN 'irc' THEN 1
         WHEN 'file' THEN 2
         WHEN 'action' THEN 3
         ELSE 4
       END, label, address`,
    )
    .all<Record<string, unknown>>();
  const servers = (rows.results ?? []).map(mapServerRow);
  if (servers.length === 0) {
    return {
      capturedAt: null,
      overallStatus: "unknown",
      summary: {
        gameServersTotal: 0,
        gameServersUp: 0,
        chatServersTotal: 0,
        chatServersUp: 0,
        fileServersTotal: 0,
        fileServersUp: 0,
        actionServersTotal: 0,
        actionServersUp: 0,
        webServersTotal: 0,
        webServersUp: 0,
        settingsOk: false,
      },
      servers: [],
    };
  }
  const byCategory = (cat: ServerCategory) => servers.filter((s) => categoryOf(s.serverType) === cat);
  const game = byCategory("game");
  const chat = byCategory("chat");
  const file = byCategory("file");
  const action = byCategory("action");
  const web = byCategory("web");
  const settings = servers.filter((s) => s.serverType === "settings");
  const upCount = (rows: ServerSampleRow[]) => rows.filter((s) => s.status === "up").length;
  const summary: StatusSummary = {
    gameServersTotal: game.length,
    gameServersUp: upCount(game),
    chatServersTotal: chat.length,
    chatServersUp: upCount(chat),
    fileServersTotal: file.length,
    fileServersUp: upCount(file),
    actionServersTotal: action.length,
    actionServersUp: upCount(action),
    webServersTotal: web.length,
    webServersUp: upCount(web),
    settingsOk: settings.length > 0 && settings.every((s) => s.status === "up"),
  };
  let overallStatus: StatusLatest["overallStatus"] = "operational";
  if (game.length > 0 && game.every((s) => s.status === "down")) overallStatus = "outage";
  else if (servers.some((s) => s.status !== "up")) overallStatus = "degraded";
  return {
    capturedAt: servers[0].capturedAt,
    overallStatus,
    summary,
    servers,
  };
}

export async function getStatusHistory(
  db: D1Database,
  from: number,
  to: number,
  address?: string,
): Promise<ServerSampleRow[]> {
  const sql = address
    ? `SELECT ${SERVER_SELECT_COLUMNS}
       FROM server_samples
       WHERE captured_at >= ? AND captured_at <= ? AND address = ?
       ORDER BY captured_at ASC
       LIMIT 20000`
    : `SELECT ${SERVER_SELECT_COLUMNS}
       FROM server_samples
       WHERE captured_at >= ? AND captured_at <= ?
       ORDER BY captured_at ASC
       LIMIT 20000`;
  const stmt = address ? db.prepare(sql).bind(from, to, address) : db.prepare(sql).bind(from, to);
  const res = await stmt.all<Record<string, unknown>>();
  return (res.results ?? []).map(mapServerRow);
}

export interface StatusTrendCategory {
  samples: number;
  up: number;
  uptimePct: number | null;
  avgLatencyMs: number | null;
}

export interface StatusTrendPoint {
  ts: number;
  samples: number;
  up: number;
  uptimePct: number | null;
  avgLatencyMs: number | null;
  categories: Record<ServerCategory, StatusTrendCategory>;
}

export interface StatusTrendServer {
  serverType: string;
  category: ServerCategory;
  host: string;
  port: number;
  address: string;
  label: string | null;
  country: string | null;
  countryCode: string | null;
  ip: string | null;
  samples: number;
  upSamples: number;
  degradedSamples: number;
  downSamples: number;
  uptimePct: number;
  avgLatencyMs: number | null;
  minLatencyMs: number | null;
  maxLatencyMs: number | null;
  httpStatuses: Array<{ status: number; count: number }>;
}

export interface StatusTrends {
  from: number;
  to: number;
  bucketMs: number;
  points: StatusTrendPoint[];
  servers: StatusTrendServer[];
}

function roundOne(value: number | null | undefined): number | null {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  return Math.round(value * 10) / 10;
}

function serverKey(serverType: string, address: string, label: string | null): string {
  return `${serverType}|${address}|${label ?? ""}`;
}

function emptyTrendCategory(): StatusTrendCategory {
  return { samples: 0, up: 0, uptimePct: null, avgLatencyMs: null };
}

export async function getStatusTrends(db: D1Database, from: number, to: number): Promise<StatusTrends> {
  const maxPoints = 720;
  const minBucket = 5 * 60 * 1000;
  const range = Math.max(1, to - from);
  const bucketMs = Math.max(minBucket, Math.ceil(range / maxPoints / minBucket) * minBucket);

  const bucketRes = await db
    .prepare(
      `SELECT (captured_at / ?1) * ?2 AS bucket,
              CASE server_type
                WHEN 'game' THEN 'game'
                WHEN 'chat' THEN 'chat'
                WHEN 'irc' THEN 'chat'
                WHEN 'file' THEN 'file'
                WHEN 'action' THEN 'action'
                ELSE 'web'
              END AS cat,
              COUNT(*) AS samples,
              SUM(CASE WHEN status = 'up' THEN 1 ELSE 0 END) AS up,
              SUM(latency_ms) AS latency_sum,
              COUNT(latency_ms) AS latency_count
       FROM server_samples
       WHERE captured_at >= ?3 AND captured_at <= ?4
       GROUP BY bucket, cat
       ORDER BY bucket ASC`,
    )
    .bind(bucketMs, bucketMs, from, to)
    .all<Record<string, unknown>>();

  const pointMap = new Map<number, StatusTrendPoint>();
  const rawTotals = new Map<number, { latencySum: number; latencyCount: number }>();
  for (const row of bucketRes.results ?? []) {
    const ts = Number(row.bucket);
    let point = pointMap.get(ts);
    if (!point) {
      point = {
        ts,
        samples: 0,
        up: 0,
        uptimePct: null,
        avgLatencyMs: null,
        categories: {
          game: emptyTrendCategory(),
          chat: emptyTrendCategory(),
          file: emptyTrendCategory(),
          action: emptyTrendCategory(),
          web: emptyTrendCategory(),
        },
      };
      pointMap.set(ts, point);
      rawTotals.set(ts, { latencySum: 0, latencyCount: 0 });
    }
    const cat = String(row.cat) as ServerCategory;
    const samples = Number(row.samples ?? 0);
    const up = Number(row.up ?? 0);
    const latencySum = Number(row.latency_sum ?? 0);
    const latencyCount = Number(row.latency_count ?? 0);
    point.categories[cat] = {
      samples,
      up,
      uptimePct: samples > 0 ? roundOne((up / samples) * 100) : null,
      avgLatencyMs: latencyCount > 0 ? roundOne(latencySum / latencyCount) : null,
    };
    point.samples += samples;
    point.up += up;
    const totals = rawTotals.get(ts)!;
    totals.latencySum += latencySum;
    totals.latencyCount += latencyCount;
  }

  const points = [...pointMap.values()].sort((a, b) => a.ts - b.ts);
  for (const point of points) {
    point.uptimePct = point.samples > 0 ? roundOne((point.up / point.samples) * 100) : null;
    const totals = rawTotals.get(point.ts)!;
    point.avgLatencyMs = totals.latencyCount > 0 ? roundOne(totals.latencySum / totals.latencyCount) : null;
  }

  const serverRes = await db
    .prepare(
      `SELECT server_type, host, port, address, label,
              MAX(country) AS country, MAX(country_code) AS country_code, MAX(ip) AS ip,
              COUNT(*) AS samples,
              SUM(CASE WHEN status = 'up' THEN 1 ELSE 0 END) AS up_samples,
              SUM(CASE WHEN status = 'degraded' THEN 1 ELSE 0 END) AS degraded_samples,
              SUM(CASE WHEN status = 'down' THEN 1 ELSE 0 END) AS down_samples,
              SUM(latency_ms) AS latency_sum,
              COUNT(latency_ms) AS latency_count,
              MIN(latency_ms) AS min_latency,
              MAX(latency_ms) AS max_latency
       FROM server_samples
       WHERE captured_at >= ?1 AND captured_at <= ?2
       GROUP BY server_type, address, label
       ORDER BY server_type, address`,
    )
    .bind(from, to)
    .all<Record<string, unknown>>();

  const httpRes = await db
    .prepare(
      `SELECT server_type, address, label, http_status, COUNT(*) AS count
       FROM server_samples
       WHERE captured_at >= ?1 AND captured_at <= ?2 AND http_status IS NOT NULL
       GROUP BY server_type, address, label, http_status
       ORDER BY http_status ASC`,
    )
    .bind(from, to)
    .all<Record<string, unknown>>();

  const httpMap = new Map<string, Array<{ status: number; count: number }>>();
  for (const row of httpRes.results ?? []) {
    const key = serverKey(String(row.server_type), String(row.address), row.label === null || row.label === undefined ? null : String(row.label));
    const list = httpMap.get(key) ?? [];
    list.push({ status: Number(row.http_status), count: Number(row.count ?? 0) });
    httpMap.set(key, list);
  }

  const servers: StatusTrendServer[] = (serverRes.results ?? []).map((row) => {
    const serverType = String(row.server_type);
    const address = String(row.address);
    const label = row.label === null || row.label === undefined ? null : String(row.label);
    const samples = Number(row.samples ?? 0);
    const upSamples = Number(row.up_samples ?? 0);
    const latencySum = Number(row.latency_sum ?? 0);
    const latencyCount = Number(row.latency_count ?? 0);
    return {
      serverType,
      category: categoryOf(serverType),
      host: String(row.host),
      port: Number(row.port),
      address,
      label,
      country: row.country === null || row.country === undefined ? null : String(row.country),
      countryCode: row.country_code === null || row.country_code === undefined ? null : String(row.country_code),
      ip: row.ip === null || row.ip === undefined ? null : String(row.ip),
      samples,
      upSamples,
      degradedSamples: Number(row.degraded_samples ?? 0),
      downSamples: Number(row.down_samples ?? 0),
      uptimePct: samples > 0 ? roundOne((upSamples / samples) * 100) ?? 0 : 0,
      avgLatencyMs: latencyCount > 0 ? roundOne(latencySum / latencyCount) : null,
      minLatencyMs: row.min_latency === null || row.min_latency === undefined ? null : Number(row.min_latency),
      maxLatencyMs: row.max_latency === null || row.max_latency === undefined ? null : Number(row.max_latency),
      httpStatuses: httpMap.get(serverKey(serverType, address, label)) ?? [],
    };
  });

  return { from, to, bucketMs, points, servers };
}

export function corsHeaders(env: Env): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
}
