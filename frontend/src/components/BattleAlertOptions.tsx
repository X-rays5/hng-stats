import { useEffect, useRef, useState } from "react";
import { Volume2 } from "lucide-react";
import { Select } from "@/components/ui/select";
import { useBattleAlerts } from "@/hooks/useBattleAlerts";
import { cn } from "@/lib/utils";

const SPEECH_RATES = [0.75, 1, 1.25, 1.5];

export function BattleAlertOptions() {
  const {
    permission,
    alertSettings,
    updateAlertSettings,
    testAlertSound,
    testAlertSpeech,
  } = useBattleAlerts();
  const [open, setOpen] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const loadVoices = () => {
      if (typeof window === "undefined" || !window.speechSynthesis) return;
      setVoices(window.speechSynthesis.getVoices());
    };
    loadVoices();
    window.speechSynthesis?.addEventListener("voiceschanged", loadVoices);
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.speechSynthesis?.removeEventListener("voiceschanged", loadVoices);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const permissionLabel =
    permission === "granted"
      ? "Browser notifications: on"
      : permission === "denied"
        ? "Browser notifications: blocked // sound still works"
        : permission === "unsupported"
          ? "Browser notifications: unsupported // sound still works"
          : "Browser notifications: not requested";

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Alert sound and text-to-speech options"
        title="Alert sound and text-to-speech options"
        className={cn(
          "inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-2 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 font-mono text-[10px] font-black tracking-[0.05em] text-[var(--text)] uppercase shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]",
          open && "bg-[var(--accent-soft)] text-[var(--accent)]",
        )}
      >
        <Volume2 className="h-4 w-4" />
        <span>Sound / TTS</span>
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label="Alert sound and text-to-speech options"
          className="hng-popover-in absolute top-[calc(100%+8px)] right-0 z-50 w-[min(310px,calc(100vw-2rem))] border-2 border-[var(--border-hard)] bg-[var(--surface)] p-4 text-left shadow-[4px_4px_0_var(--shadow-hard)]"
        >
          <div className="font-mono text-[11px] font-black tracking-[0.08em] text-[var(--text)] uppercase">
            Alert options
          </div>
          <div className="mt-1 font-mono text-[9px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase">
            {permissionLabel}
          </div>

          <label className="mt-3 flex cursor-pointer items-center justify-between gap-3 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-secondary)] uppercase">
            <span>Beep sound</span>
            <input
              type="checkbox"
              checked={alertSettings.soundEnabled}
              onChange={(event) => updateAlertSettings({ soundEnabled: event.target.checked })}
              className="h-4 w-4 accent-[var(--accent)]"
            />
          </label>
          <label className="mt-2 flex cursor-pointer items-center justify-between gap-3 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-secondary)] uppercase">
            <span>Spoken alerts (TTS)</span>
            <input
              type="checkbox"
              checked={alertSettings.ttsEnabled}
              onChange={(event) => updateAlertSettings({ ttsEnabled: event.target.checked })}
              className="h-4 w-4 accent-[var(--accent)]"
            />
          </label>

          <label className="mt-3 flex flex-col gap-1.5 font-mono text-[10px] font-bold tracking-[0.06em] text-[var(--text-secondary)] uppercase">
            Voice
            <Select
              value={alertSettings.voiceName}
              disabled={!alertSettings.ttsEnabled}
              onChange={(event) => updateAlertSettings({ voiceName: event.target.value })}
              className="h-9 text-[11px]"
            >
              <option value="">System default</option>
              {voices.map((voice) => (
                <option key={`${voice.name}:${voice.lang}`} value={voice.name}>
                  {voice.name} ({voice.lang})
                </option>
              ))}
            </Select>
          </label>

          <label className="mt-3 flex items-center justify-between gap-3 font-mono text-[10px] font-bold tracking-[0.06em] text-[var(--text-secondary)] uppercase">
            <span>Speech rate</span>
            <Select
              value={String(alertSettings.speechRate)}
              disabled={!alertSettings.ttsEnabled}
              onChange={(event) =>
                updateAlertSettings({ speechRate: Number(event.target.value) || 1 })
              }
              className="h-9 w-24 text-[11px]"
            >
              {SPEECH_RATES.map((rate) => (
                <option key={rate} value={rate}>
                  {rate}x
                </option>
              ))}
            </Select>
          </label>

          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-3">
            <button
              type="button"
              onClick={testAlertSound}
              className="h-9 cursor-pointer border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2.5 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text)] uppercase hover:bg-[var(--surface-muted)]"
            >
              Test beep
            </button>
            <button
              type="button"
              onClick={testAlertSpeech}
              disabled={!alertSettings.ttsEnabled}
              className="h-9 cursor-pointer border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2.5 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text)] uppercase hover:bg-[var(--surface-muted)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              Test voice
            </button>
          </div>
          <p className="mt-3 font-mono text-[9px] leading-relaxed font-bold tracking-[0.03em] text-[var(--text-muted)] uppercase">
            Beep and TTS run while this tab is open; background push still needs browser notifications.
          </p>
        </div>
      ) : null}
    </div>
  );
}
