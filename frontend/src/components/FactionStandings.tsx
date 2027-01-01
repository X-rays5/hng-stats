import { AnimatedValue } from "@/components/ui/animated-value";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { WarStats } from "@/lib/api";
import type { Palette } from "@/lib/colors";
import { formatNumber } from "@/lib/format";
import { FACTIONS, factionColor } from "@/lib/stats";
import { cn } from "@/lib/utils";

interface FactionStandingsProps {
  war: WarStats | null | undefined;
  palette: Palette;
  className?: string;
}

/** Compact live victory-point standings panel used beside the Overview hero chart. */
export function FactionStandings({ war, palette, className }: FactionStandingsProps) {
  const rows = FACTIONS.map((meta) => ({
    meta,
    stats: war?.factions.find((f) => f.factionTemplateId === meta.templateId),
  })).sort((a, b) => (b.stats?.victoryPoints ?? 0) - (a.stats?.victoryPoints ?? 0));
  const topVp = Math.max(1, ...rows.map((row) => row.stats?.victoryPoints ?? 0));
  const leader = rows[0]?.stats;
  const target = war?.pointsNeededForVictory ?? null;
  const leaderPct =
    leader && target && target > 0 ? Math.min(100, (leader.victoryPoints / target) * 100) : null;

  return (
    <Card className={cn("flex min-w-0 flex-col", className)}>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>Faction Standings</CardTitle>
        <span className={war ? "brut-tag-live" : "brut-tag-muted"}>{war ? "Live" : "No war"}</span>
      </CardHeader>
      <CardContent className="flex-1 p-4 sm:p-5">
        {war ? (
          <div className="flex h-full flex-col gap-5">
            <div className="space-y-4">
              {rows.map(({ meta, stats }, index) => {
                const vp = stats?.victoryPoints ?? 0;
                const width = Math.max(2, (vp / topVp) * 100);
                const color = factionColor(palette, meta.key);
                const isLeader = index === 0 && vp > 0;
                return (
                  <div key={meta.key} className="group">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="flex min-w-0 items-center gap-2 font-mono text-[11px] font-black tracking-[0.04em] text-[var(--text)] uppercase">
                        <span
                          aria-hidden="true"
                          className="inline-block h-3 w-3 shrink-0 border border-[var(--border-hard)]"
                          style={{ backgroundColor: color }}
                        />
                        <span className="truncate">{meta.label}</span>
                        {isLeader ? <span className="brut-tag">Leader</span> : null}
                      </span>
                      <span className="flex shrink-0 items-baseline gap-1.5">
                        <span className="font-sans text-[22px] leading-none font-black tracking-[-0.04em] text-[var(--text)] tabular-nums">
                          <AnimatedValue value={formatNumber(vp)} />
                        </span>
                        <span className="font-mono text-[10px] font-bold text-[var(--text-muted)] uppercase">
                          VP
                        </span>
                      </span>
                    </div>
                    <div className="mt-2 h-2 w-full border border-[var(--border-hard)] bg-[var(--surface-muted)]">
                      <div
                        className="hng-bar-grow h-full"
                        style={{
                          width: `${width}%`,
                          backgroundColor: color,
                          animationDelay: `${120 + index * 80}ms`,
                        }}
                      />
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                      <span>{formatNumber(stats?.battlefieldsControlled)} battlefields</span>
                      <span>{formatNumber(stats?.ircOnline)} online</span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-auto border-t border-[var(--border)] pt-3.5">
              {leader && target ? (
                <>
                  <div className="flex items-baseline justify-between gap-2 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-secondary)] uppercase">
                    <span>Victory race</span>
                    <span className="tabular-nums">
                      <AnimatedValue
                        value={`${formatNumber(leader.victoryPoints)} / ${formatNumber(target)} VP`}
                      />
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full bg-[var(--surface-muted)]">
                    <div
                      className="hng-bar-grow h-full bg-[var(--accent)]"
                      style={{ width: `${leaderPct ?? 0}%`, animationDelay: "320ms" }}
                    />
                  </div>
                  <div className="mt-2 font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                    <AnimatedValue
                      value={`${formatNumber(Math.max(0, target - leader.victoryPoints))} VP needed to win`}
                    />
                  </div>
                </>
              ) : (
                <div className="font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                  Victory target unavailable
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex h-full min-h-[200px] items-center justify-center font-mono text-[11px] font-bold tracking-[0.05em] text-[var(--text-muted)] uppercase">
            No active war standings
          </div>
        )}
      </CardContent>
    </Card>
  );
}
