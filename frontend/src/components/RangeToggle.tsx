import { useState } from "react";
import { CalendarDays } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useConfig } from "@/hooks/useStats";
import type { TimeRange } from "@/lib/api";
import { DAY_MS, MAX_RANGE_DAYS, formatDateInput, formatShortDate, isCustomRange, parseDateInput } from "@/lib/range";
import { cn } from "@/lib/utils";

const PRESETS = [
  { value: "6", label: "6H" },
  { value: "24", label: "24H" },
  { value: "168", label: "7D" },
  { value: "720", label: "30D" },
  { value: "2160", label: "90D" },
  { value: "4320", label: "180D" },
  { value: "8760", label: "1Y" },
];

interface RangeToggleProps {
  range: TimeRange;
  onChange: (range: TimeRange) => void;
}

export function RangeToggle({ range, onChange }: RangeToggleProps) {
  const config = useConfig().data;
  const maxDays = Math.max(1, Math.min(config?.maxRangeDays ?? MAX_RANGE_DAYS, MAX_RANGE_DAYS));
  const custom = isCustomRange(range);
  const [open, setOpen] = useState(false);
  const [startDate, setStartDate] = useState(() => formatDateInput(range.from ?? Date.now() - DAY_MS));
  const [endDate, setEndDate] = useState(() => formatDateInput(range.to ?? Date.now()));
  const [error, setError] = useState<string | null>(null);

  const presetValue = custom ? "" : String(range.hours ?? 24);
  const historyFrom = config?.historyFrom ?? null;
  const historyTo = config?.historyTo ?? null;
  const minDate = formatDateInput(historyFrom ?? Date.now() - maxDays * DAY_MS);
  const maxDate = formatDateInput(Date.now());

  const openCustom = () => {
    const now = Date.now();
    setStartDate(formatDateInput(range.from ?? Math.max(now - DAY_MS, historyFrom ?? now - DAY_MS)));
    setEndDate(formatDateInput(range.to ?? historyTo ?? now));
    setError(null);
    setOpen(true);
  };

  const applyCustom = () => {
    let from = parseDateInput(startDate);
    let to = parseDateInput(endDate, true);
    if (from === null || to === null) {
      setError("Choose both a start and end date");
      return;
    }
    if (from >= to) {
      setError("End date must be after start date");
      return;
    }
    const maxMs = maxDays * DAY_MS;
    if (to - from > maxMs) {
      from = to - maxMs;
    }
    const now = Date.now();
    if (to > now) to = now;
    if (historyFrom !== null && from < historyFrom) {
      from = historyFrom;
    }
    if (from >= to) {
      setError("Selected range has no available data");
      return;
    }
    onChange({ from: Math.round(from), to: Math.round(to) });
    setError(null);
    setOpen(false);
  };

  return (
    <div className="relative flex min-w-0 max-w-full flex-wrap items-center gap-2">
      <div className="max-w-full overflow-x-auto overscroll-x-contain pb-1">
        <ToggleGroup
          type="single"
          value={presetValue}
          className="w-max"
          onValueChange={(value) => {
            if (value) {
              onChange({ hours: Number(value) });
              setError(null);
              setOpen(false);
            }
          }}
          aria-label="Time range"
        >
          {PRESETS.map((option) => (
            <ToggleGroupItem key={option.value} value={option.value} aria-label={`Show ${option.label}`}>
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <button
        type="button"
        onClick={() => (open ? setOpen(false) : openCustom())}
        aria-expanded={open}
        aria-label="Custom date range"
        className={cn(
          "-ml-[2px] inline-flex h-8 max-w-full shrink-0 items-center justify-center gap-1.5 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text)] transition-[background-color,color,box-shadow,transform] duration-150 ease-out hover:-translate-y-px hover:bg-[var(--invert-bg)] hover:text-[var(--invert-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]",
          custom && "bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]",
        )}
      >
        <CalendarDays className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">
          {custom && range.from !== undefined && range.to !== undefined
            ? `${formatShortDate(range.from)} - ${formatShortDate(range.to)}`
            : "Calendar"}
        </span>
      </button>

      {open ? (
        <div className="absolute top-[calc(100%+8px)] right-0 z-50 w-[min(330px,calc(100vw-2rem))] border-2 border-[var(--border-hard)] bg-[var(--surface)] p-3 shadow-[4px_4px_0_var(--shadow-hard)]">
          <div className="font-mono text-[10px] font-black uppercase tracking-[0.1em] text-[var(--text-secondary)]">
            CUSTOM RANGE // MAX {maxDays} DAYS
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              From
              <input
                type="date"
                value={startDate}
                min={minDate}
                max={endDate || maxDate}
                onChange={(event) => setStartDate(event.target.value)}
                className="h-8 w-full min-w-0 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 font-mono text-[11px] text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              />
            </label>
            <label className="flex flex-col gap-1 font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              To
              <input
                type="date"
                value={endDate}
                min={startDate || minDate}
                max={maxDate}
                onChange={(event) => setEndDate(event.target.value)}
                className="h-8 w-full min-w-0 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 font-mono text-[11px] text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              />
            </label>
          </div>
          {error ? (
            <div className="mt-2 font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--error)]">
              {error}
            </div>
          ) : null}
          <div className="mt-3 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setError(null);
              }}
              className="h-8 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 font-mono text-[9px] font-black uppercase tracking-wider text-[var(--text)] hover:bg-[var(--surface-muted)]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={applyCustom}
              className="h-8 border-2 border-[var(--border-hard)] bg-[var(--accent)] px-3 font-mono text-[9px] font-black uppercase tracking-wider text-[var(--accent-fg)] hover:opacity-90"
            >
              Apply range
            </button>
          </div>
          <div className="mt-3 border-t border-[var(--border)] pt-2 font-mono text-[9px] font-bold uppercase tracking-[0.06em] text-[var(--text-muted)]">
            {historyFrom !== null ? (
              <div>
                Available: {formatShortDate(historyFrom)} - {formatShortDate(historyTo ?? Date.now())}
              </div>
            ) : (
              <div>Available: no history yet</div>
            )}
            <div className="mt-0.5">
              Samples: {config?.sampleRetentionDays === 0 ? "unlimited" : `${config?.sampleRetentionDays ?? 0}D`} //
              Raw: {config?.rawSnapshotRetentionDays === 0 ? "unlimited" : `${config?.rawSnapshotRetentionDays ?? 0}D`}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
