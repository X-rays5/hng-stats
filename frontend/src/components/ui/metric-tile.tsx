import { AnimatedValue } from "@/components/ui/animated-value";
import { cn } from "@/lib/utils";

/** Compact label/value tile used inside summary strips (e.g. army totals, plan stats). */
export function MetricTile({
  label,
  value,
  hint,
  className,
}: {
  label: string;
  value: string;
  hint?: string;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 bg-[var(--surface)] px-4 py-4 sm:px-5", className)}>
      <div className="font-mono text-[10px] leading-snug font-bold tracking-[0.08em] text-[var(--text-muted)] uppercase">
        {label}
      </div>
      <div className="mt-1.5 font-sans text-[22px] leading-none font-black tracking-[-0.03em] tabular-nums text-[var(--text)] sm:text-[24px]">
        <AnimatedValue value={value} />
      </div>
      {hint ? (
        <div
          title={hint}
          className="mt-2 font-mono text-[10px] leading-snug font-bold tracking-[0.02em] text-[var(--text-muted)] uppercase"
        >
          {hint}
        </div>
      ) : null}
    </div>
  );
}
