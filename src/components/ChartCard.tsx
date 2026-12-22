import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface ChartCardProps {
  title: string;
  meta?: string;
  className?: string;
  children: React.ReactNode;
}

export function ChartCard({ title, meta, className, children }: ChartCardProps) {
  return (
    <Card className={cn("flex min-w-0 flex-col", className)}>
      <CardHeader className="flex-row items-center justify-between gap-2 px-5 py-3.5">
        <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-[var(--text)]">{title}</h3>
        {meta ? <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">{meta}</span> : null}
      </CardHeader>
      <CardContent className="min-w-0 flex-1 p-4 sm:p-5">{children}</CardContent>
    </Card>
  );
}
