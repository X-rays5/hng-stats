import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import { clamp } from "@/lib/warMap";
import { zoomViewAt, type MapView } from "@/lib/warMapViewport";

interface WheelZoomOptions {
  mapRef: RefObject<HTMLDivElement | null>;
  aspect: number;
  enabled: boolean;
  setView: Dispatch<SetStateAction<MapView>>;
  onBeforeZoom?: () => void;
}

/** Scroll-wheel zoom around the pointer for the war map canvas. */
export function useMapWheelZoom({
  mapRef,
  aspect,
  enabled,
  setView,
  onBeforeZoom,
}: WheelZoomOptions) {
  const beforeZoomRef = useRef(onBeforeZoom);
  beforeZoomRef.current = onBeforeZoom;

  useEffect(() => {
    if (!enabled) return;
    const element = mapRef.current;
    if (!element) return;
    const onWheel = (event: globalThis.WheelEvent) => {
      event.preventDefault();
      beforeZoomRef.current?.();
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const px = clamp((event.clientX - rect.left) / rect.width, 0, 1);
      const py = clamp((event.clientY - rect.top) / rect.height, 0, 1);
      const factor = event.deltaY > 0 ? 1.18 : 1 / 1.18;
      setView((previous) => zoomViewAt(previous, aspect, factor, px, py));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [aspect, enabled, mapRef, setView]);
}
