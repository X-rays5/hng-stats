import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { Delaunay } from "d3-delaunay";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import warMapData from "@/data/warMap.json";
import type { Palette } from "@/lib/colors";
import { formatNumber } from "@/lib/format";
import type { Snapshot } from "@/lib/api";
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

const MAP_DATA = warMapData as {
  mapSize: number;
  battlefields: StaticBattlefield[];
  capitals: StaticCapital[];
};

const MAP_SIZE = MAP_DATA.mapSize;
const MIN_VIEW_SIZE = 360;
const INITIAL_VIEW = { x: 0, y: 0, size: MAP_SIZE };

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

  const voronoi = useMemo(() => {
    const points = MAP_DATA.battlefields.map((battlefield) => [battlefield.x, battlefield.y] as [number, number]);
    const delaunay = Delaunay.from(points);
    return delaunay.voronoi([0, 0, MAP_SIZE, MAP_SIZE]);
  }, []);

  const cellPaths = useMemo(
    () => MAP_DATA.battlefields.map((_, index) => voronoi.renderCell(index) ?? ""),
    [voronoi],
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

  const activeBattles = useMemo(() => new Set(warMap?.activeBattles ?? []), [warMap]);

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
          };
        })
        .filter((capital) => battlefieldsById.has(capital.battlefieldId))
        .sort((a, b) => a.owner - b.owner || a.name.localeCompare(b.name)),
    [activeBattles, battlefieldsById, ownerByBattlefield],
  );

  const activeBattleRows = useMemo(
    () =>
      [...activeBattles]
        .map((id) => battlefieldsById.get(id))
        .filter((battlefield): battlefield is StaticBattlefield => Boolean(battlefield))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [activeBattles, battlefieldsById],
  );

  const hoverCandidates = useMemo(() => {
    const candidates = new Map<string, StaticBattlefield>();
    for (const capital of MAP_DATA.capitals) {
      const battlefield = battlefieldsById.get(capital.battlefieldId);
      if (battlefield) candidates.set(battlefield.id, battlefield);
    }
    for (const battlefield of activeBattleRows) {
      candidates.set(battlefield.id, battlefield);
    }
    return [...candidates.values()];
  }, [activeBattleRows, battlefieldsById]);

  const ownedCounts = useMemo(() => {
    const counts: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
    for (const capital of capitalRows) {
      counts[capital.owner] = (counts[capital.owner] ?? 0) + 1;
    }
    return counts;
  }, [capitalRows]);

  const markerScale = Math.sqrt(view.size / MAP_SIZE);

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
  const hoveredStyle = hoveredBattlefield
    ? {
        left: `${clamp(((hoveredBattlefield.x - view.x) / view.size) * 100, 12, 88)}%`,
        top: `${clamp(((hoveredBattlefield.y - view.y) / view.size) * 100, 14, 86)}%`,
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
              <image
                href="/warmap-background.webp"
                x={0}
                y={0}
                width={MAP_SIZE}
                height={MAP_SIZE}
                preserveAspectRatio="none"
              />
              <g opacity={0.45}>
                {MAP_DATA.battlefields.map((battlefield, index) => (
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

              {MAP_DATA.capitals.map((capital) => {
                const battlefield = battlefieldsById.get(capital.battlefieldId);
                if (!battlefield) return null;
                const owner = ownerByBattlefield.get(capital.battlefieldId) ?? 0;
                const inBattle = activeBattles.has(capital.battlefieldId);
                const hovered = hoveredId === capital.battlefieldId;
                const baseRadius = 11 * markerScale * (hovered ? 1.3 : inBattle ? 1.12 : 1);
                return (
                  <g key={`capital-${capital.battlefieldId}`} className="pointer-events-none">
                    <circle
                      cx={battlefield.x}
                      cy={battlefield.y}
                      r={baseRadius}
                      fill={factionColor(owner)}
                      stroke={hovered ? "#ffffff" : inBattle ? "#ff4d00" : "#0b0b0b"}
                      strokeWidth={(hovered ? 3.5 : inBattle ? 3 : 2.2) * markerScale}
                    />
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
                      r={17 * markerScale}
                      fill="none"
                      stroke="#ff4d00"
                      strokeWidth={(hovered ? 3.6 : 2.8) * markerScale}
                      className="warmap-battle-pulse"
                    />
                    <g className="warmap-battle-spin">
                      <circle
                        r={12.5 * markerScale}
                        fill="none"
                        stroke="#ff4d00"
                        strokeWidth={2 * markerScale}
                        strokeDasharray={`${4 * markerScale} ${5 * markerScale}`}
                      />
                      <line
                        x1={0}
                        y1={-19 * markerScale}
                        x2={0}
                        y2={-13 * markerScale}
                        stroke="#ff4d00"
                        strokeWidth={2.8 * markerScale}
                        strokeLinecap="square"
                      />
                      <line
                        x1={0}
                        y1={19 * markerScale}
                        x2={0}
                        y2={13 * markerScale}
                        stroke="#ff4d00"
                        strokeWidth={2.8 * markerScale}
                        strokeLinecap="square"
                      />
                      <line
                        x1={-19 * markerScale}
                        y1={0}
                        x2={-13 * markerScale}
                        y2={0}
                        stroke="#ff4d00"
                        strokeWidth={2.8 * markerScale}
                        strokeLinecap="square"
                      />
                      <line
                        x1={19 * markerScale}
                        y1={0}
                        x2={13 * markerScale}
                        y2={0}
                        stroke="#ff4d00"
                        strokeWidth={2.8 * markerScale}
                        strokeLinecap="square"
                      />
                    </g>
                    <path
                      d={`M 0 ${-8 * markerScale} L ${8 * markerScale} 0 L 0 ${8 * markerScale} L ${-8 * markerScale} 0 Z`}
                      fill={hovered ? "#ffffff" : "#ff4d00"}
                      stroke={hovered ? "#ff4d00" : "#ffffff"}
                      strokeWidth={2 * markerScale}
                    />
                    <circle r={2.4 * markerScale} fill={hovered ? "#ff4d00" : "#ffffff"} />
                    {hovered ? (
                      <circle
                        r={22 * markerScale}
                        fill="none"
                        stroke="#ffffff"
                        strokeWidth={1.6 * markerScale}
                        opacity={0.85}
                      />
                    ) : null}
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
                className="pointer-events-none absolute z-20 min-w-[150px] max-w-[230px] -translate-x-1/2 -translate-y-[125%] border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 py-2 shadow-[3px_3px_0_var(--shadow-hard)]"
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
                <div
                  className={cn(
                    "mt-1 font-mono text-[9px] font-black uppercase tracking-wider",
                    hoveredInBattle ? "text-[#ff4d00]" : "text-[var(--text-muted)]",
                  )}
                >
                  {hoveredInBattle ? "⚔ ACTION GAME ONGOING" : "NO ACTIVE ACTION GAME"}
                </div>
              </div>
            ) : null}

            <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap gap-1.5">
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
            </div>
          </div>

          <div className="flex min-h-0 flex-col">
            <div className="border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-3">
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
              {war ? (
                <div className="mt-2 font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                  ACTIVE ACTION GAMES: {formatNumber(activeBattleRows.length)}
                  {war.pointsNeededForVictory ? ` // ${formatNumber(war.pointsNeededForVictory)} VP TARGET` : ""}
                </div>
              ) : null}
            </div>

            <div className="max-h-[520px] overflow-y-auto">
              <div className="border-b-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-2.5">
                <div className="font-mono text-[10px] font-black uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                  // ACTION GAME BATTLEFIELDS
                </div>
              </div>
              {activeBattleRows.length === 0 ? (
                <div className="border-b border-[var(--border)] px-4 py-3 font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  NO ACTIVE ACTION GAMES
                </div>
              ) : (
                <div className="divide-y divide-[var(--border)] border-b-2 border-[var(--border-hard)]">
                  {activeBattleRows.map((battlefield) => (
                    <button
                      key={`active-row-${battlefield.id}`}
                      type="button"
                      onMouseEnter={() => setHoveredId(battlefield.id)}
                      onMouseLeave={() => setHoveredId((current) => (current === battlefield.id ? null : current))}
                      onClick={() => focusOn(battlefield.x, battlefield.y)}
                      className="flex w-full items-center justify-between gap-2 px-4 py-2 text-left hover:bg-[var(--surface-muted)]"
                      title={`Zoom to ${battlefield.name}`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="inline-block h-2.5 w-2.5 shrink-0 rotate-45 border border-[var(--border-hard)] bg-[#ff4d00]" />
                        <span className="truncate font-medium text-[11px] text-[var(--text)]">{battlefield.name}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[8px] font-black uppercase tracking-wider text-[#ff4d00]">
                        ACTION
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <div className="border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5">
                <div className="font-mono text-[10px] font-black uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                  // CAPITALS
                </div>
              </div>
              <div className="divide-y divide-[var(--border)]">
                {capitalRows.map((capital) => (
                  <button
                    key={capital.battlefieldId}
                    type="button"
                    onMouseEnter={() => setHoveredId(capital.battlefieldId)}
                    onMouseLeave={() => setHoveredId((current) => (current === capital.battlefieldId ? null : current))}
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
                      {capital.inBattle ? <span className="brut-tag">ACTION</span> : null}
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
      </CardContent>
    </Card>
  );
}
