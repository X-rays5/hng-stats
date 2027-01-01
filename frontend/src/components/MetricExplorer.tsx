import { memo, useMemo, useState } from "react";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { AnimatedValue } from "@/components/ui/animated-value";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TimeSeriesChart, type SeriesDef } from "@/components/TimeSeriesChart";
import type { HistoryRow } from "@/lib/api";
import type { Palette } from "@/lib/colors";
import { formatAverage } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface ExplorerMetricSummary {
  /** series = one series (default first / key); sum = all series; sumKeys = specific keys. */
  mode?: "series" | "sum" | "sumKeys";
  key?: string;
  keys?: string[];
  /** Label shown above the headline number, e.g. "Latest total signups". */
  label?: string;
  suffix?: string;
}

export interface ExplorerMetric {
  id: string;
  label: string;
  tag?: string;
  description?: string;
  group?: string;
  series: SeriesDef[];
  summary?: ExplorerMetricSummary;
}

export interface ExplorerGroup {
  id: string;
  label: string;
}

interface MetricExplorerProps {
  title: string;
  eyebrow?: string;
  metrics: ExplorerMetric[];
  groups?: ExplorerGroup[];
  rows: HistoryRow[];
  palette: Palette;
  rangeLabel: string;
  meta?: string;
  height?: number;
  className?: string;
  emptyLabel?: string;
  loading?: boolean;
}

function latestValueFor(row: HistoryRow | undefined, key: string): number | null {
  if (!row) return null;
  const value = row[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function summaryValueFor(metric: ExplorerMetric, row: HistoryRow | undefined): number | null {
  if (!row) return null;
  const summary = metric.summary;
  const mode = summary?.mode ?? "series";
  const keys =
    mode === "sum"
      ? metric.series.map((series) => series.key)
      : mode === "sumKeys"
        ? (summary?.keys ?? [])
        : [summary?.key ?? metric.series[0]?.key ?? ""];
  let total = 0;
  let found = false;
  for (const key of keys) {
    const value = latestValueFor(row, key);
    if (value !== null) {
      total += value;
      found = true;
    }
  }
  return found ? total : null;
}

function summarySuffixFor(metric: ExplorerMetric): string {
  const summary = metric.summary;
  if (summary?.suffix) return summary.suffix;
  if ((summary?.mode ?? "series") !== "series") return "";
  const key = summary?.key ?? metric.series[0]?.key;
  return (
    metric.series.find((series) => series.key === key)?.suffix ?? metric.series[0]?.suffix ?? ""
  );
}

/**
 * Replaces long stacks of chart cards with a metric index + one large featured
 * chart. Supports optional grouping (e.g. Territory/Battles/Losses/Command) while
 * keeping the currently selected metric stable when switching views.
 */
export const MetricExplorer = memo(function MetricExplorer({
  title,
  eyebrow = "Trend explorer",
  metrics,
  groups,
  rows,
  palette,
  rangeLabel,
  meta,
  height = 330,
  className,
  emptyLabel = "No metrics available",
  loading = false,
}: MetricExplorerProps) {
  const firstGroup = groups?.[0]?.id;
  const [activeGroup, setActiveGroup] = useState<string | undefined>(firstGroup);
  const [activeId, setActiveId] = useState<string>(() => metrics[0]?.id ?? "");

  const visibleMetrics = useMemo(
    () => (groups && activeGroup ? metrics.filter((m) => m.group === activeGroup) : metrics),
    [activeGroup, groups, metrics],
  );
  const activeMetric =
    visibleMetrics.find((m) => m.id === activeId) ?? visibleMetrics[0] ?? metrics[0];

  const changeGroup = (groupId: string) => {
    setActiveGroup(groupId);
    const next = metrics.find((m) => m.group === groupId);
    if (next) setActiveId(next.id);
  };

  const latestRow = rows[rows.length - 1];
  const firstRow = rows[0];
  const latest = activeMetric ? summaryValueFor(activeMetric, latestRow) : null;
  const first = activeMetric ? summaryValueFor(activeMetric, firstRow) : null;
  const delta = latest !== null && first !== null ? latest - first : null;
  const deltaSuffix = activeMetric ? summarySuffixFor(activeMetric) : "";
  const summaryLabel = activeMetric?.summary?.label ?? "Latest";

  return (
    <Card className={cn("overflow-hidden", className)}>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <span className="brut-tag-muted">{eyebrow}</span>
          <h2 className="font-sans text-[14px] leading-tight font-black tracking-[-0.01em] text-[var(--text)] uppercase sm:text-[15px]">
            {title}
          </h2>
        </div>
        {meta ? (
          <span className="font-mono text-[10px] font-bold tracking-[0.06em] text-[var(--text-muted)] uppercase tabular-nums">
            {meta}
          </span>
        ) : null}
      </CardHeader>

      <CardContent className="p-0">
        <div className="grid grid-cols-1 lg:grid-cols-[272px_minmax(0,1fr)]">
          <div className="min-w-0 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] lg:border-r-2 lg:border-b-0">
            {groups && groups.length > 1 ? (
              <div className="border-b border-[var(--border)] p-3">
                <ToggleGroup
                  type="single"
                  value={activeGroup}
                  onValueChange={(value) => {
                    if (value) changeGroup(value);
                  }}
                  className="grid w-full grid-cols-2 gap-1.5"
                  aria-label={`${title} groups`}
                >
                  {groups.map((group) => (
                    <ToggleGroupItem
                      key={group.id}
                      value={group.id}
                      className="ml-0 h-9 w-full justify-center px-2 text-[10px] tracking-[0.03em]"
                    >
                      {group.label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
            ) : null}

            <div
              role="group"
              aria-label={`${title} metrics`}
              className="flex max-h-[220px] flex-col gap-1 overflow-y-auto p-2.5 lg:max-h-[438px]"
            >
              {visibleMetrics.length === 0 ? (
                <div className="px-2 py-4 font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                  {emptyLabel}
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between px-1 pb-1 font-mono text-[10px] font-bold tracking-[0.06em] text-[var(--text-muted)] uppercase">
                    <span>Metric</span>
                    <span>Latest</span>
                  </div>
                  {visibleMetrics.map((metric, index) => {
                    const active = metric.id === activeMetric?.id;
                    const value = summaryValueFor(metric, latestRow);
                    const valueSuffix = summarySuffixFor(metric);
                    return (
                      <button
                        key={metric.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setActiveId(metric.id)}
                        className={cn(
                          "group flex w-full cursor-pointer items-center gap-2.5 border-2 px-2.5 py-2.5 text-left transition-[background-color,border-color,color,transform,box-shadow] duration-200 ease-out",
                          active
                            ? "border-[var(--border-hard)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-[2px_2px_0_var(--shadow-hard)]"
                            : "border-transparent text-[var(--text)] hover:translate-x-0.5 hover:border-[var(--border)] hover:bg-[var(--surface)]",
                        )}
                      >
                        <span
                          className={cn(
                            "w-5 shrink-0 font-mono text-[10px] font-black tabular-nums",
                            active ? "opacity-70" : "text-[var(--text-muted)]",
                          )}
                        >
                          {metric.tag ?? String(index + 1).padStart(2, "0")}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block font-mono text-[10px] leading-tight font-black tracking-[0.03em] uppercase">
                            {metric.label}
                          </span>
                          {metric.description ? (
                            <span
                              className={cn(
                                "mt-1 block text-[10px] leading-snug",
                                active ? "opacity-80" : "text-[var(--text-muted)]",
                              )}
                            >
                              {metric.description}
                            </span>
                          ) : null}
                        </span>
                        {value !== null ? (
                          <span
                            title={metric.summary?.label ?? "Latest"}
                            className={cn(
                              "shrink-0 font-mono text-[10px] font-bold tabular-nums",
                              active ? "opacity-90" : "text-[var(--text-secondary)]",
                            )}
                          >
                            {formatAverage(value)}
                            {valueSuffix}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          </div>

          <div className="min-w-0 p-4 sm:p-5">
            {activeMetric ? (
              <>
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="font-mono text-[10px] font-black tracking-[0.1em] text-[var(--text-muted)] uppercase">
                      {activeMetric.tag ? `${activeMetric.tag} // ` : ""}
                      {activeMetric.label}
                    </div>
                    {activeMetric.description ? (
                      <p className="mt-1 max-w-xl text-[12px] leading-relaxed text-[var(--text-secondary)]">
                        {activeMetric.description}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1 text-right">
                    <div className="font-mono text-[10px] font-bold tracking-[0.06em] text-[var(--text-muted)] uppercase">
                      {summaryLabel}
                    </div>
                    <div className="font-sans text-[26px] leading-none font-black tracking-[-0.04em] text-[var(--text)] tabular-nums sm:text-[30px]">
                      {latest !== null ? (
                        <AnimatedValue value={`${formatAverage(latest)}${deltaSuffix}`} />
                      ) : (
                        "—"
                      )}
                    </div>
                    {delta !== null ? (
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 border px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums",
                          delta > 0
                            ? "border-[var(--success)]/40 bg-[var(--success-tint)] text-[var(--success-strong)]"
                            : delta < 0
                              ? "border-[var(--error)]/40 bg-[var(--error-tint)] text-[var(--error-strong)]"
                              : "border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-secondary)]",
                        )}
                      >
                        {delta > 0 ? (
                          <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                        ) : delta < 0 ? (
                          <ArrowDownRight className="h-3 w-3" aria-hidden="true" />
                        ) : null}
                        {delta > 0 ? "+" : delta < 0 ? "−" : ""}
                        {formatAverage(Math.abs(delta))}
                        {deltaSuffix} since range start
                      </span>
                    ) : null}
                  </div>
                </div>

                <div key={activeMetric.id} className="hng-chart-swap mt-4">
                  {loading ? (
                    <Skeleton
                      className="w-full border-0 bg-[var(--surface-muted)]"
                      style={{ height }}
                    />
                  ) : (
                    <TimeSeriesChart
                      rows={rows}
                      series={activeMetric.series}
                      palette={palette}
                      rangeLabel={rangeLabel}
                      height={height}
                    />
                  )}
                </div>
              </>
            ) : (
              <div className="flex h-[280px] items-center justify-center font-mono text-[11px] font-bold tracking-[0.05em] text-[var(--text-muted)] uppercase">
                {emptyLabel}
              </div>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
});
