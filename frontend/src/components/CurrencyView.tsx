import { useMemo } from "react";
import { Alert } from "@/components/ui/alert";
import { DataErrorState } from "@/components/DataErrorState";
import { LoadingPanel } from "@/components/LoadingPanel";
import { MetricExplorer, type ExplorerMetric } from "@/components/MetricExplorer";
import { PageHeader } from "@/components/PageHeader";
import { RangeToggle } from "@/components/RangeToggle";
import { StatCard } from "@/components/StatCard";
import { StatGrid } from "@/components/StatGrid";
import { StatGridSkeleton } from "@/components/StatGridSkeleton";
import { StatusBanner } from "@/components/StatusBanner";
import type { SeriesDef } from "@/components/TimeSeriesChart";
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
  historyError?: string | null;
  range: TimeRange;
  onRangeChange: (range: TimeRange) => void;
  palette: Palette;
  onRetry?: () => void;
}

export function CurrencyView({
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

  const metrics: ExplorerMetric[] = [
    {
      id: "gold",
      tag: "01",
      label: "Gold Balance",
      description: "Average and median available Gold held by players.",
      series: [
        series("avgGoldAvailable", "Average", palette.warning),
        series("medianGoldAvailable", "Median", palette.neutralSoft, true),
      ],
      summary: { key: "avgGoldAvailable", label: "Latest average Gold" },
    },
    {
      id: "credits",
      tag: "02",
      label: "Credit Balance",
      description: "Average and median available Credits held by players.",
      series: [
        series("avgCreditsAvailable", "Average", palette.accent),
        series("medianCreditsAvailable", "Median", palette.neutralSoft, true),
      ],
      summary: { key: "avgCreditsAvailable", label: "Latest average Credits" },
    },
    {
      id: "warfunds",
      tag: "03",
      label: "Warfund Balance",
      description: "Average and median available Warfunds held by players.",
      series: [
        series("avgWarfundsAvailable", "Average", palette.success),
        series("medianWarfundsAvailable", "Median", palette.neutralSoft, true),
      ],
      summary: { key: "avgWarfundsAvailable", label: "Latest average Warfunds" },
    },
  ];

  return (
    <div className="hng-page space-y-4 sm:space-y-5">
      <PageHeader
        eyebrow="Currency // Player balances"
        title="Currency"
        description="Average and median Gold, Credits, and Warfunds held by players, with availability trends over time."
        actions={<RangeToggle range={range} onChange={onRangeChange} />}
      />

      <StatusBanner latest={latest} latestError={latestError} />

      {latestError && !latest ? (
        <DataErrorState title="Currency data unavailable" message={latestError} onRetry={onRetry} />
      ) : latestLoading && !latest ? (
        <StatGridSkeleton className="grid-cols-1 md:grid-cols-3" count={3} />
      ) : latest ? (
        <StatGrid className="grid-cols-1 md:grid-cols-3">
          <StatCard
            label="Gold // average balance"
            value={formatNumber(currency?.avgGoldAvailable)}
            sublabel={`median ${formatNumber(currency?.medianGoldAvailable)}`}
            markColor={palette.warning}
          />
          <StatCard
            label="Credits // average balance"
            value={formatNumber(currency?.avgCreditsAvailable)}
            sublabel={`median ${formatNumber(currency?.medianCreditsAvailable)}`}
            markColor={palette.accent}
          />
          <StatCard
            label="Warfunds // average balance"
            value={formatNumber(currency?.avgWarfundsAvailable)}
            sublabel={`median ${formatNumber(currency?.medianWarfundsAvailable)}`}
            markColor={palette.success}
          />
        </StatGrid>
      ) : (
        <LoadingPanel label="WAITING FOR FIRST POLL" />
      )}

      {historyError ? (
        <Alert variant="warning">
          <span className="font-black">HISTORY UNAVAILABLE</span>
          <span className="ml-2 font-medium normal-case tracking-normal">{historyError}</span>
        </Alert>
      ) : null}

      <MetricExplorer
        title="Balance Trends"
        metrics={metrics}
        rows={chartRows}
        palette={palette}
        rangeLabel={chartRangeLabel}
        meta={pointMeta}
        height={340}
        loading={historyLoading && !history}
      />
    </div>
  );
}
