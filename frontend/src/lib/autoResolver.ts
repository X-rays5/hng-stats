import type { WarMapFactionResources } from "@/lib/api";
import { resourceWarfundValue } from "@/lib/resourceValues";

/**
 * "Battle is starting" phase duration before the Auto-Resolver kicks in.
 * A battle first spends up to 10 minutes in "battle is getting ready" before
 * its activation timestamp, then 6h 5m 30s in "battle is starting". Counting
 * from the activation timestamp therefore includes any remaining getting-ready
 * time in the total countdown to AR.
 */
export const FUN_AR_DELAY_MS = (6 * 60 * 60 + 5 * 60 + 30) * 1000;

export interface AutoResolverSide {
  factionTemplateId: number;
  warfundTotal: number;
  sharePct: number;
  resourceCount: number;
}

export interface AutoResolverProjection {
  sides: AutoResolverSide[];
  totalWarfunds: number;
  winnerFactionTemplateId: number | null;
  margin: number;
  tie: boolean;
  hasData: boolean;
}

export interface AutoResolverTiming {
  activationTimeMs?: number | null;
  startTimeMs?: number | null;
}

export function projectAutoResolver(
  resources: WarMapFactionResources[] | undefined,
): AutoResolverProjection {
  const sides: AutoResolverSide[] = (resources ?? [])
    .map((side) => {
      let warfundTotal = 0;
      let resourceCount = 0;
      for (const row of side.resources ?? []) {
        const count = Number.isFinite(row.count) ? Math.max(0, row.count) : 0;
        resourceCount += count;
        warfundTotal += count * resourceWarfundValue(row.armyResourceCategoryId);
      }
      return {
        factionTemplateId: side.factionTemplateId,
        warfundTotal,
        sharePct: 0,
        resourceCount,
      };
    })
    .filter((side) => side.resourceCount > 0 || side.warfundTotal > 0);

  const totalWarfunds = sides.reduce((sum, side) => sum + side.warfundTotal, 0);
  for (const side of sides) {
    side.sharePct = totalWarfunds > 0 ? (side.warfundTotal / totalWarfunds) * 100 : 0;
  }

  const ranked = [...sides].sort(
    (a, b) =>
      b.warfundTotal - a.warfundTotal || a.factionTemplateId - b.factionTemplateId,
  );
  const winner = ranked[0];
  const runnerUp = ranked[1];
  const hasData = Boolean(winner && totalWarfunds > 0);
  const tie = Boolean(
    hasData && winner && runnerUp && winner.warfundTotal === runnerUp.warfundTotal,
  );

  return {
    sides,
    totalWarfunds,
    winnerFactionTemplateId: hasData && !tie && winner ? winner.factionTemplateId : null,
    margin: hasData && winner && runnerUp ? Math.abs(winner.warfundTotal - runnerUp.warfundTotal) : hasData && winner ? winner.warfundTotal : 0,
    tie,
    hasData,
  };
}

export function autoResolverDeadlineMs(timing: AutoResolverTiming): number | null {
  const anchor = timing.activationTimeMs ?? timing.startTimeMs;
  if (anchor === null || anchor === undefined || !Number.isFinite(anchor) || anchor <= 0) {
    return null;
  }
  return anchor + FUN_AR_DELAY_MS;
}

export function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${pad(minutes)}:${pad(seconds)}`;
}
