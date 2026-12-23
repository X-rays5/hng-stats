import { useMemo } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { ChartCard } from "@/components/ChartCard";
import { RangeToggle } from "@/components/RangeToggle";
import { StatCard } from "@/components/StatCard";
import { StatGrid } from "@/components/StatGrid";
import { StatusBanner } from "@/components/StatusBanner";
import { TimeSeriesChart, type SeriesDef } from "@/components/TimeSeriesChart";
import type { HistoryResponse, Snapshot, TimeRange } from "@/lib/api";
import type { Palette } from "@/lib/colors";
import { formatAverage, formatNumber } from "@/lib/format";
import { rangeLabel as formatRangeLabel } from "@/lib/range";
import { deriveHistoryRow, factionColor, factionField, FACTIONS } from "@/lib/stats";

interface DashboardProps {
  latest: Snapshot | null | undefined;
  latestError: string | null | undefined;
  latestLoading: boolean;
  history: HistoryResponse | undefined;
  historyLoading: boolean;
  range: TimeRange;
  onRangeChange: (range: TimeRange) => void;
  palette: Palette;
}

export function Dashboard({
  latest,
  latestError,
  latestLoading,
  history,
  historyLoading,
  range,
  onRangeChange,
  palette,
}: DashboardProps) {
  const chartRangeLabel = formatRangeLabel(range);
  const war = latest?.wars?.[0] ?? null;
  const monitor = latest?.monitor ?? null;
  const rows = history?.rows ?? [];
  const chartRows = useMemo(
    () =>
      rows.map((row) => {
        const derived = deriveHistoryRow(row);
        const total = row.totalOnline;
        const factionValues = [row.usOnline, row.deOnline, row.suOnline];
        const hasCompleteFactionCounts = factionValues.every(
          (value) => typeof value === "number" && Number.isFinite(value),
        );
        const factionTotal = hasCompleteFactionCounts
          ? factionValues.reduce<number>((sum, value) => sum + (value as number), 0)
          : null;
        return {
          ...derived,
          noFactionOnline:
            total === null || total === undefined || factionTotal === null
              ? null
              : Math.max(0, total - factionTotal),
        };
      }),
    [rows],
  );
  const peakOnline = useMemo(() => {
    let peak: number | null = null;
    for (const row of rows) {
      const value = row.totalOnline;
      if (typeof value === "number" && Number.isFinite(value)) {
        peak = peak === null ? value : Math.max(peak, value);
      }
    }
    return peak;
  }, [rows]);
  const pointMeta = rows.length > 0 ? `${rows.length} PTS` : undefined;

  const series = (key: string, label: string, color: string, dashed = false, suffix?: string): SeriesDef => ({
    key,
    label,
    color,
    dashed,
    suffix,
  });

  const activeSeries = [
    series("totalOnline", "Total online", palette.accent),
    series("playersInWar", "Players in war", palette.neutral, true),
  ];
  const factionOnlineSeries = [
    ...FACTIONS.map((f) => series(factionField(f.key, "Online"), f.label, factionColor(palette, f.key))),
    series("noFactionOnline", "No faction", palette.text),
  ];
  const factionWarSeries = FACTIONS.map((f) =>
    series(factionField(f.key, "WarPlayers"), f.label, factionColor(palette, f.key)),
  );
  const battlefieldSeries = FACTIONS.map((f) =>
    series(factionField(f.key, "Battlefields"), f.label, factionColor(palette, f.key)),
  );

  const waitingText =
    monitor?.waiting.avgWait !== null && monitor?.waiting.avgWait !== undefined
      ? `${formatAverage(monitor.waiting.avgWait)}s avg wait`
      : "matchmaking wait unavailable";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="brut-tag">// OVERVIEW // 5 MIN POLL</span>
        <RangeToggle range={range} onChange={onRangeChange} />
      </div>

      <StatusBanner latest={latest} latestError={latestError} />

      {latestLoading && !latest ? (
        <StatGrid className="grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="bg-[var(--surface)] p-5">
              <Skeleton className="h-[76px] border-0 bg-[var(--surface-muted)]" />
            </div>
          ))}
        </StatGrid>
      ) : latest ? (
        <StatGrid className="grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
          <StatCard
            label="Total online"
            value={formatNumber(latest.totalOnline)}
            sublabel={`server ${latest.server?.version ?? "-"}`}
            markColor={palette.accent}
          />
          <StatCard
            label="Players in war"
            value={formatNumber(latest.playersInWar)}
            sublabel="faction online"
            markColor={palette.neutral}
          />
          <StatCard
            label="War signups"
            value={formatNumber(war?.playerCount)}
            sublabel={`${formatNumber(war?.battlefieldCount)} battlefields`}
            markColor={palette.text}
          />
          <StatCard
            label="Matchmaking queue"
            value={formatNumber(monitor?.waiting.count)}
            sublabel={waitingText}
            markColor={palette.warning}
          />
          <StatCard
            label="In Match"
            value={formatNumber(monitor?.actionSessions)}
            sublabel={`${formatNumber(monitor?.lobbySessions)} in launcher`}
            markColor={palette.success}
          />
          <StatCard
            label="Peak players"
            value={formatNumber(peakOnline)}
            sublabel={`selected period // ${chartRangeLabel}`}
            markColor={palette.neutralSoft}
          />
        </StatGrid>
      ) : (
        <div className="flex items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-10 shadow-[4px_4px_0_var(--shadow-hard)]">
          <LoadingSpinner label="WAITING FOR FIRST POLL" />
        </div>
      )}

      {historyLoading && !history ? (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className={i === 0 ? "h-[360px] xl:col-span-2" : "h-[360px]"} />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <ChartCard title="Active Players" tag="// 01" meta={pointMeta} className="xl:col-span-2">
            <TimeSeriesChart rows={chartRows} series={activeSeries} palette={palette} rangeLabel={chartRangeLabel} height={280} />
          </ChartCard>
          <ChartCard title="Faction Online" tag="// 02" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={factionOnlineSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Faction War Signups" tag="// 03" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={factionWarSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Battlefields Controlled" tag="// 04" meta={pointMeta} className="xl:col-span-2">
            <TimeSeriesChart rows={chartRows} series={battlefieldSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
        </div>
      )}
    </div>
  );
}
