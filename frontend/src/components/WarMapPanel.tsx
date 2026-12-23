import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { Delaunay } from "d3-delaunay";
import { Maximize2, Minimize2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { WarMapBattleModal } from "@/components/WarMapBattleModal";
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
const BATTLE_MARKER_COLOR = "#ff4d00";
const LIVE_ACTION_COLOR = "#00e5ff";
const SKIRMISH_COLOR = "#ffd400";

type ConnectionState = "owned" | "skirmish" | "contested";

interface MapView {
  x: number;
  y: number;
  width: number;
  height: number;
}

function fitView(aspect: number): MapView {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  if (safeAspect >= 1) {
    return { x: 0, y: 0, width: MAP_SIZE, height: MAP_SIZE / safeAspect };
  }
  const width = MAP_SIZE * safeAspect;
  return { x: (MAP_SIZE - width) / 2, y: 0, width, height: MAP_SIZE };
}

function fitWidthFor(aspect: number): number {
  return aspect >= 1 ? MAP_SIZE : MAP_SIZE * aspect;
}

function minWidthFor(aspect: number): number {
  const fitWidth = fitWidthFor(aspect);
  return aspect >= 1
    ? Math.min(fitWidth, MIN_VIEW_SIZE * aspect)
    : Math.min(fitWidth, MIN_VIEW_SIZE);
}

function clampView(view: MapView): MapView {
  return {
    ...view,
    x: clamp(view.x, 0, Math.max(0, MAP_SIZE - view.width)),
    y: clamp(view.y, 0, Math.max(0, MAP_SIZE - view.height)),
  };
}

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
  const [aspect, setAspect] = useState(1);
  const [view, setView] = useState<MapView>(() => fitView(1));
  const [dragging, setDragging] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedBattleId, setSelectedBattleId] = useState<string | null>(null);
  const [mapWidth, setMapWidth] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const mapRef = useRef<HTMLDivElement | null>(null);
  const mapStageRef = useRef<HTMLDivElement | null>(null);
  const widgetRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    viewX: number;
    viewY: number;
    viewWidth: number;
    viewHeight: number;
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

  const connectionsById = useMemo(
    () => new Map((MAP_DATA.connections ?? []).map((connection) => [connection.id, connection])),
    [],
  );

  const skirmishRows = useMemo(() => {
    const liveIds = new Set(mapBattlefields.map((battlefield) => battlefield.id));
    const rows = [];
    for (const skirmish of warMap?.skirmishes ?? []) {
      const connection = connectionsById.get(skirmish.supplyLineId);
      if (!connection || !liveIds.has(connection.from) || !liveIds.has(connection.to)) continue;
      const from = battlefieldsById.get(connection.from);
      const to = battlefieldsById.get(connection.to);
      if (!from || !to) continue;
      const rawPosition = Number.isFinite(skirmish.position) ? skirmish.position : 0.5;
      const position = clamp(rawPosition, 0, 1);
      rows.push({
        id: `${skirmish.supplyLineId}:${skirmish.battleId ?? position}`,
        supplyLineId: skirmish.supplyLineId,
        position,
        excludedFactionTemplateId: skirmish.excludedFactionTemplateId ?? 0,
        resources: skirmish.resources ?? [],
        from,
        to,
        x: from.x + (to.x - from.x) * position,
        y: from.y + (to.y - from.y) * position,
      });
    }
    return rows.sort((a, b) => a.supplyLineId.localeCompare(b.supplyLineId));
  }, [battlefieldsById, connectionsById, mapBattlefields, warMap]);

  const skirmishLineIds = useMemo(
    () => new Set(skirmishRows.map((skirmish) => skirmish.supplyLineId)),
    [skirmishRows],
  );

  const skirmishByBattlefieldId = useMemo(() => {
    const map = new Map<
      string,
      {
        otherName: string;
        resources: {
          factionTemplateId: number;
          assaultTeamCount: number;
          assaultTeams: { commandNodeTemplateId: number; count: number }[];
        }[];
      }
    >();
    for (const skirmish of skirmishRows) {
      map.set(skirmish.from.id, {
        otherName: skirmish.to.name,
        resources: skirmish.resources,
      });
      map.set(skirmish.to.id, {
        otherName: skirmish.from.name,
        resources: skirmish.resources,
      });
    }
    return map;
  }, [skirmishRows]);

  const resourcesByBattlefield = useMemo(
    () =>
      new Map(
        (warMap?.battleResources ?? []).map((battle) => [battle.battlefieldId, battle.resources]),
      ),
    [warMap],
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
    const hasSupplyLineStatus = (warMap?.supplyLines?.length ?? 0) > 0;
    const groups = new Map<
      string,
      { state: ConnectionState; owner: number; fragments: string[] }
    >();
    for (const connection of MAP_DATA.connections ?? []) {
      if (!liveIds.has(connection.from) || !liveIds.has(connection.to)) continue;
      const from = battlefieldsById.get(connection.from);
      const to = battlefieldsById.get(connection.to);
      if (!from || !to) continue;
      let state: ConnectionState = "owned";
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
  }, [battlefieldsById, mapBattlefields, ownerByBattlefield, skirmishLineIds, warMap]);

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

  const startingBattleRows = useMemo(
    () => activeBattleRows.filter((battlefield) => !actionGames.has(battlefield.id)),
    [actionGames, activeBattleRows],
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

  const minViewDimension = Math.min(view.width, view.height);
  const markerScale = Math.max(
    Math.sqrt(minViewDimension / MAP_SIZE),
    mapWidth > 0 ? (minViewDimension / mapWidth) * 0.5 : 0,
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
    const onFullscreenChange = () => {
      setFullscreen(document.fullscreenElement === widgetRef.current);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!fullscreen) {
      setAspect(1);
      return;
    }
    const stage = mapStageRef.current;
    if (!stage) return;
    const updateAspect = () => {
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      if (width > 0 && height > 0) {
        setAspect(width / height);
      }
    };
    updateAspect();
    const observer = new ResizeObserver(updateAspect);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [fullscreen]);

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
      setView((previous) => {
        const worldX = previous.x + px * previous.width;
        const worldY = previous.y + py * previous.height;
        const nextWidth = clamp(
          previous.width * factor,
          minWidthFor(aspect),
          fitWidthFor(aspect),
        );
        const nextHeight = nextWidth / aspect;
        return clampView({
          x: worldX - px * nextWidth,
          y: worldY - py * nextHeight,
          width: nextWidth,
          height: nextHeight,
        });
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [aspect]);

  const zoomBy = (factor: number) => {
    setView((previous) => {
      const nextWidth = clamp(
        previous.width * factor,
        minWidthFor(aspect),
        fitWidthFor(aspect),
      );
      const nextHeight = nextWidth / aspect;
      const centerX = previous.x + previous.width / 2;
      const centerY = previous.y + previous.height / 2;
      return clampView({
        x: centerX - nextWidth / 2,
        y: centerY - nextHeight / 2,
        width: nextWidth,
        height: nextHeight,
      });
    });
  };

  const focusOn = (x: number, y: number, size = 760) => {
    const nextWidth = clamp(
      size * Math.max(1, aspect),
      minWidthFor(aspect),
      fitWidthFor(aspect),
    );
    const nextHeight = nextWidth / aspect;
    setView(
      clampView({
        x: x - nextWidth / 2,
        y: y - nextHeight / 2,
        width: nextWidth,
        height: nextHeight,
      }),
    );
  };

  const fittedView = fitView(aspect);
  const resetView = () => setView(fittedView);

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
      viewWidth: view.width,
      viewHeight: view.height,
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
      return;
    }
    const px = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const py = clamp((event.clientY - rect.top) / rect.height, 0, 1);
    const nearest = pickNearestBattlefield(
      view.x + px * view.width,
      view.y + py * view.height,
    );
    setHoveredId(nearest?.id ?? null);
  };

  const endDrag = (event: PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (drag?.pointerId === event.pointerId) {
      dragRef.current = null;
      setDragging(false);
      if (!drag.moved) {
        const rect = event.currentTarget.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const px = clamp((event.clientX - rect.left) / rect.width, 0, 1);
          const py = clamp((event.clientY - rect.top) / rect.height, 0, 1);
          const nearest = pickNearestBattlefield(
            view.x + px * view.width,
            view.y + py * view.height,
          );
          if (nearest && activeBattles.has(nearest.id)) {
            setSelectedBattleId(nearest.id);
          }
        }
      }
    }
  };

  const hoveredBattlefield = hoveredId ? battlefieldsById.get(hoveredId) : undefined;
  const hoveredOwner = hoveredBattlefield ? (ownerByBattlefield.get(hoveredBattlefield.id) ?? 0) : 0;
  const hoveredInBattle = hoveredBattlefield ? activeBattles.has(hoveredBattlefield.id) : false;
  const hoveredActionGame = hoveredBattlefield ? actionGames.get(hoveredBattlefield.id) : undefined;
  const hoveredSkirmish = hoveredBattlefield
    ? skirmishByBattlefieldId.get(hoveredBattlefield.id)
    : undefined;
  const hoveredResources = hoveredBattlefield
    ? (resourcesByBattlefield.get(hoveredBattlefield.id) ?? [])
    : [];
  const selectedBattlefield = selectedBattleId ? battlefieldsById.get(selectedBattleId) : undefined;

  const renderResources = (
    resources:
      | {
          factionTemplateId: number;
          assaultTeamCount: number;
        }[]
      | undefined,
  ) => {
    if (!resources || resources.length === 0) return null;
    return resources.map((resource) => (
      <span key={resource.factionTemplateId} className="flex items-center gap-1">
        <span
          className="inline-block h-2 w-2 border border-[var(--border-hard)]"
          style={{ backgroundColor: factionColor(resource.factionTemplateId) }}
        />
        {factionShort(resource.factionTemplateId)} {formatNumber(resource.assaultTeamCount)}
      </span>
    ));
  };
  const hoveredStyle = hoveredBattlefield
    ? {
        left: `clamp(110px, ${((hoveredBattlefield.x - view.x) / view.width) * 100}%, calc(100% - 110px))`,
        top: `clamp(112px, ${((hoveredBattlefield.y - view.y) / view.height) * 100}%, calc(100% - 8px))`,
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
    <div
      ref={widgetRef}
      className={cn(
        "min-w-0",
        fullscreen && "flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg)]",
      )}
    >
      <Card className={cn(fullscreen && "flex min-h-0 flex-1 flex-col border-0 shadow-none")}>
        <CardHeader className="flex-row items-center justify-between gap-2">
          <CardTitle>War Map</CardTitle>
          <div className="flex min-w-0 items-center justify-end gap-2">
            <span className="hidden font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)] sm:inline">
              {warMap ? "LIVE WARFARE CONTROL // SCROLL TO ZOOM // DRAG TO PAN" : "CAPITALS FALLBACK // NO LIVE MAP STATUS"}
            </span>
            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen war map"}
              title={fullscreen ? "Exit fullscreen" : "Fullscreen war map"}
              className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2.5 font-mono text-[9px] font-black uppercase tracking-wider text-[var(--text)] hover:bg-[var(--surface-muted)]"
            >
              {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{fullscreen ? "Exit" : "Fullscreen"}</span>
            </button>
          </div>
        </CardHeader>
        <CardContent className={cn("p-0", fullscreen && "flex min-h-0 flex-1 flex-col overflow-y-auto xl:overflow-hidden")}>
          <div className="shrink-0 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="font-mono text-[10px] font-black uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                CAPITAL CONTROL // {MAP_DATA.capitals.length} MAJOR CITIES
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {[1, 2, 3, 0].map((templateId) => (
                  <div
                    key={templateId}
                    className="flex items-center gap-1.5 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 py-1"
                  >
                    <span className="font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      {templateId === 0 ? "NEU" : factionShort(templateId)}
                    </span>
                    <span className="font-sans text-[15px] font-black leading-none tabular-nums text-[var(--text)]">
                      {formatNumber(ownedCounts[templateId] ?? 0)}
                    </span>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)] sm:ml-auto">
                <span>
                  BATTLES RUNNING:{" "}
                  <span style={{ color: LIVE_ACTION_COLOR }}>{formatNumber(liveActionRows.length)}</span>
                </span>
                <span>BATTLES STARTING: {formatNumber(startingBattleRows.length)}</span>
                <span>
                  SKIRMISHES:{" "}
                  <span style={{ color: SKIRMISH_COLOR }}>
                    {formatNumber(skirmishRows.length)}
                  </span>
                </span>
                {war?.pointsNeededForVictory ? (
                  <span>{formatNumber(war.pointsNeededForVictory)} VP TARGET</span>
                ) : null}
              </div>
            </div>
          </div>
          <div
            className={cn(
              "grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_300px]",
              fullscreen && "min-h-0 flex-1 xl:grid-rows-[minmax(0,1fr)]",
            )}
          >
            <div
              ref={mapStageRef}
              className={cn("min-w-0", fullscreen && "min-h-0 overflow-hidden")}
            >
          <div
            ref={mapRef}
            className={cn(
              "relative touch-none overflow-hidden border-b-2 border-[var(--border-hard)] bg-[#1f2c32] select-none xl:border-r-2 xl:border-b-0",
              fullscreen && "h-full w-full border-b-0 xl:border-b-0",
            )}
          >
            <svg
              viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
              preserveAspectRatio="none"
              className={cn(
                fullscreen ? "block h-full w-full" : "block aspect-square w-full",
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
              <g opacity={0.15} clipPath="url(#warmap-territory-clip)">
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
                {connectionPaths.map((connection) => {
                  const isSkirmish = connection.state === "skirmish";
                  const isContested = connection.state === "contested";
                  const stroke = isSkirmish
                    ? SKIRMISH_COLOR
                    : isContested
                      ? factionColor(0)
                      : factionColor(connection.owner);
                  const strokeOpacity = isSkirmish
                    ? 0.95
                    : isContested
                      ? 0.4
                      : connection.owner === 0
                        ? 0.3
                        : 0.55;
                  return (
                    <path
                      key={`connection-${connection.state}-${connection.owner}`}
                      d={connection.path}
                      fill="none"
                      stroke={stroke}
                      strokeOpacity={strokeOpacity}
                      strokeWidth={(isSkirmish ? 2.7 : isContested ? 1.7 : 2) * markerScale}
                      strokeLinecap="round"
                      strokeDasharray={
                        isContested
                          ? `${5 * markerScale} ${4 * markerScale}`
                          : undefined
                      }
                    />
                  );
                })}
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

              <g className="pointer-events-none">
                {skirmishRows.map((skirmish) => (
                  <g
                    key={`skirmish-${skirmish.id}`}
                    transform={`translate(${skirmish.x} ${skirmish.y})`}
                  >
                    <circle
                      r={6.25 * markerScale}
                      fill={SKIRMISH_COLOR}
                      filter="url(#warmap-battle-glow-filter)"
                      className="warmap-battle-glow"
                    />
                    <path
                      d={`M ${-2.9 * markerScale} ${-2.9 * markerScale} L ${2.9 * markerScale} ${2.9 * markerScale} M ${2.9 * markerScale} ${-2.9 * markerScale} L ${-2.9 * markerScale} ${2.9 * markerScale}`}
                      stroke="#0b0b0b"
                      strokeWidth={2.4 * markerScale}
                      strokeLinecap="round"
                    />
                    <path
                      d={`M ${-2.9 * markerScale} ${-2.9 * markerScale} L ${2.9 * markerScale} ${2.9 * markerScale} M ${2.9 * markerScale} ${-2.9 * markerScale} L ${-2.9 * markerScale} ${2.9 * markerScale}`}
                      stroke={SKIRMISH_COLOR}
                      strokeWidth={1.25 * markerScale}
                      strokeLinecap="round"
                    />
                  </g>
                ))}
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

              <g className="pointer-events-none">
                {MAP_DATA.capitals.map((capital) => {
                  const battlefield = battlefieldsById.get(capital.battlefieldId);
                  if (!battlefield) return null;
                  const hovered = hoveredId === capital.battlefieldId;
                  return (
                    <text
                      key={`capital-label-${capital.battlefieldId}`}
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
                  );
                })}
              </g>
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
                {Math.round((MAP_SIZE / view.width) * 100)}%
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
                disabled={
                  Math.abs(view.width - fittedView.width) < 0.5 &&
                  Math.abs(view.height - fittedView.height) < 0.5 &&
                  Math.abs(view.x - fittedView.x) < 0.5 &&
                  Math.abs(view.y - fittedView.y) < 0.5
                }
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
                    {hoveredActionGame.ending ? "BATTLE ENDING" : "BATTLE RUNNING"} //{" "}
                    {formatNumber(hoveredActionGame.players)} PLAYERS
                  </div>
                ) : (
                  <div
                    className={cn(
                      "mt-1 font-mono text-[9px] font-black uppercase tracking-wider",
                      hoveredInBattle ? "text-[#ff4d00]" : "text-[var(--text-muted)]",
                    )}
                  >
                    {hoveredInBattle ? "BATTLE STARTING // NO PLAYERS ON ACTION SERVER" : "NO BATTLE STARTING"}
                  </div>
                )}
                {hoveredActionGame && hoveredInBattle ? (
                  <div className="mt-0.5 font-mono text-[9px] font-black uppercase tracking-wider text-[#ff4d00]">
                    BATTLE RUNNING
                  </div>
                ) : null}
                {hoveredSkirmish ? (
                  <div className="mt-1">
                    <div
                      className="font-mono text-[9px] font-black uppercase tracking-wider"
                      style={{ color: SKIRMISH_COLOR }}
                    >
                      SKIRMISH // {hoveredSkirmish.otherName}
                    </div>
                    {hoveredSkirmish.resources.length > 0 ? (
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                        <span className="text-[var(--text-muted)]">SKIRMISH ATs:</span>
                        {renderResources(hoveredSkirmish.resources)}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {hoveredResources.length > 0 ? (
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                    <span className="text-[var(--text-muted)]">BATTLE ATs:</span>
                    {renderResources(hoveredResources)}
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
                BATTLES STARTING
              </span>
              <span className="flex items-center gap-1.5 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[9px] font-black uppercase tracking-wider text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)]">
                <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-[#00e5ff]" />
                BATTLES RUNNING
              </span>
              <span className="flex items-center gap-1.5 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[9px] font-black uppercase tracking-wider text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)]">
                <span style={{ color: SKIRMISH_COLOR }}>✕</span>
                SKIRMISHES
              </span>
            </div>
          </div>
            </div>

          <div className="relative min-h-0">
            <div className="flex flex-col xl:absolute xl:inset-0">
              <div className="flex min-h-0 flex-col border-b-2 border-[var(--border-hard)] xl:flex-1 xl:basis-0">
                <div className="shrink-0 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5">
                  <div className="font-mono text-[10px] font-black uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                    // BATTLES RUNNING
                  </div>
                </div>
                <div className="max-h-[240px] min-h-0 flex-1 overflow-y-auto xl:max-h-none">
                  {liveActionRows.length === 0 ? (
                    <div className="px-4 py-3 font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      NO BATTLES RUNNING
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--border)]">
                      {liveActionRows.map(({ battlefield, game }) => {
                        const resources = resourcesByBattlefield.get(battlefield.id);
                        return (
                          <button
                            key={`live-row-${battlefield.id}`}
                            type="button"
                            onMouseEnter={() => setHoveredId(battlefield.id)}
                            onMouseLeave={() =>
                              setHoveredId((current) => (current === battlefield.id ? null : current))
                            }
                            onClick={() => {
                              focusOn(battlefield.x, battlefield.y);
                              setSelectedBattleId(battlefield.id);
                            }}
                            className="flex w-full items-center justify-between gap-2 px-4 py-2 text-left hover:bg-[var(--surface-muted)]"
                            title={`Battle resources: ${battlefield.name}`}
                          >
                            <span className="flex min-w-0 flex-col gap-0.5">
                              <span className="flex min-w-0 items-center gap-2">
                                <span className="relative inline-flex h-3 w-3 shrink-0 items-center justify-center">
                                  <span className="absolute inset-0 rounded-full border-2 border-[#00e5ff]" />
                                  <span className="absolute inset-[3px] rounded-full bg-[#00e5ff]" />
                                </span>
                                <span className="truncate font-medium text-[11px] text-[var(--text)]">
                                  {battlefield.name}
                                </span>
                              </span>
                              {resources && resources.length > 0 ? (
                                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-5 font-mono text-[8px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                  <span className="text-[var(--text-secondary)]">ATs:</span>
                                  {renderResources(resources)}
                                </span>
                              ) : null}
                            </span>
                            <span
                              className="shrink-0 font-mono text-[8px] font-black uppercase tracking-wider"
                              style={{ color: LIVE_ACTION_COLOR }}
                            >
                              {game.ending ? "ENDING // " : ""}
                              {formatNumber(game.players)} PLAYERS
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex min-h-0 flex-col border-b-2 border-[var(--border-hard)] xl:flex-1 xl:basis-0">
                <div className="shrink-0 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5">
                  <div className="font-mono text-[10px] font-black uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                    // BATTLES STARTING
                  </div>
                </div>
                <div className="max-h-[240px] min-h-0 flex-1 overflow-y-auto xl:max-h-none">
                  {startingBattleRows.length === 0 ? (
                    <div className="px-4 py-3 font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      NO BATTLES STARTING
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--border)]">
                      {startingBattleRows.map((battlefield) => {
                        const live = actionGames.has(battlefield.id);
                        const resources = resourcesByBattlefield.get(battlefield.id);
                        return (
                          <button
                            key={`active-row-${battlefield.id}`}
                            type="button"
                            onMouseEnter={() => setHoveredId(battlefield.id)}
                            onMouseLeave={() =>
                              setHoveredId((current) => (current === battlefield.id ? null : current))
                            }
                            onClick={() => {
                              focusOn(battlefield.x, battlefield.y);
                              setSelectedBattleId(battlefield.id);
                            }}
                            className="flex w-full items-center justify-between gap-2 px-4 py-2 text-left hover:bg-[var(--surface-muted)]"
                            title={`Battle resources: ${battlefield.name}`}
                          >
                            <span className="flex min-w-0 flex-col gap-0.5">
                              <span className="flex min-w-0 items-center gap-2">
                                <span className="inline-block h-2.5 w-2.5 shrink-0 rotate-45 border border-[var(--border-hard)] bg-[#ff4d00]" />
                                <span className="truncate font-medium text-[11px] text-[var(--text)]">
                                  {battlefield.name}
                                </span>
                              </span>
                              {resources && resources.length > 0 ? (
                                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-[18px] font-mono text-[8px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                                  <span className="text-[var(--text-secondary)]">ATs:</span>
                                  {renderResources(resources)}
                                </span>
                              ) : null}
                            </span>
                            <span
                              className={cn(
                                "shrink-0 font-mono text-[8px] font-black uppercase tracking-wider",
                                live ? "" : "text-[#ff4d00]",
                              )}
                              style={live ? { color: LIVE_ACTION_COLOR } : undefined}
                            >
                              {live ? "RUNNING" : "STARTING"}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex min-h-0 flex-col xl:flex-1 xl:basis-0">
                <div className="shrink-0 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5">
                  <div className="font-mono text-[10px] font-black uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                    // CAPITALS
                  </div>
                </div>
                <div className="max-h-[240px] min-h-0 flex-1 overflow-y-auto xl:max-h-none">
                  <div className="divide-y divide-[var(--border)]">
                    {capitalRows.map((capital) => (
                      <button
                        key={capital.battlefieldId}
                        type="button"
                        onMouseEnter={() => setHoveredId(capital.battlefieldId)}
                        onMouseLeave={() =>
                          setHoveredId((current) => (current === capital.battlefieldId ? null : current))
                        }
                        onClick={() => {
                          focusOn(capital.x, capital.y);
                          if (capital.inBattle) setSelectedBattleId(capital.battlefieldId);
                        }}
                        className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-[var(--surface-muted)]"
                        title={capital.inBattle ? `Battle resources: ${capital.name}` : `Zoom to ${capital.name}`}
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
                              RUNNING
                            </span>
                          ) : capital.inBattle ? (
                            <span className="brut-tag">STARTING</span>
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
      {selectedBattlefield ? (
        <WarMapBattleModal
          battlefieldName={selectedBattlefield.name}
          owner={ownerByBattlefield.get(selectedBattlefield.id) ?? 0}
          actionGame={actionGames.get(selectedBattlefield.id)}
          resources={resourcesByBattlefield.get(selectedBattlefield.id)}
          palette={palette}
          onClose={() => setSelectedBattleId(null)}
        />
      ) : null}
    </div>
  );
}
