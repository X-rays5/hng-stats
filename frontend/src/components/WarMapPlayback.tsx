import { useEffect, useId, useMemo, useState } from "react";
import { Delaunay } from "d3-delaunay";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import warMapData from "@/data/warMap.json";
import type { Palette } from "@/lib/colors";
import type { WarMapHistoryFrame, WarMapSnapshot } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

interface StaticBattlefield {
  id: string;
  name: string;
  x: number;
  y: number;
  gamemap: string;
  capital: boolean;
}

interface StaticCapital {
  battlefieldId: string;
  name: string;
  defaultFactionTemplateId: number;
  victoryPoints: number;
}

interface StaticConnection {
  id: string;
  from: string;
  to: string;
}

const MAP_DATA = warMapData as {
  mapSize: number;
  battlefields: StaticBattlefield[];
  capitals: StaticCapital[];
  connections?: StaticConnection[];
};

const MAP_SIZE = MAP_DATA.mapSize;
const MAX_COVERAGE_EDGE = 80;
const BATTLE_MARKER_COLOR = "#ff4d00";
const LIVE_ACTION_COLOR = "#00e5ff";
const SKIRMISH_COLOR = "#ffd400";

const PLAYBACK_BATTLEFIELDS = MAP_DATA.battlefields.filter(
  (battlefield) => battlefield.x < MAP_SIZE * 0.72 && battlefield.y < MAP_SIZE * 0.6,
);
const BATTLEFIELDS_BY_ID = new Map(MAP_DATA.battlefields.map((battlefield) => [battlefield.id, battlefield]));
const CONNECTIONS_BY_ID = new Map((MAP_DATA.connections ?? []).map((connection) => [connection.id, connection]));
const CAPITAL_IDS = new Set(MAP_DATA.capitals.map((capital) => capital.battlefieldId));

function pointDistance(a: StaticBattlefield, b: StaticBattlefield): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function factionColor(palette: Palette, templateId: number): string {
  if (templateId === 1) return palette.us;
  if (templateId === 2) return palette.de;
  if (templateId === 3) return palette.su;
  return palette.neutralSoft;
}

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

  const { cellPaths, coveragePath } = useMemo(() => {
    const points = PLAYBACK_BATTLEFIELDS.map((battlefield) => [battlefield.x, battlefield.y] as [number, number]);
    const delaunay = Delaunay.from(points);
    const voronoi = delaunay.voronoi([0, 0, MAP_SIZE, MAP_SIZE]);
    const fragments: string[] = [];
    for (let i = 0; i < delaunay.triangles.length; i += 3) {
      const a = PLAYBACK_BATTLEFIELDS[delaunay.triangles[i]];
      const b = PLAYBACK_BATTLEFIELDS[delaunay.triangles[i + 1]];
      const c = PLAYBACK_BATTLEFIELDS[delaunay.triangles[i + 2]];
      const maxEdge = Math.max(pointDistance(a, b), pointDistance(b, c), pointDistance(c, a));
      if (maxEdge <= MAX_COVERAGE_EDGE) {
        fragments.push(`M${a.x} ${a.y}L${b.x} ${b.y}L${c.x} ${c.y}Z`);
      }
    }
    return {
      cellPaths: PLAYBACK_BATTLEFIELDS.map((_, i) => voronoi.renderCell(i) ?? ""),
      coveragePath: fragments.join(""),
    };
  }, []);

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

  const ownerByBattlefield = useMemo(() => {
    const owners = new Map<string, number>();
    for (const status of frameMap?.battlefields ?? []) {
      owners.set(status.battlefieldId, status.factionTemplateId);
    }
    return owners;
  }, [frameMap]);

  const skirmishRows = useMemo(() => {
    const rows: {
      id: string;
      supplyLineId: string;
      x: number;
      y: number;
    }[] = [];
    for (const skirmish of frameMap?.skirmishes ?? []) {
      const connection = CONNECTIONS_BY_ID.get(skirmish.supplyLineId);
      if (!connection) continue;
      const from = BATTLEFIELDS_BY_ID.get(connection.from);
      const to = BATTLEFIELDS_BY_ID.get(connection.to);
      if (!from || !to) continue;
      if (from.x >= MAP_SIZE * 0.72 || from.y >= MAP_SIZE * 0.6) continue;
      if (to.x >= MAP_SIZE * 0.72 || to.y >= MAP_SIZE * 0.6) continue;
      const rawPosition = Number.isFinite(skirmish.position) ? skirmish.position : 0.5;
      const position = Math.min(1, Math.max(0, rawPosition));
      rows.push({
        id: `${skirmish.supplyLineId}:${skirmish.battleId ?? position}`,
        supplyLineId: skirmish.supplyLineId,
        x: from.x + (to.x - from.x) * position,
        y: from.y + (to.y - from.y) * position,
      });
    }
    return rows;
  }, [frameMap]);

  const connectionPaths = useMemo(() => {
    const lineOwners = new Map(
      (frameMap?.supplyLines ?? []).map((line) => [line.supplyLineId, line.factionTemplateId]),
    );
    const hasSupplyLineStatus = (frameMap?.supplyLines?.length ?? 0) > 0;
    const skirmishLineIds = new Set(skirmishRows.map((row) => row.supplyLineId));
    const playable = new Set(PLAYBACK_BATTLEFIELDS.map((battlefield) => battlefield.id));
    const groups = new Map<
      string,
      { state: "owned" | "skirmish" | "contested"; owner: number; fragments: string[] }
    >();
    for (const connection of MAP_DATA.connections ?? []) {
      if (!playable.has(connection.from) || !playable.has(connection.to)) continue;
      const from = BATTLEFIELDS_BY_ID.get(connection.from);
      const to = BATTLEFIELDS_BY_ID.get(connection.to);
      if (!from || !to) continue;
      let state: "owned" | "skirmish" | "contested" = "owned";
      let owner = 0;
      if (skirmishLineIds.has(connection.id)) {
        state = "skirmish";
      } else if (lineOwners.has(connection.id)) {
        owner = lineOwners.get(connection.id) ?? 0;
      } else if (hasSupplyLineStatus) {
        state = "contested";
      } else {
        owner =
          ownerByBattlefield.get(connection.from) ??
          ownerByBattlefield.get(connection.to) ??
          0;
      }
      const key = `${state}:${state === "owned" ? owner : 0}`;
      let group = groups.get(key);
      if (!group) {
        group = { state, owner, fragments: [] };
        groups.set(key, group);
      }
      group.fragments.push(`M${from.x} ${from.y}L${to.x} ${to.y}`);
    }
    return [...groups.values()].map((group) => ({
      state: group.state,
      owner: group.owner,
      path: group.fragments.join(""),
    }));
  }, [frameMap, ownerByBattlefield, skirmishRows]);

  const activeBattles = useMemo(
    () => new Set(frameMap?.activeBattles ?? []),
    [frameMap],
  );
  const actionGames = useMemo(() => {
    const games = new Map<string, { players: number; ending: boolean }>();
    for (const game of frameMap?.actionGames ?? []) {
      games.set(game.battlefieldId, { players: game.players, ending: game.ending });
    }
    return games;
  }, [frameMap]);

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
          <g>
            {connectionPaths.map((connection) => {
              const isSkirmish = connection.state === "skirmish";
              const isContested = connection.state === "contested";
              const stroke = isSkirmish
                ? SKIRMISH_COLOR
                : isContested
                  ? palette.neutralSoft
                  : factionColor(palette, connection.owner);
              const strokeOpacity = isSkirmish
                ? 0.95
                : isContested
                  ? 0.4
                  : connection.owner === 0
                    ? 0.3
                    : 0.55;
              return (
                <path
                  key={`playback-connection-${connection.state}-${connection.owner}`}
                  d={connection.path}
                  fill="none"
                  stroke={stroke}
                  strokeOpacity={strokeOpacity}
                  strokeWidth={isSkirmish ? 2.7 : isContested ? 1.7 : 2}
                  strokeLinecap="round"
                  strokeDasharray={isContested ? "5 4" : undefined}
                />
              );
            })}
          </g>
          <g>
            {PLAYBACK_BATTLEFIELDS.map((battlefield) => {
              if (CAPITAL_IDS.has(battlefield.id)) return null;
              return (
                <circle
                  key={`playback-city-${battlefield.id}`}
                  cx={battlefield.x}
                  cy={battlefield.y}
                  r={2.2}
                  fill={factionColor(palette, ownerByBattlefield.get(battlefield.id) ?? 0)}
                  stroke="rgba(0,0,0,0.38)"
                  strokeWidth={0.6}
                />
              );
            })}
          </g>
          {skirmishRows.map((skirmish) => (
            <g key={`playback-skirmish-${skirmish.id}`} transform={`translate(${skirmish.x} ${skirmish.y})`}>
              <circle r={5.5} fill={SKIRMISH_COLOR} opacity={0.25} />
              <path
                d="M -2.75 -2.75 L 2.75 2.75 M 2.75 -2.75 L -2.75 2.75"
                stroke="#0b0b0b"
                strokeWidth={2.4}
                strokeLinecap="round"
              />
              <path
                d="M -2.75 -2.75 L 2.75 2.75 M 2.75 -2.75 L -2.75 2.75"
                stroke={SKIRMISH_COLOR}
                strokeWidth={1.2}
                strokeLinecap="round"
              />
            </g>
          ))}
          {MAP_DATA.capitals.map((capital) => {
            const battlefield = BATTLEFIELDS_BY_ID.get(capital.battlefieldId);
            if (!battlefield) return null;
            const owner = ownerByBattlefield.get(capital.battlefieldId) ?? 0;
            const game = actionGames.get(capital.battlefieldId);
            return (
              <g key={`playback-capital-${capital.battlefieldId}`}>
                {game ? (
                  <circle cx={battlefield.x} cy={battlefield.y} r={17} fill="none" stroke={LIVE_ACTION_COLOR} strokeWidth={3} />
                ) : null}
                <circle
                  cx={battlefield.x}
                  cy={battlefield.y}
                  r={10}
                  fill={factionColor(palette, owner)}
                  stroke={activeBattles.has(capital.battlefieldId) ? BATTLE_MARKER_COLOR : "#0b0b0b"}
                  strokeWidth={activeBattles.has(capital.battlefieldId) ? 3 : 2}
                />
                <text
                  x={battlefield.x}
                  y={battlefield.y - 15}
                  textAnchor="middle"
                  fill="#ffffff"
                  stroke="#000000"
                  strokeWidth={3.2}
                  paintOrder="stroke"
                  style={{ fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace', fontSize: 19, fontWeight: 800 }}
                >
                  {capital.name}
                </text>
              </g>
            );
          })}
          {[...activeBattles].map((battlefieldId) => {
            const battlefield = BATTLEFIELDS_BY_ID.get(battlefieldId);
            if (!battlefield || CAPITAL_IDS.has(battlefieldId)) return null;
            return (
              <path
                key={`playback-battle-${battlefieldId}`}
                d={`M ${battlefield.x} ${battlefield.y - 8} L ${battlefield.x + 8} ${battlefield.y} L ${battlefield.x} ${battlefield.y + 8} L ${battlefield.x - 8} ${battlefield.y} Z`}
                fill={BATTLE_MARKER_COLOR}
                stroke="#ffffff"
                strokeWidth={2}
              />
            );
          })}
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
