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
import { seriesDef } from "@/components/TimeSeriesChart";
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

  const metrics = useMemo<ExplorerMetric[]>(
    () => [
      {
        id: "gold",
        tag: "01",
        label: "Gold Balance",
        description: "Average and median available Gold held by online players.",
        series: [
          seriesDef("avgGoldAvailable", "Average", palette.warning),
          seriesDef("medianGoldAvailable", "Median", palette.neutralSoft, true),
        ],
        summary: { key: "avgGoldAvailable", label: "Latest average Gold" },
      },
      {
        id: "credits",
        tag: "02",
        label: "Credit Balance",
        description: "Average and median available Credits held by online players.",
        series: [
          seriesDef("avgCreditsAvailable", "Average", palette.accent),
          seriesDef("medianCreditsAvailable", "Median", palette.neutralSoft, true),
        ],
        summary: { key: "avgCreditsAvailable", label: "Latest average Credits" },
      },
      {
        id: "warfunds",
        tag: "03",
        label: "Warfund Balance",
        description: "Average and median available Warfunds held by online players.",
        series: [
          seriesDef("avgWarfundsAvailable", "Average", palette.success),
          seriesDef("medianWarfundsAvailable", "Median", palette.neutralSoft, true),
        ],
        summary: { key: "avgWarfundsAvailable", label: "Latest average Warfunds" },
      },
    ],
    [palette],
  );

  return (
    <div className="hng-page space-y-4 sm:space-y-5">
      <PageHeader
        eyebrow="Currency // Online player balances"
        title="Currency"
        description="Server-reported average and median Gold, Credits, and Warfunds held by currently online players, with availability trends over time."
        actions={<RangeToggle range={range} onChange={onRangeChange} />}
      />

      <StatusBanner latest={latest} latestError={latestError} />

      <Alert>
        <span className="font-black">ONLINE PLAYERS ONLY</span>
        <span className="ml-2 font-medium normal-case tracking-normal">
          Monitor balances cover currently online players, not all accounts. A single high-balance
          online account can skew the average.
        </span>
      </Alert>

      {latestError && !latest ? (
        <DataErrorState title="Currency data unavailable" message={latestError} onRetry={onRetry} />
      ) : latestLoading && !latest ? (
        <StatGridSkeleton className="grid-cols-1 md:grid-cols-3" count={3} />
      ) : latest ? (
        <StatGrid className="grid-cols-1 md:grid-cols-3">
          <StatCard
            label="Gold // average online balance"
            value={formatNumber(currency?.avgGoldAvailable)}
            sublabel={`median ${formatNumber(currency?.medianGoldAvailable)} // online players`}
            markColor={palette.warning}
          />
          <StatCard
            label="Credits // average online balance"
            value={formatNumber(currency?.avgCreditsAvailable)}
            sublabel={`median ${formatNumber(currency?.medianCreditsAvailable)} // online players`}
            markColor={palette.accent}
          />
          <StatCard
            label="Warfunds // average online balance"
            value={formatNumber(currency?.avgWarfundsAvailable)}
            sublabel={`median ${formatNumber(currency?.medianWarfundsAvailable)} // online players`}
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
