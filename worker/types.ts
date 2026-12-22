export interface Env {
  DB: D1Database;
  CACHE?: KVNamespace;
  HNG_USER: string;
  HNG_PASS: string;
  REFRESH_TOKEN?: string;
  ALLOWED_ORIGIN?: string;
  SETTINGS_URL?: string;
  GAME_SERVERS?: string;
  IRC_SERVER?: string;
}

export interface ServerAddress {
  host: string;
  port: number;
}

export interface GameServerInfo {
  servertime: string;
  playersInWar: number;
  onlineplayers: number;
  version: string;
  metricsUrl: string;
  redShiftUrl: string;
  engageUrl: string;
}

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

export interface IrcStats {
  totalUsers: number | null;
  channelsFormed: number | null;
  channelCounts: Record<string, number>;
  error?: string;
}

export type ServerKind = "game" | "chat" | "file" | "action" | "web" | "settings";
export type ServerHealth = "up" | "degraded" | "down";

export interface ServerDetails {
  url?: string;
  free?: number;
  busy?: number;
  reserved?: number;
  runningServers?: number;
  players?: number;
}

export interface ServerStatusSample {
  type: ServerKind;
  host: string;
  port: number;
  address: string;
  label?: string | null;
  status: ServerHealth;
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
    fileServers: string[];
    webServers: string[];
  };

  server: GameServerInfo | null;
  totalOnline: number | null;
  playersInWar: number | null;
  irc: IrcStats;
  wars: WarStats[];
  servers: ServerStatusSample[];
}

export interface HistoryRow {
  ts: number;
  totalOnline: number | null;
  playersInWar: number | null;
  ircUsers: number | null;
  ircChannels: number | null;
  settingsOk: number | null;
  gameServersTotal: number | null;
  gameServersUp: number | null;
  ircServersTotal: number | null;
  ircServersUp: number | null;
  warPlayerCount: number | null;
  warGeneralCount: number | null;
  warInfantryCount: number | null;
  warTankCount: number | null;
  warPlaneCount: number | null;
  warVehicleCount: number | null;
  warBattlefieldCount: number | null;
  warAssaultTeamCount: number | null;
  usOnline: number | null;
  deOnline: number | null;
  suOnline: number | null;
  usWarPlayers: number | null;
  deWarPlayers: number | null;
  suWarPlayers: number | null;
  usMinPlayers: number | null;
  deMinPlayers: number | null;
  suMinPlayers: number | null;
  usMaxPlayers: number | null;
  deMaxPlayers: number | null;
  suMaxPlayers: number | null;
  usVictoryPoints: number | null;
  deVictoryPoints: number | null;
  suVictoryPoints: number | null;
  usBonus: number | null;
  deBonus: number | null;
  suBonus: number | null;
  usBattlefields: number | null;
  deBattlefields: number | null;
  suBattlefields: number | null;
  usBattlesWon: number | null;
  deBattlesWon: number | null;
  suBattlesWon: number | null;
  usBattlesLost: number | null;
  deBattlesLost: number | null;
  suBattlesLost: number | null;
  usInfantryLost: number | null;
  deInfantryLost: number | null;
  suInfantryLost: number | null;
  usVehiclesLost: number | null;
  deVehiclesLost: number | null;
  suVehiclesLost: number | null;
  usTanksLost: number | null;
  deTanksLost: number | null;
  suTanksLost: number | null;
  usPlanesLost: number | null;
  dePlanesLost: number | null;
  suPlanesLost: number | null;
  usCpInfantry: number | null;
  deCpInfantry: number | null;
  suCpInfantry: number | null;
  usCpArmor: number | null;
  deCpArmor: number | null;
  suCpArmor: number | null;
  usCpAir: number | null;
  deCpAir: number | null;
  suCpAir: number | null;
}

export interface ServerSampleRow {
  id?: number;
  capturedAt: number;
  serverType: ServerKind | "irc";
  host: string;
  port: number;
  address: string;
  label: string | null;
  status: ServerHealth;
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
