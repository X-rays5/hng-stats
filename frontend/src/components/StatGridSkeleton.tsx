import { Skeleton } from "@/components/ui/skeleton";
import { StatGrid } from "@/components/StatGrid";

interface StatGridSkeletonProps {
  count?: number;
  className?: string;
}

/** Loading placeholder that matches StatGrid/StatCard dimensions to avoid layout jumps. */
export function StatGridSkeleton({
  count = 6,
  className = "grid-cols-2 md:grid-cols-3 xl:grid-cols-6",
}: StatGridSkeletonProps) {
  return (
    <StatGrid className={className}>
      {Array.from({ length: count }).map((_, index) => (
        <div key={index} className="min-h-[124px] bg-[var(--surface)] p-5 pt-6">
          <Skeleton className="h-[76px] border-0 bg-[var(--surface-muted)]" />
        </div>
      ))}
    </StatGrid>
  );
}
