import { apiUrl } from "@/lib/api";

export interface WardataBattlefield {
  id: string;
  name: string;
  x: number;
  y: number;
  gamemap: string;
  capital: boolean;
}

export interface WardataCapital {
  battlefieldId: string;
  name: string;
  defaultFactionTemplateId: number;
  victoryPoints: number;
}

export interface WardataConnection {
  id: string;
  from: string;
  to: string;
  fromAccessPointTemplateId?: string;
  toAccessPointTemplateId?: string;
  fromAccessPointAbbr?: string;
  toAccessPointAbbr?: string;
}

export interface WardataWarMap {
  mapSize: number;
  battlefields: WardataBattlefield[];
  capitals: WardataCapital[];
  accessPointAbbr?: Record<string, string>;
  connections?: WardataConnection[];
}

export interface WardataArmyCompositionTemplate {
  name: string;
  factionTemplateId: number;
  victoryWarfundBonus?: number;
  participationWarfundBonus?: number;
  resources: Array<{ categoryId: string; count: number }>;
}

export interface WardataArmyComposition {
  templates: Record<string, WardataArmyCompositionTemplate>;
}

export interface WardataCurrencyPrice {
  gold: number;
  warfunds: number;
}

export interface WardataAssaultTeamResource {
  categoryId: string;
  name: string;
  displayName: string;
  singularName: string;
  personnel: boolean;
  count: number;
}

export interface WardataAssaultTeamCharacter {
  characterTemplateId: number;
  name: string;
  displayName: string;
  count: number;
}

export type WardataRawFields = Record<string, string | number | null>;

export interface WardataAssaultTeam {
  id: number;
  name: string;
  displayName: string;
  description: string;
  factionTemplateId: number;
  factionName: string;
  factionTag: string;
  speedFactor: number;
  vision: number;
  level: number;
  commandPoints: number;
  attackRadius: number | null;
  transportRadius: number | null;
  sortOrder: number;
  branchCharacterTemplateId: number | null;
  branchName: string | null;
  branchDisplayName: string | null;
  upgradeFromId: number | null;
  counterpartId: number | null;
  victoryWarfundBonus: number;
  participationWarfundBonus: number;
  buyPrice: WardataCurrencyPrice | null;
  resupplyPrice: WardataCurrencyPrice | null;
  soldierResupplyRate: WardataCurrencyPrice | null;
  vehicleResupplyRate: WardataCurrencyPrice | null;
  personnelCount: number;
  vehicleCount: number;
  deployable: boolean;
  resources: WardataAssaultTeamResource[];
  characters: WardataAssaultTeamCharacter[];
  rawFields: WardataRawFields;
}

export interface WardataAssaultTeamFaction {
  id: number;
  name: string;
  tag: string;
}

export interface WardataCharacterTemplate {
  id: number;
  name: string;
  displayName: string;
  rawFields: WardataRawFields;
}

export interface WardataArmyResourceCategory {
  id: number;
  name: string;
  displayName: string;
  singularName: string;
  personnel: boolean;
  rawFields: WardataRawFields;
}

export interface WardataAssaultTeamLevel {
  id: number;
  level: number;
  xpRequired: number;
  buyPrice: WardataCurrencyPrice | null;
  rawFields: WardataRawFields;
}

export interface WardataAssaultTeams {
  teams: WardataAssaultTeam[];
  factions: WardataAssaultTeamFaction[];
  characterTemplates: WardataCharacterTemplate[];
  resourceCategories: WardataArmyResourceCategory[];
  levels: WardataAssaultTeamLevel[];
}

export interface WardataPayload {
  warMap: WardataWarMap;
  armyComposition: WardataArmyComposition;
  assaultTeams: WardataAssaultTeams;
}

let loadedWardata: WardataPayload | null = null;

export async function loadWardata(signal?: AbortSignal): Promise<WardataPayload> {
  if (loadedWardata) return loadedWardata;
  const res = await fetch(apiUrl("/api/wardata"), {
    headers: { Accept: "application/json" },
    cache: "no-cache",
    signal,
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const message =
      body &&
      typeof body === "object" &&
      "error" in body &&
      typeof (body as { error: unknown }).error === "string"
        ? (body as { error: string }).error
        : `HTTP ${res.status}`;
    throw new Error(`Failed to load war data: ${message}`);
  }
  const payload = body as Partial<WardataPayload> | null;
  if (
    !payload ||
    !payload.warMap ||
    !Array.isArray(payload.warMap.battlefields) ||
    !Array.isArray(payload.warMap.capitals) ||
    !payload.armyComposition ||
    !payload.armyComposition.templates ||
    typeof payload.armyComposition.templates !== "object" ||
    !payload.assaultTeams ||
    !Array.isArray(payload.assaultTeams.teams)
  ) {
    throw new Error("War data response is invalid");
  }
  loadedWardata = payload as WardataPayload;
  return loadedWardata;
}

export function getWardata(): WardataPayload {
  if (!loadedWardata) {
    throw new Error("War data has not been loaded");
  }
  return loadedWardata;
}
