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

export interface WardataPayload {
  warMap: WardataWarMap;
  armyComposition: WardataArmyComposition;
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
    typeof payload.armyComposition.templates !== "object"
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
