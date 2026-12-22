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
        "group border border-[var(--border)] bg-[var(--bg)] p-4 transition-colors hover:border-[var(--border-strong)] sm:p-5",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-[var(--text-muted)]">
          {label}
        </span>
        {markColor ? <span className="h-2 w-2 shrink-0" style={{ backgroundColor: markColor }} /> : null}
      </div>
      <div className="mt-2.5 font-sans text-[30px] font-semibold leading-none tracking-[-0.03em] tabular-nums">
        {value}
      </div>
      {sublabel ? (
        <div className="mt-2.5 font-mono text-[10px] text-[var(--text-secondary)]">{sublabel}</div>
      ) : null}
    </div>
  );
}
