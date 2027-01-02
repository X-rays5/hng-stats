import type { Palette } from "@/lib/colors";
import type { WarMapHistoryFrame } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { buildTerritoryGeometry } from "@/lib/territoryGeometry";
import {
  BATTLEFIELDS_BY_ID,
  BATTLE_MARKER_COLOR,
  CAPITAL_IDS,
  LIVE_ACTION_COLOR,
  MAP_DATA,
  MAP_SIZE,
  PLAYBACK_BATTLEFIELDS,
  SKIRMISH_COLOR,
  buildActionGames,
  buildConnectionPaths,
  buildOwnerByBattlefield,
  buildSkirmishRows,
  factionColor,
} from "@/lib/warMap";

export const GIF_EXPORT_SIZE = 1080;
export const VIDEO_EXPORT_SIZE = 2160;
export const PNG_EXPORT_SIZE = 2160;
const FINAL_FRAME_HOLD_MS = 1800;
const MONO_FONT = '"JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace';

export interface ExportWarMapGifOptions {
  warId: string;
  frames: WarMapHistoryFrame[];
  palette: Palette;
  frameDelayMs: number;
  size?: number;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

export interface ExportWarMapVideoResult {
  blob: Blob;
  ext: "mp4" | "webm";
}

interface ThemeColors {
  surface: string;
  borderHard: string;
  text: string;
  shadowHard: string;
}

function readThemeColors(): ThemeColors {
  const styles = getComputedStyle(document.documentElement);
  return {
    surface: styles.getPropertyValue("--surface").trim() || "#161b22",
    borderHard: styles.getPropertyValue("--border-hard").trim() || "#000000",
    text: styles.getPropertyValue("--text").trim() || "#f5f5f5",
    shadowHard: styles.getPropertyValue("--shadow-hard").trim() || "#000000",
  };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load map asset: ${src}`));
    img.src = src;
  });
}

function drawBadge(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  alignRight: boolean,
  theme: ThemeColors,
  size: number,
) {
  const fontSize = Math.max(10, Math.round(size * 0.017));
  ctx.save();
  ctx.font = `900 ${fontSize}px ${MONO_FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";

  const paddingX = Math.round(size * 0.014);
  const boxHeight = Math.round(fontSize * 2.1);
  const textWidth = ctx.measureText(text).width;
  const boxWidth = Math.ceil(textWidth + paddingX * 2);
  const boxX = alignRight ? x - boxWidth : x;
  const borderWidth = Math.max(2, Math.round(size * 0.0028));
  const shadowOffset = Math.max(2, Math.round(size * 0.0028));

  ctx.fillStyle = theme.shadowHard;
  ctx.fillRect(boxX + shadowOffset, y + shadowOffset, boxWidth, boxHeight);

  ctx.fillStyle = theme.surface;
  ctx.fillRect(boxX, y, boxWidth, boxHeight);

  ctx.lineWidth = borderWidth;
  ctx.strokeStyle = theme.borderHard;
  ctx.strokeRect(boxX, y, boxWidth, boxHeight);

  ctx.fillStyle = theme.text;
  ctx.fillText(text, boxX + paddingX, y + boxHeight / 2 + 0.5);
  ctx.restore();
}

function drawCross(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  strokeStyle: string,
  lineWidth: number,
) {
  ctx.beginPath();
  ctx.moveTo(x - radius, y - radius);
  ctx.lineTo(x + radius, y + radius);
  ctx.moveTo(x + radius, y - radius);
  ctx.lineTo(x - radius, y + radius);
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.stroke();
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createYielder(intervalMs = 16) {
  let lastYield = performance.now();
  return async () => {
    const now = performance.now();
    if (now - lastYield >= intervalMs) {
      await yieldToMain();
      lastYield = performance.now();
    }
  };
}

function createPrerenderedCanvas(img: HTMLImageElement, size: number): HTMLCanvasElement {
  const offscreen = document.createElement("canvas");
  offscreen.width = size;
  offscreen.height = size;
  const offCtx = offscreen.getContext("2d");
  if (offCtx) {
    offCtx.imageSmoothingEnabled = true;
    offCtx.imageSmoothingQuality = "high";
    offCtx.drawImage(img, 0, 0, size, size);
  }
  return offscreen;
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException("Export cancelled", "AbortError");
  }
}

interface WarMapCanvasRenderer {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  size: number;
  renderFrame: (frame: WarMapHistoryFrame, index: number, total: number) => void;
}

async function createWarMapRenderer(
  palette: Palette,
  size: number,
  willReadFrequently: boolean,
  signal?: AbortSignal,
): Promise<WarMapCanvasRenderer> {
  const [backgroundImg, waterImg] = await Promise.all([
    loadImage("/warmap-background.webp"),
    loadImage("/warmap-water.webp"),
  ]);

  throwIfAborted(signal);

  const backgroundCanvas = createPrerenderedCanvas(backgroundImg, size);
  const waterCanvas = createPrerenderedCanvas(waterImg, size);

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently });
  if (!ctx) {
    throw new Error("Canvas 2D context is unavailable.");
  }

  const theme = readThemeColors();
  const { cellPaths, coveragePath } = buildTerritoryGeometry(PLAYBACK_BATTLEFIELDS);
  const coveragePath2D = new Path2D(coveragePath);
  const cellPath2Ds = cellPaths.map((d) => new Path2D(d));

  const scale = size / MAP_SIZE;
  const markerScale = 1;
  const badgeMargin = Math.round(size * 0.018);

  const renderFrame = (frame: WarMapHistoryFrame, i: number, total: number) => {
    const frameMap = frame.warMap;
    const ownerByBattlefield = buildOwnerByBattlefield(undefined, frameMap);
    const skirmishRows = buildSkirmishRows(frameMap?.skirmishes, PLAYBACK_BATTLEFIELDS);
    const connectionPaths = buildConnectionPaths({
      battlefields: PLAYBACK_BATTLEFIELDS,
      supplyLines: frameMap?.supplyLines,
      skirmishRows,
      ownerByBattlefield,
    });
    const activeBattles = new Set(frameMap?.activeBattles ?? []);
    const actionGames = buildActionGames(frameMap?.actionGames);
    const activeBattleMarkers = [...activeBattles]
      .map((id) => BATTLEFIELDS_BY_ID.get(id))
      .filter((bf): bf is NonNullable<typeof bf> => Boolean(bf) && !CAPITAL_IDS.has(bf!.id));

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#0f1a21";
    ctx.fillRect(0, 0, size, size);

    ctx.scale(scale, scale);

    // Base map image (pre-scaled once at export resolution)
    ctx.drawImage(backgroundCanvas, 0, 0, MAP_SIZE, MAP_SIZE);

    // Territory Voronoi overlay
    ctx.save();
    ctx.globalAlpha = 0.2;
    ctx.clip(coveragePath2D);
    ctx.strokeStyle = "rgba(0,0,0,0.16)";
    ctx.lineWidth = 0.7;
    for (let j = 0; j < PLAYBACK_BATTLEFIELDS.length; j++) {
      const bf = PLAYBACK_BATTLEFIELDS[j];
      ctx.fillStyle = factionColor(palette, ownerByBattlefield.get(bf.id) ?? 0);
      ctx.fill(cellPath2Ds[j]);
      ctx.stroke(cellPath2Ds[j]);
    }
    ctx.restore();

    // Water overlay (pre-scaled once at export resolution)
    ctx.drawImage(waterCanvas, 0, 0, MAP_SIZE, MAP_SIZE);

    // Connections layer
    for (const connection of connectionPaths) {
      const isSkirmish = connection.state === "skirmish";
      const isContested = connection.state === "contested";
      const stroke = isSkirmish
        ? SKIRMISH_COLOR
        : isContested
          ? palette.neutral
          : connection.owner === 0
            ? palette.neutral
            : factionColor(palette, connection.owner);
      ctx.save();
      ctx.globalAlpha = isSkirmish
        ? 0.95
        : isContested
          ? 0.55
          : connection.owner === 0
            ? 0.8
            : 0.55;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = (isSkirmish ? 2.7 : isContested ? 1.7 : 2) * markerScale;
      ctx.lineCap = "round";
      if (isContested) {
        ctx.setLineDash([5 * markerScale, 4 * markerScale]);
      }
      ctx.stroke(new Path2D(connection.path));
      ctx.restore();
    }

    // City dots layer
    for (const bf of PLAYBACK_BATTLEFIELDS) {
      if (CAPITAL_IDS.has(bf.id)) continue;
      const owner = ownerByBattlefield.get(bf.id) ?? 0;
      ctx.beginPath();
      ctx.arc(bf.x, bf.y, 2.2 * markerScale, 0, Math.PI * 2);
      ctx.fillStyle = factionColor(palette, owner);
      ctx.fill();
      ctx.strokeStyle = "rgba(0,0,0,0.38)";
      ctx.lineWidth = 0.6 * markerScale;
      ctx.stroke();
    }

    // Skirmish layer
    for (const skirmish of skirmishRows) {
      const running = skirmish.players > 0;
      const actionColor = skirmish.ending ? BATTLE_MARKER_COLOR : LIVE_ACTION_COLOR;

      if (running) {
        ctx.save();
        ctx.globalAlpha = 0.45;
        ctx.beginPath();
        ctx.arc(skirmish.x, skirmish.y, 17 * markerScale, 0, Math.PI * 2);
        ctx.fillStyle = actionColor;
        ctx.fill();
        ctx.restore();

        ctx.beginPath();
        ctx.arc(skirmish.x, skirmish.y, 11.5 * markerScale, 0, Math.PI * 2);
        ctx.strokeStyle = actionColor;
        ctx.lineWidth = 2.4 * markerScale;
        ctx.stroke();
      }

      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.arc(skirmish.x, skirmish.y, 9 * markerScale, 0, Math.PI * 2);
      ctx.fillStyle = SKIRMISH_COLOR;
      ctx.fill();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(skirmish.x, skirmish.y, 6.25 * markerScale, 0, Math.PI * 2);
      ctx.fillStyle = SKIRMISH_COLOR;
      ctx.fill();

      drawCross(ctx, skirmish.x, skirmish.y, 2.9 * markerScale, "#0b0b0b", 2.4 * markerScale);
      drawCross(ctx, skirmish.x, skirmish.y, 2.9 * markerScale, SKIRMISH_COLOR, 1.25 * markerScale);

      if (running) {
        const label = `${skirmish.ending ? "ENDING" : "LIVE"} ${skirmish.players}`;
        ctx.save();
        ctx.font = `900 ${13 * markerScale}px ${MONO_FONT}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "alphabetic";
        ctx.lineJoin = "round";
        ctx.lineWidth = 3.5 * markerScale;
        ctx.strokeStyle = "#000000";
        ctx.strokeText(label, skirmish.x, skirmish.y - 18 * markerScale);
        ctx.fillStyle = actionColor;
        ctx.fillText(label, skirmish.x, skirmish.y - 18 * markerScale);
        ctx.restore();
      }
    }

    // Capitals layer
    for (const capital of MAP_DATA.capitals) {
      const bf = BATTLEFIELDS_BY_ID.get(capital.battlefieldId);
      if (!bf) continue;
      const owner = ownerByBattlefield.get(capital.battlefieldId) ?? 0;
      const inBattle = activeBattles.has(capital.battlefieldId);
      const actionGame = actionGames.get(capital.battlefieldId);
      const baseRadius = 11 * markerScale * (inBattle ? 1.12 : 1);

      if (actionGame) {
        ctx.save();
        ctx.globalAlpha = 0.45;
        ctx.beginPath();
        ctx.arc(bf.x, bf.y, baseRadius + 8 * markerScale, 0, Math.PI * 2);
        ctx.fillStyle = LIVE_ACTION_COLOR;
        ctx.fill();
        ctx.restore();
      }

      ctx.beginPath();
      ctx.arc(bf.x, bf.y, baseRadius, 0, Math.PI * 2);
      ctx.fillStyle = factionColor(palette, owner);
      ctx.fill();
      ctx.strokeStyle = actionGame ? LIVE_ACTION_COLOR : inBattle ? BATTLE_MARKER_COLOR : "#0b0b0b";
      ctx.lineWidth = (inBattle || actionGame ? 3 : 2.2) * markerScale;
      ctx.stroke();

      if (inBattle) {
        ctx.beginPath();
        ctx.arc(bf.x, bf.y, baseRadius + 5.5 * markerScale, 0, Math.PI * 2);
        ctx.strokeStyle = "#ffd400";
        ctx.lineWidth = 2.6 * markerScale;
        ctx.stroke();
      }

      if (actionGame) {
        ctx.beginPath();
        ctx.arc(bf.x, bf.y, baseRadius + 4.5 * markerScale, 0, Math.PI * 2);
        ctx.strokeStyle = LIVE_ACTION_COLOR;
        ctx.lineWidth = 2.2 * markerScale;
        ctx.stroke();
      }
    }

    // Active battle markers (non-capital)
    for (const bf of activeBattleMarkers) {
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.arc(bf.x, bf.y, 14 * markerScale, 0, Math.PI * 2);
      ctx.fillStyle = BATTLE_MARKER_COLOR;
      ctx.fill();
      ctx.restore();

      const r = 8 * markerScale;
      ctx.beginPath();
      ctx.moveTo(bf.x, bf.y - r);
      ctx.lineTo(bf.x + r, bf.y);
      ctx.lineTo(bf.x, bf.y + r);
      ctx.lineTo(bf.x - r, bf.y);
      ctx.closePath();
      ctx.fillStyle = BATTLE_MARKER_COLOR;
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2 * markerScale;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(bf.x, bf.y, 2.4 * markerScale, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
    }

    // Action game rings (non-capital)
    for (const [battlefieldId, game] of actionGames.entries()) {
      const bf = BATTLEFIELDS_BY_ID.get(battlefieldId);
      if (!bf || CAPITAL_IDS.has(battlefieldId)) continue;
      ctx.beginPath();
      ctx.arc(bf.x, bf.y, 14 * markerScale, 0, Math.PI * 2);
      ctx.strokeStyle = game.ending ? BATTLE_MARKER_COLOR : LIVE_ACTION_COLOR;
      ctx.lineWidth = 3 * markerScale;
      ctx.stroke();
    }

    // Capital labels
    for (const capital of MAP_DATA.capitals) {
      const bf = BATTLEFIELDS_BY_ID.get(capital.battlefieldId);
      if (!bf) continue;
      const capitalInBattle = activeBattles.has(capital.battlefieldId);

      ctx.save();
      ctx.font = `800 ${19 * markerScale}px ${MONO_FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      ctx.lineJoin = "round";
      ctx.lineWidth = 3.5 * markerScale;
      ctx.strokeStyle = "#000000";
      ctx.strokeText(capital.name, bf.x, bf.y - 17 * markerScale);
      ctx.fillStyle = capitalInBattle ? "#ffd400" : "#ffffff";
      ctx.fillText(capital.name, bf.x, bf.y - 17 * markerScale);

      if (capitalInBattle) {
        ctx.font = `900 ${11 * markerScale}px ${MONO_FONT}`;
        ctx.lineWidth = 3 * markerScale;
        ctx.strokeText("CAPITAL BATTLE", bf.x, bf.y + 27 * markerScale);
        ctx.fillStyle = "#ffd400";
        ctx.fillText("CAPITAL BATTLE", bf.x, bf.y + 27 * markerScale);
      }
      ctx.restore();
    }

    ctx.restore();

    // Timestamp & frame counter badges in canvas space
    drawBadge(
      ctx,
      formatDateTime(frame.capturedAt).toUpperCase(),
      size - badgeMargin,
      badgeMargin,
      true,
      theme,
      size,
    );
    drawBadge(ctx, `${i + 1}/${total}`, badgeMargin, badgeMargin, false, theme, size);
  };

  return { canvas, ctx, size, renderFrame };
}

async function encodeGifWithWorkers(
  renderer: WarMapCanvasRenderer,
  frames: WarMapHistoryFrame[],
  frameDelayMs: number,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  const { GIFEncoder } = await import("gifenc");
  const total = frames.length;
  const size = renderer.size;
  const gif = GIFEncoder();

  const concurrency = Math.max(
    1,
    Math.min(4, (typeof navigator !== "undefined" ? navigator.hardwareConcurrency : 2) || 2, total),
  );

  type EncodedFrame = {
    palette: number[][];
    indexed: Uint8Array;
  };

  const workers: Worker[] = [];
  const idleWorkers: Worker[] = [];
  const completed = new Map<number, EncodedFrame>();
  let nextToRender = 0;
  let nextToWrite = 0;
  let doneCount = 0;
  let failed: unknown = null;
  let resolveAll!: () => void;
  let rejectAll!: (err: unknown) => void;

  const finished = new Promise<void>((resolve, reject) => {
    resolveAll = resolve;
    rejectAll = reject;
  });

  const cleanup = () => {
    for (const worker of workers) {
      worker.terminate();
    }
    workers.length = 0;
    idleWorkers.length = 0;
    signal?.removeEventListener("abort", onAbort);
  };

  const fail = (err: unknown) => {
    if (failed !== null) return;
    failed = err;
    cleanup();
    rejectAll(err);
  };

  const onAbort = () => {
    fail(new DOMException("Export cancelled", "AbortError"));
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const flushOrdered = () => {
    while (completed.has(nextToWrite)) {
      const encoded = completed.get(nextToWrite)!;
      completed.delete(nextToWrite);
      const delay =
        nextToWrite === total - 1 ? Math.max(frameDelayMs, FINAL_FRAME_HOLD_MS) : frameDelayMs;
      gif.writeFrame(encoded.indexed, size, size, {
        palette: encoded.palette,
        delay,
        repeat: nextToWrite === 0 ? 0 : undefined,
      });
      nextToWrite++;
    }
  };

  const dispatchNext = () => {
    if (failed !== null) return;
    while (idleWorkers.length > 0 && nextToRender < total) {
      if (signal?.aborted) {
        onAbort();
        return;
      }
      const worker = idleWorkers.pop()!;
      const frameIndex = nextToRender++;
      renderer.renderFrame(frames[frameIndex], frameIndex, total);
      const imageData = renderer.ctx.getImageData(0, 0, size, size);
      const buffer = imageData.data.buffer as ArrayBuffer;
      worker.postMessage({ frameIndex, buffer }, [buffer]);
    }
  };

  for (let w = 0; w < concurrency; w++) {
    const worker = new Worker(new URL("./warMapGifWorker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (
      event: MessageEvent<{ frameIndex: number; palette: number[][]; indexed: ArrayBuffer }>,
    ) => {
      if (failed !== null) return;
      const { frameIndex, palette: framePalette, indexed } = event.data;
      completed.set(frameIndex, {
        palette: framePalette,
        indexed: new Uint8Array(indexed),
      });
      idleWorkers.push(worker);
      flushOrdered();
      doneCount++;
      onProgress?.(doneCount, total);
      if (nextToWrite === total) {
        cleanup();
        resolveAll();
        return;
      }
      dispatchNext();
    };
    worker.onerror = (event) => {
      fail(new Error(event.message || "GIF worker failed."));
    };
    workers.push(worker);
    idleWorkers.push(worker);
  }

  dispatchNext();
  await finished;

  gif.finish();
  const bytes = gif.bytes();
  return new Blob(
    [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
    { type: "image/gif" },
  );
}

export async function exportWarMapGif({
  frames,
  palette,
  frameDelayMs,
  size = GIF_EXPORT_SIZE,
  onProgress,
  signal,
}: ExportWarMapGifOptions): Promise<Blob> {
  if (frames.length === 0) {
    throw new Error("No war map frames available to export.");
  }

  throwIfAborted(signal);

  const renderer = await createWarMapRenderer(palette, size, true, signal);
  throwIfAborted(signal);

  if (typeof Worker !== "undefined") {
    return encodeGifWithWorkers(renderer, frames, frameDelayMs, onProgress, signal);
  }

  const { GIFEncoder, quantize, applyPalette } = await import("gifenc");
  const gif = GIFEncoder();
  const total = frames.length;
  const maybeYield = createYielder();

  for (let i = 0; i < total; i++) {
    throwIfAborted(signal);

    renderer.renderFrame(frames[i], i, total);

    const { data } = renderer.ctx.getImageData(0, 0, size, size);
    const framePalette = quantize(data, 256, { format: "rgb565" });
    const indexed = applyPalette(data, framePalette, "rgb565");
    const delay = i === total - 1 ? Math.max(frameDelayMs, FINAL_FRAME_HOLD_MS) : frameDelayMs;

    gif.writeFrame(indexed, size, size, {
      palette: framePalette,
      delay,
      repeat: i === 0 ? 0 : undefined,
    });

    onProgress?.(i + 1, total);

    if (i < total - 1) {
      await maybeYield();
    }
  }

  gif.finish();
  const bytes = gif.bytes();
  return new Blob(
    [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
    {
      type: "image/gif",
    },
  );
}

async function exportWarMapVideoMediaRecorder(
  renderer: WarMapCanvasRenderer,
  frames: WarMapHistoryFrame[],
  frameDelayMs: number,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<ExportWarMapVideoResult> {
  if (typeof MediaRecorder === "undefined" || typeof renderer.canvas.captureStream !== "function") {
    throw new Error("Video export is not supported in this browser.");
  }
  const candidates: Array<{ mimeType: string; ext: "mp4" | "webm" }> = [
    { mimeType: "video/mp4;codecs=avc1.42E01E", ext: "mp4" },
    { mimeType: "video/mp4", ext: "mp4" },
    { mimeType: "video/webm;codecs=vp9", ext: "webm" },
    { mimeType: "video/webm;codecs=vp8", ext: "webm" },
    { mimeType: "video/webm", ext: "webm" },
  ];
  const selected = candidates.find((c) => MediaRecorder.isTypeSupported(c.mimeType));
  if (!selected) {
    throw new Error("No supported video codec available in this browser.");
  }

  const stream = renderer.canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
  const recorder = new MediaRecorder(stream, {
    mimeType: selected.mimeType,
    videoBitsPerSecond: 20_000_000,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) chunks.push(event.data);
  };
  const stopped = new Promise<Blob>((resolve, reject) => {
    recorder.onerror = () => reject(new Error("Video recording failed."));
    recorder.onstop = () => resolve(new Blob(chunks, { type: selected.mimeType }));
  });

  const total = frames.length;
  recorder.start();
  try {
    for (let i = 0; i < total; i++) {
      throwIfAborted(signal);
      renderer.renderFrame(frames[i], i, total);
      track?.requestFrame?.();
      onProgress?.(i + 1, total);
      const delay = i === total - 1 ? Math.max(frameDelayMs, FINAL_FRAME_HOLD_MS) : frameDelayMs;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, delay);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new DOMException("Export cancelled", "AbortError"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
  } finally {
    if (recorder.state !== "inactive") {
      recorder.stop();
    }
    stream.getTracks().forEach((t) => t.stop());
  }

  const blob = await stopped;
  throwIfAborted(signal);
  return { blob, ext: selected.ext };
}

export async function exportWarMapVideo({
  frames,
  palette,
  frameDelayMs,
  size = VIDEO_EXPORT_SIZE,
  onProgress,
  signal,
}: ExportWarMapGifOptions): Promise<ExportWarMapVideoResult> {
  if (frames.length === 0) {
    throw new Error("No war map frames available to export.");
  }

  throwIfAborted(signal);

  const [renderer, mediabunny] = await Promise.all([
    createWarMapRenderer(palette, size, false, signal),
    import("mediabunny"),
  ]);

  throwIfAborted(signal);

  const { Output, Mp4OutputFormat, BufferTarget, CanvasSource, QUALITY_HIGH, canEncodeVideo } =
    mediabunny;

  const canEncodeAvc = await canEncodeVideo("avc", {
    width: size,
    height: size,
    bitrate: QUALITY_HIGH,
  }).catch(() => false);

  if (!canEncodeAvc) {
    return exportWarMapVideoMediaRecorder(renderer, frames, frameDelayMs, onProgress, signal);
  }

  const target = new BufferTarget();
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "in-memory" }),
    target,
  });

  const videoSource = new CanvasSource(renderer.canvas, {
    codec: "avc",
    bitrate: QUALITY_HIGH,
  });
  output.addVideoTrack(videoSource);

  await output.start();

  const total = frames.length;
  const maybeYield = createYielder();
  let timestampSec = 0;

  try {
    for (let i = 0; i < total; i++) {
      throwIfAborted(signal);

      renderer.renderFrame(frames[i], i, total);
      const delayMs = i === total - 1 ? Math.max(frameDelayMs, FINAL_FRAME_HOLD_MS) : frameDelayMs;
      const durationSec = Math.max(0.001, delayMs / 1000);

      await videoSource.add(timestampSec, durationSec, { keyFrame: i % 30 === 0 });
      timestampSec += durationSec;

      onProgress?.(i + 1, total);

      if (i < total - 1) {
        await maybeYield();
      }
    }

    videoSource.close();
    await output.finalize();
  } catch (err) {
    await output.cancel().catch(() => {});
    throw err;
  }

  throwIfAborted(signal);
  if (!target.buffer) {
    throw new Error("Video encoding produced an empty file.");
  }
  return {
    blob: new Blob([target.buffer], { type: "video/mp4" }),
    ext: "mp4",
  };
}

export interface ExportWarMapFramesZipOptions {
  frames: WarMapHistoryFrame[];
  palette: Palette;
  size?: number;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function frameImageName(index: number, total: number, capturedAt: number): string {
  const width = Math.max(4, String(total).length);
  const date = new Date(capturedAt);
  const stamp = Number.isFinite(date.getTime())
    ? `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
    : "unknown";
  return `frame-${String(index + 1).padStart(width, "0")}-${stamp}.png`;
}

export async function exportWarMapFramesZip({
  frames,
  palette,
  size = PNG_EXPORT_SIZE,
  onProgress,
  signal,
}: ExportWarMapFramesZipOptions): Promise<Blob> {
  if (frames.length === 0) {
    throw new Error("No war map frames available to export.");
  }

  throwIfAborted(signal);
  const renderer = await createWarMapRenderer(palette, size, false, signal);
  throwIfAborted(signal);

  const { downloadZip } = await import("client-zip");
  const total = frames.length;
  const maybeYield = createYielder();

  async function* entries() {
    for (let i = 0; i < total; i++) {
      throwIfAborted(signal);
      const frame = frames[i];
      renderer.renderFrame(frame, i, total);
      const pngBlob = await new Promise<Blob>((resolve, reject) => {
        renderer.canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error("Failed to encode PNG frame."));
        }, "image/png");
      });
      throwIfAborted(signal);

      const capturedAt = Number.isFinite(frame.capturedAt) ? frame.capturedAt : Date.now();
      yield {
        name: frameImageName(i, total, capturedAt),
        input: pngBlob,
        lastModified: new Date(capturedAt),
      };

      onProgress?.(i + 1, total);
      if (i < total - 1) {
        await maybeYield();
      }
    }
  }

  const response = downloadZip(entries(), { compress: false });
  throwIfAborted(signal);
  const blob = await response.blob();
  throwIfAborted(signal);
  return blob;
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
