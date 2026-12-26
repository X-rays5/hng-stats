import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

interface ChartGridProps {
  loading?: boolean;
  skeletonCount?: number;
  skeletonClassName?: string;
  className?: string;
  children?: ReactNode;
}

/** Two-column chart grid with a matched loading skeleton state. */
export function ChartGrid({
  loading = false,
  skeletonCount = 4,
  skeletonClassName = "h-[360px]",
  className = "grid-cols-1 gap-4 xl:grid-cols-2",
  children,
}: ChartGridProps) {
  if (loading) {
    return (
      <div className={cn("grid", className)}>
        {Array.from({ length: skeletonCount }).map((_, index) => (
          <Skeleton key={index} className={skeletonClassName} />
        ))}
      </div>
    );
  }
  return <div className={cn("grid", className)}>{children}</div>;
}
