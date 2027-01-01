import { useState } from "react";
import { Bell, BellRing, Volume2 } from "lucide-react";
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
  const disabled = pending || (!watching && state === "ended");

  const label = watching
    ? "Alerts on"
    : state === "ended"
      ? "Battle ended"
      : blocked
        ? "Sound alert"
        : "Notify me";

  const title = watching
    ? "Beep/TTS and browser notification (when allowed) are active for this battle. Click to disable."
    : permission === "denied"
      ? "Desktop notifications are blocked, but beep/TTS alerts still work while this page is open. Click to enable sound alerts."
      : permission === "unsupported"
        ? "Desktop notifications are not supported, but beep/TTS alerts still work while this page is open. Click to enable sound alerts."
        : state === "ended"
          ? "This battle has already ended."
          : state === "ending"
            ? "This battle is already ending. Enable alerts to be beeped/spoken when it ends."
            : "Notify with beep/TTS (and browser notification when allowed) when this battle enters the ending state or ends. Alerts work while HNG // Stats is open.";

  const Icon = watching ? BellRing : blocked ? Volume2 : Bell;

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
        "inline-flex h-10 shrink-0 cursor-pointer items-center gap-2 border-2 border-[var(--border-hard)] px-3 font-mono text-[10px] font-black uppercase tracking-[0.04em] shadow-[2px_2px_0_var(--shadow-hard)] transition-colors",
        watching
          ? "bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-strong)]"
          : "bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]",
        disabled &&
          "cursor-not-allowed opacity-45 shadow-none hover:bg-[var(--surface)] hover:text-[var(--text)]",
      )}
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
      {pending ? "Working..." : label}
    </button>
  );
}
