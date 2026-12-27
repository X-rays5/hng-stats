import { useMemo } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { FalloffPoint } from "@/lib/armory";
import type { Palette } from "@/lib/colors";

interface TooltipEntry {
  dataKey?: string | number;
  value?: number | string | null;
  color?: string;
  payload?: FalloffPoint;
}

function FalloffTooltip(props: {
  active?: boolean;
  payload?: readonly TooltipEntry[];
  label?: number | string;
  kind: "damage" | "ttk";
  palette: Palette;
  showHits?: boolean;
}) {
  const { active, payload, label, kind, palette, showHits = true } = props;
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload as FalloffPoint | undefined;
  return (
    <div
      className="border-2 px-3 py-2 font-mono text-[11px] shadow-[3px_3px_0_rgba(0,0,0,0.18)]"
      style={{ backgroundColor: palette.tooltipBg, borderColor: palette.tooltipBorder }}
    >
      <div
        className="mb-1.5 text-[10px] font-bold tracking-wider uppercase"
        style={{ color: palette.textMuted }}
      >
        {label} m
      </div>
      {point ? (
        <div className="space-y-0.5" style={{ color: palette.text }}>
          {kind === "damage" ? (
            <>
              <div>Raw damage: {point.rawDamage}</div>
              <div>Rounded damage: {point.damage}</div>
              {showHits ? <div>Hits to kill: {point.hitsToKill || "-"}</div> : null}
              <div>DPS: {point.dps}</div>
            </>
          ) : (
            <>
              <div>TTK: {point.ttkMs ? `${point.ttkMs} ms` : "-"}</div>
              <div>Hits to kill: {point.hitsToKill || "-"}</div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

interface FalloffChartsProps {
  points: FalloffPoint[];
  palette: Palette;
  showTtk?: boolean;
}

export function WeaponFalloffCharts({
  points,
  palette,
  showTtk = true,
}: FalloffChartsProps) {
  const tickStyle = useMemo(
    () => ({
      fill: palette.textMuted,
      fontSize: 10,
      fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
    }),
    [palette.textMuted],
  );

  if (points.length === 0) {
    return null;
  }

  return (
    <div className={showTtk ? "grid gap-3 lg:grid-cols-2" : "grid gap-3"}>
      <div className="min-w-0 border-2 border-[var(--border)] bg-[var(--surface)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 font-mono text-[10px] font-black tracking-[0.06em] text-[var(--text-secondary)] uppercase">
          <span>{showTtk ? "Raw damage & hits to kill" : "Raw damage falloff"}</span>
          <span className="font-bold text-[var(--text-muted)]">raw / 100 HP</span>
        </div>
        <div className="h-[220px] w-full p-2">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={points} margin={{ top: 6, right: 10, bottom: 0, left: 0 }}>
              <CartesianGrid stroke={palette.grid} vertical={false} />
              <XAxis
                dataKey="distance"
                type="number"
                domain={["dataMin", "dataMax"]}
                tickFormatter={(value) => `${value}m`}
                tick={tickStyle}
                tickLine={false}
                axisLine={{ stroke: palette.border }}
                minTickGap={28}
                height={26}
              />
              <YAxis
                yAxisId="left"
                tick={tickStyle}
                tickLine={false}
                axisLine={false}
                width={48}
                allowDecimals={false}
              />
              {showTtk ? (
                <YAxis
                  yAxisId="right"
                  orientation="right"
                  tick={tickStyle}
                  tickLine={false}
                  axisLine={false}
                  width={34}
                  allowDecimals={false}
                />
              ) : null}
              <Tooltip
                content={(props) => (
                  <FalloffTooltip
                    active={props.active}
                    payload={props.payload as readonly TooltipEntry[] | undefined}
                    label={props.label}
                    kind="damage"
                    palette={palette}
                    showHits={showTtk}
                  />
                )}
                cursor={{ stroke: palette.borderStrong, strokeWidth: 1 }}
                isAnimationActive={false}
              />
              <Line
                yAxisId="left"
                type="linear"
                dataKey="rawDamage"
                name="Raw damage"
                stroke={palette.error}
                strokeWidth={2.25}
                dot={false}
                isAnimationActive={false}
              />
              {showTtk ? (
                <Line
                  yAxisId="right"
                  type="stepAfter"
                  dataKey="hitsToKill"
                  name="Hits to kill"
                  stroke={palette.success}
                  strokeWidth={2.25}
                  strokeDasharray="5 3"
                  dot={false}
                  isAnimationActive={false}
                />
              ) : null}
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
      {showTtk ? (
        <div className="min-w-0 border-2 border-[var(--border)] bg-[var(--surface)]">
          <div className="border-b-2 border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 font-mono text-[10px] font-black tracking-[0.06em] text-[var(--text-secondary)] uppercase">
            Time to kill over distance
          </div>
          <div className="h-[220px] w-full p-2">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={points} margin={{ top: 6, right: 10, bottom: 0, left: 0 }}>
                <CartesianGrid stroke={palette.grid} vertical={false} />
                <XAxis
                  dataKey="distance"
                  type="number"
                  domain={["dataMin", "dataMax"]}
                  tickFormatter={(value) => `${value}m`}
                  tick={tickStyle}
                  tickLine={false}
                  axisLine={{ stroke: palette.border }}
                  minTickGap={28}
                  height={26}
                />
                <YAxis
                  tickFormatter={(value) => `${Math.round(Number(value) / 100) / 10}s`}
                  tick={tickStyle}
                  tickLine={false}
                  axisLine={false}
                  width={48}
                  allowDecimals={false}
                />
                <Tooltip
                  content={(props) => (
                    <FalloffTooltip
                      active={props.active}
                      payload={props.payload as readonly TooltipEntry[] | undefined}
                      label={props.label}
                      kind="ttk"
                      palette={palette}
                    />
                  )}
                  cursor={{ stroke: palette.borderStrong, strokeWidth: 1 }}
                  isAnimationActive={false}
                />
                <Line
                  type="stepAfter"
                  dataKey="ttkMs"
                  name="TTK"
                  stroke={palette.warning}
                  strokeWidth={2.25}
                  dot={false}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      ) : null}
    </div>
  );
}
