import { useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import { formatNumber } from "@/lib/format";
import { rangeLabel as formatRangeLabel } from "@/lib/range";
import { deriveHistoryRow } from "@/lib/stats";

interface CurrencyViewProps {
  latest: Snapshot | null | undefined;
  latestError: string | null | undefined;
  latestLoading: boolean;
  history: HistoryResponse | undefined;
  historyLoading: boolean;
  range: TimeRange;
  onRangeChange: (range: TimeRange) => void;
  palette: Palette;
}

export function CurrencyView({
  latest,
  latestError,
  latestLoading,
  history,
  historyLoading,
  range,
  onRangeChange,
  palette,
}: CurrencyViewProps) {
  const chartRangeLabel = formatRangeLabel(range);
  const monitor = latest?.monitor ?? null;
  const currency = monitor?.currency ?? null;
  const rows = history?.rows ?? [];
  const chartRows = useMemo(() => rows.map(deriveHistoryRow), [rows]);
  const pointMeta = rows.length > 0 ? `${rows.length} PTS` : undefined;

  const series = (key: string, label: string, color: string, dashed = false): SeriesDef => ({
    key,
    label,
    color,
    dashed,
  });

  const goldSeries = [
    series("avgGoldAvailable", "Average", palette.warning),
    series("medianGoldAvailable", "Median", palette.neutralSoft, true),
  ];
  const creditsSeries = [
    series("avgCreditsAvailable", "Average", palette.accent),
    series("medianCreditsAvailable", "Median", palette.neutralSoft, true),
  ];
  const warfundsSeries = [
    series("avgWarfundsAvailable", "Average", palette.success),
    series("medianWarfundsAvailable", "Median", palette.neutralSoft, true),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="brut-tag">// CURRENCY // PLAYER BALANCES</span>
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
            label="Gold average"
            value={formatNumber(currency?.avgGoldAvailable)}
            sublabel={`median ${formatNumber(currency?.medianGoldAvailable)}`}
            markColor={palette.warning}
          />
          <StatCard
            label="Gold median"
            value={formatNumber(currency?.medianGoldAvailable)}
            sublabel="available balance"
            markColor={palette.warning}
          />
          <StatCard
            label="Credits average"
            value={formatNumber(currency?.avgCreditsAvailable)}
            sublabel={`median ${formatNumber(currency?.medianCreditsAvailable)}`}
            markColor={palette.accent}
          />
          <StatCard
            label="Credits median"
            value={formatNumber(currency?.medianCreditsAvailable)}
            sublabel="available balance"
            markColor={palette.accent}
          />
          <StatCard
            label="Warfunds average"
            value={formatNumber(currency?.avgWarfundsAvailable)}
            sublabel={`median ${formatNumber(currency?.medianWarfundsAvailable)}`}
            markColor={palette.success}
          />
          <StatCard
            label="Warfunds median"
            value={formatNumber(currency?.medianWarfundsAvailable)}
            sublabel="available balance"
            markColor={palette.success}
          />
        </StatGrid>
      ) : (
        <div className="flex items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-10 shadow-[4px_4px_0_var(--shadow-hard)]">
          <LoadingSpinner label="WAITING FOR FIRST POLL" />
        </div>
      )}

      {historyLoading && !history ? (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-[360px]" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <ChartCard title="Gold Balance" tag="// 01" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={goldSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Credit Balance" tag="// 02" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={creditsSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Warfund Balance" tag="// 03" meta={pointMeta} className="xl:col-span-2">
            <TimeSeriesChart rows={chartRows} series={warfundsSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
        </div>
      )}

      <Card>
        <CardHeader className="flex-row items-center justify-between gap-2">
          <CardTitle>Player Currency</CardTitle>
          <span className="font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
            CURRENT // AGGREGATE
          </span>
        </CardHeader>
        <CardContent className="p-0">
          {currency ? (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12px]">
                <thead className="border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Currency</th>
                    <th className="px-4 py-2.5 font-medium">Average available</th>
                    <th className="px-4 py-2.5 font-medium">Median available</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-t border-[var(--border)] hover:bg-[var(--surface-muted)]">
                    <td className="px-4 py-2.5 font-medium text-[var(--text)]">Gold</td>
                    <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">{formatNumber(currency.avgGoldAvailable)}</td>
                    <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">{formatNumber(currency.medianGoldAvailable)}</td>
                  </tr>
                  <tr className="border-t border-[var(--border)] hover:bg-[var(--surface-muted)]">
                    <td className="px-4 py-2.5 font-medium text-[var(--text)]">Credits</td>
                    <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">{formatNumber(currency.avgCreditsAvailable)}</td>
                    <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">{formatNumber(currency.medianCreditsAvailable)}</td>
                  </tr>
                  <tr className="border-t border-[var(--border)] hover:bg-[var(--surface-muted)]">
                    <td className="px-4 py-2.5 font-medium text-[var(--text)]">Warfunds</td>
                    <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">{formatNumber(currency.avgWarfundsAvailable)}</td>
                    <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">{formatNumber(currency.medianWarfundsAvailable)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : (
            <div className="px-4 py-8 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              CURRENCY DATA UNAVAILABLE
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
