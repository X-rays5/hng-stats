import { useMemo, useState } from "react";
import {
  bulletDropAt,
  bulletDropCurve,
  formatDropDistance,
  HNG_GRAVITY,
} from "@/lib/armory";
import type { Palette } from "@/lib/colors";

interface BulletDropChartProps {
  velocity: number;
  rangeFar: number;
  rangeMax: number;
  palette: Palette;
}

function niceStep(range: number, target: number): number {
  if (!Number.isFinite(range) || range <= 0) return 1;
  const raw = range / target;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalized = raw / magnitude;
  const step = normalized < 1.5 ? 1 : normalized < 3 ? 2 : normalized < 7 ? 5 : 10;
  return step * magnitude;
}

export function BulletDropChart({
  velocity,
  rangeFar,
  rangeMax,
  palette,
}: BulletDropChartProps) {
  const maxDistance = Math.max(50, Math.min(Math.max(rangeMax || 0, rangeFar || 0, 100), 2000));
  const initialDistance = Math.round(
    Math.min(Math.max(rangeFar || 100, 10), maxDistance),
  );
  const [distance, setDistance] = useState(initialDistance);

  const curve = useMemo(
    () => bulletDropCurve(velocity, maxDistance, 60),
    [maxDistance, velocity],
  );
  const point = bulletDropAt(velocity, distance);
  const maxDrop = Math.max(0.01, ...curve.map((entry) => entry.dropMeters));

  if (!Number.isFinite(velocity) || velocity <= 0) {
    return null;
  }

  const width = 340;
  const height = 200;
  const pad = { left: 50, right: 14, top: 16, bottom: 30 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const xFor = (value: number) => pad.left + (value / maxDistance) * plotWidth;
  const yFor = (value: number) => pad.top + plotHeight - (value / maxDrop) * plotHeight;
  const linePoints = curve
    .map((entry) => `${xFor(entry.distance).toFixed(1)},${yFor(entry.dropMeters).toFixed(1)}`)
    .join(" ");
  const yStep = niceStep(maxDrop, 4);
  const yTicks: number[] = [];
  for (let value = 0; value <= maxDrop + yStep * 0.5; value += yStep) {
    yTicks.push(value);
  }
  const xStep = niceStep(maxDistance, 5);
  const xTicks: number[] = [];
  for (let value = 0; value <= maxDistance + xStep * 0.5; value += xStep) {
    xTicks.push(value);
  }
  const markerX = xFor(distance);
  const markerY = yFor(point.dropMeters);

  return (
    <div className="min-w-0 border-2 border-[var(--border)] bg-[var(--surface)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2">
        <div className="font-mono text-[10px] font-black tracking-[0.06em] text-[var(--text-secondary)] uppercase">
          Bullet drop // aim compensation
        </div>
        <div className="font-mono text-[9px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase">
          g = {HNG_GRAVITY} m/s² · zero drag
        </div>
      </div>
      <div className="space-y-3 p-3">
        <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-[var(--text-secondary)]">
          <label className="flex flex-1 items-center gap-2">
            <span className="font-black text-[var(--text-muted)]">DISTANCE</span>
            <input
              type="range"
              min={10}
              max={Math.max(10, Math.round(maxDistance))}
              step={maxDistance > 800 ? 10 : 5}
              value={distance}
              onChange={(event) => setDistance(Number(event.target.value))}
              className="min-w-0 flex-1 cursor-pointer accent-[var(--accent)]"
              aria-label="Bullet drop distance"
            />
            <span className="w-16 text-right font-black tabular-nums text-[var(--text)]">
              {distance} m
            </span>
          </label>
        </div>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="block h-auto w-full"
          role="img"
          aria-label={`Bullet drop at ${distance} metres`}
        >
          {yTicks.map((tick) => (
            <g key={tick}>
              <line
                x1={pad.left}
                y1={yFor(tick)}
                x2={width - pad.right}
                y2={yFor(tick)}
                stroke={palette.grid}
              />
              <text
                x={pad.left - 6}
                y={yFor(tick) + 3}
                fill={palette.textMuted}
                fontSize={9}
                textAnchor="end"
                fontFamily="monospace"
              >
                {formatDropDistance(tick)}
              </text>
            </g>
          ))}
          {xTicks.map((tick) => (
            <text
              key={tick}
              x={xFor(tick)}
              y={height - 10}
              fill={palette.textMuted}
              fontSize={9}
              textAnchor="middle"
              fontFamily="monospace"
            >
              {Math.round(tick)}m
            </text>
          ))}
          <polyline
            points={linePoints}
            fill="none"
            stroke={palette.warning}
            strokeWidth={2.25}
          />
          <line
            x1={markerX}
            y1={pad.top}
            x2={markerX}
            y2={pad.top + plotHeight}
            stroke={palette.borderStrong}
            strokeDasharray="3 3"
          />
          <line
            x1={pad.left}
            y1={markerY}
            x2={width - pad.right}
            y2={markerY}
            stroke={palette.borderStrong}
            strokeDasharray="3 3"
          />
          <circle cx={markerX} cy={markerY} r={3.5} fill={palette.error} />
          <text
            x={6}
            y={12}
            fill={palette.textMuted}
            fontSize={8}
            fontFamily="monospace"
          >
            drop
          </text>
        </svg>
        <div className="grid gap-2 border-t-2 border-[var(--border)] pt-3 font-mono text-[10px] text-[var(--text-secondary)] sm:grid-cols-3">
          <div>
            <span className="font-black text-[var(--text-muted)]">DROP:</span>{" "}
            <span className="font-black text-[var(--text)]">
              {formatDropDistance(point.dropMeters)}
            </span>
          </div>
          <div>
            <span className="font-black text-[var(--text-muted)]">TIME OF FLIGHT:</span>{" "}
            <span className="font-black text-[var(--text)]">
              {point.timeOfFlight.toFixed(2)} s
            </span>
          </div>
          <div>
            <span className="font-black text-[var(--text-muted)]">AIM:</span>{" "}
            <span className="font-black text-[var(--text)]">
              {point.aimMils.toFixed(1)} mil
            </span>{" "}
            <span className="text-[var(--text-muted)]">
              ({(Math.atan(point.dropMeters / Math.max(distance, 1)) * 180 / Math.PI).toFixed(2)}°)
            </span>
          </div>
        </div>
        <div className="font-mono text-[9px] leading-snug text-[var(--text-muted)]">
          Drop assumes a horizontal shot with no ballistic zeroing; aim this far above
          the target at the selected range.
        </div>
      </div>
    </div>
  );
}
