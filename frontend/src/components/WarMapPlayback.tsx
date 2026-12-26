import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import {
  WarMapActiveBattleMarkersLayer,
  WarMapCapitalLabelsLayer,
  WarMapCapitalsLayer,
  WarMapCityDotsLayer,
  WarMapConnectionsLayer,
  WarMapSkirmishLayer,
} from "@/components/WarMapLayers";
import type { Palette } from "@/lib/colors";
import type { WarMapHistoryFrame, WarMapSnapshot } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import {
  BATTLEFIELDS_BY_ID,
  BATTLE_MARKER_COLOR,
  CAPITAL_IDS,
  LIVE_ACTION_COLOR,
  MAP_SIZE,
  PLAYBACK_BATTLEFIELDS,
  buildActionGames,
  buildConnectionPaths,
  buildOwnerByBattlefield,
  buildSkirmishRows,
  buildTerritoryGeometry,
  clamp,
  factionColor,
  type StaticBattlefield,
} from "@/lib/warMap";
import {
  clampView,
  fitView,
  zoomViewAt,
  zoomViewBy,
  type MapView,
} from "@/lib/warMapViewport";
import { cn } from "@/lib/utils";

const PLAYBACK_TERRITORY = buildTerritoryGeometry(PLAYBACK_BATTLEFIELDS);
const BASE_FRAME_MS = 850;
const SPEED_OPTIONS = [0.5, 1, 2, 4, 8, 16];

interface WarMapPlaybackProps {
  warId: string;
  frames: WarMapHistoryFrame[];
  intervalMs: number;
  firstHourIntervalMs?: number;
  firstHourMs?: number;
  isLoading: boolean;
  error: string | null;
  palette: Palette;
}

export function WarMapPlayback({
  warId,
  frames,
  intervalMs,
  firstHourIntervalMs,
  firstHourMs,
  isLoading,
  error,
  palette,
}: WarMapPlaybackProps) {
  const clipId = `war-map-playback-clip-${useId().replace(/:/g, "")}`;
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [aspect, setAspect] = useState(1);
  const [view, setView] = useState<MapView>(() => fitView(1));
  const [dragging, setDragging] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [mapWidth, setMapWidth] = useState(0);
  const mapRef = useRef<HTMLDivElement | null>(null);
  const widgetRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    viewX: number;
    viewY: number;
    viewWidth: number;
    viewHeight: number;
  } | null>(null);

  const { cellPaths, coveragePath } = PLAYBACK_TERRITORY;
  const mapReady = !error && frames.length > 0;

  const currentIndex = frames.length === 0 ? -1 : Math.min(Math.max(index, 0), frames.length - 1);
  const frame: WarMapHistoryFrame | null = currentIndex >= 0 ? frames[currentIndex] : null;
  const frameMap: WarMapSnapshot | null = frame?.warMap ?? null;

  const ownerByBattlefield = useMemo(
    () => buildOwnerByBattlefield(undefined, frameMap),
    [frameMap],
  );

  const skirmishRows = useMemo(
    () => buildSkirmishRows(frameMap?.skirmishes, PLAYBACK_BATTLEFIELDS),
    [frameMap],
  );

  const connectionPaths = useMemo(
    () =>
      buildConnectionPaths({
        battlefields: PLAYBACK_BATTLEFIELDS,
        supplyLines: frameMap?.supplyLines,
        skirmishRows,
        ownerByBattlefield,
      }),
    [frameMap, ownerByBattlefield, skirmishRows],
  );

  const activeBattles = useMemo(
    () => new Set(frameMap?.activeBattles ?? []),
    [frameMap],
  );
  const actionGames = useMemo(() => buildActionGames(frameMap?.actionGames), [frameMap]);
  const activeBattleMarkers = useMemo(
    () =>
      [...activeBattles]
        .map((battlefieldId) => BATTLEFIELDS_BY_ID.get(battlefieldId))
        .filter((battlefield): battlefield is StaticBattlefield => {
          if (!battlefield) return false;
          return !CAPITAL_IDS.has(battlefield.id);
        }),
    [activeBattles],
  );

  useEffect(() => {
    setIndex(0);
    setPlaying(false);
    setDragging(false);
    dragRef.current = null;
    setView(fitView(aspect));
    // Reset only when switching war; aspect changes are handled by the view effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warId]);

  useEffect(() => {
    if (frames.length === 0) {
      setIndex(0);
      setPlaying(false);
      return;
    }
    setIndex((current) => (current < 0 || current >= frames.length ? 0 : current));
  }, [frames]);

  useEffect(() => {
    if (!playing || frames.length < 2) return;
    const delay = Math.max(40, Math.round(BASE_FRAME_MS / speed));
    const timer = window.setInterval(() => {
      setIndex((current) => (current >= frames.length - 1 ? current : current + 1));
    }, delay);
    return () => window.clearInterval(timer);
  }, [frames.length, playing, speed]);

  useEffect(() => {
    if (playing && currentIndex >= frames.length - 1) setPlaying(false);
  }, [currentIndex, frames.length, playing]);

  useEffect(() => {
    const element = mapRef.current;
    if (!element) return;
    const updateWidth = () => setMapWidth(element.clientWidth);
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, [mapReady, fullscreen]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setFullscreen(document.fullscreenElement === widgetRef.current);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  useEffect(() => {
    const element = mapRef.current;
    if (!element) return;
    if (!fullscreen) {
      setAspect(1);
      return;
    }
    const updateAspect = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (width > 0 && height > 0) {
        setAspect(width / height);
      }
    };
    updateAspect();
    const observer = new ResizeObserver(updateAspect);
    observer.observe(element);
    return () => observer.disconnect();
  }, [fullscreen, mapReady]);

  useEffect(() => {
    setView(fitView(aspect));
  }, [aspect]);

  const toggleFullscreen = () => {
    const element = widgetRef.current;
    if (!element) return;
    if (document.fullscreenElement === element) {
      void document.exitFullscreen();
    } else {
      void element.requestFullscreen().catch(() => {});
    }
  };

  useEffect(() => {
    const element = mapRef.current;
    if (!element) return;
    const onWheel = (event: globalThis.WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const px = clamp((event.clientX - rect.left) / rect.width, 0, 1);
      const py = clamp((event.clientY - rect.top) / rect.height, 0, 1);
      const factor = event.deltaY > 0 ? 1.18 : 1 / 1.18;
      setView((previous) => zoomViewAt(previous, aspect, factor, px, py));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [aspect, mapReady]);

  const zoomBy = (factor: number) => {
    setView((previous) => zoomViewBy(previous, aspect, factor));
  };

  const fittedView = fitView(aspect);
  const resetView = () => setView(fittedView);

  const handlePointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      viewX: view.x,
      viewY: view.y,
      viewWidth: view.width,
      viewHeight: view.height,
    };
    setDragging(true);
  };

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const moveX = event.clientX - drag.startX;
    const moveY = event.clientY - drag.startY;
    const dx = (moveX * drag.viewWidth) / rect.width;
    const dy = (moveY * drag.viewHeight) / rect.height;
    setView(
      clampView({
        x: drag.viewX - dx,
        y: drag.viewY - dy,
        width: drag.viewWidth,
        height: drag.viewHeight,
      }),
    );
  };

  const endDrag = (event: PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (drag?.pointerId === event.pointerId) {
      dragRef.current = null;
      setDragging(false);
    }
  };

  const minViewDimension = Math.min(view.width, view.height);
  const markerScale = Math.max(
    Math.sqrt(minViewDimension / MAP_SIZE),
    mapWidth > 0 ? (minViewDimension / mapWidth) * 0.5 : 0,
  );

  if (isLoading && frames.length === 0) {
    return (
      <div className="flex justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-12">
        <LoadingSpinner label="LOADING WAR MAP EVOLUTION" />
      </div>
    );
  }
  if (error) {
    return (
      <div className="border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-8 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
        WAR MAP EVOLUTION UNAVAILABLE
      </div>
    );
  }
  if (frames.length === 0 || !frame || !frameMap) {
    return (
      <div className="border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-8 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
        NO WAR MAP FRAMES RECORDED FOR THIS WAR YET
      </div>
    );
  }

  const togglePlayback = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (frames.length < 2) return;
    if (currentIndex >= frames.length - 1) setIndex(0);
    setPlaying(true);
  };

  return (
    <div
      ref={widgetRef}
      className={cn(
        "space-y-4",
        fullscreen && "flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg)] p-3",
      )}
    >
      <div
        ref={mapRef}
        className={cn(
          "relative touch-none overflow-hidden border-2 border-[var(--border-hard)] bg-[#0f1a21] select-none",
          fullscreen && "min-h-0 flex-1",
        )}
      >
        <svg
          viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
          preserveAspectRatio="none"
          className={cn(
            "block touch-none select-none",
            fullscreen ? "h-full w-full" : "aspect-square w-full",
            dragging ? "cursor-grabbing" : "cursor-grab",
          )}
          role="img"
          aria-label={`War map at ${formatDateTime(frame.capturedAt)}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <defs>
            <filter id="warmap-battle-glow-filter" x="-150%" y="-150%" width="400%" height="400%">
              <feGaussianBlur stdDeviation={3.2 * markerScale} />
            </filter>
            <filter id="warmap-live-glow-filter" x="-200%" y="-200%" width="500%" height="500%">
              <feGaussianBlur stdDeviation={4.5 * markerScale} />
            </filter>
            <clipPath id={clipId}>
              <path d={coveragePath} />
            </clipPath>
          </defs>
          <image href="/warmap-background.webp" x={0} y={0} width={MAP_SIZE} height={MAP_SIZE} preserveAspectRatio="none" />
          <g opacity={0.2} clipPath={`url(#${clipId})`}>
            {PLAYBACK_BATTLEFIELDS.map((battlefield, i) => (
              <path
                key={battlefield.id}
                d={cellPaths[i]}
                fill={factionColor(palette, ownerByBattlefield.get(battlefield.id) ?? 0)}
                stroke="rgba(0,0,0,0.16)"
                strokeWidth={0.7}
              />
            ))}
          </g>
          <image href="/warmap-water.webp" x={0} y={0} width={MAP_SIZE} height={MAP_SIZE} preserveAspectRatio="none" />
          <WarMapConnectionsLayer paths={connectionPaths} markerScale={markerScale} palette={palette} />
          <WarMapCityDotsLayer
            battlefields={PLAYBACK_BATTLEFIELDS}
            ownerByBattlefield={ownerByBattlefield}
            markerScale={markerScale}
            palette={palette}
          />
          <WarMapSkirmishLayer rows={skirmishRows} markerScale={markerScale} />
          <WarMapCapitalsLayer
            ownerByBattlefield={ownerByBattlefield}
            activeBattles={activeBattles}
            actionGames={actionGames}
            markerScale={markerScale}
            palette={palette}
          />
          <WarMapActiveBattleMarkersLayer battlefields={activeBattleMarkers} markerScale={markerScale} />
          {[...actionGames.entries()].map(([battlefieldId, game]) => {
            const battlefield = BATTLEFIELDS_BY_ID.get(battlefieldId);
            if (!battlefield || CAPITAL_IDS.has(battlefieldId)) return null;
            return (
              <circle
                key={`playback-live-${battlefieldId}`}
                cx={battlefield.x}
                cy={battlefield.y}
                r={14 * markerScale}
                fill="none"
                stroke={game.ending ? BATTLE_MARKER_COLOR : LIVE_ACTION_COLOR}
                strokeWidth={3 * markerScale}
              />
            );
          })}
          <WarMapCapitalLabelsLayer markerScale={markerScale} activeBattles={activeBattles} />
        </svg>
        <div className="pointer-events-none absolute top-3 right-3 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2.5 py-1.5 font-mono text-[10px] font-black tracking-[0.05em] text-[var(--text)] uppercase shadow-[2px_2px_0_var(--shadow-hard)]">
          {formatDateTime(frame.capturedAt)}
        </div>
        <div className="absolute top-3 left-3 flex items-center gap-1">
          <button
            type="button"
            aria-label="Zoom out playback map"
            title="Zoom out"
            onClick={() => zoomBy(1.25)}
            className="flex h-9 w-9 cursor-pointer items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] font-mono text-[18px] font-black leading-none text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
          >
            -
          </button>
          <span className="flex h-9 min-w-[58px] items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 font-mono text-[11px] font-black tabular-nums text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)]">
            {Math.round((MAP_SIZE / view.width) * 100)}%
          </span>
          <button
            type="button"
            aria-label="Zoom in playback map"
            title="Zoom in"
            onClick={() => zoomBy(1 / 1.25)}
            className="flex h-9 w-9 cursor-pointer items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] font-mono text-[18px] font-black leading-none text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
          >
            +
          </button>
          <button
            type="button"
            onClick={resetView}
            disabled={
              Math.abs(view.width - fittedView.width) < 0.5 &&
              Math.abs(view.height - fittedView.height) < 0.5 &&
              Math.abs(view.x - fittedView.x) < 0.5 &&
              Math.abs(view.y - fittedView.y) < 0.5
            }
            className="flex h-9 cursor-pointer items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2.5 font-mono text-[10px] font-black tracking-[0.05em] text-[var(--text)] uppercase shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] disabled:cursor-default disabled:opacity-40"
          >
            Reset
          </button>
        </div>
      </div>

      <div
        className={cn(
          "space-y-3 border-2 border-[var(--border-hard)] bg-[var(--surface)] p-3 shadow-[3px_3px_0_var(--shadow-hard)]",
          fullscreen && "shrink-0",
        )}
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={frames.length < 2}
            onClick={togglePlayback}
            className="h-10 border-2 border-[var(--border-hard)] bg-[var(--accent)] px-4 font-mono text-[11px] font-black tracking-[0.05em] text-[var(--accent-fg)] uppercase hover:bg-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {playing ? "Pause" : "Play"}
          </button>
          <button
            type="button"
            disabled={currentIndex <= 0}
            onClick={() => {
              setPlaying(false);
              setIndex((current) => Math.max(0, current - 1));
            }}
            className="h-10 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text)] uppercase hover:bg-[var(--surface-muted)] disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="Previous map frame"
          >
            Prev
          </button>
          <button
            type="button"
            disabled={currentIndex >= frames.length - 1}
            onClick={() => {
              setPlaying(false);
              setIndex((current) => Math.min(frames.length - 1, current + 1));
            }}
            className="h-10 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text)] uppercase hover:bg-[var(--surface-muted)] disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="Next map frame"
          >
            Next
          </button>
          <input
            type="range"
            min={0}
            max={Math.max(0, frames.length - 1)}
            value={Math.max(0, currentIndex)}
            disabled={frames.length < 2}
            onChange={(event) => {
              setPlaying(false);
              setIndex(Number(event.target.value));
            }}
            aria-label="War map evolution frame"
            className="h-2 min-w-[140px] flex-1 accent-[var(--accent)]"
          />
          <span className="font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-secondary)] uppercase tabular-nums">
            {currentIndex + 1}/{frames.length} //{" "}
            {firstHourIntervalMs && firstHourMs
              ? `${Math.max(1, Math.round(firstHourIntervalMs / 60_000))}M/${Math.max(1, Math.round(firstHourMs / 3_600_000))}H`
              : `${Math.max(1, Math.round(intervalMs / 3_600_000))}H`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-3">
          <span className="font-mono text-[10px] font-black tracking-[0.06em] text-[var(--text-muted)] uppercase">
            Speed
          </span>
          <div className="flex flex-wrap items-center gap-1">
            {SPEED_OPTIONS.map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setSpeed(option)}
                aria-pressed={speed === option}
                className={cn(
                  "h-8 border-2 border-[var(--border-hard)] px-2.5 font-mono text-[10px] font-bold tracking-[0.04em] uppercase",
                  speed === option
                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                    : "bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--surface-muted)]",
                )}
              >
                {option}x
              </button>
            ))}
          </div>
          <span className="hidden font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase sm:inline">
            Scroll to zoom // drag to pan
          </span>
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen war map playback"}
            title={fullscreen ? "Exit fullscreen" : "Fullscreen war map playback"}
            className="ml-auto inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-2 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2.5 font-mono text-[10px] font-black tracking-[0.05em] text-[var(--text)] uppercase hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
          >
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            <span>{fullscreen ? "Exit" : "Fullscreen"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
