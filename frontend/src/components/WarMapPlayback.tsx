import { useEffect, useId, useMemo, useState } from "react";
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
  factionColor,
  type StaticBattlefield,
} from "@/lib/warMap";

const PLAYBACK_TERRITORY = buildTerritoryGeometry(PLAYBACK_BATTLEFIELDS);

interface WarMapPlaybackProps {
  warId: string;
  frames: WarMapHistoryFrame[];
  intervalMs: number;
  isLoading: boolean;
  error: string | null;
  palette: Palette;
}

export function WarMapPlayback({
  warId,
  frames,
  intervalMs,
  isLoading,
  error,
  palette,
}: WarMapPlaybackProps) {
  const clipId = `war-map-playback-clip-${useId().replace(/:/g, "")}`;
  const [index, setIndex] = useState(-1);
  const [playing, setPlaying] = useState(false);

  const { cellPaths, coveragePath } = PLAYBACK_TERRITORY;

  useEffect(() => {
    setIndex(-1);
    setPlaying(false);
  }, [warId]);

  useEffect(() => {
    if (frames.length === 0) {
      setIndex(-1);
      setPlaying(false);
      return;
    }
    setIndex((current) => (current < 0 || current >= frames.length ? frames.length - 1 : current));
  }, [frames]);

  useEffect(() => {
    if (!playing || frames.length < 2) return;
    const timer = window.setInterval(() => {
      setIndex((current) => (current >= frames.length - 1 ? current : current + 1));
    }, 850);
    return () => window.clearInterval(timer);
  }, [frames.length, playing]);

  useEffect(() => {
    if (playing && index >= frames.length - 1) setPlaying(false);
  }, [frames.length, index, playing]);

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

  return (
    <div className="space-y-3">
      <div className="relative overflow-hidden border-2 border-[var(--border-hard)] bg-[#1f2c32]">
        <svg
          viewBox={`0 0 ${MAP_SIZE} ${MAP_SIZE}`}
          className="block aspect-square w-full"
          role="img"
          aria-label={`War map at ${formatDateTime(frame.capturedAt)}`}
        >
          <defs>
            <filter id="warmap-battle-glow-filter" x="-150%" y="-150%" width="400%" height="400%">
              <feGaussianBlur stdDeviation={3.2} />
            </filter>
            <filter id="warmap-live-glow-filter" x="-200%" y="-200%" width="500%" height="500%">
              <feGaussianBlur stdDeviation={4.5} />
            </filter>
            <clipPath id={clipId}>
              <path d={coveragePath} />
            </clipPath>
          </defs>
          <image href="/warmap-background.webp" x={0} y={0} width={MAP_SIZE} height={MAP_SIZE} preserveAspectRatio="none" />
          <g opacity={0.15} clipPath={`url(#${clipId})`}>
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
          <WarMapConnectionsLayer paths={connectionPaths} markerScale={1} palette={palette} />
          <WarMapCityDotsLayer
            battlefields={PLAYBACK_BATTLEFIELDS}
            ownerByBattlefield={ownerByBattlefield}
            markerScale={1}
            palette={palette}
          />
          <WarMapSkirmishLayer rows={skirmishRows} markerScale={1} />
          <WarMapCapitalsLayer
            ownerByBattlefield={ownerByBattlefield}
            activeBattles={activeBattles}
            actionGames={actionGames}
            markerScale={1}
            palette={palette}
          />
          <WarMapActiveBattleMarkersLayer battlefields={activeBattleMarkers} markerScale={1} />
          {[...actionGames.entries()].map(([battlefieldId, game]) => {
            const battlefield = BATTLEFIELDS_BY_ID.get(battlefieldId);
            if (!battlefield || CAPITAL_IDS.has(battlefieldId)) return null;
            return (
              <circle
                key={`playback-live-${battlefieldId}`}
                cx={battlefield.x}
                cy={battlefield.y}
                r={14}
                fill="none"
                stroke={game.ending ? BATTLE_MARKER_COLOR : LIVE_ACTION_COLOR}
                strokeWidth={3}
              />
            );
          })}
          <WarMapCapitalLabelsLayer markerScale={1} />
        </svg>
        <div className="pointer-events-none absolute top-2 right-2 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 py-1 font-mono text-[9px] font-black uppercase tracking-wider text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)]">
          {formatDateTime(frame.capturedAt)}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={frames.length < 2}
          onClick={() => setPlaying((value) => !value)}
          className="h-8 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 font-mono text-[9px] font-black uppercase tracking-wider text-[var(--text)] hover:bg-[var(--surface-muted)] disabled:opacity-40"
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
          className="h-8 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 font-mono text-[10px] font-black uppercase tracking-wider text-[var(--text)] hover:bg-[var(--surface-muted)] disabled:opacity-40"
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
          className="h-8 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 font-mono text-[10px] font-black uppercase tracking-wider text-[var(--text)] hover:bg-[var(--surface-muted)] disabled:opacity-40"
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
        <span className="font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
          {currentIndex + 1}/{frames.length} // {Math.max(1, Math.round(intervalMs / 3_600_000))}H
        </span>
      </div>
    </div>
  );
}
