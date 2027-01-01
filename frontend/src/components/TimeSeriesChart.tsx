import { memo, useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { HistoryRow } from "@/lib/api";
import { computeOutlierCap } from "@/lib/chartScale";
import type { Palette } from "@/lib/colors";
import { formatAverage, formatAxisTime, formatNumber, formatTooltipTime } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface SeriesDef {
  key: string;
  label: string;
  color: string;
  dashed?: boolean;
  suffix?: string;
  shareKey?: string;
}

/** Shared chart series factory used by every trend explorer in the app. */
export function seriesDef(
  key: string,
  label: string,
  color: string,
  dashed = false,
  suffix?: string,
): SeriesDef {
  return { key, label, color, dashed, suffix };
}

interface TimeSeriesChartProps {
  rows: HistoryRow[];
  series: SeriesDef[];
  palette: Palette;
  rangeLabel: string;
  height?: number;
}

function SquareActiveDot(props: { cx?: number; cy?: number; color?: string }) {
  const { cx, cy, color } = props;
  if (cx === undefined || cy === undefined) return null;
  return <rect x={cx - 3.5} y={cy - 3.5} width={7} height={7} fill={color ?? "#000"} />;
}

// Keep one series solid and give every other series a distinct dash pattern so overlapping lines remain readable.
const DASH_PATTERNS = ["7 4", "2 3", "10 4 2 4", "4 3", "12 5 2 5", "1 4", "8 4 1 4"] as const;

function dashForSeries(index: number, dashed?: boolean): string | undefined {
  if (index === 0) return dashed ? "5 4" : undefined;
  return DASH_PATTERNS[(index - 1) % DASH_PATTERNS.length];
}

interface TooltipEntry {
  dataKey?: string | number;
  value?: number | string | null;
  color?: string;
  payload?: Record<string, number | string | null> | null;
}

function ChartTooltip(props: {
  active?: boolean;
  payload?: readonly TooltipEntry[];
  label?: number | string;
  series: SeriesDef[];
  palette: Palette;
  rows: HistoryRow[];
}) {
  const { active, payload, label, series, palette, rows } = props;
  if (!active || !payload || payload.length === 0) return null;
  const byKey = new Map<string, number | null>();
  for (const entry of payload) {
    const key = String(entry.dataKey ?? "");
    byKey.set(key, entry.value === null || entry.value === undefined ? null : Number(entry.value));
  }
  const labelTs = typeof label === "number" ? label : Number(label);
  const row =
    (Number.isFinite(labelTs) ? rows.find((candidate) => candidate.ts === labelTs) : undefined) ??
    payload[0]?.payload ??
    null;
  const rowValue = (key: string | undefined): number | null => {
    if (!key || !row) return null;
    const value = row[key];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  };
  return (
    <div
      className="border-2 px-3 py-2 font-mono text-[12px] shadow-[3px_3px_0_rgba(0,0,0,0.18)]"
      style={{ backgroundColor: palette.tooltipBg, borderColor: palette.tooltipBorder }}
    >
      <div
        className="mb-1.5 text-[11px] font-bold uppercase tracking-wider"
        style={{ color: palette.textMuted }}
      >
        {typeof label === "number" ? formatTooltipTime(label) : String(label ?? "")}
      </div>
      <div className="space-y-1">
        {series.map((s) => {
          const share = rowValue(s.shareKey);
          return (
            <div key={s.key} className="flex items-center justify-between gap-6">
              <span className="flex items-center gap-2" style={{ color: palette.textSecondary }}>
                <span className="inline-block h-2 w-2" style={{ backgroundColor: s.color }} />
                {s.label}
              </span>
              <span className="tabular-nums" style={{ color: palette.text }}>
                {formatAverage(byKey.get(s.key) ?? null)}
                {s.suffix ?? ""}
                {share !== null ? (
                  <span className="ml-1" style={{ color: palette.textMuted }}>
                    ({formatAverage(share)}%)
                  </span>
                ) : null}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const TimeSeriesChart = memo(function TimeSeriesChart({
  rows,
  series,
  palette,
  rangeLabel,
  height = 260,
}: TimeSeriesChartProps) {
  const [hiddenKeys, setHiddenKeys] = useState<Set<string>>(() => new Set());
  const [showFullScale, setShowFullScale] = useState(true);
  const hidden = (key: string) => hiddenKeys.has(key);
  const visibleKeySignature = useMemo(
    () =>
      series
        .filter((s) => !hiddenKeys.has(s.key))
        .map((s) => s.key)
        .join("|"),
    [hiddenKeys, series],
  );
  const outlierCap = useMemo(() => {
    if (rows.length === 0) return null;
    return computeOutlierCap(rows, visibleKeySignature ? visibleKeySignature.split("|") : []);
  }, [rows, visibleKeySignature]);
  const tickStyle = useMemo(
    () => ({
      fill: palette.textMuted,
      fontSize: 11,
      fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
    }),
    [palette.textMuted],
  );

  if (rows.length === 0) {
    return (
      <div className="flex h-[220px] flex-col items-center justify-center gap-1.5 font-mono text-[11px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
        <span className="inline-block h-1.5 w-8 bg-[var(--border)]" aria-hidden="true" />
        NO DATA IN RANGE
      </div>
    );
  }
  const first = rows[0].ts;
  const last = rows[rows.length - 1].ts;
  const spanMs = Math.max(1, last - first);
  const toggleSeries = (key: string) => {
    setHiddenKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const visibleSeries = series.filter((s) => !hidden(s.key));
  const latestRow = rows[rows.length - 1];
  const axisCapped = Boolean(outlierCap && !showFullScale);

  return (
    <div>
      <div className="mb-2.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        {series.map((s) => {
          const isHidden = hidden(s.key);
          const latestShare = s.shareKey ? latestRow[s.shareKey] : null;
          const rawLatest = latestRow[s.key];
          const latestValue =
            typeof rawLatest === "number" && Number.isFinite(rawLatest) ? rawLatest : null;
          return (
            <button
              key={s.key}
              type="button"
              onClick={() => toggleSeries(s.key)}
              aria-pressed={!isHidden}
              title={isHidden ? `Show ${s.label}` : `Hide ${s.label}`}
              className={cn(
                "flex min-h-7 cursor-pointer items-center gap-1.5 border-0 bg-transparent px-1 py-0.5 font-mono text-[11px] font-bold uppercase tracking-[0.04em] transition-colors hover:text-[var(--accent)]",
                isHidden ? "text-[var(--text-muted)] opacity-60" : "text-[var(--text-secondary)]",
              )}
              style={{
                fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
                fontSize: "11px",
                fontWeight: 700,
                lineHeight: 1.5,
              }}
            >
              <span
                className={cn(
                  "inline-block h-2.5 w-2.5 border border-[var(--border-hard)]",
                  isHidden && "bg-transparent",
                )}
                style={isHidden ? undefined : { backgroundColor: s.color }}
              />
              <span className={isHidden ? "line-through" : undefined}>{s.label}</span>
              {latestValue !== null ? (
                <span className="font-medium">
                  {formatAverage(latestValue)}
                  {s.suffix ?? ""}
                </span>
              ) : null}
              {typeof latestShare === "number" && Number.isFinite(latestShare) ? (
                <span className="font-medium text-[var(--text-muted)]">
                  ({formatAverage(latestShare)}%)
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <div
        role="img"
        aria-label={`${series.map((s) => s.label).join(", ")} over ${rangeLabel}`}
        style={{ width: "100%", height }}
      >
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={palette.grid} vertical={false} strokeDasharray="0" />
            <XAxis
              dataKey="ts"
              type="number"
              domain={["dataMin", "dataMax"]}
              scale="time"
              tickFormatter={(value) => formatAxisTime(Number(value), spanMs)}
              tick={tickStyle}
              tickLine={false}
              axisLine={{ stroke: palette.border }}
              minTickGap={40}
              height={28}
            />
            <YAxis
              tickFormatter={(value) => formatNumber(Number(value))}
              tick={tickStyle}
              tickLine={false}
              axisLine={false}
              width={64}
              allowDecimals={false}
              domain={axisCapped && outlierCap ? [outlierCap.lower, outlierCap.upper] : undefined}
              allowDataOverflow={axisCapped}
            />
            <Tooltip
              content={(props) => (
                <ChartTooltip
                  active={props.active}
                  payload={props.payload as readonly TooltipEntry[] | undefined}
                  label={props.label}
                  series={visibleSeries}
                  palette={palette}
                  rows={rows}
                />
              )}
              cursor={{ stroke: palette.borderStrong, strokeWidth: 1 }}
              isAnimationActive={false}
            />
            {series.map((s, index) =>
              hidden(s.key) ? null : (
                <Line
                  key={s.key}
                  type="linear"
                  dataKey={s.key}
                  name={s.label}
                  stroke={s.color}
                  strokeWidth={2.25}
                  strokeDasharray={dashForSeries(index, s.dashed)}
                  dot={false}
                  activeDot={<SquareActiveDot color={s.color} />}
                  isAnimationActive="auto"
                  animationDuration={650}
                  animationEasing="ease-out"
                  animationBegin={Math.min(index, 5) * 55}
                  animateNewValues
                  connectNulls
                />
              ),
            )}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[10px] uppercase tracking-[0.05em] text-[var(--text-muted)]">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {outlierCap ? (
            axisCapped ? (
              <>
                <span>
                  Y-axis capped at {formatNumber(outlierCap.upper)} //{" "}
                  {formatNumber(outlierCap.outlierCount)} value
                  {outlierCap.outlierCount === 1 ? "" : "s"} above cap hidden
                </span>
                <button
                  type="button"
                  onClick={() => setShowFullScale(true)}
                  title="Show all values, including spikes above the cap"
                  className="cursor-pointer border-0 bg-transparent p-0 font-mono text-[10px] font-bold uppercase tracking-[0.05em] text-[var(--accent)] underline decoration-dotted underline-offset-2 hover:text-[var(--accent-strong)]"
                >
                  Show full scale
                </button>
              </>
            ) : (
              <>
                <span>Full scale // max {formatNumber(outlierCap.maxValue)}</span>
                <button
                  type="button"
                  onClick={() => setShowFullScale(false)}
                  title={`Cap the y-axis at ${formatNumber(outlierCap.upper)} to focus on the normal range; values above the cap are hidden`}
                  className="cursor-pointer border-0 bg-transparent p-0 font-mono text-[10px] font-bold uppercase tracking-[0.05em] text-[var(--accent)] underline decoration-dotted underline-offset-2 hover:text-[var(--accent-strong)]"
                >
                  Cap outliers
                </button>
              </>
            )
          ) : null}
        </span>
        <span>range {rangeLabel}</span>
      </div>
    </div>
  );
});
