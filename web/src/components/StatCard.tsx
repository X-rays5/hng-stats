import { Card } from "@/components/ui/card";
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
    <Card className={cn("p-4", className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-[var(--text-muted)]">
          {label}
        </span>
        {markColor ? <span className="h-2 w-2 shrink-0" style={{ backgroundColor: markColor }} /> : null}
      </div>
      <div className="mt-2 font-mono text-2xl font-semibold leading-none tracking-tight tabular-nums sm:text-[28px]">
        {value}
      </div>
      {sublabel ? (
        <div className="mt-2 font-mono text-[11px] text-[var(--text-secondary)]">{sublabel}</div>
      ) : null}
    </Card>
  );
}
