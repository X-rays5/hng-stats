import type { WarMapBattleResources, WarMapFactionResources } from "@/lib/api";

/** Faction template ids involved in a battle (owner/defender plus resource sides). */
export function battleParticipantIds(
  battle: WarMapBattleResources | undefined,
  owner: number,
): Set<number> {
  const ids = new Set<number>();
  if (owner > 0) ids.add(owner);
  for (const side of battle?.resources ?? []) {
    if (side.factionTemplateId > 0) ids.add(side.factionTemplateId);
  }
  for (const line of battle?.lines ?? []) {
    for (const side of line.resources ?? []) {
      if (side.factionTemplateId > 0) ids.add(side.factionTemplateId);
    }
  }
  return ids;
}

export interface SkirmishParticipantInput {
  resources?: WarMapFactionResources[];
  excludedFactionTemplateId: number;
  from: { id: string };
  to: { id: string };
}

/** Faction template ids involved in a supply-line skirmish. */
export function skirmishParticipantIds(
  row: SkirmishParticipantInput,
  ownerByBattlefield: ReadonlyMap<string, number>,
): Set<number> {
  const ids = new Set<number>();
  for (const side of row.resources ?? []) {
    if (side.factionTemplateId > 0) ids.add(side.factionTemplateId);
  }
  if (ids.size > 0) return ids;
  for (const endpointId of [row.from.id, row.to.id]) {
    const owner = ownerByBattlefield.get(endpointId) ?? 0;
    if (owner > 0 && owner !== row.excludedFactionTemplateId) ids.add(owner);
  }
  if (ids.size === 0) {
    for (const factionId of [1, 2, 3]) {
      if (factionId !== row.excludedFactionTemplateId) ids.add(factionId);
    }
  }
  return ids;
}
