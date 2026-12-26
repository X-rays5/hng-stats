import { useEffect, useState, type RefObject } from "react";

/** Tracks the Fullscreen API state for a single element and exposes a toggle. */
export function useFullscreen(elementRef: RefObject<HTMLElement | null>) {
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const onFullscreenChange = () => {
      setFullscreen(document.fullscreenElement === elementRef.current);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, [elementRef]);

  const toggleFullscreen = () => {
    const element = elementRef.current;
    if (!element) return;
    if (document.fullscreenElement === element) {
      void document.exitFullscreen();
    } else {
      void element.requestFullscreen().catch(() => {});
    }
  };

  return { fullscreen, toggleFullscreen };
}
