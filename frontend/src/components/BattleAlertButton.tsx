import { useState } from "react";
import { Bell, BellOff, BellRing } from "lucide-react";
import { useBattleAlerts } from "@/hooks/useBattleAlerts";
import { cn } from "@/lib/utils";

export function BattleAlertButton({
  battlefieldId,
  battleName,
}: {
  battlefieldId: string;
  battleName: string;
}) {
  const { permission, isWatching, stateFor, toggleWatch } = useBattleAlerts();
  const [pending, setPending] = useState(false);
  const watching = isWatching(battlefieldId);
  const state = stateFor(battlefieldId);
  const blocked = permission === "denied" || permission === "unsupported";
  const disabled = pending || (!watching && (blocked || state === "ended"));

  const label = watching
    ? "Alerts on"
    : permission === "denied"
      ? "Alerts blocked"
      : permission === "unsupported"
        ? "Alerts unavailable"
        : state === "ended"
          ? "Battle ended"
          : "Notify me";

  const title = watching
    ? "Browser notification and ping are active for this battle. Click to disable."
    : permission === "denied"
      ? "Desktop notifications are blocked for this site. Allow them in browser site settings."
      : permission === "unsupported"
        ? "This browser does not support desktop notifications."
        : state === "ended"
          ? "This battle has already ended."
          : state === "ending"
            ? "This battle is already ending. Enable alerts to be notified with a ping when it ends."
            : "Notify this browser with a ping when this battle enters the ending state or ends. Alerts work while HNG // Stats is open.";

  const Icon = watching ? BellRing : blocked ? BellOff : Bell;

  return (
    <button
      type="button"
      onClick={async () => {
        if (disabled) return;
        setPending(true);
        try {
          await toggleWatch(battlefieldId, battleName);
        } finally {
          setPending(false);
        }
      }}
      disabled={disabled}
      aria-pressed={watching}
      title={title}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1.5 border-2 border-[var(--border-hard)] px-2.5 font-mono text-[8px] font-black uppercase tracking-[0.05em] shadow-[2px_2px_0_var(--shadow-hard)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]",
        watching
          ? "bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90"
          : "bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--surface-muted)]",
        disabled && "cursor-not-allowed opacity-45 shadow-none hover:bg-[var(--surface)]",
      )}
    >
      <Icon className="h-3.5 w-3.5" />
      {pending ? "Working..." : label}
    </button>
  );
}
