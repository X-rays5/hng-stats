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

interface SeriesClassification {
  values: number[];
  normalValues: number[];
  hasOutliers: boolean;
}

/**
 * Classifies values within one series independently. Pooling all series
 * together would misclassify an entire high-value series (e.g. one faction with
 * much higher signups) as outliers and hide it from the chart.
 */
function classifySeries(rows: HistoryRow[], key: string): SeriesClassification {
  const values: number[] = [];
  for (const row of rows) {
    const value = row[key];
    if (typeof value === "number" && Number.isFinite(value)) values.push(value);
  }
  if (values.length < 8) {
    return { values, normalValues: values, hasOutliers: false };
  }

  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const deviations = values
    .map((value) => Math.abs(value - median))
    .sort((a, b) => a - b);
  const mad = deviations[Math.floor(deviations.length / 2)];
  const spread = mad > 0 ? mad * 1.4826 : Math.max(Math.abs(median) * 0.02, 1);
  const upperFence = median + 8 * spread;
  const lowerFence = median - 8 * spread;
  let hasOutliers = false;
  const normalValues: number[] = [];
  for (const value of values) {
    if (value > upperFence || value < lowerFence) hasOutliers = true;
    else normalValues.push(value);
  }
  return { values, normalValues, hasOutliers };
}

/**
 * Computes a robust y-axis upper bound so isolated spikes do not flatten the
 * rest of a time series. Outlier detection runs per series so one consistently
 * high series never hides another series or itself. When no isolated spikes are
 * found, returns null so the chart uses its normal auto-scaled y-axis.
 */
export function computeOutlierCap(rows: HistoryRow[], keys: string[]): OutlierCap | null {
  const allValues: number[] = [];
  const normalValues: number[] = [];
  let hasAnyOutlier = false;

  for (const key of keys) {
    const { values, normalValues: normal, hasOutliers } = classifySeries(rows, key);
    for (const value of values) allValues.push(value);
    for (const value of normal) normalValues.push(value);
    if (hasOutliers) hasAnyOutlier = true;
  }
  if (allValues.length < 8 || !hasAnyOutlier) return null;

  let maxValue = -Infinity;
  let minValue = Infinity;
  for (const value of allValues) {
    if (value > maxValue) maxValue = value;
    if (value < minValue) minValue = value;
  }
  if (!(maxValue > 0)) return null;

  let normalMax = 0;
  for (const value of normalValues) {
    if (value > normalMax) normalMax = value;
  }
  const upper = niceCeil(normalMax * 1.15);
  if (!(upper < maxValue)) return null;

  let outlierCount = 0;
  for (const value of allValues) {
    if (value > upper) outlierCount += 1;
  }
  if (outlierCount === 0) return null;

  const lower = minValue < 0 ? Math.floor(minValue * 1.05) : 0;
  return { lower, upper, outlierCount, maxValue };
}
