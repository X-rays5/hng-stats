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
import type { Palette } from "@/lib/colors";
import { formatAverage, formatAxisTime, formatNumber, formatTooltipTime } from "@/lib/format";

export interface SeriesDef {
  key: string;
  label: string;
  color: string;
  dashed?: boolean;
  suffix?: string;
}

interface TimeSeriesChartProps {
  rows: HistoryRow[];
  series: SeriesDef[];
  palette: Palette;
  rangeHours: number;
  height?: number;
}

function SquareActiveDot(props: { cx?: number; cy?: number; color?: string }) {
  const { cx, cy, color } = props;
  if (cx === undefined || cy === undefined) return null;
  return <rect x={cx - 3} y={cy - 3} width={6} height={6} fill={color ?? "#000"} />;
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
}

function ChartTooltip(props: {
  active?: boolean;
  payload?: readonly TooltipEntry[];
  label?: number | string;
  series: SeriesDef[];
  palette: Palette;
}) {
  const { active, payload, label, series, palette } = props;
  if (!active || !payload || payload.length === 0) return null;
  const byKey = new Map<string, number | null>();
  for (const entry of payload) {
    const key = String(entry.dataKey ?? "");
    byKey.set(key, entry.value === null || entry.value === undefined ? null : Number(entry.value));
  }
  return (
    <div
      className="border-2 px-3 py-2 font-mono text-[11px]"
      style={{ backgroundColor: palette.tooltipBg, borderColor: palette.tooltipBorder }}
    >
      <div className="mb-1.5 text-[10px] uppercase tracking-wider" style={{ color: palette.textMuted }}>
        {typeof label === "number" ? formatTooltipTime(label) : String(label ?? "")}
      </div>
      <div className="space-y-1">
        {series.map((s) => (
          <div key={s.key} className="flex items-center justify-between gap-6">
            <span className="flex items-center gap-2" style={{ color: palette.textSecondary }}>
              <span className="inline-block h-2 w-2" style={{ backgroundColor: s.color }} />
              {s.label}
            </span>
            <span className="tabular-nums" style={{ color: palette.text }}>
              {formatAverage(byKey.get(s.key) ?? null)}
              {s.suffix ?? ""}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function TimeSeriesChart({ rows, series, palette, rangeHours, height = 260 }: TimeSeriesChartProps) {
  if (rows.length === 0) {
    return (
      <div className="flex h-[220px] items-center justify-center font-mono text-xs text-[var(--text-muted)]">
        NO DATA IN RANGE
      </div>
    );
  }
  const first = rows[0].ts;
  const last = rows[rows.length - 1].ts;
  const spanMs = Math.max(1, last - first);
  const tickStyle = {
    fill: palette.textMuted,
    fontSize: 10,
    fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
  };

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        {series.map((s) => (
          <div key={s.key} className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
            <span className="inline-block h-2 w-2 border border-[var(--border-hard)]" style={{ backgroundColor: s.color }} />
            {s.label}
          </div>
        ))}
      </div>
      <div style={{ width: "100%", height }}>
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
              width={48}
              allowDecimals={false}
            />
            <Tooltip
              content={(props) => (
                <ChartTooltip
                  active={props.active}
                  payload={props.payload as readonly TooltipEntry[] | undefined}
                  label={props.label}
                  series={series}
                  palette={palette}
                />
              )}
              cursor={{ stroke: palette.borderStrong, strokeWidth: 1 }}
              isAnimationActive={false}
            />
            {series.map((s, index) => (
              <Line
                key={s.key}
                type="linear"
                dataKey={s.key}
                name={s.label}
                stroke={s.color}
                strokeWidth={2}
                strokeDasharray={dashForSeries(index, s.dashed)}
                dot={false}
                activeDot={<SquareActiveDot color={s.color} />}
                isAnimationActive={false}
                connectNulls
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-1 text-right font-mono text-[9px] uppercase tracking-wider text-[var(--text-muted)]">
        range {rangeHours}h
      </div>
    </div>
  );
}
