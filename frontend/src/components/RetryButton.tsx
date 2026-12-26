import { RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";

/** Small bordered retry button for inline error states. */
export function RetryButton({
  onClick,
  className,
}: {
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex h-10 cursor-pointer items-center gap-2 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 font-mono text-[11px] font-bold uppercase tracking-[0.05em] text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]",
        className,
      )}
    >
      <RefreshCw className="h-4 w-4" aria-hidden="true" />
      Retry
    </button>
  );
}
