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

interface SeriesPoint {
  key: string;
  value: number;
}

/**
 * Detects isolated spikes within each series independently. Pooling all series
 * together would misclassify an entire high-value series (e.g. one faction with
 * much higher signups) as outliers and hide it from the chart.
 */
function findSeriesOutliers(rows: HistoryRow[], key: string): SeriesPoint[] {
  const points: SeriesPoint[] = [];
  for (const row of rows) {
    const value = row[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      points.push({ key, value });
    }
  }
  if (points.length < 8) return [];

  const values = points.map((point) => point.value);
  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const deviations = values
    .map((value) => Math.abs(value - median))
    .sort((a, b) => a - b);
  const mad = deviations[Math.floor(deviations.length / 2)];
  const spread = mad > 0 ? mad * 1.4826 : Math.max(Math.abs(median) * 0.02, 1);
  const upperFence = median + 8 * spread;
  const lowerFence = median - 8 * spread;

  return points.filter((point) => point.value > upperFence || point.value < lowerFence);
}

/**
 * Computes a robust y-axis upper bound so isolated spikes do not flatten the
 * rest of a time series. Outlier detection runs per series so one consistently
 * high series never hides another series or itself. When no isolated spikes are
 * found, returns null so the chart uses its normal auto-scaled y-axis.
 */
export function computeOutlierCap(rows: HistoryRow[], keys: string[]): OutlierCap | null {
  const allValues: number[] = [];
  for (const key of keys) {
    for (const row of rows) {
      const value = row[key];
      if (typeof value === "number" && Number.isFinite(value)) {
        allValues.push(value);
      }
    }
  }
  if (allValues.length < 8) return null;

  const outlierCountsByKey = new Map<string, number>();
  for (const key of keys) {
    const outliers = findSeriesOutliers(rows, key);
    if (outliers.length > 0) {
      outlierCountsByKey.set(key, outliers.length);
    }
  }
  if (outlierCountsByKey.size === 0) return null;

  const normalValues: number[] = [];
  for (const key of keys) {
    const points: number[] = [];
    for (const row of rows) {
      const value = row[key];
      if (typeof value === "number" && Number.isFinite(value)) points.push(value);
    }
    const sorted = [...points].sort((a, b) => a - b);
    if (sorted.length === 0 || !outlierCountsByKey.has(key)) {
      normalValues.push(...points);
      continue;
    }
    const median = sorted[Math.floor(sorted.length / 2)];
    const deviations = points
      .map((value) => Math.abs(value - median))
      .sort((a, b) => a - b);
    const mad = deviations[Math.floor(deviations.length / 2)];
    const spread = mad > 0 ? mad * 1.4826 : Math.max(Math.abs(median) * 0.02, 1);
    const upperFence = median + 8 * spread;
    const lowerFence = median - 8 * spread;
    normalValues.push(...points.filter((value) => value <= upperFence && value >= lowerFence));
  }

  const sortedAll = [...allValues].sort((a, b) => a - b);
  const maxValue = sortedAll[sortedAll.length - 1];
  const minValue = sortedAll[0];
  if (!(maxValue > 0)) return null;

  const normalMax = normalValues.length > 0 ? Math.max(...normalValues) : 0;
  const upper = niceCeil(normalMax * 1.15);
  if (!(upper < maxValue)) return null;

  const outlierCount = allValues.filter((value) => value > upper).length;
  if (outlierCount === 0) return null;

  const lower = minValue < 0 ? Math.floor(minValue * 1.05) : 0;
  return { lower, upper, outlierCount, maxValue };
}
