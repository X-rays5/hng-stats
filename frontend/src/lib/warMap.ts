import type { Palette } from "@/lib/colors";
import type {
  WarMapActionGame,
  WarMapFactionResources,
  WarMapSkirmish,
  WarMapSnapshot,
  WarMapSupplyLine,
} from "@/lib/api";
import { getWardata } from "@/lib/wardata";

export { battleParticipantIds, skirmishParticipantIds } from "@/lib/warMapFactions";

export interface StaticBattlefield {
  id: string;
  name: string;
  x: number;
  y: number;
  gamemap: string;
  capital: boolean;
}

export interface StaticCapital {
  battlefieldId: string;
  name: string;
  defaultFactionTemplateId: number;
  victoryPoints: number;
}

export interface StaticConnection {
  id: string;
  from: string;
  to: string;
  fromAccessPointTemplateId?: string;
  toAccessPointTemplateId?: string;
  fromAccessPointAbbr?: string;
  toAccessPointAbbr?: string;
}

interface RawStaticConnection {
  id: string;
  from: string;
  to: string;
  fromAccessPointTemplateId?: string;
  toAccessPointTemplateId?: string;
  fromAccessPointAbbr?: string;
  toAccessPointAbbr?: string;
}

const rawWarMapData = getWardata().warMap as {
  mapSize: number;
  battlefields: StaticBattlefield[];
  capitals: StaticCapital[];
  accessPointAbbr?: Record<string, string>;
  connections?: RawStaticConnection[];
};

const accessPointAbbr = rawWarMapData.accessPointAbbr ?? {};

export const MAP_DATA: {
  mapSize: number;
  battlefields: StaticBattlefield[];
  capitals: StaticCapital[];
  connections: StaticConnection[];
} = {
  mapSize: rawWarMapData.mapSize,
  battlefields: rawWarMapData.battlefields,
  capitals: rawWarMapData.capitals,
  connections: (rawWarMapData.connections ?? []).map((connection) => ({
    ...connection,
    fromAccessPointAbbr:
      connection.fromAccessPointAbbr ??
      (connection.fromAccessPointTemplateId
        ? accessPointAbbr[connection.fromAccessPointTemplateId]
        : undefined),
    toAccessPointAbbr:
      connection.toAccessPointAbbr ??
      (connection.toAccessPointTemplateId
        ? accessPointAbbr[connection.toAccessPointTemplateId]
        : undefined),
  })),
};

/** Sentinel access-point template used by mission details for defender/objective pools. */
export const DEFENSE_ACCESS_POINT_TEMPLATE_ID = "1234567890";

export interface BattleLineLocation {
  accessPointTemplateId: string;
  lineId: string | null;
  abbr: string;
  neighborId: string | null;
  neighborName: string;
  isDefensePool: boolean;
}

interface IndexedConnection {
  connection: StaticConnection;
  role: "from" | "to";
}

const CONNECTIONS_BY_BATTLEFIELD_ACCESS_POINT = new Map<string, IndexedConnection>();

function accessPointKey(battlefieldId: string, accessPointTemplateId: string): string {
  return `${battlefieldId}|${accessPointTemplateId}`;
}

for (const connection of MAP_DATA.connections ?? []) {
  if (connection.fromAccessPointTemplateId) {
    const key = accessPointKey(connection.from, connection.fromAccessPointTemplateId);
    if (!CONNECTIONS_BY_BATTLEFIELD_ACCESS_POINT.has(key)) {
      CONNECTIONS_BY_BATTLEFIELD_ACCESS_POINT.set(key, { connection, role: "from" });
    }
  }
  if (connection.toAccessPointTemplateId) {
    const key = accessPointKey(connection.to, connection.toAccessPointTemplateId);
    if (!CONNECTIONS_BY_BATTLEFIELD_ACCESS_POINT.has(key)) {
      CONNECTIONS_BY_BATTLEFIELD_ACCESS_POINT.set(key, { connection, role: "to" });
    }
  }
}

export function resolveBattleLine(
  battlefieldId: string,
  accessPointTemplateId: string,
): BattleLineLocation {
  if (accessPointTemplateId === DEFENSE_ACCESS_POINT_TEMPLATE_ID) {
    return {
      accessPointTemplateId,
      lineId: null,
      abbr: "DEF",
      neighborId: null,
      neighborName: "Objectives / defense pool",
      isDefensePool: true,
    };
  }
  const indexed = CONNECTIONS_BY_BATTLEFIELD_ACCESS_POINT.get(
    accessPointKey(battlefieldId, accessPointTemplateId),
  );
  if (indexed) {
    const { connection, role } = indexed;
    const neighborId = role === "from" ? connection.to : connection.from;
    const abbr =
      role === "from"
        ? connection.fromAccessPointAbbr ?? "?"
        : connection.toAccessPointAbbr ?? "?";
    return {
      accessPointTemplateId,
      lineId: connection.id,
      abbr,
      neighborId,
      neighborName: BATTLEFIELDS_BY_ID.get(neighborId)?.name ?? neighborId,
      isDefensePool: false,
    };
  }
  return {
    accessPointTemplateId,
    lineId: null,
    abbr: "?",
    neighborId: null,
    neighborName: `Access point ${accessPointTemplateId}`,
    isDefensePool: false,
  };
}

export const MAP_SIZE = MAP_DATA.mapSize;
export const BATTLE_MARKER_COLOR = "#ff4d00";
export const LIVE_ACTION_COLOR = "#00e5ff";
export const SKIRMISH_COLOR = "#ffd400";

export const BATTLEFIELDS_BY_ID = new Map(
  MAP_DATA.battlefields.map((battlefield) => [battlefield.id, battlefield]),
);
export const CONNECTIONS_BY_ID = new Map(
  (MAP_DATA.connections ?? []).map((connection) => [connection.id, connection]),
);
export const CAPITAL_IDS = new Set(MAP_DATA.capitals.map((capital) => capital.battlefieldId));
export const PLAYBACK_BATTLEFIELDS = MAP_DATA.battlefields.filter(
  (battlefield) => battlefield.x < MAP_SIZE * 0.72 && battlefield.y < MAP_SIZE * 0.6,
);

export type ConnectionState = "owned" | "skirmish" | "contested";

export interface ConnectionPathGroup {
  state: ConnectionState;
  owner: number;
  path: string;
}

export interface SkirmishRow {
  id: string;
  battleId?: string;
  supplyLineId: string;
  position: number;
  excludedFactionTemplateId: number;
  resources: WarMapFactionResources[];
  players: number;
  ending: boolean;
  startTimeMs: number | null;
  activationTimeMs: number | null;
  from: StaticBattlefield;
  to: StaticBattlefield;
  x: number;
  y: number;
}

const FACTION_LABELS: Record<number, string> = {
  0: "Neutral",
  1: "United States",
  2: "Germany",
  3: "Soviet Union",
};

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function factionLabel(templateId: number): string {
  return FACTION_LABELS[templateId] ?? "Neutral";
}

export function factionShort(templateId: number): string {
  if (templateId === 1) return "US";
  if (templateId === 2) return "DE";
  if (templateId === 3) return "SU";
  return "NEUTRAL";
}

export function factionColor(palette: Palette, templateId: number): string {
  if (templateId === 1) return palette.us;
  if (templateId === 2) return palette.de;
  if (templateId === 3) return palette.su;
  return palette.neutralSoft;
}

export function buildOwnerByBattlefield(
  war: { factions: Array<{ factionTemplateId: number; ownedMajorCities: string[] }> } | null | undefined,
  warMap: WarMapSnapshot | null | undefined,
): Map<string, number> {
  const owners = new Map<string, number>();
  if (war) {
    for (const faction of war.factions) {
      for (const cityId of faction.ownedMajorCities) {
        owners.set(String(cityId), faction.factionTemplateId);
      }
    }
  }
  for (const status of warMap?.battlefields ?? []) {
    owners.set(status.battlefieldId, status.factionTemplateId);
  }
  return owners;
}

export function buildActionGames(
  actionGames: WarMapActionGame[] | undefined,
): Map<string, WarMapActionGame> {
  const games = new Map<string, WarMapActionGame>();
  for (const game of actionGames ?? []) {
    games.set(game.battlefieldId, game);
  }
  return games;
}

export function buildSkirmishRows(
  skirmishes: WarMapSkirmish[] | undefined,
  allowedBattlefields: StaticBattlefield[],
): SkirmishRow[] {
  const allowedIds = new Set(allowedBattlefields.map((battlefield) => battlefield.id));
  const rows: SkirmishRow[] = [];
  for (const skirmish of skirmishes ?? []) {
    const connection = CONNECTIONS_BY_ID.get(skirmish.supplyLineId);
    if (!connection || !allowedIds.has(connection.from) || !allowedIds.has(connection.to)) {
      continue;
    }
    const from = BATTLEFIELDS_BY_ID.get(connection.from);
    const to = BATTLEFIELDS_BY_ID.get(connection.to);
    if (!from || !to) continue;
    const rawPosition = Number.isFinite(skirmish.position) ? skirmish.position : 0.5;
    const position = clamp(rawPosition, 0, 1);
    const rawPlayers = skirmish.players;
    const players =
      typeof rawPlayers === "number" && Number.isFinite(rawPlayers)
        ? Math.max(0, Math.floor(rawPlayers))
        : 0;
    rows.push({
      id: `${skirmish.supplyLineId}:${skirmish.battleId ?? position}`,
      battleId: skirmish.battleId,
      supplyLineId: skirmish.supplyLineId,
      position,
      excludedFactionTemplateId: skirmish.excludedFactionTemplateId ?? 0,
      resources: skirmish.resources ?? [],
      players,
      ending: players > 0 && skirmish.ending === true,
      startTimeMs: skirmish.startTimeMs ?? null,
      activationTimeMs: skirmish.activationTimeMs ?? null,
      from,
      to,
      x: from.x + (to.x - from.x) * position,
      y: from.y + (to.y - from.y) * position,
    });
  }
  return rows.sort((a, b) => a.supplyLineId.localeCompare(b.supplyLineId));
}

export function buildConnectionPaths({
  battlefields,
  supplyLines,
  skirmishRows,
  ownerByBattlefield,
}: {
  battlefields: StaticBattlefield[];
  supplyLines: WarMapSupplyLine[] | undefined;
  skirmishRows: SkirmishRow[];
  ownerByBattlefield: Map<string, number>;
}): ConnectionPathGroup[] {
  const liveIds = new Set(battlefields.map((battlefield) => battlefield.id));
  const lineOwners = new Map(
    (supplyLines ?? []).map((line) => [line.supplyLineId, line.factionTemplateId]),
  );
  const hasSupplyLineStatus = (supplyLines?.length ?? 0) > 0;
  const skirmishLineIds = new Set(skirmishRows.map((row) => row.supplyLineId));
  const groups = new Map<
    string,
    { state: ConnectionState; owner: number; fragments: string[] }
  >();
  for (const connection of MAP_DATA.connections ?? []) {
    if (!liveIds.has(connection.from) || !liveIds.has(connection.to)) continue;
    const from = BATTLEFIELDS_BY_ID.get(connection.from);
    const to = BATTLEFIELDS_BY_ID.get(connection.to);
    if (!from || !to) continue;
    let state: ConnectionState = "owned";
    let owner = 0;
    if (skirmishLineIds.has(connection.id)) {
      state = "skirmish";
    } else if (lineOwners.has(connection.id)) {
      owner = lineOwners.get(connection.id) ?? 0;
    } else if (hasSupplyLineStatus) {
      state = "contested";
    } else {
      owner =
        ownerByBattlefield.get(connection.from) ??
        ownerByBattlefield.get(connection.to) ??
        0;
    }
    const key = `${state}:${state === "owned" ? owner : 0}`;
    let group = groups.get(key);
    if (!group) {
      group = { state, owner, fragments: [] };
      groups.set(key, group);
    }
    group.fragments.push(`M${from.x} ${from.y}L${to.x} ${to.y}`);
  }
  return [...groups.values()].map((group) => ({
    state: group.state,
    owner: group.owner,
    path: group.fragments.join(""),
  }));
}
