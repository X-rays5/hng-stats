import { cn } from "@/lib/utils";

interface StatCardProps {
  label: string;
  value: string;
  sublabel?: string;
  markColor?: string;
  className?: string;
}

export function StatCard({ label, value, sublabel, markColor, className }: StatCardProps) {
  return (
    <div
      className={cn(
        "bg-[var(--surface)] p-4 transition-colors duration-200 hover:bg-[var(--surface-muted)] sm:p-5",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--text-secondary)]">
          {label}
        </span>
        {markColor ? (
          <span className="h-2.5 w-2.5 shrink-0 border border-[var(--border-hard)]" style={{ backgroundColor: markColor }} />
        ) : null}
      </div>
      <div className="mt-3 font-sans text-[32px] font-black leading-none tracking-[-0.04em] tabular-nums">
        {value}
      </div>
      {sublabel ? (
        <div className="mt-3 font-mono text-[10px] font-medium uppercase tracking-[0.04em] text-[var(--text-muted)]">
          {sublabel}
        </div>
      ) : null}
    </div>
  );
}
