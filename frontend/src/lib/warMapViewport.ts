import { clamp, MAP_SIZE } from "@/lib/warMap";

export const MIN_VIEW_SIZE = 140;

export interface MapView {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function fitView(aspect: number): MapView {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  if (safeAspect >= 1) {
    return { x: 0, y: 0, width: MAP_SIZE, height: MAP_SIZE / safeAspect };
  }
  const width = MAP_SIZE * safeAspect;
  return { x: (MAP_SIZE - width) / 2, y: 0, width, height: MAP_SIZE };
}

export function fitWidthFor(aspect: number): number {
  return aspect >= 1 ? MAP_SIZE : MAP_SIZE * aspect;
}

export function minWidthFor(aspect: number): number {
  const fitWidth = fitWidthFor(aspect);
  return aspect >= 1
    ? Math.min(fitWidth, MIN_VIEW_SIZE * aspect)
    : Math.min(fitWidth, MIN_VIEW_SIZE);
}

export function clampView(view: MapView): MapView {
  return {
    ...view,
    x: clamp(view.x, 0, Math.max(0, MAP_SIZE - view.width)),
    y: clamp(view.y, 0, Math.max(0, MAP_SIZE - view.height)),
  };
}

export interface DragViewStart {
  startX: number;
  startY: number;
  viewX: number;
  viewY: number;
  viewWidth: number;
  viewHeight: number;
}

/** Computes the clamped map view after dragging from a pointer start position. */
export function dragViewAt(
  drag: DragViewStart,
  clientX: number,
  clientY: number,
  rect: { width: number; height: number },
): MapView {
  const dx = ((clientX - drag.startX) * drag.viewWidth) / rect.width;
  const dy = ((clientY - drag.startY) * drag.viewHeight) / rect.height;
  return clampView({
    x: drag.viewX - dx,
    y: drag.viewY - dy,
    width: drag.viewWidth,
    height: drag.viewHeight,
  });
}

export function zoomViewAt(
  view: MapView,
  aspect: number,
  factor: number,
  px: number,
  py: number,
): MapView {
  const worldX = view.x + px * view.width;
  const worldY = view.y + py * view.height;
  const nextWidth = clamp(view.width * factor, minWidthFor(aspect), fitWidthFor(aspect));
  const nextHeight = nextWidth / aspect;
  return clampView({
    x: worldX - px * nextWidth,
    y: worldY - py * nextHeight,
    width: nextWidth,
    height: nextHeight,
  });
}

export function zoomViewBy(view: MapView, aspect: number, factor: number): MapView {
  const nextWidth = clamp(view.width * factor, minWidthFor(aspect), fitWidthFor(aspect));
  const nextHeight = nextWidth / aspect;
  const centerX = view.x + view.width / 2;
  const centerY = view.y + view.height / 2;
  return clampView({
    x: centerX - nextWidth / 2,
    y: centerY - nextHeight / 2,
    width: nextWidth,
    height: nextHeight,
  });
}
