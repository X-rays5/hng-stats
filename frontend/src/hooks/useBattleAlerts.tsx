import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNotifications } from "@/components/NotificationCenter";
import { useWarMapFilter } from "@/hooks/useWarMapFilter";
import {
  fetchPushConfig,
  subscribePush,
  unsubscribePush,
  type Snapshot,
  type WarMapSnapshot,
} from "@/lib/api";
import { preloadKokoro, playKokoroSpeech } from "@/lib/kokoroTts";
import { requestPersistentStorage } from "@/lib/persistence";
import { toSpeechText } from "@/lib/pronunciation";
import { battleParticipantIds } from "@/lib/warMapFactions";

const STORAGE_KEY = "hng-stats-battle-alerts";
const AUTO_STORAGE_KEY = "hng-stats-battle-auto-alerts";
const SETTINGS_STORAGE_KEY = "hng-stats-battle-alert-settings";
const MAX_WATCHES = 500;

export type AlertTtsEngine = "browser" | "kokoro";

export interface AlertAudioSettings {
  soundEnabled: boolean;
  ttsEnabled: boolean;
  ttsEngine: AlertTtsEngine;
  voiceName: string;
  kokoroVoice: string;
  speechRate: number;
  beepVolume: number;
  speechVolume: number;
  notifyRunning: boolean;
  notifyEnding: boolean;
  notifyEnded: boolean;
}

function clampSpeechRate(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(2, Math.max(0.5, value))
    : 1;
}

function clampVolume(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : 0.8;
}

function readAlertSettings(): AlertAudioSettings {
  const defaults: AlertAudioSettings = {
    soundEnabled: true,
    ttsEnabled: false,
    ttsEngine: "browser",
    voiceName: "",
    kokoroVoice: "af_heart",
    speechRate: 1,
    beepVolume: 0.8,
    speechVolume: 0.8,
    notifyRunning: true,
    notifyEnding: true,
    notifyEnded: true,
  };
  if (typeof window === "undefined") return defaults;
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return defaults;
    const value = parsed as Record<string, unknown>;
    return {
      soundEnabled: value.soundEnabled !== false,
      ttsEnabled: value.ttsEnabled === true,
      ttsEngine: value.ttsEngine === "kokoro" ? "kokoro" : "browser",
      voiceName:
        typeof value.voiceName === "string" ? value.voiceName.slice(0, 240) : "",
      kokoroVoice:
        typeof value.kokoroVoice === "string" && value.kokoroVoice
          ? value.kokoroVoice.slice(0, 64)
          : defaults.kokoroVoice,
      speechRate: clampSpeechRate(value.speechRate),
      beepVolume: clampVolume(value.beepVolume ?? value.volume),
      speechVolume: clampVolume(value.speechVolume ?? value.volume),
      notifyRunning: value.notifyRunning !== false,
      notifyEnding: value.notifyEnding !== false,
      notifyEnded: value.notifyEnded !== false,
    };
  } catch {
    return defaults;
  }
}

function writeAlertSettings(settings: AlertAudioSettings) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage failures
  }
}

export type BattleWatchState = "starting" | "running" | "ending" | "ended";
export type BrowserNotificationPermission = NotificationPermission | "unsupported";

export interface WatchedBattle {
  battlefieldId: string;
  name: string;
  warId: string | null;
  state: BattleWatchState;
  /** True when the backend Web Push subscription is active for this battle. */
  push: boolean;
  /** True when this watch was created by the auto-alerts sync. */
  auto?: boolean;
  enabledAt: number;
}

function buildOwnerByBattlefield(snapshot: Snapshot | null | undefined): Map<string, number> {
  const owners = new Map<string, number>();
  if (!snapshot) return owners;
  for (const faction of snapshot.wars?.[0]?.factions ?? []) {
    for (const cityId of faction.ownedMajorCities ?? []) {
      owners.set(String(cityId), faction.factionTemplateId);
    }
  }
  for (const status of snapshot.warMap?.battlefields ?? []) {
    owners.set(status.battlefieldId, status.factionTemplateId);
  }
  return owners;
}

function battleMatchesFactionFilter(
  snapshot: Snapshot | null | undefined,
  battlefieldId: string,
  factionTemplateId: number | null,
  owners?: Map<string, number>,
): boolean {
  if (factionTemplateId === null) return true;
  const battle = (snapshot?.warMap?.battleResources ?? []).find(
    (entry) => entry.battlefieldId === battlefieldId,
  );
  const owner = (owners ?? buildOwnerByBattlefield(snapshot)).get(battlefieldId) ?? 0;
  return battleParticipantIds(battle, owner).has(factionTemplateId);
}

interface BattleAlertsContextValue {
  permission: BrowserNotificationPermission;
  watches: WatchedBattle[];
  autoWatchAll: boolean;
  alertSettings: AlertAudioSettings;
  updateAlertSettings: (patch: Partial<AlertAudioSettings>) => void;
  testAlertSound: () => void;
  testAlertSpeech: () => void;
  isWatching: (battlefieldId: string) => boolean;
  stateFor: (battlefieldId: string) => BattleWatchState | null;
  toggleWatch: (battlefieldId: string, name: string) => Promise<void>;
  toggleAutoWatchAll: () => Promise<void>;
}

const BattleAlertsContext = createContext<BattleAlertsContextValue | null>(null);

function resolveBattleWatchState(
  warMap: WarMapSnapshot | null | undefined,
  battlefieldId: string,
): BattleWatchState | null {
  if (!warMap) return null;
  const actionGame = (warMap.actionGames ?? []).find(
    (game) => game.battlefieldId === battlefieldId,
  );
  if (actionGame) return actionGame.ending ? "ending" : "running";
  if ((warMap.activeBattles ?? []).includes(battlefieldId)) return "starting";
  return "ended";
}

function readStoredWatches(): WatchedBattle[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const states: BattleWatchState[] = ["starting", "running", "ending"];
    const out: WatchedBattle[] = [];
    for (const entry of parsed.slice(0, MAX_WATCHES)) {
      if (!entry || typeof entry !== "object") continue;
      const value = entry as Record<string, unknown>;
      if (typeof value.battlefieldId !== "string" || !value.battlefieldId) continue;
      if (value.battlefieldId.length > 200) continue;
      if (typeof value.name !== "string" || !value.name) continue;
      if (value.name.length > 240) continue;
      if (typeof value.state !== "string" || !states.includes(value.state as BattleWatchState)) {
        continue;
      }
      if (seen.has(value.battlefieldId)) continue;
      seen.add(value.battlefieldId);
      out.push({
        battlefieldId: value.battlefieldId,
        name: value.name,
        warId:
          typeof value.warId === "string" && value.warId
            ? value.warId.slice(0, 200)
            : null,
        state: value.state as BattleWatchState,
        push: value.push === true,
        auto: value.auto === true,
        enabledAt:
          typeof value.enabledAt === "number" && Number.isFinite(value.enabledAt)
            ? value.enabledAt
            : Date.now(),
      });
    }
    return out;
  } catch {
    return [];
  }
}

function writeStoredWatches(watches: WatchedBattle[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(watches));
  } catch {
    // ignore storage failures
  }
}

function readStoredAutoWatchAll(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(AUTO_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeStoredAutoWatchAll(enabled: boolean) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(AUTO_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // ignore storage failures
  }
}

function readPermission(): BrowserNotificationPermission {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return Notification.permission;
}

let alertAudioContext: AudioContext | null = null;

function getAlertAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtor = window.AudioContext;
  if (!AudioCtor) return null;
  try {
    if (!alertAudioContext) alertAudioContext = new AudioCtor();
    return alertAudioContext;
  } catch {
    return null;
  }
}

function primeAlertAudio() {
  const context = getAlertAudioContext();
  if (!context) return;
  if (context.state === "suspended") {
    void context.resume().catch(() => {});
  }
}

type BattleAlertEvent = "running" | "ending" | "ended";

function playAlertPing(
  state: BattleAlertEvent,
  settings: AlertAudioSettings = {
    soundEnabled: true,
    ttsEnabled: false,
    ttsEngine: "browser",
    voiceName: "",
    kokoroVoice: "af_heart",
    speechRate: 1,
    beepVolume: 0.8,
    speechVolume: 0.8,
    notifyRunning: true,
    notifyEnding: true,
    notifyEnded: true,
  },
) {
  if (!settings.soundEnabled) return;
  const volume = clampVolume(settings.beepVolume);
  if (volume <= 0) return;
  const context = getAlertAudioContext();
  if (!context) return;
  // Square tones have a higher RMS for the same peak than a sine, so they
  // sound noticeably louder while staying below full-scale clipping.
  const peakGain = 0.8 * volume;
  const schedule = () => {
    const now = context.currentTime;
    const tones =
      state === "running"
        ? [
            { frequency: 659.25, at: 0, duration: 0.14 },
            { frequency: 880, at: 0.17, duration: 0.22 },
          ]
        : state === "ending"
          ? [
              { frequency: 880, at: 0, duration: 0.18 },
              { frequency: 1174.66, at: 0.22, duration: 0.3 },
            ]
          : [
              { frequency: 783.99, at: 0, duration: 0.18 },
              { frequency: 587.33, at: 0, duration: 0.22 + 0.18 },
            ];
    for (const tone of tones) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "square";
      oscillator.frequency.setValueAtTime(tone.frequency, now + tone.at);
      gain.gain.setValueAtTime(0.0001, now + tone.at);
      gain.gain.exponentialRampToValueAtTime(peakGain, now + tone.at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.at + tone.duration);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(now + tone.at);
      oscillator.stop(now + tone.at + tone.duration + 0.02);
    }
  };
  if (context.state === "suspended") {
    void context
      .resume()
      .then(schedule)
      .catch(() => {});
  } else {
    schedule();
  }
}

function speakBrowserText(text: string, settings: AlertAudioSettings) {
  if (typeof window === "undefined") return;
  const synth = window.speechSynthesis;
  if (!synth || typeof window.SpeechSynthesisUtterance === "undefined") return;
  try {
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = clampSpeechRate(settings.speechRate);
    utterance.volume = clampVolume(settings.speechVolume);
    const voices = synth.getVoices();
    const selected = settings.voiceName
      ? voices.find((voice) => voice.name === settings.voiceName)
      : undefined;
    if (selected) {
      utterance.voice = selected;
      utterance.lang = selected.lang;
    } else {
      utterance.lang = "en-US";
    }
    synth.speak(utterance);
  } catch {
    // Speech synthesis can be unavailable or blocked by browser policy.
  }
}

function speakAlertText(text: string, settings: AlertAudioSettings) {
  if (!settings.ttsEnabled) return;
  const speechText = toSpeechText(text);
  if (settings.ttsEngine === "kokoro") {
    void playKokoroSpeech(
      speechText,
      settings.kokoroVoice,
      settings.speechRate,
      clampVolume(settings.speechVolume),
    ).catch((error) => {
      console.warn("Kokoro TTS failed; falling back to browser speech", error);
      speakBrowserText(speechText, settings);
    });
    return;
  }
  speakBrowserText(speechText, settings);
}

function speakBattleAlert(
  watched: WatchedBattle,
  state: BattleAlertEvent,
  settings: AlertAudioSettings,
) {
  const text =
    state === "running"
      ? `Battle in action: ${watched.name}`
      : state === "ending"
        ? `Battle ending: ${watched.name}`
        : `Battle ended: ${watched.name}`;
  speakAlertText(text, settings);
}

function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const output = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

let serviceWorkerRegistrationPromise: Promise<ServiceWorkerRegistration> | null = null;

function registerServiceWorker(): Promise<ServiceWorkerRegistration> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return Promise.reject(new Error("Service workers are not supported."));
  }
  if (!serviceWorkerRegistrationPromise) {
    serviceWorkerRegistrationPromise = navigator.serviceWorker.register("/sw.js").catch((error) => {
      serviceWorkerRegistrationPromise = null;
      throw error;
    });
  }
  return serviceWorkerRegistrationPromise;
}

async function ensurePushSubscription(publicKey: string): Promise<PushSubscription> {
  await registerServiceWorker();
  const registration = await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  if (existing) return existing;
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey),
  });
}

async function getExistingPushSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  try {
    await registerServiceWorker();
    const registration = await navigator.serviceWorker.ready;
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

function sendBrowserNotification(watched: WatchedBattle, state: BattleAlertEvent) {
  if (
    typeof window === "undefined" ||
    !("Notification" in window) ||
    Notification.permission !== "granted"
  ) {
    return;
  }
  const title =
    state === "running"
      ? `Battle in action: ${watched.name}`
      : state === "ending"
        ? `Battle ending: ${watched.name}`
        : `Battle ended: ${watched.name}`;
  const body =
    state === "running"
      ? `${watched.name} now has an active action game.`
      : state === "ending"
        ? `${watched.name} has entered the ending phase.`
        : `${watched.name} is no longer active.`;
  try {
    const notification = new Notification(title, {
      body,
      tag: `hng-battle-${watched.battlefieldId}-${state}`,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
    });
    notification.onclick = () => {
      window.focus();
      notification.close();
    };
  } catch {
    // Browser may reject notifications outside a secure context or when blocked.
  }
}

export function BattleAlertsProvider({
  latest,
  children,
}: {
  latest: Snapshot | null | undefined;
  children: ReactNode;
}) {
  const { notify } = useNotifications();
  const { templateId: autoFactionTemplateId } = useWarMapFilter();
  const [permission, setPermission] = useState<BrowserNotificationPermission>(readPermission);
  const [watches, setWatches] = useState<WatchedBattle[]>(readStoredWatches);
  const [autoWatchAll, setAutoWatchAll] = useState(readStoredAutoWatchAll);
  const [alertSettings, setAlertSettings] = useState<AlertAudioSettings>(readAlertSettings);
  const watchesRef = useRef(watches);
  const autoWatchAllRef = useRef(autoWatchAll);
  const latestRef = useRef(latest);
  const autoFactionTemplateIdRef = useRef(autoFactionTemplateId);
  const alertSettingsRef = useRef(alertSettings);
  const autoSyncingRef = useRef(false);
  const pendingTogglesRef = useRef<Set<string>>(new Set());
  const pushRetryAfterRef = useRef(0);
  autoWatchAllRef.current = autoWatchAll;
  latestRef.current = latest;
  autoFactionTemplateIdRef.current = autoFactionTemplateId;
  alertSettingsRef.current = alertSettings;

  useEffect(() => {
    const refreshPermission = () => setPermission(readPermission());
    window.addEventListener("focus", refreshPermission);
    return () => window.removeEventListener("focus", refreshPermission);
  }, []);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    void registerServiceWorker().catch(() => {});
  }, []);

  const commitWatches = useCallback((next: WatchedBattle[]) => {
    watchesRef.current = next;
    setWatches(next);
    writeStoredWatches(next);
  }, []);

  const updateAlertSettings = useCallback((patch: Partial<AlertAudioSettings>) => {
    setAlertSettings((previous) => {
      const next: AlertAudioSettings = {
        ...previous,
        ...patch,
        ttsEngine:
          patch.ttsEngine === "kokoro" || patch.ttsEngine === "browser"
            ? patch.ttsEngine
            : previous.ttsEngine,
        voiceName:
          patch.voiceName !== undefined
            ? String(patch.voiceName).slice(0, 240)
            : previous.voiceName,
        kokoroVoice:
          patch.kokoroVoice !== undefined
            ? String(patch.kokoroVoice).slice(0, 64)
            : previous.kokoroVoice,
        speechRate:
          patch.speechRate !== undefined
            ? clampSpeechRate(patch.speechRate)
            : previous.speechRate,
        beepVolume:
          patch.beepVolume !== undefined
            ? clampVolume(patch.beepVolume)
            : previous.beepVolume,
        speechVolume:
          patch.speechVolume !== undefined
            ? clampVolume(patch.speechVolume)
            : previous.speechVolume,
        notifyRunning:
          patch.notifyRunning !== undefined ? patch.notifyRunning : previous.notifyRunning,
        notifyEnding:
          patch.notifyEnding !== undefined ? patch.notifyEnding : previous.notifyEnding,
        notifyEnded:
          patch.notifyEnded !== undefined ? patch.notifyEnded : previous.notifyEnded,
      };
      alertSettingsRef.current = next;
      writeAlertSettings(next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (alertSettings.ttsEnabled && alertSettings.ttsEngine === "kokoro") {
      void preloadKokoro();
    }
  }, [alertSettings.ttsEnabled, alertSettings.ttsEngine]);

  const testAlertSound = useCallback(() => {
    primeAlertAudio();
    playAlertPing("ending", { ...alertSettingsRef.current, soundEnabled: true });
  }, []);

  const testAlertSpeech = useCallback(() => {
    speakAlertText("Battle ending: Test City", {
      ...alertSettingsRef.current,
      ttsEnabled: true,
    });
  }, []);

  useEffect(() => {
    const warMap = latest?.warMap;
    if (!warMap) return;
    const activeWarId = latest?.wars?.[0]?.id ?? null;
    const current = watchesRef.current;
    if (current.length === 0) return;

    let changed = false;
    const next: WatchedBattle[] = [];
    const alerts: Array<{ watch: WatchedBattle; state: BattleAlertEvent }> = [];
    const settings = alertSettingsRef.current;

    for (const watch of current) {
      if (watch.warId && activeWarId && watch.warId !== activeWarId) {
        changed = true;
        if (settings.notifyEnded) alerts.push({ watch, state: "ended" });
        continue;
      }
      const resolved = resolveBattleWatchState(warMap, watch.battlefieldId);
      if (!resolved || resolved === watch.state) {
        next.push(watch);
        continue;
      }
      changed = true;
      if (resolved === "running" && watch.state === "starting") {
        if (settings.notifyRunning) alerts.push({ watch, state: "running" });
      } else if (resolved === "ending" && watch.state !== "ending" && watch.state !== "ended") {
        if (settings.notifyEnding) alerts.push({ watch, state: "ending" });
      } else if (resolved === "ended") {
        if (settings.notifyEnded) alerts.push({ watch, state: "ended" });
        continue;
      }
      next.push({ ...watch, state: resolved });
    }

    if (!changed) return;
    commitWatches(next);
    for (const alert of alerts) {
      const title =
        alert.state === "running"
          ? `Battle in action: ${alert.watch.name}`
          : alert.state === "ending"
            ? `Battle ending: ${alert.watch.name}`
            : `Battle ended: ${alert.watch.name}`;
      const message =
        alert.state === "running"
          ? `${alert.watch.name} now has an active action game.`
          : alert.state === "ending"
            ? `${alert.watch.name} has entered the ending phase.`
            : `${alert.watch.name} is no longer active.`;
      notify({
        key: `battle-alert-${alert.watch.battlefieldId}-${alert.state}`,
        title,
        message,
        variant:
          alert.state === "running"
            ? "success"
            : alert.state === "ending"
              ? "warning"
              : "default",
      });
      if (!alert.watch.push) {
        sendBrowserNotification(alert.watch, alert.state);
      }
      playAlertPing(alert.state, settings);
      speakBattleAlert(alert.watch, alert.state, settings);
    }
  }, [commitWatches, latest, notify]);

  useEffect(() => {
    if (autoSyncingRef.current) return;
    const warMap = latest?.warMap;
    if (!autoWatchAll || !warMap) return;
    const activeWarId = latest?.wars?.[0]?.id ?? null;
    const owners = buildOwnerByBattlefield(latest);
    const activeBattleSet = new Set(warMap.activeBattles ?? []);
    const matchesFaction = (battlefieldId: string) =>
      battleMatchesFactionFilter(latest, battlefieldId, autoFactionTemplateId, owners);
    const activeIds = (warMap.activeBattles ?? []).filter((id) => {
      const state = resolveBattleWatchState(warMap, id);
      return state !== null && state !== "ended" && matchesFaction(id);
    });
    const staleAutoWatches = watchesRef.current.filter(
      (watch) =>
        watch.auto === true &&
        activeBattleSet.has(watch.battlefieldId) &&
        (!watch.warId || !activeWarId || watch.warId === activeWarId) &&
        !matchesFaction(watch.battlefieldId),
    );
    const missing = activeIds.filter(
      (id) => !watchesRef.current.some((watch) => watch.battlefieldId === id),
    );
    const canAttemptPush =
      pushSupported() &&
      readPermission() === "granted" &&
      Date.now() >= pushRetryAfterRef.current;
    const tabOnly = canAttemptPush
      ? activeIds.filter((id) =>
          watchesRef.current.some((watch) => watch.battlefieldId === id && !watch.push),
        )
      : [];
    if (missing.length === 0 && tabOnly.length === 0 && staleAutoWatches.length === 0) return;
    const toSync = [...new Set([...missing, ...tabOnly])];

    autoSyncingRef.current = true;
    void (async () => {
      try {
        if (staleAutoWatches.length > 0) {
          const removedIds = new Set<string>();
          for (const watch of staleAutoWatches) {
            if (!autoWatchAllRef.current) break;
            if (watch.push) {
              try {
                const subscription = await getExistingPushSubscription();
                if (subscription) {
                  await unsubscribePush({
                    endpoint: subscription.endpoint,
                    battlefieldId: watch.battlefieldId,
                  });
                }
              } catch {
                // Keep the watch so a later sync can retry removal.
                continue;
              }
            }
            removedIds.add(watch.battlefieldId);
          }
          if (removedIds.size > 0) {
            commitWatches(
              watchesRef.current.filter((watch) => !removedIds.has(watch.battlefieldId)),
            );
          }
        }
        let pushConfig: { enabled: boolean; publicKey: string | null } | null = null;
        let subscription: PushSubscription | null = null;
        if (canAttemptPush) {
          try {
            pushConfig = await fetchPushConfig();
            if (pushConfig.enabled && pushConfig.publicKey) {
              subscription = await ensurePushSubscription(pushConfig.publicKey);
            } else {
              pushRetryAfterRef.current = Date.now() + 60_000;
            }
          } catch {
            subscription = null;
            pushRetryAfterRef.current = Date.now() + 60_000;
          }
        }
        const { BATTLEFIELDS_BY_ID } = await import("@/lib/warMap");
        const warId = latestRef.current?.wars?.[0]?.id ?? null;
        for (const battlefieldId of toSync) {
          if (!autoWatchAllRef.current) break;
          if (pendingTogglesRef.current.has(battlefieldId)) continue;
          if (
            !battleMatchesFactionFilter(
              latestRef.current,
              battlefieldId,
              autoFactionTemplateIdRef.current,
            )
          ) {
            continue;
          }
          const currentWarMap = latestRef.current?.warMap;
          const currentState = resolveBattleWatchState(currentWarMap, battlefieldId);
          if (!currentState || currentState === "ended") continue;
          const existing = watchesRef.current.find(
            (watch) => watch.battlefieldId === battlefieldId,
          );
          if (existing?.push) continue;
          const name =
            existing?.name ??
            BATTLEFIELDS_BY_ID.get(battlefieldId)?.name ??
            `Battlefield ${battlefieldId}`;
          let pushWatch = existing?.push ?? false;
          let watchState = currentState;
          if (subscription && pushConfig?.enabled) {
            try {
              const json = subscription.toJSON();
              const p256dh = json.keys?.p256dh;
              const auth = json.keys?.auth;
              if (p256dh && auth) {
                const subscribed = await subscribePush({
                  endpoint: subscription.endpoint,
                  keys: { p256dh, auth },
                  battlefieldId,
                  battlefieldName: name,
                  warId,
                });
                pushWatch = true;
                if (
                  subscribed.state === "starting" ||
                  subscribed.state === "running" ||
                  subscribed.state === "ending"
                ) {
                  watchState = subscribed.state;
                }
              }
            } catch {
              pushWatch = false;
              pushRetryAfterRef.current = Date.now() + 60_000;
            }
          }
          if (existing) {
            const nextWarId = existing.warId ?? warId;
            if (
              existing.name === name &&
              (existing.warId ?? null) === (nextWarId ?? null) &&
              existing.state === watchState &&
              existing.push === pushWatch
            ) {
              continue;
            }
            commitWatches(
              watchesRef.current.map((watch) =>
                watch.battlefieldId === battlefieldId
                  ? {
                      ...watch,
                      name,
                      warId: nextWarId,
                      state: watchState,
                      push: pushWatch,
                    }
                  : watch,
              ),
            );
          } else {
            const watch: WatchedBattle = {
              battlefieldId,
              name,
              warId,
              state: watchState,
              push: pushWatch,
              auto: true,
              enabledAt: Date.now(),
            };
            commitWatches([...watchesRef.current, watch].slice(-MAX_WATCHES));
          }
        }
      } finally {
        autoSyncingRef.current = false;
      }
    })();
  }, [autoFactionTemplateId, autoWatchAll, commitWatches, latest, permission]);

  const isWatching = useCallback(
    (battlefieldId: string) =>
      watches.some((watch) => watch.battlefieldId === battlefieldId),
    [watches],
  );

  const stateFor = useCallback(
    (battlefieldId: string) => resolveBattleWatchState(latest?.warMap, battlefieldId),
    [latest],
  );

  const toggleWatch = useCallback(
    async (battlefieldId: string, name: string) => {
      if (pendingTogglesRef.current.has(battlefieldId)) return;
      pendingTogglesRef.current.add(battlefieldId);
      try {
        const existing = watchesRef.current.find(
          (watch) => watch.battlefieldId === battlefieldId,
        );
        if (existing) {
          if (existing.push) {
            try {
              const subscription = await getExistingPushSubscription();
              if (subscription) {
                await unsubscribePush({
                  endpoint: subscription.endpoint,
                  battlefieldId,
                });
              }
            } catch (error) {
              notify({
                key: "battle-alert-unsubscribe",
                title: "COULD NOT DISABLE BATTLE ALERT",
                message:
                  error instanceof Error
                    ? error.message
                    : "Failed to remove the background push subscription.",
                variant: "error",
              });
              return;
            }
          }
          commitWatches(
            watchesRef.current.filter((watch) => watch.battlefieldId !== battlefieldId),
          );
          return;
        }

        primeAlertAudio();
        void requestPersistentStorage();
        let currentPermission: BrowserNotificationPermission = readPermission();
        if (currentPermission === "default" && "Notification" in window) {
          try {
            currentPermission = await Notification.requestPermission();
          } catch {
            currentPermission = readPermission();
          }
        }
        setPermission(currentPermission);
        if (currentPermission !== "granted") {
          notify({
            key: "battle-alert-permission",
            title: "SOUND-ONLY BATTLE ALERTS",
            message:
              currentPermission === "denied"
                ? "Browser notifications are blocked; beep/TTS alerts will still play while this tab stays open."
                : "Desktop notifications are unavailable; beep/TTS alerts will still play while this tab stays open.",
            variant: "warning",
          });
        }

        const state = resolveBattleWatchState(latest?.warMap, battlefieldId);
        if (!state || state === "ended") return;
        if (watchesRef.current.some((watch) => watch.battlefieldId === battlefieldId)) {
          return;
        }

        let pushWatch = false;
        let watchState: BattleWatchState = state;
        if (pushSupported() && currentPermission === "granted") {
          try {
            const config = await fetchPushConfig();
            if (config.enabled && config.publicKey) {
              const subscription = await ensurePushSubscription(config.publicKey);
              const json = subscription.toJSON();
              const p256dh = json.keys?.p256dh;
              const auth = json.keys?.auth;
              if (!p256dh || !auth) {
                throw new Error("Push subscription is missing encryption keys.");
              }
              const subscribed = await subscribePush({
                endpoint: subscription.endpoint,
                keys: { p256dh, auth },
                battlefieldId,
                battlefieldName: name,
                warId: latest?.wars?.[0]?.id ?? null,
              });
              pushWatch = true;
              if (
                subscribed.state === "starting" ||
                subscribed.state === "running" ||
                subscribed.state === "ending"
              ) {
                watchState = subscribed.state;
              }
            } else {
              notify({
                key: "battle-alert-push-disabled",
                title: "TAB-ONLY BATTLE ALERTS",
                message:
                  "Background push is not configured on the server; alerts will only fire while this tab is open.",
                variant: "warning",
              });
            }
          } catch (error) {
            console.warn("Background push unavailable; using tab-only battle alerts", error);
            notify({
              key: "battle-alert-push-failed",
              title: "TAB-ONLY BATTLE ALERTS ENABLED",
              message: `Background push could not start (${error instanceof Error ? error.message : "push service error"}). Notifications and the ping still work while this tab stays open.`,
              variant: "warning",
            });
          }
        } else if (currentPermission === "granted" && !pushSupported()) {
          notify({
            key: "battle-alert-push-unsupported",
            title: "TAB-ONLY BATTLE ALERTS",
            message:
              "Background push is not supported in this browser; alerts will only fire while this tab is open.",
            variant: "warning",
          });
        }

        const watch: WatchedBattle = {
          battlefieldId,
          name,
          warId: latest?.wars?.[0]?.id ?? null,
          state: watchState,
          push: pushWatch,
          auto: false,
          enabledAt: Date.now(),
        };
        const currentWatches = watchesRef.current;
        const existingNow = currentWatches.find(
          (entry) => entry.battlefieldId === battlefieldId,
        );
        if (existingNow) {
          // Auto-watch may have subscribed the same battle while this request was
          // awaiting permission/push setup; keep a single deduplicated entry.
          commitWatches(
            currentWatches.map((entry) =>
              entry.battlefieldId === battlefieldId
                ? {
                    ...entry,
                    name: entry.name || name,
                    warId: entry.warId ?? watch.warId,
                    state: entry.push ? entry.state : watch.state,
                    push: entry.push || pushWatch,
                  }
                : entry,
            ),
          );
          return;
        }
        commitWatches([...currentWatches, watch].slice(-MAX_WATCHES));
      } finally {
        pendingTogglesRef.current.delete(battlefieldId);
      }
    },
    [commitWatches, latest, notify],
  );

  const toggleAutoWatchAll = useCallback(async () => {
    if (autoWatchAllRef.current) {
      autoWatchAllRef.current = false;
      setAutoWatchAll(false);
      writeStoredAutoWatchAll(false);
      return;
    }
    primeAlertAudio();
    void requestPersistentStorage();
    let currentPermission: BrowserNotificationPermission = readPermission();
    if (currentPermission === "default" && "Notification" in window) {
      try {
        currentPermission = await Notification.requestPermission();
      } catch {
        currentPermission = readPermission();
      }
    }
    setPermission(currentPermission);
    if (currentPermission !== "granted") {
      notify({
        key: "battle-alert-permission",
        title: "SOUND-ONLY AUTO ALERTS",
        message:
          currentPermission === "denied"
            ? "Browser notifications are blocked; beep/TTS alerts will still play for watched battles while this tab stays open."
            : "Desktop notifications are unavailable; beep/TTS alerts will still play for watched battles while this tab stays open.",
        variant: "warning",
      });
    }
    pushRetryAfterRef.current = 0;
    if (pushSupported() && currentPermission === "granted") {
      try {
        const config = await fetchPushConfig();
        if (config.enabled && config.publicKey) {
          await ensurePushSubscription(config.publicKey);
        } else {
          notify({
            key: "battle-alert-push-disabled",
            title: "TAB-ONLY AUTO ALERTS",
            message:
              "Background push is not configured on the server; alerts will only fire while this tab is open.",
            variant: "warning",
          });
        }
      } catch (error) {
        console.warn("Background push unavailable; using tab-only auto alerts", error);
        notify({
          key: "battle-alert-push-failed",
          title: "TAB-ONLY AUTO ALERTS ENABLED",
          message: `Background push could not start (${error instanceof Error ? error.message : "push service error"}). Automatic notifications and the ping still work while this tab stays open.`,
          variant: "warning",
        });
      }
    } else if (currentPermission === "granted" && !pushSupported()) {
      notify({
        key: "battle-alert-push-unsupported",
        title: "TAB-ONLY AUTO ALERTS",
        message:
          "Background push is not supported in this browser; alerts will only fire while this tab is open.",
        variant: "warning",
      });
    }
    autoWatchAllRef.current = true;
    setAutoWatchAll(true);
    writeStoredAutoWatchAll(true);
  }, [notify]);

  const value = useMemo<BattleAlertsContextValue>(
    () => ({
      permission,
      watches,
      autoWatchAll,
      alertSettings,
      updateAlertSettings,
      testAlertSound,
      testAlertSpeech,
      isWatching,
      stateFor,
      toggleWatch,
      toggleAutoWatchAll,
    }),
    [
      alertSettings,
      autoWatchAll,
      isWatching,
      permission,
      stateFor,
      testAlertSound,
      testAlertSpeech,
      toggleAutoWatchAll,
      toggleWatch,
      updateAlertSettings,
      watches,
    ],
  );

  return (
    <BattleAlertsContext.Provider value={value}>{children}</BattleAlertsContext.Provider>
  );
}

export function useBattleAlerts(): BattleAlertsContextValue {
  const context = useContext(BattleAlertsContext);
  if (!context) {
    throw new Error("useBattleAlerts must be used inside BattleAlertsProvider");
  }
  return context;
}
