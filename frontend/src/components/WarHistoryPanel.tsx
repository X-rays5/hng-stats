import { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ChartCard } from "@/components/ChartCard";
import { TimeSeriesChart, type SeriesDef } from "@/components/TimeSeriesChart";
import { useWarHistory, useWars } from "@/hooks/useStats";
import type { Palette } from "@/lib/colors";
import { formatDateTime, formatNumber } from "@/lib/format";
import { deriveHistoryRow, FACTIONS, factionColor, factionField } from "@/lib/stats";
import { cn } from "@/lib/utils";

interface WarHistoryPanelProps {
  currentWarId: string | null;
  palette: Palette;
}

export function WarHistoryPanel({ currentWarId, palette }: WarHistoryPanelProps) {
  const [manualWarId, setManualWarId] = useState<string | null>(null);
  const warsQuery = useWars();
  const wars = warsQuery.data?.wars ?? [];

  const effectiveWarId =
    (manualWarId && wars.some((war) => war.warId === manualWarId) ? manualWarId : null) ??
    (currentWarId && wars.some((war) => war.warId === currentWarId) ? currentWarId : null) ??
    wars[0]?.warId ??
    null;

  const selectedWar = wars.find((war) => war.warId === effectiveWarId) ?? null;
  const warHistoryQuery = useWarHistory(effectiveWarId);
  const warHistory = warHistoryQuery.data;
  const chartRows = useMemo(() => (warHistory?.rows ?? []).map(deriveHistoryRow), [warHistory]);
  const pointMeta = chartRows.length > 0 ? `${chartRows.length} PTS` : undefined;
  const spanHours =
    warHistory && warHistory.to > warHistory.from
      ? Math.max(1, Math.round((warHistory.to - warHistory.from) / 3_600_000))
      : 1;

  const series = (suffix: string, unit?: string): SeriesDef[] =>
    FACTIONS.map((f) => ({
      key: factionField(f.key, suffix),
      label: f.label,
      color: factionColor(palette, f.key),
      suffix: unit,
    }));

  const victorySeries = series("VictoryPoints");
  const battlefieldsSeries = series("Battlefields");
  const warPlayersSeries = series("WarPlayers");
  const casualtySeries = series("Casualties");
  const commandPointsSeries = series("CpTotal");
  const citySeries = series("MajorCities");

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle>War History</CardTitle>
        <span className="font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
          {wars.length > 0 ? `${wars.length} WARS // RECORDED SAMPLES` : "NO WARS RECORDED"}
        </span>
      </CardHeader>
      <CardContent className="p-0">
        {warsQuery.isLoading && !warsQuery.data ? (
          <div className="space-y-3 p-4 sm:p-5">
            <Skeleton className="h-10" />
            <Skeleton className="h-[280px]" />
          </div>
        ) : warsQuery.error ? (
          <div className="px-4 py-8 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--status-down)]">
            WAR HISTORY UNAVAILABLE
          </div>
        ) : wars.length === 0 ? (
          <div className="px-4 py-8 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            NO COMPLETED OR ACTIVE WAR SAMPLES YET
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12px]">
                <thead className="border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">War</th>
                    <th className="px-4 py-2.5 font-medium">Wartime</th>
                    <th className="px-4 py-2.5 font-medium">First observed</th>
                    <th className="px-4 py-2.5 font-medium">Last observed</th>
                    <th className="px-4 py-2.5 font-medium">Samples</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {wars.map((war) => {
                    const isSelected = war.warId === effectiveWarId;
                    const isCurrent = war.warId === currentWarId;
                    return (
                      <tr
                        key={war.warId}
                        className={cn(
                          "border-t border-[var(--border)] hover:bg-[var(--surface-muted)]",
                          isSelected && "bg-[var(--surface-muted)]",
                        )}
                      >
                        <td className="px-4 py-2.5">
                          <button
                            type="button"
                            onClick={() => setManualWarId(war.warId)}
                            className={cn(
                              "text-left font-medium text-[var(--text)] underline-offset-2 hover:underline",
                              isSelected && "font-black",
                            )}
                          >
                            {war.warName || war.warId}
                          </button>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--text-secondary)]">
                          {war.wartime || "-"}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">{formatDateTime(war.firstSeen)}</td>
                        <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">{formatDateTime(war.lastSeen)}</td>
                        <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">{formatNumber(war.sampleCount)}</td>
                        <td className="px-4 py-2.5">
                          <span className="brut-tag">{isCurrent ? "CURRENT" : "HISTORIC"}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {selectedWar ? (
              <div className="space-y-4 border-t-2 border-[var(--border-hard)] p-4 sm:p-5">
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <div>
                    <div className="font-sans text-[13px] font-black uppercase tracking-[-0.01em] text-[var(--text)]">
                      {selectedWar.warName || selectedWar.warId}
                    </div>
                    <div className="mt-1 font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                      {formatDateTime(selectedWar.firstSeen)} → {formatDateTime(selectedWar.lastSeen)}
                      {selectedWar.pointsNeededForVictory !== null
                        ? ` // ${formatNumber(selectedWar.pointsNeededForVictory)} VP TARGET`
                        : ""}
                    </div>
                  </div>
                  {selectedWar.warId === currentWarId ? <span className="brut-tag">ACTIVE WAR</span> : null}
                </div>

                {warHistoryQuery.isLoading && !warHistory ? (
                  <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                    {Array.from({ length: 4 }).map((_, i) => (
                      <Skeleton key={i} className="h-[340px]" />
                    ))}
                  </div>
                ) : warHistoryQuery.error ? (
                  <div className="border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-8 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--status-down)]">
                    WAR HISTORY UNAVAILABLE
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                    <ChartCard title="Victory Points" tag="H//01" meta={pointMeta}>
                      <TimeSeriesChart
                        rows={chartRows}
                        series={victorySeries}
                        palette={palette}
                        rangeHours={spanHours}
                      />
                    </ChartCard>
                    <ChartCard title="Battlefields Controlled" tag="H//02" meta={pointMeta}>
                      <TimeSeriesChart
                        rows={chartRows}
                        series={battlefieldsSeries}
                        palette={palette}
                        rangeHours={spanHours}
                      />
                    </ChartCard>
                    <ChartCard title="Faction War Signups" tag="H//03" meta={pointMeta}>
                      <TimeSeriesChart
                        rows={chartRows}
                        series={warPlayersSeries}
                        palette={palette}
                        rangeHours={spanHours}
                      />
                    </ChartCard>
                    <ChartCard title="Faction Total Casualties" tag="H//04" meta={pointMeta}>
                      <TimeSeriesChart
                        rows={chartRows}
                        series={casualtySeries}
                        palette={palette}
                        rangeHours={spanHours}
                      />
                    </ChartCard>
                    <ChartCard title="Command Points Deployed" tag="H//05" meta={pointMeta}>
                      <TimeSeriesChart
                        rows={chartRows}
                        series={commandPointsSeries}
                        palette={palette}
                        rangeHours={spanHours}
                      />
                    </ChartCard>
                    <ChartCard title="Capitals Controlled" tag="H//06" meta={pointMeta}>
                      <TimeSeriesChart
                        rows={chartRows}
                        series={citySeries}
                        palette={palette}
                        rangeHours={spanHours}
                      />
                    </ChartCard>
                  </div>
                )}
              </div>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
