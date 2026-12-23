import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { Delaunay } from "d3-delaunay";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import warMapData from "@/data/warMap.json";
import type { Palette } from "@/lib/colors";
import { formatNumber } from "@/lib/format";
import type { Snapshot, WarMapActionGame } from "@/lib/api";
import { cn } from "@/lib/utils";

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
const MIN_VIEW_SIZE = 360;
// Battlefield spacing is normally <35 map units; long Delaunay edges are empty
// corridors, so omit them from the territory coverage mask to leave real gaps.
const MAX_COVERAGE_EDGE = 80;
const INITIAL_VIEW = { x: 0, y: 0, size: MAP_SIZE };
const BATTLE_MARKER_COLOR = "#ff4d00";
const LIVE_ACTION_COLOR = "#00e5ff";

const FACTION_LABELS: Record<number, string> = {
  0: "Neutral",
  1: "United States",
  2: "Germany",
  3: "Soviet Union",
};

function factionLabel(templateId: number): string {
  return FACTION_LABELS[templateId] ?? "Neutral";
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function factionShort(templateId: number): string {
  if (templateId === 1) return "US";
  if (templateId === 2) return "DE";
  if (templateId === 3) return "SU";
  return "NEUTRAL";
}

function pointDistance(a: StaticBattlefield, b: StaticBattlefield): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

interface WarMapPanelProps {
  latest: Snapshot | null | undefined;
  palette: Palette;
}

export function WarMapPanel({ latest, palette }: WarMapPanelProps) {
  const war = latest?.wars?.[0] ?? null;
  const warMap = latest?.warMap ?? null;
  const [view, setView] = useState(INITIAL_VIEW);
  const [dragging, setDragging] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [mapWidth, setMapWidth] = useState(0);
  const mapRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    viewX: number;
    viewY: number;
    viewSize: number;
    moved: boolean;
  } | null>(null);

  // WarDatabase also contains tutorial/test battlefields parked far outside the
  // playable theatre. Live war-map status only reports real war battlefields.
  const mapBattlefields = useMemo(() => {
    const liveIds = new Set((warMap?.battlefields ?? []).map((status) => status.battlefieldId));
    if (liveIds.size > 0) {
      const live = MAP_DATA.battlefields.filter((battlefield) => liveIds.has(battlefield.id));
      if (live.length >= 3) return live;
    }
    return MAP_DATA.battlefields.filter(
      (battlefield) => battlefield.x < MAP_SIZE * 0.72 && battlefield.y < MAP_SIZE * 0.6,
    );
  }, [warMap]);

  const { voronoi, coveragePath } = useMemo(() => {
    const points = mapBattlefields.map((battlefield) => [battlefield.x, battlefield.y] as [number, number]);
    const delaunay = Delaunay.from(points);
    const diagram = delaunay.voronoi([0, 0, MAP_SIZE, MAP_SIZE]);
    const fragments: string[] = [];
    for (let index = 0; index < delaunay.triangles.length; index += 3) {
      const a = mapBattlefields[delaunay.triangles[index]];
      const b = mapBattlefields[delaunay.triangles[index + 1]];
      const c = mapBattlefields[delaunay.triangles[index + 2]];
      const maxEdge = Math.max(pointDistance(a, b), pointDistance(b, c), pointDistance(c, a));
      if (maxEdge <= MAX_COVERAGE_EDGE) {
        fragments.push(`M${a.x} ${a.y}L${b.x} ${b.y}L${c.x} ${c.y}Z`);
      }
    }
    return { voronoi: diagram, coveragePath: fragments.join("") };
  }, [mapBattlefields]);

  const cellPaths = useMemo(
    () => mapBattlefields.map((_, index) => voronoi.renderCell(index) ?? ""),
    [mapBattlefields, voronoi],
  );

  const battlefieldsById = useMemo(
    () => new Map(MAP_DATA.battlefields.map((battlefield) => [battlefield.id, battlefield])),
    [],
  );

  const ownerByBattlefield = useMemo(() => {
    const owners = new Map<string, number>();
    if (war) {
      for (const faction of war.factions) {
        for (const cityId of faction.ownedMajorCities) {
          owners.set(String(cityId), faction.factionTemplateId);
        }
      }
    }
    if (warMap) {
      for (const status of warMap.battlefields) {
        owners.set(status.battlefieldId, status.factionTemplateId);
      }
    }
    return owners;
  }, [war, warMap]);

  const connectionPaths = useMemo(() => {
    const liveIds = new Set(mapBattlefields.map((battlefield) => battlefield.id));
    const lineOwners = new Map(
      (warMap?.supplyLines ?? []).map((line) => [line.supplyLineId, line.factionTemplateId]),
    );
    const byFaction = new Map<number, string[]>();
    for (const connection of MAP_DATA.connections ?? []) {
      if (!liveIds.has(connection.from) || !liveIds.has(connection.to)) continue;
      const from = battlefieldsById.get(connection.from);
      const to = battlefieldsById.get(connection.to);
      if (!from || !to) continue;
      const owner =
        lineOwners.get(connection.id) ??
        ownerByBattlefield.get(connection.from) ??
        ownerByBattlefield.get(connection.to) ??
        0;
      const fragment = `M${from.x} ${from.y}L${to.x} ${to.y}`;
      const fragments = byFaction.get(owner);
      if (fragments) fragments.push(fragment);
      else byFaction.set(owner, [fragment]);
    }
    return [...byFaction.entries()].map(([owner, fragments]) => ({
      owner,
      path: fragments.join(""),
    }));
  }, [battlefieldsById, mapBattlefields, ownerByBattlefield, warMap]);

  const activeBattles = useMemo(() => new Set(warMap?.activeBattles ?? []), [warMap]);

  const actionGames = useMemo(() => {
    const games = new Map<string, WarMapActionGame>();
    for (const game of warMap?.actionGames ?? []) {
      games.set(game.battlefieldId, game);
    }
    return games;
  }, [warMap]);

  const factionColor = (templateId: number): string => {
    if (templateId === 1) return palette.us;
    if (templateId === 2) return palette.de;
    if (templateId === 3) return palette.su;
    return palette.neutralSoft;
  };

  const capitalRows = useMemo(
    () =>
      MAP_DATA.capitals
        .map((capital) => {
          const battlefield = battlefieldsById.get(capital.battlefieldId);
          return {
            ...capital,
            x: battlefield?.x ?? 0,
            y: battlefield?.y ?? 0,
            owner: ownerByBattlefield.get(capital.battlefieldId) ?? 0,
            inBattle: activeBattles.has(capital.battlefieldId),
            actionGame: actionGames.get(capital.battlefieldId),
          };
        })
        .filter((capital) => battlefieldsById.has(capital.battlefieldId))
        .sort((a, b) => a.owner - b.owner || a.name.localeCompare(b.name)),
    [actionGames, activeBattles, battlefieldsById, ownerByBattlefield],
  );

  const activeBattleRows = useMemo(
    () =>
      [...activeBattles]
        .map((id) => battlefieldsById.get(id))
        .filter((battlefield): battlefield is StaticBattlefield => Boolean(battlefield))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [activeBattles, battlefieldsById],
  );

  const capitalIds = useMemo(
    () => new Set(MAP_DATA.capitals.map((capital) => capital.battlefieldId)),
    [],
  );

  const liveActionRows = useMemo(
    () =>
      [...actionGames.values()]
        .map((game) => {
          const battlefield = battlefieldsById.get(game.battlefieldId);
          return battlefield ? { battlefield, game } : null;
        })
        .filter((row): row is { battlefield: StaticBattlefield; game: WarMapActionGame } => row !== null)
        .sort((a, b) => a.battlefield.name.localeCompare(b.battlefield.name)),
    [actionGames, battlefieldsById],
  );

  const hoverCandidates = mapBattlefields;

  const ownedCounts = useMemo(() => {
    const counts: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
    for (const capital of capitalRows) {
      counts[capital.owner] = (counts[capital.owner] ?? 0) + 1;
    }
    return counts;
  }, [capitalRows]);

  const markerScale = Math.max(
    Math.sqrt(view.size / MAP_SIZE),
    mapWidth > 0 ? (view.size / mapWidth) * 0.5 : 0,
  );

  useEffect(() => {
    const element = mapRef.current;
    if (!element) return;
    const updateWidth = () => setMapWidth(element.clientWidth);
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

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
      setView((previous) => {
        const worldX = previous.x + px * previous.size;
        const worldY = previous.y + py * previous.size;
        const size = clamp(previous.size * factor, MIN_VIEW_SIZE, MAP_SIZE);
        return {
          x: clamp(worldX - px * size, 0, MAP_SIZE - size),
          y: clamp(worldY - py * size, 0, MAP_SIZE - size),
          size,
        };
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  const zoomBy = (factor: number) => {
    setView((previous) => {
      const size = clamp(previous.size * factor, MIN_VIEW_SIZE, MAP_SIZE);
      const centerX = previous.x + previous.size / 2;
      const centerY = previous.y + previous.size / 2;
      return {
        x: clamp(centerX - size / 2, 0, MAP_SIZE - size),
        y: clamp(centerY - size / 2, 0, MAP_SIZE - size),
        size,
      };
    });
  };

  const focusOn = (x: number, y: number, size = 760) => {
    const nextSize = clamp(size, MIN_VIEW_SIZE, MAP_SIZE);
    setView({
      x: clamp(x - nextSize / 2, 0, MAP_SIZE - nextSize),
      y: clamp(y - nextSize / 2, 0, MAP_SIZE - nextSize),
      size: nextSize,
    });
  };

  const resetView = () => setView(INITIAL_VIEW);

  const pickNearestBattlefield = (worldX: number, worldY: number): StaticBattlefield | null => {
    const threshold = 30 * markerScale;
    let nearest: StaticBattlefield | null = null;
    let nearestDistance = threshold * threshold;
    for (const candidate of hoverCandidates) {
      const dx = candidate.x - worldX;
      const dy = candidate.y - worldY;
      const distance = dx * dx + dy * dy;
      if (distance <= nearestDistance) {
        nearest = candidate;
        nearestDistance = distance;
      }
    }
    return nearest;
  };

  const handlePointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      viewX: view.x,
      viewY: view.y,
      viewSize: view.size,
      moved: false,
    };
    setDragging(true);
    setHoveredId(null);
  };

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const drag = dragRef.current;
    if (drag && drag.pointerId === event.pointerId) {
      const moveX = event.clientX - drag.startX;
      const moveY = event.clientY - drag.startY;
      if (Math.abs(moveX) > 2 || Math.abs(moveY) > 2) drag.moved = true;
      const dx = (moveX * drag.viewSize) / rect.width;
      const dy = (moveY * drag.viewSize) / rect.height;
      setView({
        x: clamp(drag.viewX - dx, 0, MAP_SIZE - drag.viewSize),
        y: clamp(drag.viewY - dy, 0, MAP_SIZE - drag.viewSize),
        size: drag.viewSize,
      });
      return;
    }
    const px = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const py = clamp((event.clientY - rect.top) / rect.height, 0, 1);
    const nearest = pickNearestBattlefield(view.x + px * view.size, view.y + py * view.size);
    setHoveredId(nearest?.id ?? null);
  };

  const endDrag = (event: PointerEvent<SVGSVGElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
      setDragging(false);
    }
  };

  const hoveredBattlefield = hoveredId ? battlefieldsById.get(hoveredId) : undefined;
  const hoveredOwner = hoveredBattlefield ? (ownerByBattlefield.get(hoveredBattlefield.id) ?? 0) : 0;
  const hoveredInBattle = hoveredBattlefield ? activeBattles.has(hoveredBattlefield.id) : false;
  const hoveredActionGame = hoveredBattlefield ? actionGames.get(hoveredBattlefield.id) : undefined;
  const hoveredStyle = hoveredBattlefield
    ? {
        left: `clamp(110px, ${((hoveredBattlefield.x - view.x) / view.size) * 100}%, calc(100% - 110px))`,
        top: `clamp(112px, ${((hoveredBattlefield.y - view.y) / view.size) * 100}%, calc(100% - 8px))`,
      }
    : undefined;

  if (!war && !warMap) {
    return (
      <Card>
        <CardHeader className="flex-row items-center justify-between gap-2">
          <CardTitle>War Map</CardTitle>
          <span className="font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
            NO ACTIVE WAR
          </span>
        </CardHeader>
        <CardContent>
          <div className="py-8 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            WAR MAP DATA UNAVAILABLE
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle>War Map</CardTitle>
        <span className="font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
          {warMap ? "LIVE WARFARE CONTROL // SCROLL TO ZOOM // DRAG TO PAN" : "CAPITALS FALLBACK // NO LIVE MAP STATUS"}
        </span>
      </CardHeader>
      <CardContent className="p-0">
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_300px]">
          <div
            ref={mapRef}
            className="relative touch-none overflow-hidden border-b-2 border-[var(--border-hard)] bg-[#1f2c32] select-none xl:border-r-2 xl:border-b-0"
          >
            <svg
              viewBox={`${view.x} ${view.y} ${view.size} ${view.size}`}
              className={cn(
                "block aspect-square w-full",
                dragging ? "cursor-grabbing" : hoveredBattlefield ? "cursor-pointer" : "cursor-grab",
              )}
              role="img"
              aria-label="Heroes and Generals war map with zoom, pan, faction territory, capitals, and active action games"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onMouseLeave={() => setHoveredId(null)}
            >
              <defs>
                <filter id="warmap-battle-glow-filter" x="-150%" y="-150%" width="400%" height="400%">
                  <feGaussianBlur stdDeviation={3.2 * markerScale} />
                </filter>
                <filter id="warmap-live-glow-filter" x="-200%" y="-200%" width="500%" height="500%">
                  <feGaussianBlur stdDeviation={4.5 * markerScale} />
                </filter>
                <clipPath id="warmap-territory-clip">
                  <path d={coveragePath} />
                </clipPath>
              </defs>
              <image
                href="/warmap-background.webp"
                x={0}
                y={0}
                width={MAP_SIZE}
                height={MAP_SIZE}
                preserveAspectRatio="none"
              />
              <g opacity={0.35} clipPath="url(#warmap-territory-clip)">
                {mapBattlefields.map((battlefield, index) => (
                  <path
                    key={battlefield.id}
                    d={cellPaths[index]}
                    fill={factionColor(ownerByBattlefield.get(battlefield.id) ?? 0)}
                    stroke="rgba(0,0,0,0.16)"
                    strokeWidth={0.7}
                  />
                ))}
              </g>
              <image
                href="/warmap-water.webp"
                x={0}
                y={0}
                width={MAP_SIZE}
                height={MAP_SIZE}
                preserveAspectRatio="none"
              />
              <g className="pointer-events-none">
                {connectionPaths.map((connection) => (
                  <path
                    key={`connection-${connection.owner}`}
                    d={connection.path}
                    fill="none"
                    stroke={factionColor(connection.owner)}
                    strokeOpacity={connection.owner === 0 ? 0.3 : 0.55}
                    strokeWidth={2 * markerScale}
                    strokeLinecap="round"
                  />
                ))}
              </g>
              <g className="pointer-events-none">
                {mapBattlefields.map((battlefield) => {
                  if (capitalIds.has(battlefield.id)) return null;
                  const owner = ownerByBattlefield.get(battlefield.id) ?? 0;
                  const hovered = hoveredId === battlefield.id;
                  return (
                    <circle
                      key={`city-${battlefield.id}`}
                      cx={battlefield.x}
                      cy={battlefield.y}
                      r={(hovered ? 3.4 : 2.2) * markerScale}
                      fill={factionColor(owner)}
                      stroke={hovered ? "#ffffff" : "rgba(0,0,0,0.38)"}
                      strokeWidth={(hovered ? 1.4 : 0.6) * markerScale}
                    />
                  );
                })}
              </g>

              {MAP_DATA.capitals.map((capital) => {
                const battlefield = battlefieldsById.get(capital.battlefieldId);
                if (!battlefield) return null;
                const owner = ownerByBattlefield.get(capital.battlefieldId) ?? 0;
                const inBattle = activeBattles.has(capital.battlefieldId);
                const actionGame = actionGames.get(capital.battlefieldId);
                const hovered = hoveredId === capital.battlefieldId;
                const baseRadius = 11 * markerScale * (hovered ? 1.3 : inBattle ? 1.12 : 1);
                return (
                  <g key={`capital-${capital.battlefieldId}`} className="pointer-events-none">
                    {actionGame ? (
                      <circle
                        cx={battlefield.x}
                        cy={battlefield.y}
                        r={baseRadius + 5 * markerScale}
                        fill={LIVE_ACTION_COLOR}
                        filter="url(#warmap-live-glow-filter)"
                        className="warmap-live-glow"
                      />
                    ) : null}
                    <circle
                      cx={battlefield.x}
                      cy={battlefield.y}
                      r={baseRadius}
                      fill={factionColor(owner)}
                      stroke={hovered ? "#ffffff" : actionGame ? LIVE_ACTION_COLOR : inBattle ? BATTLE_MARKER_COLOR : "#0b0b0b"}
                      strokeWidth={(hovered ? 3.5 : inBattle || actionGame ? 3 : 2.2) * markerScale}
                    />
                    {actionGame ? (
                      <circle
                        cx={battlefield.x}
                        cy={battlefield.y}
                        r={baseRadius + 4.5 * markerScale}
                        fill="none"
                        stroke={LIVE_ACTION_COLOR}
                        strokeWidth={2.2 * markerScale}
                        className="warmap-live-ring"
                      />
                    ) : null}
                    {hovered ? (
                      <circle
                        cx={battlefield.x}
                        cy={battlefield.y}
                        r={baseRadius + 5 * markerScale}
                        fill="none"
                        stroke="#ffffff"
                        strokeWidth={1.8 * markerScale}
                        opacity={0.9}
                      />
                    ) : null}
                    <text
                      x={battlefield.x}
                      y={battlefield.y - (hovered ? 20 : 17) * markerScale}
                      textAnchor="middle"
                      className="select-none"
                      fill="#ffffff"
                      stroke="#000000"
                      strokeWidth={3.5 * markerScale}
                      paintOrder="stroke"
                      style={{
                        fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
                        fontSize: 19 * markerScale,
                        fontWeight: 800,
                        letterSpacing: "-0.03em",
                      }}
                    >
                      {capital.name}
                    </text>
                  </g>
                );
              })}

              {activeBattleRows.map((battlefield) => {
                const hovered = hoveredId === battlefield.id;
                return (
                  <g
                    key={`battle-${battlefield.id}`}
                    transform={`translate(${battlefield.x} ${battlefield.y})`}
                    className="pointer-events-none"
                  >
                    <circle
                      r={13.5 * markerScale}
                      fill={BATTLE_MARKER_COLOR}
                      filter="url(#warmap-battle-glow-filter)"
                      className="warmap-battle-glow"
                    />
                    <path
                      d={`M 0 ${-8 * markerScale} L ${8 * markerScale} 0 L 0 ${8 * markerScale} L ${-8 * markerScale} 0 Z`}
                      fill={hovered ? "#ffffff" : BATTLE_MARKER_COLOR}
                      stroke={hovered ? BATTLE_MARKER_COLOR : "#ffffff"}
                      strokeWidth={2 * markerScale}
                    />
                    <circle r={2.4 * markerScale} fill={hovered ? BATTLE_MARKER_COLOR : "#ffffff"} />
                    {hovered ? (
                      <circle
                        r={13 * markerScale}
                        fill="none"
                        stroke="#ffffff"
                        strokeWidth={1.4 * markerScale}
                        opacity={0.85}
                      />
                    ) : null}
                  </g>
                );
              })}

              {liveActionRows.map(({ battlefield, game }) => {
                const hovered = hoveredId === battlefield.id;
                const isCapital = capitalIds.has(battlefield.id);
                return (
                  <g
                    key={`live-${battlefield.id}`}
                    transform={`translate(${battlefield.x} ${battlefield.y})`}
                    className="pointer-events-none"
                  >
                    <circle
                      r={24 * markerScale}
                      fill={LIVE_ACTION_COLOR}
                      filter="url(#warmap-live-glow-filter)"
                      className="warmap-live-glow"
                    />
                    <circle
                      r={16.5 * markerScale}
                      fill="none"
                      stroke={LIVE_ACTION_COLOR}
                      strokeWidth={(hovered ? 3.6 : 2.8) * markerScale}
                      className="warmap-live-ring"
                    />
                    <text
                      x={0}
                      y={(isCapital ? -34 : -23) * markerScale}
                      textAnchor="middle"
                      className="select-none"
                      fill={LIVE_ACTION_COLOR}
                      stroke="#000000"
                      strokeWidth={3.5 * markerScale}
                      paintOrder="stroke"
                      style={{
                        fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
                        fontSize: 14 * markerScale,
                        fontWeight: 900,
                        letterSpacing: "0.04em",
                      }}
                    >
                      {`${game.ending ? "ENDING" : "LIVE"} ${game.players}`}
                    </text>
                  </g>
                );
              })}
            </svg>

            <div className="absolute top-3 right-3 flex items-center gap-1">
              <button
                type="button"
                aria-label="Zoom out"
                title="Zoom out"
                onClick={() => zoomBy(1.25)}
                className="flex h-8 w-8 items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] font-mono text-[16px] font-black leading-none text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--surface-muted)]"
              >
                −
              </button>
              <span className="flex h-8 min-w-[54px] items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 font-mono text-[10px] font-black tabular-nums text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)]">
                {Math.round((MAP_SIZE / view.size) * 100)}%
              </span>
              <button
                type="button"
                aria-label="Zoom in"
                title="Zoom in"
                onClick={() => zoomBy(1 / 1.25)}
                className="flex h-8 w-8 items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] font-mono text-[16px] font-black leading-none text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--surface-muted)]"
              >
                +
              </button>
              <button
                type="button"
                onClick={resetView}
                disabled={view.size === MAP_SIZE && view.x === 0 && view.y === 0}
                className="flex h-8 items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 font-mono text-[9px] font-black uppercase tracking-wider text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--surface-muted)] disabled:opacity-40"
              >
                Reset
              </button>
            </div>

            {hoveredBattlefield ? (
              <div
                className="pointer-events-none absolute z-20 w-[220px] max-w-[calc(100%-16px)] -translate-x-1/2 -translate-y-[125%] border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 py-2 shadow-[3px_3px_0_var(--shadow-hard)]"
                style={hoveredStyle}
              >
                <div className="font-sans text-[12px] font-black uppercase leading-tight tracking-[-0.01em] text-[var(--text)]">
                  {hoveredBattlefield.name}
                </div>
                <div className="mt-1 flex items-center gap-1.5 font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                  <span
                    className="inline-block h-2.5 w-2.5 border border-[var(--border-hard)]"
                    style={{ backgroundColor: factionColor(hoveredOwner) }}
                  />
                  {factionLabel(hoveredOwner)}
                </div>
                {hoveredActionGame ? (
                  <div
                    className="mt-1 font-mono text-[9px] font-black uppercase tracking-wider"
                    style={{ color: LIVE_ACTION_COLOR }}
                  >
                    {hoveredActionGame.ending ? "ACTION GAME ENDING" : "LIVE ACTION GAME"} //{" "}
                    {formatNumber(hoveredActionGame.players)} PLAYERS ON SERVER
                  </div>
                ) : (
                  <div
                    className={cn(
                      "mt-1 font-mono text-[9px] font-black uppercase tracking-wider",
                      hoveredInBattle ? "text-[#ff4d00]" : "text-[var(--text-muted)]",
                    )}
                  >
                    {hoveredInBattle ? "BATTLE ACTIVE // NO PLAYERS ON ACTION SERVER" : "NO ACTIVE ACTION GAME"}
                  </div>
                )}
                {hoveredActionGame && hoveredInBattle ? (
                  <div className="mt-0.5 font-mono text-[9px] font-black uppercase tracking-wider text-[#ff4d00]">
                    BATTLEFIELD IN BATTLE
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="pointer-events-none absolute bottom-3 left-3 flex max-w-[calc(100%-24px)] flex-wrap gap-1.5">
              {[
                { id: 1, label: "US" },
                { id: 2, label: "DE" },
                { id: 3, label: "SU" },
                { id: 0, label: "NEUTRAL" },
              ].map((item) => (
                <span
                  key={item.id}
                  className="flex items-center gap-1.5 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[9px] font-black uppercase tracking-wider text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)]"
                >
                  <span
                    className="inline-block h-2.5 w-2.5 border border-[var(--border-hard)]"
                    style={{ backgroundColor: factionColor(item.id) }}
                  />
                  {item.label}
                </span>
              ))}
              <span className="flex items-center gap-1.5 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[9px] font-black uppercase tracking-wider text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)]">
                <span className="inline-block h-2.5 w-2.5 rotate-45 border border-[var(--border-hard)] bg-[#ff4d00]" />
                BATTLE
              </span>
              <span className="flex items-center gap-1.5 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[9px] font-black uppercase tracking-wider text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)]">
                <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-[#00e5ff]" />
                LIVE ACTION
              </span>
            </div>
          </div>

          <div className="relative min-h-0">
            <div className="flex flex-col xl:absolute xl:inset-0">
              <div className="shrink-0 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-3">
                <div className="font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                  CAPITAL CONTROL // {MAP_DATA.capitals.length} MAJOR CITIES
                </div>
                <div className="mt-2 grid grid-cols-4 gap-2">
                  {[1, 2, 3, 0].map((templateId) => (
                    <div key={templateId} className="border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 py-1.5">
                      <div className="font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                        {templateId === 0 ? "NEU" : factionShort(templateId)}
                      </div>
                      <div className="mt-0.5 font-sans text-[18px] font-black leading-none tabular-nums text-[var(--text)]">
                        {formatNumber(ownedCounts[templateId] ?? 0)}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                  <span>
                    LIVE ACTION GAMES:{" "}
                    <span style={{ color: LIVE_ACTION_COLOR }}>{formatNumber(liveActionRows.length)}</span>
                  </span>
                  <span>BATTLEFIELDS IN BATTLE: {formatNumber(activeBattleRows.length)}</span>
                  {war?.pointsNeededForVictory ? (
                    <span>{formatNumber(war.pointsNeededForVictory)} VP TARGET</span>
                  ) : null}
                </div>
              </div>

              <div className="flex min-h-0 flex-col border-b-2 border-[var(--border-hard)] xl:flex-[0.65]">
                <div className="shrink-0 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5">
                  <div className="font-mono text-[10px] font-black uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                    // LIVE ACTION GAMES (PLAYERS ON SERVER)
                  </div>
                </div>
                <div className="max-h-[220px] min-h-0 flex-1 overflow-y-auto xl:max-h-none">
                  {liveActionRows.length === 0 ? (
                    <div className="px-4 py-3 font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      NO LIVE ACTION GAMES
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--border)]">
                      {liveActionRows.map(({ battlefield, game }) => (
                        <button
                          key={`live-row-${battlefield.id}`}
                          type="button"
                          onMouseEnter={() => setHoveredId(battlefield.id)}
                          onMouseLeave={() => setHoveredId((current) => (current === battlefield.id ? null : current))}
                          onClick={() => focusOn(battlefield.x, battlefield.y)}
                          className="flex w-full items-center justify-between gap-2 px-4 py-2 text-left hover:bg-[var(--surface-muted)]"
                          title={`Zoom to ${battlefield.name}`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="relative inline-flex h-3 w-3 shrink-0 items-center justify-center">
                              <span className="absolute inset-0 rounded-full border-2 border-[#00e5ff]" />
                              <span className="absolute inset-[3px] rounded-full bg-[#00e5ff]" />
                            </span>
                            <span className="truncate font-medium text-[11px] text-[var(--text)]">
                              {battlefield.name}
                            </span>
                          </span>
                          <span
                            className="shrink-0 font-mono text-[8px] font-black uppercase tracking-wider"
                            style={{ color: LIVE_ACTION_COLOR }}
                          >
                            {game.ending ? "ENDING // " : ""}
                            {formatNumber(game.players)} PLAYERS
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex min-h-0 flex-col border-b-2 border-[var(--border-hard)] xl:flex-[1.15]">
                <div className="shrink-0 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5">
                  <div className="font-mono text-[10px] font-black uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                    // BATTLEFIELDS IN BATTLE
                  </div>
                </div>
                <div className="max-h-[280px] min-h-0 flex-1 overflow-y-auto xl:max-h-none">
                  {activeBattleRows.length === 0 ? (
                    <div className="px-4 py-3 font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      NO ACTIVE BATTLEFIELDS
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--border)]">
                      {activeBattleRows.map((battlefield) => {
                        const live = actionGames.has(battlefield.id);
                        return (
                          <button
                            key={`active-row-${battlefield.id}`}
                            type="button"
                            onMouseEnter={() => setHoveredId(battlefield.id)}
                            onMouseLeave={() =>
                              setHoveredId((current) => (current === battlefield.id ? null : current))
                            }
                            onClick={() => focusOn(battlefield.x, battlefield.y)}
                            className="flex w-full items-center justify-between gap-2 px-4 py-2 text-left hover:bg-[var(--surface-muted)]"
                            title={`Zoom to ${battlefield.name}`}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span className="inline-block h-2.5 w-2.5 shrink-0 rotate-45 border border-[var(--border-hard)] bg-[#ff4d00]" />
                              <span className="truncate font-medium text-[11px] text-[var(--text)]">
                                {battlefield.name}
                              </span>
                            </span>
                            <span
                              className={cn(
                                "shrink-0 font-mono text-[8px] font-black uppercase tracking-wider",
                                live ? "" : "text-[#ff4d00]",
                              )}
                              style={live ? { color: LIVE_ACTION_COLOR } : undefined}
                            >
                              {live ? "LIVE" : "BATTLE"}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex min-h-0 flex-1 flex-col">
                <div className="shrink-0 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5">
                  <div className="font-mono text-[10px] font-black uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                    // CAPITALS
                  </div>
                </div>
                <div className="max-h-[320px] min-h-0 flex-1 overflow-y-auto xl:max-h-none">
                  <div className="divide-y divide-[var(--border)]">
                    {capitalRows.map((capital) => (
                      <button
                        key={capital.battlefieldId}
                        type="button"
                        onMouseEnter={() => setHoveredId(capital.battlefieldId)}
                        onMouseLeave={() =>
                          setHoveredId((current) => (current === capital.battlefieldId ? null : current))
                        }
                        onClick={() => focusOn(capital.x, capital.y)}
                        className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-[var(--surface-muted)]"
                        title={`Zoom to ${capital.name}`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className="inline-block h-3 w-3 shrink-0 border-2 border-[var(--border-hard)]"
                            style={{ backgroundColor: factionColor(capital.owner) }}
                          />
                          <span className="truncate font-medium text-[12px] text-[var(--text)]">{capital.name}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {capital.actionGame ? (
                            <span
                              className="brut-tag"
                              style={{ backgroundColor: LIVE_ACTION_COLOR, color: "#001014" }}
                            >
                              LIVE
                            </span>
                          ) : capital.inBattle ? (
                            <span className="brut-tag">BATTLE</span>
                          ) : null}
                          <span className="font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                            {factionShort(capital.owner)}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
