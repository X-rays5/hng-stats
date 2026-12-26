import { LoadingSpinner } from "@/components/LoadingSpinner";
import { cn } from "@/lib/utils";

/** Bordered loading state used while a view waits for its first poll. */
export function LoadingPanel({
  label,
  className,
}: {
  label: string;
  className?: string;
}) {
  return (
    <div className={cn("hng-panel flex items-center justify-center px-4 py-12", className)}>
      <LoadingSpinner label={label} />
    </div>
  );
}
