import type { HistoryRow } from "@/lib/api";

export interface OutlierCap {
  lower: number;
  upper: number;
  outlierCount: number;
  maxValue: number;
}

function niceCeil(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return value;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const steps = [1, 2, 2.5, 5, 10];
  const step = steps.find((candidate) => normalized <= candidate) ?? 10;
  return step * magnitude;
}

/**
 * Computes a robust y-axis upper bound so isolated spikes do not flatten the
 * rest of a time series. Uses the median absolute deviation (MAD) to detect
 * extreme values; when none are found, returns null so the chart uses its
 * normal auto-scaled y-axis.
 */
export function computeOutlierCap(rows: HistoryRow[], keys: string[]): OutlierCap | null {
  const values: number[] = [];
  for (const key of keys) {
    for (const row of rows) {
      const value = row[key];
      if (typeof value === "number" && Number.isFinite(value)) {
        values.push(value);
      }
    }
  }
  if (values.length < 8) return null;

  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const deviations = values
    .map((value) => Math.abs(value - median))
    .sort((a, b) => a - b);
  const mad = deviations[Math.floor(deviations.length / 2)];
  const spread = mad > 0 ? mad * 1.4826 : Math.max(Math.abs(median) * 0.02, 1);
  const upperFence = median + 8 * spread;
  const lowerFence = median - 8 * spread;
  const maxValue = sorted[sorted.length - 1];
  const minValue = sorted[0];

  if (!(maxValue > upperFence) || maxValue <= 0) return null;

  const normalValues = values.filter(
    (value) => value <= upperFence && value >= lowerFence,
  );
  const normalMax = normalValues.length > 0 ? Math.max(...normalValues) : median;
  const upper = niceCeil(Math.max(normalMax, median) * 1.15);
  if (!(upper < maxValue)) return null;

  const outlierCount = values.filter((value) => value > upper).length;
  if (outlierCount === 0) return null;

  const lower = minValue < 0 ? Math.floor(minValue * 1.05) : 0;
  return { lower, upper, outlierCount, maxValue };
}
