import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Volume2 } from "lucide-react";
import { Select } from "@/components/ui/select";
import { useBattleAlerts } from "@/hooks/useBattleAlerts";
import {
  DEFAULT_KOKORO_VOICE,
  KOKORO_VOICES,
  getKokoroStatus,
  preloadKokoro,
  subscribeKokoroStatus,
} from "@/lib/kokoroTts";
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
  const kokoroStatus = useSyncExternalStore(
    subscribeKokoroStatus,
    getKokoroStatus,
    getKokoroStatus,
  );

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
          className="hng-popover-in absolute top-[calc(100%+8px)] right-0 z-50 max-h-[min(640px,calc(100vh-120px))] w-[min(310px,calc(100vw-2rem))] overflow-y-auto border-2 border-[var(--border-hard)] bg-[var(--surface)] p-4 text-left shadow-[4px_4px_0_var(--shadow-hard)]"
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
            <span className="flex items-center justify-between gap-3">
              <span>Beep volume</span>
              <span className="tabular-nums">{Math.round(alertSettings.beepVolume * 100)}%</span>
            </span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={alertSettings.beepVolume}
              onChange={(event) =>
                updateAlertSettings({ beepVolume: Number(event.target.value) })
              }
              aria-label="Beep volume"
              className="h-2 w-full cursor-pointer accent-[var(--accent)]"
            />
          </label>

          <label className="mt-3 flex flex-col gap-1.5 font-mono text-[10px] font-bold tracking-[0.06em] text-[var(--text-secondary)] uppercase">
            <span className="flex items-center justify-between gap-3">
              <span>Speech volume</span>
              <span className="tabular-nums">{Math.round(alertSettings.speechVolume * 100)}%</span>
            </span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={alertSettings.speechVolume}
              onChange={(event) =>
                updateAlertSettings({ speechVolume: Number(event.target.value) })
              }
              aria-label="Speech volume"
              className="h-2 w-full cursor-pointer accent-[var(--accent)]"
            />
          </label>

          <div className="mt-3 border-t border-[var(--border)] pt-3">
            <div className="font-mono text-[10px] font-black tracking-[0.08em] text-[var(--text-secondary)] uppercase">
              Notify me when
            </div>
            <label className="mt-2 flex cursor-pointer items-center justify-between gap-3 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-secondary)] uppercase">
              <span>Battle goes into action</span>
              <input
                type="checkbox"
                checked={alertSettings.notifyRunning}
                onChange={(event) =>
                  updateAlertSettings({ notifyRunning: event.target.checked })
                }
                className="h-4 w-4 accent-[var(--accent)]"
              />
            </label>
            <label className="mt-2 flex cursor-pointer items-center justify-between gap-3 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-secondary)] uppercase">
              <span>Battle enters ending phase</span>
              <input
                type="checkbox"
                checked={alertSettings.notifyEnding}
                onChange={(event) =>
                  updateAlertSettings({ notifyEnding: event.target.checked })
                }
                className="h-4 w-4 accent-[var(--accent)]"
              />
            </label>
            <label className="mt-2 flex cursor-pointer items-center justify-between gap-3 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-secondary)] uppercase">
              <span>Battle ends</span>
              <input
                type="checkbox"
                checked={alertSettings.notifyEnded}
                onChange={(event) =>
                  updateAlertSettings({ notifyEnded: event.target.checked })
                }
                className="h-4 w-4 accent-[var(--accent)]"
              />
            </label>
          </div>

          <label className="mt-3 flex flex-col gap-1.5 font-mono text-[10px] font-bold tracking-[0.06em] text-[var(--text-secondary)] uppercase">
            Engine
            <Select
              value={alertSettings.ttsEngine}
              disabled={!alertSettings.ttsEnabled}
              onChange={(event) => {
                const engine = event.target.value === "kokoro" ? "kokoro" : "browser";
                updateAlertSettings({ ttsEngine: engine });
                if (engine === "kokoro") void preloadKokoro();
              }}
              className="h-9 text-[11px]"
            >
              <option value="browser">Browser voices</option>
              <option value="kokoro">Kokoro</option>
            </Select>
          </label>

          {alertSettings.ttsEngine === "kokoro" ? (
            <div
              role="status"
              className="mt-2 border-l-2 border-[var(--accent)] bg-[var(--surface-muted)] px-2 py-1.5 font-mono text-[9px] leading-relaxed font-bold tracking-[0.03em] text-[var(--text-secondary)] uppercase"
            >
              {kokoroStatus.state === "loading"
                ? kokoroStatus.message ?? "Loading Kokoro..."
                : kokoroStatus.state === "ready"
                  ? kokoroStatus.message ?? "Kokoro ready"
                  : kokoroStatus.state === "error"
                    ? `Kokoro failed: ${kokoroStatus.message ?? "load error"} // browser voice fallback`
                    : "Kokoro model downloads on first use and is cached locally"}
            </div>
          ) : null}

          <label className="mt-3 flex flex-col gap-1.5 font-mono text-[10px] font-bold tracking-[0.06em] text-[var(--text-secondary)] uppercase">
            Voice
            {alertSettings.ttsEngine === "kokoro" ? (
              <Select
                value={alertSettings.kokoroVoice || DEFAULT_KOKORO_VOICE}
                disabled={!alertSettings.ttsEnabled}
                onChange={(event) => updateAlertSettings({ kokoroVoice: event.target.value })}
                className="h-9 text-[11px]"
              >
                {KOKORO_VOICES.map((voice) => (
                  <option key={voice.id} value={voice.id}>
                    {voice.label}
                  </option>
                ))}
              </Select>
            ) : (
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
            )}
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
            Non-English city names are respelled for speech only when spoken.
          </p>
        </div>
      ) : null}
    </div>
  );
}
