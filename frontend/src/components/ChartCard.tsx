import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface ChartCardProps {
  title: string;
  tag?: string;
  meta?: string;
  className?: string;
  children: React.ReactNode;
}

export function ChartCard({ title, tag, meta, className, children }: ChartCardProps) {
  return (
    <Card className={cn("flex min-w-0 flex-col", className)}>
      <CardHeader className="flex-row items-center justify-between gap-3 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          {tag ? <span className="brut-tag shrink-0">{tag}</span> : null}
          <h2 className="truncate font-sans text-[13px] font-black uppercase tracking-[-0.01em] text-[var(--text)] sm:text-sm">
            {title}
          </h2>
        </div>
        {meta ? (
          <span className="shrink-0 font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)] tabular-nums">
            {meta}
          </span>
        ) : null}
      </CardHeader>
      <CardContent className="min-w-0 flex-1 p-4 sm:p-5">{children}</CardContent>
    </Card>
  );
}
