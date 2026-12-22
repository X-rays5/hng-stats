import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle>{title}</CardTitle>
        {meta ? <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">{meta}</span> : null}
      </CardHeader>
      <CardContent className="min-w-0 flex-1 p-3 sm:p-4">{children}</CardContent>
    </Card>
  );
}
