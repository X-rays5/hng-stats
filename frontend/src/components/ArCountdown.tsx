import { useNow } from "@/hooks/useNow";
import {
  AR_CRITICAL_THRESHOLD_MS,
  AR_WARNING_THRESHOLD_MS,
  FUN_AR_DELAY_MS,
  autoResolverDeadlineMs,
  formatCountdown,
  type AutoResolverTiming,
} from "@/lib/autoResolver";
import { cn } from "@/lib/utils";

interface ArCountdownProps {
  timing: AutoResolverTiming;
  className?: string;
  showLabel?: boolean;
}

/**
 * Live Auto-Resolver countdown isolated to its own ticking component so
 * parent war-map views do not re-render every second.
 */
export function ArCountdown({ timing, className, showLabel = true }: ArCountdownProps) {
  const deadline = autoResolverDeadlineMs(timing);
  const now = useNow(1000);
  if (deadline === null) return null;
  const remaining = deadline - now;
  const due = remaining <= 0;
  const critical = !due && remaining <= AR_CRITICAL_THRESHOLD_MS;
  const warning = !due && !critical && remaining <= AR_WARNING_THRESHOLD_MS;
  const label = due ? "AR DUE" : `AR ${formatCountdown(remaining)}`;
  const delayLabel = `${Math.floor(FUN_AR_DELAY_MS / 3_600_000)}h ${Math.floor((FUN_AR_DELAY_MS % 3_600_000) / 60_000)}m ${Math.floor((FUN_AR_DELAY_MS % 60_000) / 1000)}s`;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center border px-1.5 py-0.5 font-mono text-[10px] font-black tracking-[0.04em] tabular-nums uppercase",
        due
          ? "border-[var(--unfun)]/60 bg-[var(--unfun-tint)] text-[var(--unfun)]"
          : critical
            ? "border-[var(--error)] bg-[var(--error-tint)] text-[var(--error)]"
            : warning
              ? "border-[var(--warning)] bg-[var(--warning-tint)] text-[var(--warning)]"
              : "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]",
        className,
      )}
      title={
        due
          ? `Auto-Resolver timer elapsed (activation + ${delayLabel}, after 10m getting ready)`
          : `Auto-Resolver in ${formatCountdown(remaining)} (activation + ${delayLabel}, after 10m getting ready)`
      }
    >
      {showLabel ? label : formatCountdown(remaining)}
    </span>
  );
}
