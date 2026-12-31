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

const DEFAULT_EXPORT_SIZE = 1080;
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

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException("Export cancelled", "AbortError");
  }
}

export async function exportWarMapGif({
  frames,
  palette,
  frameDelayMs,
  size = DEFAULT_EXPORT_SIZE,
  onProgress,
  signal,
}: ExportWarMapGifOptions): Promise<Blob> {
  if (frames.length === 0) {
    throw new Error("No war map frames available to export.");
  }

  throwIfAborted(signal);

  const [{ GIFEncoder, quantize, applyPalette }, backgroundImg, waterImg] =
    await Promise.all([
      import("gifenc"),
      loadImage("/warmap-background.webp"),
      loadImage("/warmap-water.webp"),
    ]);

  throwIfAborted(signal);

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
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

  const gif = GIFEncoder();
  const total = frames.length;

  for (let i = 0; i < total; i++) {
    throwIfAborted(signal);

    const frame = frames[i];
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

    // Base map image
    ctx.drawImage(backgroundImg, 0, 0, MAP_SIZE, MAP_SIZE);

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

    // Water overlay
    ctx.drawImage(waterImg, 0, 0, MAP_SIZE, MAP_SIZE);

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
      drawCross(
        ctx,
        skirmish.x,
        skirmish.y,
        2.9 * markerScale,
        SKIRMISH_COLOR,
        1.25 * markerScale,
      );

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
      ctx.strokeStyle = actionGame
        ? LIVE_ACTION_COLOR
        : inBattle
          ? BATTLE_MARKER_COLOR
          : "#0b0b0b";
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
    drawBadge(
      ctx,
      `${i + 1}/${total}`,
      badgeMargin,
      badgeMargin,
      false,
      theme,
      size,
    );

    const { data } = ctx.getImageData(0, 0, size, size);
    const framePalette = quantize(data, 256, { format: "rgb565" });
    const indexed = applyPalette(data, framePalette, "rgb565");
    const delay = i === total - 1 ? Math.max(frameDelayMs, FINAL_FRAME_HOLD_MS) : frameDelayMs;

    gif.writeFrame(indexed, size, size, {
      palette: framePalette,
      delay,
      repeat: i === 0 ? 0 : undefined,
    });

    onProgress?.(i + 1, total);

    // Yield periodically so the UI updates and cancel remains responsive.
    if (i < total - 1) {
      await yieldToMain();
    }
  }

  gif.finish();
  const bytes = gif.bytes();
  return new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
    type: "image/gif",
  });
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
