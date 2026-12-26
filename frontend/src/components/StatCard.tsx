import type { ReactNode } from "react";
import { AnimatedValue } from "@/components/ui/animated-value";
import { cn } from "@/lib/utils";

interface StatCardProps {
  label: string;
  value: string | ReactNode;
  sublabel?: string;
  markColor?: string;
  className?: string;
}

export function StatCard({ label, value, sublabel, markColor, className }: StatCardProps) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "relative flex min-h-[112px] min-w-0 flex-col bg-[var(--surface)] p-4 pt-5 sm:min-h-[124px] sm:p-5 sm:pt-6",
        className,
      )}
    >
      {markColor ? (
        <span
          aria-hidden="true"
          className="absolute inset-x-0 top-0 h-[3px]"
          style={{ backgroundColor: markColor }}
        />
      ) : null}
      <div className="font-mono text-[10px] font-bold uppercase leading-snug tracking-[0.1em] text-[var(--text-secondary)] sm:text-[11px]">
        {label}
      </div>
      <div className="mt-2.5 font-sans text-[26px] leading-[0.95] font-black tracking-[-0.04em] break-words tabular-nums text-[var(--text)] sm:text-[31px]">
        {typeof value === "string" ? <AnimatedValue value={value} /> : value}
      </div>
      {sublabel ? (
        <div className="mt-auto pt-2.5 font-mono text-[10px] leading-snug font-medium uppercase tracking-[0.04em] text-[var(--text-muted)] sm:text-[11px]">
          {sublabel}
        </div>
      ) : null}
    </div>
  );
}
