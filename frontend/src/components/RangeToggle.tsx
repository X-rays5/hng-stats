import { useEffect, useRef, useState } from "react";
import { CalendarDays } from "lucide-react";
import { Input } from "@/components/ui/input";
import { SectionTabs } from "@/components/SectionTabs";
import { useConfig } from "@/hooks/useStats";
import type { TimeRange } from "@/lib/api";
import {
  DAY_MS,
  MAX_RANGE_DAYS,
  formatDateInput,
  formatShortDate,
  isCustomRange,
  parseDateInput,
} from "@/lib/range";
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
  const configuredMaxDays = config?.maxRangeDays;
  const maxDays = Math.max(
    1,
    Math.min(
      typeof configuredMaxDays === "number" && Number.isFinite(configuredMaxDays)
        ? configuredMaxDays
        : MAX_RANGE_DAYS,
      MAX_RANGE_DAYS,
    ),
  );
  const custom = isCustomRange(range);
  const [open, setOpen] = useState(false);
  const [startDate, setStartDate] = useState(() =>
    formatDateInput(range.from ?? Date.now() - DAY_MS),
  );
  const [endDate, setEndDate] = useState(() => formatDateInput(range.to ?? Date.now()));
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const presetValue = custom ? "" : String(range.hours ?? 24);
  const historyFrom = config?.historyFrom ?? null;
  const historyTo = config?.historyTo ?? null;
  const minDate = formatDateInput(historyFrom ?? Date.now() - maxDays * DAY_MS);
  const maxDate = formatDateInput(Date.now());

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        setError(null);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const openCustom = () => {
    const now = Date.now();
    setStartDate(
      formatDateInput(range.from ?? Math.max(now - DAY_MS, historyFrom ?? now - DAY_MS)),
    );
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
    <div
      ref={containerRef}
      className="relative flex min-w-0 max-w-full flex-wrap items-center gap-2"
    >
      <SectionTabs
        value={presetValue}
        onChange={(value) => {
          if (value) {
            onChange({ hours: Number(value) });
            setError(null);
            setOpen(false);
          }
        }}
        ariaLabel="Time range"
        options={PRESETS.map((option) => ({
          value: option.value,
          label: <span aria-label={`Show ${option.label}`}>{option.label}</span>,
        }))}
        className="pb-1"
        itemClassName="h-10 px-2.5 sm:px-3"
      />
      <button
        ref={triggerRef}
        id="range-toggle-button"
        type="button"
        onClick={() => (open ? setOpen(false) : openCustom())}
        aria-expanded={open}
        aria-controls="range-toggle-panel"
        aria-haspopup="dialog"
        aria-label="Custom date range"
        className={cn(
          "inline-flex h-10 max-w-full shrink-0 cursor-pointer items-center justify-center gap-1.5 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 font-mono text-[11px] font-bold tracking-[0.05em] text-[var(--text)] uppercase transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--accent)]",
          custom &&
            "bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]",
        )}
      >
        <CalendarDays className="h-4 w-4 shrink-0" />
        <span className="truncate">
          {custom && range.from !== undefined && range.to !== undefined
            ? `${formatShortDate(range.from)} - ${formatShortDate(range.to)}`
            : "Calendar"}
        </span>
      </button>

      {open ? (
        <div
          id="range-toggle-panel"
          role="dialog"
          aria-label="Custom date range"
          className="hng-popover-in absolute top-[calc(100%+8px)] left-0 z-50 w-[min(340px,calc(100vw-2rem))] border-2 border-[var(--border-hard)] bg-[var(--surface)] p-4 shadow-[4px_4px_0_var(--shadow-hard)] sm:left-auto sm:right-0"
        >
          <div className="font-mono text-[11px] font-black tracking-[0.08em] text-[var(--text)] uppercase">
            Custom range{" "}
            <span className="font-bold text-[var(--text-muted)]">// max {maxDays} days</span>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1.5 font-mono text-[10px] font-bold tracking-[0.06em] text-[var(--text-secondary)] uppercase">
              From
              <Input
                type="date"
                value={startDate}
                min={minDate}
                max={endDate || maxDate}
                onChange={(event) => setStartDate(event.target.value)}
                className="px-2 text-[16px] sm:text-[12px]"
              />
            </label>
            <label className="flex flex-col gap-1.5 font-mono text-[10px] font-bold tracking-[0.06em] text-[var(--text-secondary)] uppercase">
              To
              <Input
                type="date"
                value={endDate}
                min={startDate || minDate}
                max={maxDate}
                onChange={(event) => setEndDate(event.target.value)}
                className="px-2 text-[16px] sm:text-[12px]"
              />
            </label>
          </div>
          {error ? (
            <div
              role="alert"
              className="hng-detail-in mt-2.5 border-l-2 border-[var(--error)] pl-2 font-mono text-[11px] font-bold tracking-[0.02em] text-[var(--error)]"
            >
              {error}
            </div>
          ) : null}
          <div className="mt-3.5 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setError(null);
              }}
              className="h-10 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 font-mono text-[11px] font-bold tracking-[0.05em] text-[var(--text)] uppercase hover:bg-[var(--surface-muted)]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={applyCustom}
              className="h-10 border-2 border-[var(--border-hard)] bg-[var(--accent)] px-3 font-mono text-[11px] font-bold tracking-[0.05em] text-[var(--accent-fg)] uppercase hover:bg-[var(--accent-strong)]"
            >
              Apply range
            </button>
          </div>
          <div className="mt-3 border-t border-[var(--border)] pt-2.5 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-muted)] uppercase">
            {historyFrom !== null ? (
              <div>
                Available: {formatShortDate(historyFrom)} -{" "}
                {formatShortDate(historyTo ?? Date.now())}
              </div>
            ) : (
              <div>Available: no history yet</div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
