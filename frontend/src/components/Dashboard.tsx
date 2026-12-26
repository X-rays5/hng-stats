import { useMemo } from "react";
import { Alert } from "@/components/ui/alert";
import { ChartCard } from "@/components/ChartCard";
import { ChartGrid } from "@/components/ChartGrid";
import { DataErrorState } from "@/components/DataErrorState";
import { LoadingPanel } from "@/components/LoadingPanel";
import { PageHeader } from "@/components/PageHeader";
import { RangeToggle } from "@/components/RangeToggle";
import { SectionTitle } from "@/components/SectionTitle";
import { StatCard } from "@/components/StatCard";
import { StatGrid } from "@/components/StatGrid";
import { StatGridSkeleton } from "@/components/StatGridSkeleton";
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
  historyError?: string | null;
  range: TimeRange;
  onRangeChange: (range: TimeRange) => void;
  palette: Palette;
  onRetry?: () => void;
}

export function Dashboard({
  latest,
  latestError,
  latestLoading,
  history,
  historyLoading,
  historyError,
  range,
  onRangeChange,
  palette,
  onRetry,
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
    series("noFactionOnline", "No faction", palette.neutralSoft, true),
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
    <div className="space-y-4 sm:space-y-5">
      <PageHeader
        eyebrow="Overview // Live telemetry"
        title="War Room"
        description={
          war
            ? `Population, matchmaking, and faction control across ${war.name}. Trend charts follow the selected range.`
            : "Live population, matchmaking, and faction control across the active war."
        }
        actions={<RangeToggle range={range} onChange={onRangeChange} />}
      />

      <StatusBanner latest={latest} latestError={latestError} />

      {latestError && !latest ? (
        <DataErrorState title="Overview data unavailable" message={latestError} onRetry={onRetry} />
      ) : latestLoading && !latest ? (
        <StatGridSkeleton />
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
            label="In match"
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
        <LoadingPanel label="WAITING FOR FIRST POLL" />
      )}

      <SectionTitle>Population &amp; control</SectionTitle>

      {historyError ? (
        <Alert variant="warning">
          <span className="font-black">HISTORY UNAVAILABLE</span>
          <span className="ml-2 font-medium normal-case tracking-normal">{historyError}</span>
        </Alert>
      ) : null}

      <ChartGrid loading={historyLoading && !history} skeletonCount={4}>
        <ChartCard title="Active Players" tag="01" meta={pointMeta} className="xl:col-span-2">
          <TimeSeriesChart rows={chartRows} series={activeSeries} palette={palette} rangeLabel={chartRangeLabel} height={300} />
        </ChartCard>
        <ChartCard title="Faction Online" tag="02" meta={pointMeta}>
          <TimeSeriesChart rows={chartRows} series={factionOnlineSeries} palette={palette} rangeLabel={chartRangeLabel} />
        </ChartCard>
        <ChartCard title="Faction War Signups" tag="03" meta={pointMeta}>
          <TimeSeriesChart rows={chartRows} series={factionWarSeries} palette={palette} rangeLabel={chartRangeLabel} />
        </ChartCard>
        <ChartCard title="Battlefields Controlled" tag="04" meta={pointMeta} className="xl:col-span-2">
          <TimeSeriesChart rows={chartRows} series={battlefieldSeries} palette={palette} rangeLabel={chartRangeLabel} />
        </ChartCard>
      </ChartGrid>
    </div>
  );
}
