import { getCachedSpeech, putCachedSpeech } from "@/lib/ttsAudioCache";
import { toSpeechText } from "@/lib/pronunciation";

export type KokoroDevice = "webgpu" | "wasm";

export interface KokoroVoiceOption {
  id: string;
  label: string;
}

export const KOKORO_VOICES: KokoroVoiceOption[] = [
  { id: "af_heart", label: "Heart (US female, A)" },
  { id: "af_bella", label: "Bella (US female, A-)" },
  { id: "af_nicole", label: "Nicole (US female, B-)" },
  { id: "af_aoede", label: "Aoede (US female, C+)" },
  { id: "af_kore", label: "Kore (US female, C+)" },
  { id: "af_sarah", label: "Sarah (US female, C+)" },
  { id: "af_nova", label: "Nova (US female, C)" },
  { id: "af_alloy", label: "Alloy (US female, C)" },
  { id: "af_sky", label: "Sky (US female, C-)" },
  { id: "am_fenrir", label: "Fenrir (US male, C+)" },
  { id: "am_michael", label: "Michael (US male, C+)" },
  { id: "am_puck", label: "Puck (US male, C+)" },
  { id: "am_onyx", label: "Onyx (US male, C)" },
  { id: "am_echo", label: "Echo (US male, D)" },
  { id: "am_eric", label: "Eric (US male, D)" },
  { id: "am_liam", label: "Liam (US male, D)" },
  { id: "bf_emma", label: "Emma (UK female, B-)" },
  { id: "bf_isabella", label: "Isabella (UK female, C)" },
  { id: "bm_george", label: "George (UK male, C)" },
  { id: "bm_fable", label: "Fable (UK male, C)" },
  { id: "bm_lewis", label: "Lewis (UK male, D+)" },
  { id: "bf_alice", label: "Alice (UK female, D)" },
  { id: "bf_lily", label: "Lily (UK female, D)" },
  { id: "bm_daniel", label: "Daniel (UK male, D)" },
];

export const DEFAULT_KOKORO_VOICE = "af_heart";
export const KOKORO_MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

export interface KokoroStatus {
  state: "idle" | "loading" | "ready" | "error";
  progress: number | null;
  device: KokoroDevice | null;
  message: string | null;
}

type KokoroTtsInstance = import("kokoro-js").KokoroTTS;

let status: KokoroStatus = {
  state: "idle",
  progress: null,
  device: null,
  message: null,
};
const statusListeners = new Set<(next: KokoroStatus) => void>();

function setStatus(next: KokoroStatus) {
  status = next;
  for (const listener of statusListeners) listener(status);
}

export function getKokoroStatus(): KokoroStatus {
  return status;
}

export function subscribeKokoroStatus(listener: (next: KokoroStatus) => void): () => void {
  statusListeners.add(listener);
  listener(status);
  return () => {
    statusListeners.delete(listener);
  };
}

function webGpuAvailable(): boolean {
  return (
    typeof navigator !== "undefined" &&
    "gpu" in navigator &&
    Boolean((navigator as Navigator & { gpu?: unknown }).gpu)
  );
}

function normalizeKokoroVoice(voice: string): string {
  return KOKORO_VOICES.some((option) => option.id === voice) ? voice : DEFAULT_KOKORO_VOICE;
}

let enginePromise: Promise<{ tts: KokoroTtsInstance; device: KokoroDevice }> | null = null;

export function ensureKokoroLoaded(): Promise<{ tts: KokoroTtsInstance; device: KokoroDevice }> {
  if (enginePromise) return enginePromise;
  setStatus({
    state: "loading",
    progress: null,
    device: null,
    message: "Loading Kokoro model...",
  });
  enginePromise = (async () => {
    const kokoroUrl = new URL("/kokoro/kokoro.web.js", window.location.origin).href;
    const { KokoroTTS, env } = (await import(
      /* @vite-ignore */ kokoroUrl
    )) as typeof import("kokoro-js");
    // Serve ONNX Runtime Web's JS/WASM from our own origin instead of the
    // library's default jsDelivr CDN (keeps CSP strict and offline-capable).
    if (typeof window !== "undefined") {
      env.wasmPaths = new URL("/ort/", window.location.origin).href;
    }
    const progressCallback = (progress: {
      status?: string;
      loaded?: number;
      total?: number;
      file?: string;
    }) => {
      if (progress.status === "progress" && progress.total && progress.loaded) {
        const percent = Math.max(
          0,
          Math.min(100, Math.round((progress.loaded / progress.total) * 100)),
        );
        setStatus({
          state: "loading",
          progress: percent,
          device: null,
          message: progress.file
            ? `Downloading ${progress.file} (${percent}%)`
            : `Loading Kokoro (${percent}%)`,
        });
      }
    };

    if (webGpuAvailable()) {
      try {
        const tts = await KokoroTTS.from_pretrained(KOKORO_MODEL_ID, {
          dtype: "fp32",
          device: "webgpu",
          progress_callback: progressCallback,
        });
        setStatus({
          state: "ready",
          progress: 100,
          device: "webgpu",
          message: "Kokoro ready (WebGPU)",
        });
        return { tts, device: "webgpu" as const };
      } catch (error) {
        console.warn("Kokoro WebGPU failed; falling back to WASM", error);
      }
    }

    const tts = await KokoroTTS.from_pretrained(KOKORO_MODEL_ID, {
      dtype: "q8",
      device: "wasm",
      progress_callback: progressCallback,
    });
    setStatus({
      state: "ready",
      progress: 100,
      device: "wasm",
      message: "Kokoro ready (WASM fallback)",
    });
    return { tts, device: "wasm" as const };
  })().catch((error) => {
    enginePromise = null;
    setStatus({
      state: "error",
      progress: null,
      device: null,
      message: error instanceof Error ? error.message : "Kokoro failed to load",
    });
    throw error;
  });
  return enginePromise;
}

export function preloadKokoro(): Promise<void> {
  return ensureKokoroLoaded()
    .then(() => {})
    .catch(() => {});
}

let currentAudio: HTMLAudioElement | null = null;
let currentAudioUrl: string | null = null;
let currentSource: AudioBufferSourceNode | null = null;
let kokoroAudioContext: AudioContext | null = null;

function getKokoroAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtor = window.AudioContext;
  if (!AudioCtor) return null;
  try {
    if (!kokoroAudioContext) kokoroAudioContext = new AudioCtor();
    return kokoroAudioContext;
  } catch {
    return null;
  }
}

function stopCurrentAudio() {
  if (currentSource) {
    try {
      currentSource.onended = null;
      currentSource.stop();
    } catch {
      // already stopped
    }
    currentSource = null;
  }
  if (currentAudio) {
    try {
      currentAudio.pause();
    } catch {
      // ignore
    }
    currentAudio = null;
  }
  if (currentAudioUrl) {
    URL.revokeObjectURL(currentAudioUrl);
    currentAudioUrl = null;
  }
}

async function synthesizeKokoro(text: string, voice: string, rate: number): Promise<Blob> {
  const speechText = toSpeechText(text);
  const voiceId = normalizeKokoroVoice(voice);
  const key = `kokoro:v1:${voiceId}:${rate.toFixed(2)}:${speechText}`;
  const cached = await getCachedSpeech(key);
  if (cached) return cached;
  const { tts } = await ensureKokoroLoaded();
  const audio = await tts.generate(speechText, {
    voice: voiceId as Parameters<KokoroTtsInstance["generate"]>[1] extends infer O
      ? O extends { voice?: infer V }
        ? V
        : never
      : never,
    speed: rate,
  });
  const blob = audio.toBlob();
  await putCachedSpeech(key, blob);
  return blob;
}

export async function playKokoroSpeech(
  text: string,
  voice: string,
  rate: number,
  volume = 1,
): Promise<void> {
  if (typeof window === "undefined") {
    throw new Error("Audio playback is unavailable");
  }
  const safeVolume = Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : 1));
  const blob = await synthesizeKokoro(text, voice, rate);
  stopCurrentAudio();

  // Web Audio playback lets us boost loudness beyond HTMLAudioElement's
  // max volume of 1.0, using a compressor to avoid hard clipping.
  const ctx = getKokoroAudioContext();
  if (ctx) {
    try {
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }
      const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
      stopCurrentAudio();
      // Apply a soft-saturating loudness boost to the decoded PCM instead of
      // relying on HTMLAudioElement's 1.0 volume ceiling or a compressor
      // without makeup gain. tanh keeps peaks below full scale while raising
      // perceived loudness substantially at higher volume settings.
      const drive = safeVolume * 3.2;
      const processed = ctx.createBuffer(
        buffer.numberOfChannels,
        buffer.length,
        buffer.sampleRate,
      );
      for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
        const input = buffer.getChannelData(channel);
        const output = processed.getChannelData(channel);
        for (let i = 0; i < input.length; i += 1) {
          output[i] = Math.tanh(input[i] * drive) * 0.98;
        }
      }
      const source = ctx.createBufferSource();
      source.buffer = processed;
      source.connect(ctx.destination);
      source.onended = () => {
        if (currentSource === source) currentSource = null;
      };
      currentSource = source;
      source.start();
      return;
    } catch (error) {
      console.warn("Web Audio playback failed; falling back to HTMLAudioElement", error);
      stopCurrentAudio();
    }
  }

  if (typeof Audio === "undefined") {
    throw new Error("Audio playback is unavailable");
  }
  const url = URL.createObjectURL(blob);
  currentAudioUrl = url;
  const audio = new Audio(url);
  audio.volume = safeVolume;
  currentAudio = audio;
  const cleanup = () => {
    if (currentAudio === audio) currentAudio = null;
    if (currentAudioUrl === url) {
      URL.revokeObjectURL(url);
      currentAudioUrl = null;
    } else {
      URL.revokeObjectURL(url);
    }
  };
  audio.addEventListener("ended", cleanup, { once: true });
  audio.addEventListener("error", cleanup, { once: true });
  try {
    await audio.play();
  } catch (error) {
    cleanup();
    throw error;
  }
}

export function stopKokoroSpeech() {
  stopCurrentAudio();
}
