import type { TimeRange } from "@/lib/api";

export const MAX_RANGE_DAYS = 365;
export const DAY_MS = 86_400_000;

export function isCustomRange(range: TimeRange): boolean {
  return range.from !== undefined && range.to !== undefined;
}

export function rangeHours(range: TimeRange): number {
  if (range.from !== undefined && range.to !== undefined) {
    return Math.max(1, Math.round((range.to - range.from) / 3_600_000));
  }
  return range.hours ?? 24;
}

export function rangeLabel(range: TimeRange): string {
  if (range.from !== undefined && range.to !== undefined) {
    return `${formatShortDate(range.from)} - ${formatShortDate(range.to)}`;
  }
  const hours = range.hours ?? 24;
  if (hours === 8760) return "1Y";
  if (hours % 24 === 0) return `${hours / 24}D`;
  return `${hours}H`;
}

export function formatShortDate(ts: number): string {
  return new Date(ts).toLocaleDateString([], { year: "numeric", month: "short", day: "2-digit" });
}

export function formatDateInput(ts: number): string {
  const d = new Date(ts);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function parseDateInput(value: string, endOfDay = false): number | null {
  const parts = value.split("-").map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) return null;
  const [year, month, day] = parts;
  const date = endOfDay
    ? new Date(year, month - 1, day, 23, 59, 59, 999)
    : new Date(year, month - 1, day, 0, 0, 0, 0);
  const ts = date.getTime();
  return Number.isFinite(ts) ? ts : null;
}
