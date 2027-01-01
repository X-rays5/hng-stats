import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { useNotifications } from "@/components/NotificationCenter";
import { Alert } from "@/components/ui/alert";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { ChartCard } from "@/components/ChartCard";
import { ChartGrid } from "@/components/ChartGrid";
import { MetricExplorer, type ExplorerMetric } from "@/components/MetricExplorer";
import { seriesDef, type SeriesDef } from "@/components/TimeSeriesChart";
import { WarArmyTotals } from "@/components/WarArmyTotals";
import { DEFAULT_REFETCH_MS, useWarHistory, useWarMapHistory, useWars } from "@/hooks/useStats";
import type { WarHistorySummary } from "@/lib/api";
import type { Palette } from "@/lib/colors";
import { errorMessage } from "@/lib/errors";
import { formatDateTime, formatNumber } from "@/lib/format";
import { deriveHistoryRow, FACTIONS, factionColor, factionField } from "@/lib/stats";
import { cn } from "@/lib/utils";

const WarMapPlayback = lazy(() =>
  import("@/components/WarMapPlayback").then((module) => ({ default: module.WarMapPlayback })),
);

interface WarHistoryPanelProps {
  currentWarId: string | null;
  palette: Palette;
}

export function WarHistoryPanel({ currentWarId, palette }: WarHistoryPanelProps) {
  const [activeWarId, setActiveWarId] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const warsQuery = useWars();
  const wars = warsQuery.data?.wars ?? [];

  // Stop polling (and heavy map-history requests) while collapsed or when a
  // finished war is selected; SSE snapshot events still refresh open data.
  const selectedWarId = isOpen ? activeWarId : null;
  const pollHistory = selectedWarId !== null && selectedWarId === currentWarId;
  const warHistoryQuery = useWarHistory(selectedWarId, pollHistory ? DEFAULT_REFETCH_MS : false);
  const warHistory = warHistoryQuery.data;
  const warMapHistoryQuery = useWarMapHistory(
    selectedWarId,
    pollHistory ? DEFAULT_REFETCH_MS : false,
  );
  const warMapHistory = warMapHistoryQuery.data;
  const { notify, dismiss } = useNotifications();

  const warsError = errorMessage(warsQuery.error);
  const warHistoryError = errorMessage(warHistoryQuery.error);
  const warMapHistoryError = errorMessage(warMapHistoryQuery.error);

  useEffect(() => {
    if (warsError) {
      notify({
        key: "wars-list",
        title: "WAR HISTORY ERROR",
        message: warsError,
        variant: "error",
      });
    } else {
      dismiss("wars-list");
    }
  }, [dismiss, notify, warsError]);

  const chartRows = useMemo(() => (warHistory?.rows ?? []).map(deriveHistoryRow), [warHistory]);
  const pointMeta = chartRows.length > 0 ? `${chartRows.length} PTS` : undefined;
  const spanHours =
    warHistory && warHistory.to > warHistory.from
      ? Math.max(1, Math.round((warHistory.to - warHistory.from) / 3_600_000))
      : 1;

  const historyMetrics = useMemo<ExplorerMetric[]>(() => {
    const series = (suffix: string, unit?: string): SeriesDef[] =>
      FACTIONS.map((f) =>
        seriesDef(factionField(f.key, suffix), f.label, factionColor(palette, f.key), false, unit),
      );
    return [
      {
        id: "victory",
        tag: "H01",
        label: "Victory Points",
        description: "Victory points by faction across this war.",
        series: series("VictoryPoints"),
        summary: { mode: "sum", label: "Latest total victory points" },
      },
      {
        id: "battlefields",
        tag: "H02",
        label: "Battlefields Controlled",
        description: "Battlefields held by faction across this war.",
        series: series("Battlefields"),
        summary: { mode: "sum", label: "Latest total battlefields" },
      },
      {
        id: "signups",
        tag: "H03",
        label: "Faction War Signups",
        description: "War signups by faction across this war.",
        series: series("WarPlayers"),
        summary: { mode: "sum", label: "Latest total signups" },
      },
      {
        id: "casualties",
        tag: "H04",
        label: "Faction Total Casualties",
        description: "Total casualties by faction across this war.",
        series: series("Casualties"),
        summary: { mode: "sum", label: "Latest total casualties" },
      },
      {
        id: "command",
        tag: "H05",
        label: "Command Points Deployed",
        description: "Command points deployed by faction across this war.",
        series: series("CpTotal"),
        summary: { mode: "sum", label: "Latest command points" },
      },
    ];
  }, [palette]);

  const toggleWar = (warId: string) => {
    if (activeWarId === warId) {
      setIsOpen((current) => !current);
      return;
    }
    setActiveWarId(warId);
    setIsOpen(true);
  };

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>War History</CardTitle>
        <span className="brut-tag-muted">
          {wars.length > 0 ? `${wars.length} wars // select to expand` : "No wars recorded"}
        </span>
      </CardHeader>
      <CardContent className="p-0">
        {warsQuery.isPending ? (
          <div className="space-y-3 p-4 sm:p-5">
            <div className="flex justify-center py-2">
              <LoadingSpinner label="LOADING WAR HISTORY" />
            </div>
            <Skeleton className="h-10" />
            <Skeleton className="h-[280px]" />
          </div>
        ) : warsQuery.error ? (
          <div className="px-4 py-10 text-center font-mono text-[11px] font-bold tracking-[0.05em] text-[var(--text-muted)] uppercase">
            War history unavailable
          </div>
        ) : wars.length === 0 ? (
          <div className="px-4 py-10 text-center font-mono text-[11px] font-bold tracking-[0.05em] text-[var(--text-muted)] uppercase">
            No completed or active war samples yet
          </div>
        ) : (
          <TableWrap>
            <Table className="min-w-[760px]">
              <THead>
                <TR>
                  <TH>War</TH>
                  <TH>Wartime</TH>
                  <TH>First observed</TH>
                  <TH>Last observed</TH>
                  <TH className="text-right">Samples</TH>
                  <TH>Status</TH>
                </TR>
              </THead>
              <TBody>
                {wars.map((war) => {
                  const isExpanded = war.warId === activeWarId && isOpen;
                  const isCurrent = war.warId === currentWarId;
                  return (
                    <WarHistoryRow
                      key={war.warId}
                      war={war}
                      isExpanded={isExpanded}
                      isCurrent={isCurrent}
                      onToggle={() => toggleWar(war.warId)}
                      expandedContent={
                        warHistoryQuery.isPending ? (
                          <div className="space-y-3">
                            <div className="flex justify-center py-2">
                              <LoadingSpinner label="LOADING WAR EVOLUTION" />
                            </div>
                            <ChartGrid loading skeletonCount={4} skeletonClassName="h-[340px]" />
                          </div>
                        ) : warHistoryError && !warHistory ? (
                          <Alert variant="warning">
                            <span className="font-black">WAR EVOLUTION UNAVAILABLE</span>
                            <span className="ml-2 font-medium normal-case tracking-normal">
                              {warHistoryError}
                            </span>
                          </Alert>
                        ) : (
                          <MetricExplorer
                            title="War Evolution"
                            metrics={historyMetrics}
                            rows={chartRows}
                            palette={palette}
                            rangeLabel={`${spanHours}H`}
                            meta={pointMeta}
                            height={300}
                          />
                        )
                      }
                      playback={
                        <ChartCard
                          title="War Map Evolution"
                          tag="H06"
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
                          <Suspense
                            fallback={
                              <div className="flex justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-12">
                                <LoadingSpinner label="LOADING WAR MAP EVOLUTION" />
                              </div>
                            }
                          >
                            <WarMapPlayback
                              warId={war.warId}
                              frames={warMapHistory?.frames ?? []}
                              intervalMs={warMapHistory?.intervalMs ?? 60 * 60 * 1000}
                              firstHourIntervalMs={warMapHistory?.firstHourIntervalMs}
                              firstHourMs={warMapHistory?.firstHourMs}
                              isLoading={warMapHistoryQuery.isPending}
                              error={warMapHistoryError}
                              palette={palette}
                            />
                          </Suspense>
                        </ChartCard>
                      }
                    />
                  );
                })}
              </TBody>
            </Table>
          </TableWrap>
        )}
      </CardContent>
    </Card>
  );
}

interface WarHistoryRowProps {
  war: WarHistorySummary;
  isExpanded: boolean;
  isCurrent: boolean;
  onToggle: () => void;
  expandedContent: React.ReactNode;
  playback: React.ReactNode;
}

function WarHistoryRow({
  war,
  isExpanded,
  isCurrent,
  onToggle,
  expandedContent,
  playback,
}: WarHistoryRowProps) {
  const detailId = `war-history-${war.warId}`;
  return (
    <>
      <TR
        onClick={onToggle}
        className={cn("cursor-pointer", isExpanded && "bg-[var(--accent-soft)]")}
      >
        <TD className="font-medium">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onToggle();
            }}
            aria-expanded={isExpanded}
            aria-controls={isExpanded ? detailId : undefined}
            className="flex cursor-pointer items-center gap-2 text-left text-[12px] font-semibold text-[var(--text)] hover:text-[var(--accent)]"
          >
            {isExpanded ? (
              <ChevronDown className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            ) : (
              <ChevronRight
                className="h-4 w-4 shrink-0 text-[var(--text-muted)]"
                aria-hidden="true"
              />
            )}
            <span>{war.warName || war.warId}</span>
          </button>
        </TD>
        <TD className="font-mono text-[12px] text-[var(--text-secondary)]">{war.wartime || "-"}</TD>
        <TD className="font-mono text-[12px] tabular-nums">{formatDateTime(war.firstSeen)}</TD>
        <TD className="font-mono text-[12px] tabular-nums">{formatDateTime(war.lastSeen)}</TD>
        <TD className="text-right font-mono text-[12px] tabular-nums">
          {formatNumber(war.sampleCount)}
        </TD>
        <TD>
          <span className={isCurrent ? "brut-tag" : "brut-tag-muted"}>
            {isCurrent ? "Current" : "Historic"}
          </span>
        </TD>
      </TR>
      {isExpanded ? (
        <TR id={detailId}>
          <TD colSpan={6} className="bg-[var(--surface-muted)] p-0">
            <div className="hng-detail-in space-y-4 border-t-2 border-[var(--border-hard)] p-4 sm:p-5">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <div className="font-sans text-[15px] font-black tracking-[-0.01em] text-[var(--text)] uppercase">
                    {war.warName || war.warId}
                  </div>
                  <div className="mt-1 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-muted)] uppercase">
                    {formatDateTime(war.firstSeen)} → {formatDateTime(war.lastSeen)}
                    {war.pointsNeededForVictory !== null
                      ? ` // ${formatNumber(war.pointsNeededForVictory)} VP target`
                      : ""}
                  </div>
                </div>
                {isCurrent ? <span className="brut-tag">Active war</span> : null}
              </div>
              <WarArmyTotals totals={war} meta="All factions // latest observed" />
              {expandedContent}
              {playback}
            </div>
          </TD>
        </TR>
      ) : null}
    </>
  );
}
