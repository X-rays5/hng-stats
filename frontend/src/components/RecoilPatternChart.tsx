import { useMemo, useState } from "react";
import { SectionTabs } from "@/components/SectionTabs";
import type { WeaponMetrics } from "@/lib/armory";
import type { ArmoryWeapon } from "@/lib/armory";
import type { Palette } from "@/lib/colors";

const RECOIL_METERS_PER_UNIT_AT_10M = 0.10776;

interface PatternPoint {
  x: number;
  y: number;
}

function mulberry32(seed: number): () => number {
  let value = seed | 0;
  return () => {
    value = (value + 0x6d2b79f5) | 0;
    let t = Math.imul(value ^ (value >>> 15), 1 | value);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function recoilPattern(
  metrics: WeaponMetrics,
  shots: number,
  seed: number | null,
): PatternPoint[] {
  const points: PatternPoint[] = [{ x: 0, y: 0 }];
  let x = 0;
  let y = 0;
  const random = seed === null ? null : mulberry32((Math.imul(seed, 2654435761) >>> 0));
  for (let shot = 1; shot < shots; shot += 1) {
    const varianceX = random ? (random() * 2 - 1) * metrics.recoilVariance : 0;
    const varianceY = random ? (random() * 2 - 1) * metrics.recoilVariance : 0;
    x += metrics.recoilRightSigned + varianceX;
    y += metrics.recoilUp + varianceY;
    points.push({ x, y });
  }
  return points;
}

function niceStep(range: number, target: number): number {
  if (!Number.isFinite(range) || range <= 0) return 1;
  const raw = range / target;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalized = raw / magnitude;
  const step = normalized < 1.5 ? 1 : normalized < 3 ? 2 : normalized < 7 ? 5 : 10;
  return step * magnitude;
}

interface RecoilPatternChartProps {
  weapon: ArmoryWeapon;
  metrics: WeaponMetrics;
  palette: Palette;
}

export function RecoilPatternChart({
  weapon,
  metrics,
  palette,
}: RecoilPatternChartProps) {
  const [distance, setDistance] = useState(100);
  const [mode, setMode] = useState<"example" | "average">("example");

  const shots = Math.min(Math.max(metrics.magSize || 0, 1), 30);
  const patterns = useMemo(() => {
    const mean = recoilPattern(metrics, shots, null);
    const sprays = [1, 2, 3, 4].map((seed) => recoilPattern(metrics, shots, seed));
    return { mean, sprays };
  }, [metrics, shots]);

  const topUnits = Math.max(
    0,
    ...patterns.mean.map((point) => point.y),
    ...patterns.sprays.flatMap((spray) => spray.map((point) => point.y)),
  );
  const boltAction = weapon.categoryId === 12 && weapon.id !== 138;
  const noPattern = boltAction || shots <= 1 || topUnits < 1.5;
  const noPatternLabel =
    shots <= 1
      ? "single shot — no spray"
      : boltAction
        ? "bolt-action — one shot at a time"
        : "negligible recoil";

  const width = 320;
  const height = 280;
  const top = 34;
  const bottom = height - 34;
  const leftPad = 38;
  const metresPerUnit = RECOIL_METERS_PER_UNIT_AT_10M * (distance / 10);
  const topMetres = topUnits * metresPerUnit;
  const maxXMetres = Math.max(
    0,
    ...patterns.mean.map((point) => Math.abs(point.x) * metresPerUnit),
    ...patterns.sprays.flatMap((spray) =>
      spray.map((point) => Math.abs(point.x) * metresPerUnit),
    ),
  );
  const chestAbove = 0.42 * 1.8;
  const chestBelow = 0.58 * 1.8;
  const scaleY = (bottom - top) / (chestAbove + chestBelow + Math.max(0, topMetres - chestAbove));
  const halfWidthAvailable = (width - leftPad - 10) / 2;
  const scaleX = halfWidthAvailable / Math.max(0.28, maxXMetres);
  const scale = Math.min(scaleY, scaleX);
  const cx = leftPad + (width - leftPad - 8) / 2;
  const chestY = top + (Math.max(noPattern ? 0 : topMetres, chestAbove) * scale);
  const pxX = (point: PatternPoint) => cx + point.x * metresPerUnit * scale;
  const pxY = (point: PatternPoint) => chestY - point.y * metresPerUnit * scale;
  const metresToY = (value: number) => chestY - value * scale;
  const metresToX = (value: number) => cx + value * scale;

  const gridStep = niceStep(Math.max(topMetres, 0.5), 4);
  const gridLines: number[] = [];
  if (!noPattern) {
    for (let value = gridStep; value <= topMetres + gridStep * 0.5; value += gridStep) {
      gridLines.push(value);
    }
  }

  const polyline = (points: PatternPoint[]) =>
    points.map((point) => `${pxX(point).toFixed(1)},${pxY(point).toFixed(1)}`).join(" ");

  const bodyScale = 1.8 * scale;
  const headRx = 0.11 * scale;
  const headRy = headRx * 1.15;
  const headY = chestY - 0.522 * bodyScale;
  const shoulderY = chestY - 0.216 * bodyScale;
  const hipY = chestY + 0.36 * bodyScale;
  const footY = chestY + 1.044 * scale;

  return (
    <div className="min-w-0 border-2 border-[var(--border)] bg-[var(--surface)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2">
        <div className="font-mono text-[10px] font-black tracking-[0.06em] text-[var(--text-secondary)] uppercase">
          Recoil pattern // one magazine
        </div>
        <SectionTabs
          value={mode}
          options={[
            { value: "example", label: "Example" },
            { value: "average", label: "Average" },
          ]}
          onChange={(value) => setMode(value as "example" | "average")}
          ariaLabel="Recoil pattern mode"
        />
      </div>
      <div className="space-y-3 p-3">
        <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-[var(--text-secondary)]">
          <label className="flex flex-1 items-center gap-2">
            <span className="font-black text-[var(--text-muted)]">DISTANCE</span>
            <input
              type="range"
              min={10}
              max={600}
              step={5}
              value={distance}
              onChange={(event) => setDistance(Number(event.target.value))}
              className="min-w-0 flex-1 cursor-pointer accent-[var(--accent)]"
              aria-label="Recoil pattern distance"
            />
            <span className="w-14 text-right font-black tabular-nums text-[var(--text)]">
              {distance} m
            </span>
          </label>
          <span className="font-black text-[var(--text-muted)]">
            {metrics.recoilUp.toFixed(3)} up / {metrics.recoilRight.toFixed(3)} right
          </span>
        </div>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="block h-auto w-full"
          role="img"
          aria-label={`Recoil pattern for ${weapon.displayName} at ${distance} metres`}
        >
          <line
            x1={leftPad}
            y1={chestY}
            x2={width - 8}
            y2={chestY}
            stroke={palette.grid}
            strokeDasharray="3 3"
          />
          {gridLines.map((value) => (
            <g key={value}>
              <line
                x1={leftPad}
                y1={metresToY(value)}
                x2={width - 8}
                y2={metresToY(value)}
                stroke={palette.grid}
              />
              <text
                x={leftPad - 5}
                y={metresToY(value) + 3}
                fill={palette.textMuted}
                fontSize={9}
                textAnchor="end"
                fontFamily="monospace"
              >
                {value.toFixed(gridStep >= 1 ? 0 : gridStep >= 0.1 ? 1 : 2)}
              </text>
            </g>
          ))}
          <text
            x={leftPad - 5}
            y={chestY + 3}
            fill={palette.textMuted}
            fontSize={9}
            textAnchor="end"
            fontFamily="monospace"
          >
            0
          </text>
          {!noPattern ? (
            <text
              x={6}
              y={15}
              fill={palette.warning}
              fontSize={10}
              fontFamily="monospace"
              letterSpacing="0.05em"
            >
              MUZZLE RISE — m at {distance}m
            </text>
          ) : null}
          {/* faint 1.8 m soldier reference */}
          <g fill={palette.neutral} opacity={0.18}>
            <ellipse cx={cx} cy={headY} rx={headRx} ry={headRy} />
            <rect
              x={cx - 0.3 * scale}
              y={shoulderY}
              width={0.1 * scale}
              height={0.36 * bodyScale}
              rx={2}
            />
            <rect
              x={cx + 0.2 * scale}
              y={shoulderY}
              width={0.1 * scale}
              height={0.36 * bodyScale}
              rx={2}
            />
            <path
              d={`M ${cx - 0.27 * scale} ${shoulderY} L ${cx + 0.27 * scale} ${shoulderY} L ${cx + 0.21 * scale} ${hipY} L ${cx - 0.21 * scale} ${hipY} Z`}
            />
            <rect
              x={cx - 0.21 * scale}
              y={hipY}
              width={0.18 * scale}
              height={footY - hipY}
              rx={2}
            />
            <rect
              x={cx + 0.03 * scale}
              y={hipY}
              width={0.18 * scale}
              height={footY - hipY}
              rx={2}
            />
          </g>
          <line
            x1={leftPad}
            y1={footY}
            x2={width - 8}
            y2={footY}
            stroke={palette.grid}
          />
          {noPattern ? (
            <>
              <circle cx={cx} cy={chestY} r={4} fill={palette.error} />
              <text
                x={cx}
                y={chestY - 14}
                fill={palette.textSecondary}
                fontSize={11}
                textAnchor="middle"
                fontFamily="monospace"
              >
                {noPatternLabel}
              </text>
            </>
          ) : mode === "example" ? (
            <>
              {patterns.sprays.map((spray, index) => (
                <polyline
                  key={index}
                  points={polyline(spray)}
                  fill="none"
                  stroke={palette.warning}
                  strokeWidth={1.4}
                  opacity={0.8}
                />
              ))}
              <polyline
                points={polyline(patterns.mean)}
                fill="none"
                stroke={palette.textMuted}
                strokeWidth={1.2}
                strokeDasharray="4 3"
                opacity={0.75}
              />
              <circle cx={cx} cy={chestY} r={3.4} fill={palette.error} />
            </>
          ) : (
            <>
              <polyline
                points={polyline(patterns.mean)}
                fill="none"
                stroke={palette.warning}
                strokeWidth={2}
              />
              {patterns.mean
                .filter((_, index) => index % 2 === 0)
                .map((point, index) => (
                  <circle
                    key={index}
                    cx={pxX(point)}
                    cy={pxY(point)}
                    r={2}
                    fill={palette.warning}
                  />
                ))}
              <circle cx={cx} cy={chestY} r={3.4} fill={palette.error} />
            </>
          )}
          <text
            x={cx}
            y={height - 10}
            fill={palette.textMuted}
            fontSize={9}
            textAnchor="middle"
            fontFamily="monospace"
          >
            {noPattern
              ? "aim point"
              : mode === "example"
                ? "aim • lines = example sprays • dashed = average"
                : "aim • line = average climb"}
          </text>
          <line
            x1={leftPad}
            y1={bottom + 8}
            x2={metresToX(0.5)}
            y2={bottom + 8}
            stroke={palette.textMuted}
            strokeWidth={1.5}
          />
          <text
            x={leftPad + 0.25 * scale}
            y={bottom + 18}
            fill={palette.textMuted}
            fontSize={8}
            textAnchor="middle"
            fontFamily="monospace"
          >
            0.5 m
          </text>
        </svg>
        <div className="font-mono text-[9px] leading-snug text-[var(--text-muted)]">
          Muzzle rise over one magazine ({shots} shot{shots === 1 ? "" : "s"}) at{" "}
          {distance} m. Figure = 1.8 m soldier; spray holds aim at the chest and
          ignores stance sway.
        </div>
      </div>
    </div>
  );
}
