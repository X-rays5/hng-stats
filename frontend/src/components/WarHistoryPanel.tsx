import { useEffect, useMemo, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { useNotifications } from "@/components/NotificationCenter";
import { ChartCard } from "@/components/ChartCard";
import { TimeSeriesChart, type SeriesDef } from "@/components/TimeSeriesChart";
import { WarMapPlayback } from "@/components/WarMapPlayback";
import { useWarHistory, useWarMapHistory, useWars } from "@/hooks/useStats";
import type { WarHistorySummary } from "@/lib/api";
import type { Palette } from "@/lib/colors";
import { formatDateTime, formatNumber } from "@/lib/format";
import { deriveHistoryRow, FACTIONS, factionColor, factionField } from "@/lib/stats";
import { cn } from "@/lib/utils";

interface WarHistoryPanelProps {
  currentWarId: string | null;
  palette: Palette;
}

export function WarHistoryPanel({ currentWarId, palette }: WarHistoryPanelProps) {
  const [activeWarId, setActiveWarId] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const closeTimer = useRef<number | null>(null);
  const warsQuery = useWars();
  const wars = warsQuery.data?.wars ?? [];

  const warHistoryQuery = useWarHistory(activeWarId);
  const warHistory = warHistoryQuery.data;
  const warMapHistoryQuery = useWarMapHistory(activeWarId);
  const warMapHistory = warMapHistoryQuery.data;
  const { notify, dismiss } = useNotifications();

  const warsError = warsQuery.error instanceof Error ? warsQuery.error.message : warsQuery.error ? String(warsQuery.error) : null;
  const warHistoryError =
    warHistoryQuery.error instanceof Error
      ? warHistoryQuery.error.message
      : warHistoryQuery.error
        ? String(warHistoryQuery.error)
        : null;
  const warMapHistoryError =
    warMapHistoryQuery.error instanceof Error
      ? warMapHistoryQuery.error.message
      : warMapHistoryQuery.error
        ? String(warMapHistoryQuery.error)
        : null;

  useEffect(() => {
    if (warsError) {
      notify({ key: "wars-list", title: "WAR HISTORY ERROR", message: warsError, variant: "error" });
    } else {
      dismiss("wars-list");
    }
  }, [dismiss, notify, warsError]);

  useEffect(() => {
    if (warHistoryError) {
      notify({ key: "war-evolution", title: "WAR EVOLUTION ERROR", message: warHistoryError, variant: "error" });
    } else {
      dismiss("war-evolution");
    }
  }, [dismiss, notify, warHistoryError]);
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

  useEffect(
    () => () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    },
    [],
  );

  const toggleWar = (warId: string) => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    if (activeWarId === warId && isOpen) {
      setIsOpen(false);
      closeTimer.current = window.setTimeout(() => {
        setActiveWarId(null);
        closeTimer.current = null;
      }, 320);
      return;
    }
    if (activeWarId === warId) {
      window.requestAnimationFrame(() => setIsOpen(true));
      return;
    }
    setActiveWarId(warId);
    setIsOpen(false);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => setIsOpen(true));
    });
  };

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle>War History</CardTitle>
        <span className="font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
          {wars.length > 0 ? `${wars.length} WARS // CLICK TO EXPAND` : "NO WARS RECORDED"}
        </span>
      </CardHeader>
      <CardContent className="p-0">
        {warsQuery.isLoading && !warsQuery.data ? (
          <div className="space-y-3 p-4 sm:p-5">
            <div className="flex justify-center">
              <LoadingSpinner label="LOADING WAR HISTORY" />
            </div>
            <Skeleton className="h-10" />
            <Skeleton className="h-[280px]" />
          </div>
        ) : warsQuery.error ? (
          <div className="px-4 py-8 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            WAR HISTORY UNAVAILABLE
          </div>
        ) : wars.length === 0 ? (
          <div className="px-4 py-8 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            NO COMPLETED OR ACTIVE WAR SAMPLES YET
          </div>
        ) : (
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
                  const isActive = war.warId === activeWarId;
                  const isExpanded = isActive && isOpen;
                  const isCurrent = war.warId === currentWarId;
                  return (
                    <WarHistoryRow
                      key={war.warId}
                      war={war}
                      isExpanded={isExpanded}
                      showDetail={isActive}
                      isCurrent={isCurrent}
                      onToggle={() => toggleWar(war.warId)}
                      expandedContent={
                        isActive ? (
                          <div className="space-y-4 border-t-2 border-[var(--border-hard)] bg-[var(--surface)] p-4 sm:p-5">
                            <div className="flex flex-wrap items-end justify-between gap-2">
                              <div>
                                <div className="font-sans text-[13px] font-black uppercase tracking-[-0.01em] text-[var(--text)]">
                                  {war.warName || war.warId}
                                </div>
                                <div className="mt-1 font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                                  {formatDateTime(war.firstSeen)} → {formatDateTime(war.lastSeen)}
                                  {war.pointsNeededForVictory !== null
                                    ? ` // ${formatNumber(war.pointsNeededForVictory)} VP TARGET`
                                    : ""}
                                </div>
                              </div>
                              {isCurrent ? <span className="brut-tag">ACTIVE WAR</span> : null}
                            </div>

                            {warHistoryQuery.isLoading && !warHistory ? (
                              <div className="space-y-3">
                                <div className="flex justify-center">
                                  <LoadingSpinner label="LOADING WAR EVOLUTION" />
                                </div>
                                <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                                  {Array.from({ length: 4 }).map((_, i) => (
                                    <Skeleton key={i} className="h-[340px]" />
                                  ))}
                                </div>
                              </div>
                            ) : warHistoryQuery.error ? (
                              <div className="border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-8 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                WAR EVOLUTION UNAVAILABLE
                              </div>
                            ) : (
                              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                                <ChartCard title="Victory Points" tag="H//01" meta={pointMeta}>
                                  <TimeSeriesChart
                                    rows={chartRows}
                                    series={victorySeries}
                                    palette={palette}
                                    rangeLabel={`${spanHours}H`}
                                  />
                                </ChartCard>
                                <ChartCard title="Battlefields Controlled" tag="H//02" meta={pointMeta}>
                                  <TimeSeriesChart
                                    rows={chartRows}
                                    series={battlefieldsSeries}
                                    palette={palette}
                                    rangeLabel={`${spanHours}H`}
                                  />
                                </ChartCard>
                                <ChartCard title="Faction War Signups" tag="H//03" meta={pointMeta}>
                                  <TimeSeriesChart
                                    rows={chartRows}
                                    series={warPlayersSeries}
                                    palette={palette}
                                    rangeLabel={`${spanHours}H`}
                                  />
                                </ChartCard>
                                <ChartCard title="Faction Total Casualties" tag="H//04" meta={pointMeta}>
                                  <TimeSeriesChart
                                    rows={chartRows}
                                    series={casualtySeries}
                                    palette={palette}
                                    rangeLabel={`${spanHours}H`}
                                  />
                                </ChartCard>
                                <ChartCard title="Command Points Deployed" tag="H//05" meta={pointMeta}>
                                  <TimeSeriesChart
                                    rows={chartRows}
                                    series={commandPointsSeries}
                                    palette={palette}
                                    rangeLabel={`${spanHours}H`}
                                  />
                                </ChartCard>
                              </div>
                            )}

                            <ChartCard
                              title="War Map Evolution"
                              tag="H//06"
                              meta={
                                warMapHistory
                                  ? `${warMapHistory.frames.length} FRAMES // ${
                                      warMapHistory.firstHourIntervalMs
                                        ? `${Math.max(1, Math.round(warMapHistory.firstHourIntervalMs / 60_000))}M FIRST 1H // `
                                        : ""
                                    }${Math.max(1, Math.round(warMapHistory.intervalMs / 3_600_000))}H RES`
                                  : undefined
                              }
                            >
                              <WarMapPlayback
                                warId={war.warId}
                                frames={warMapHistory?.frames ?? []}
                                intervalMs={warMapHistory?.intervalMs ?? 60 * 60 * 1000}
                                firstHourIntervalMs={warMapHistory?.firstHourIntervalMs}
                                firstHourMs={warMapHistory?.firstHourMs}
                                isLoading={warMapHistoryQuery.isLoading && !warMapHistory}
                                error={warMapHistoryError}
                                palette={palette}
                              />
                            </ChartCard>
                          </div>
                        ) : null
                      }
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

interface WarHistoryRowProps {
  war: WarHistorySummary;
  isExpanded: boolean;
  showDetail: boolean;
  isCurrent: boolean;
  onToggle: () => void;
  expandedContent: React.ReactNode;
}

function WarHistoryRow({ war, isExpanded, showDetail, isCurrent, onToggle, expandedContent }: WarHistoryRowProps) {
  return (
    <>
      <tr
        onClick={onToggle}
        className={cn(
          "cursor-pointer border-t border-[var(--border)] hover:bg-[var(--surface-muted)]",
          isExpanded && "bg-[var(--surface-muted)]",
        )}
      >
        <td className="px-4 py-2.5">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onToggle();
            }}
            aria-expanded={isExpanded}
            className={cn(
              "flex items-center gap-2 text-left font-medium text-[var(--text)] underline-offset-2 hover:underline",
              isExpanded && "font-black",
            )}
          >
            <span className="inline-block w-3 shrink-0 font-mono text-[10px] font-black text-[var(--text-muted)]">
              {isExpanded ? "−" : "+"}
            </span>
            <span>{war.warName || war.warId}</span>
          </button>
        </td>
        <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--text-secondary)]">{war.wartime || "-"}</td>
        <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">{formatDateTime(war.firstSeen)}</td>
        <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">{formatDateTime(war.lastSeen)}</td>
        <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">{formatNumber(war.sampleCount)}</td>
        <td className="px-4 py-2.5">
          <span className="brut-tag">{isCurrent ? "CURRENT" : "HISTORIC"}</span>
        </td>
      </tr>
      {showDetail ? (
        <tr>
          <td colSpan={6} className="p-0">
            <div className="sticky left-0 w-[calc(100vw-2.5rem)] max-w-full sm:static sm:w-auto">
              <div
                className={cn(
                  "grid transition-[grid-template-rows,opacity] duration-300 ease-out",
                  isExpanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
                )}
              >
                <div className="overflow-hidden">{expandedContent}</div>
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}
