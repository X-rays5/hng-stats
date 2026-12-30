import { getWardata } from "@/lib/wardata";

let cachedResourceWarfundValues: Record<string, number> | null = null;

/**
 * Derives per-unit Warfund resupply costs from `wardata.assaultTeams.teams`:
 * personnel resources use the team's `soldierResupplyRate`, vehicle/aircraft
 * resources use `vehicleResupplyRate`. Throws instead of using hardcoded
 * fallback values when the game data is unavailable or incomplete.
 */
export function getResourceWarfundValues(): Record<string, number> {
  if (cachedResourceWarfundValues) return cachedResourceWarfundValues;
  const teams = getWardata().assaultTeams?.teams ?? [];
  const values: Record<string, number> = {};
  for (const team of teams) {
    for (const resource of team.resources ?? []) {
      const rate = resource.personnel
        ? team.soldierResupplyRate
        : team.vehicleResupplyRate;
      const warfunds = rate?.warfunds ?? 0;
      if (Number.isFinite(warfunds) && warfunds > 0) {
        values[String(resource.categoryId)] = warfunds;
      }
    }
  }
  if (Object.keys(values).length === 0) {
    throw new Error("War data has no assault-team Warfund resupply costs");
  }
  cachedResourceWarfundValues = values;
  return cachedResourceWarfundValues;
}

export function resourceWarfundValue(categoryId: string): number {
  const value = getResourceWarfundValues()[categoryId];
  if (value === undefined) {
    throw new Error(
      `War data has no Warfund resupply cost for army resource category ${categoryId}`,
    );
  }
  return value;
}
