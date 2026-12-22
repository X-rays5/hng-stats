export interface FactionStats {
  factionId: string;
  factionTemplateId: number;
  factionTag: string;
  victoryPoints: number;
  playerCount: number;
  minPlayerCount: number;
  maxPlayerCount: number;
  playerOnlineCountFromGame: number;
  ircOnline: number | null;
  bonus: number;
  commandPointsInfantry: number;
  commandPointsArmor: number;
  commandPointsAir: number;
  battlefieldsControlled: number;
  battlesWon: number;
  battlesLost: number;
  infantryLost: number;
  vehiclesLost: number;
  tanksLost: number;
  planesLost: number;
  ownedMajorCities: string[];
}

export interface WarStats {
  id: string;
  name: string;
  wartime: string;
  pointsNeededForVictory: number;
  winningFactionId: string;
  battlefieldCount: number;
  assaultTeamCount: number;
  playerCount: number;
  generalCount: number;
  infantryCount: number;
  tankCount: number;
  planeCount: number;
  vehicleCount: number;
  sequelWarId: string;
  factions: FactionStats[];
}

export interface ServerInfo {
  servertime: string;
  playersInWar: number;
  onlineplayers: number;
  version: string;
  metricsUrl: string;
  redShiftUrl: string;
  engageUrl: string;
}

export type ServerType = "game" | "chat" | "irc" | "file" | "action" | "web" | "settings";

export interface ServerDetails {
  url?: string;
  free?: number;
  busy?: number;
  reserved?: number;
  runningServers?: number;
  players?: number;
}

export interface ServerStatusSample {
  type: ServerType;
  host: string;
  port: number;
  address: string;
  label?: string | null;
  status: "up" | "degraded" | "down";
  latencyMs: number | null;
  ip?: string | null;
  country?: string | null;
  countryCode?: string | null;
  version?: string | null;
  serverTime?: string | null;
  onlinePlayers?: number | null;
  playersInWar?: number | null;
  ircUsers?: number | null;
  ircChannels?: number | null;
  httpStatus?: number | null;
  details?: ServerDetails | null;
  error?: string | null;
}

export interface Snapshot {
  capturedAt: number;
  ok: boolean;
  error?: string;
  discovered: {
    gameServers: string[];
    ircServers: string[];
    fileServers?: string[];
    webServers?: string[];
  };
  server: ServerInfo | null;
  totalOnline: number | null;
  playersInWar: number | null;
  irc: {
    totalUsers: number | null;
    channelsFormed: number | null;
    channelCounts: Record<string, number>;
    error?: string;
  };
  wars: WarStats[];
  servers: ServerStatusSample[];
}

export type HistoryRow = { ts: number } & Record<string, number | null>;

export interface HistoryResponse {
  from: number;
  to: number;
  bucketMs: number;
  rows: HistoryRow[];
}

export interface ServerSampleRow {
  id?: number;
  capturedAt: number;
  serverType: ServerType;
  host: string;
  port: number;
  address: string;
  label: string | null;
  status: "up" | "degraded" | "down";
  latencyMs: number | null;
  ip: string | null;
  country: string | null;
  countryCode: string | null;
  version: string | null;
  serverTime: string | null;
  onlinePlayers: number | null;
  playersInWar: number | null;
  ircUsers: number | null;
  ircChannels: number | null;
  httpStatus: number | null;
  details: ServerDetails | null;
  error: string | null;
}

export interface StatusLatest {
  capturedAt: number | null;
  overallStatus: "operational" | "degraded" | "outage" | "unknown";
  summary: {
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
  };
  servers: ServerSampleRow[];
}

const RAW_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";

export function apiUrl(path: string): string {
  const base = RAW_BASE.replace(/\/$/, "");
  return `${base}${path}`;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(apiUrl(path), { headers: { Accept: "application/json" } });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const msg =
      body && typeof body === "object" && "error" in body && typeof (body as { error: unknown }).error === "string"
        ? (body as { error: string }).error
        : `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return body as T;
}

export function fetchLatest(): Promise<Snapshot | null> {
  return getJson<Snapshot | null>("/api/latest");
}

export function fetchHistory(hours: number): Promise<HistoryResponse> {
  return getJson<HistoryResponse>(`/api/history?hours=${encodeURIComponent(String(hours))}`);
}

export function fetchStatusLatest(): Promise<StatusLatest> {
  return getJson<StatusLatest>("/api/status/latest");
}
