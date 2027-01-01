import { cn } from "@/lib/utils";

interface LoadingSpinnerProps {
  label?: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}

export function LoadingSpinner({ label = "LOADING", size = "md", className }: LoadingSpinnerProps) {
  const sizeClass = size === "sm" ? "h-3.5 w-3.5" : size === "lg" ? "h-7 w-7" : "h-4 w-4";
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "inline-flex items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)]",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "hng-spinner shrink-0 border-2 border-[var(--border-hard)] border-t-transparent",
          sizeClass,
        )}
      />
      {label ? <span>{label}</span> : null}
    </div>
  );
}
