import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";
import { Bell, BellRing, Maximize2, Minimize2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tag } from "@/components/ui/tag";
import { ArCountdown } from "@/components/ArCountdown";
import { BattleAlertOptions } from "@/components/BattleAlertOptions";
import { SectionTabs, type SectionTabOption } from "@/components/SectionTabs";
import { WarMapBattleModal } from "@/components/WarMapBattleModal";
import { useBattleAlerts } from "@/hooks/useBattleAlerts";
import { useFullscreen } from "@/hooks/useFullscreen";
import { useMapWheelZoom } from "@/hooks/useMapWheelZoom";
import { useNow } from "@/hooks/useNow";
import {
  WAR_MAP_FACTION_LABELS,
  useWarMapFilter,
  type WarMapFactionFilter,
} from "@/hooks/useWarMapFilter";
import {
  WarMapActiveBattleMarkersLayer,
  WarMapCapitalLabelsLayer,
  WarMapCapitalsLayer,
  WarMapCityDotsLayer,
  WarMapConnectionsLayer,
  WarMapSkirmishLayer,
  WarMapSvgDefs,
} from "@/components/WarMapLayers";
import type { Palette } from "@/lib/colors";
import { isArSoon, projectAutoResolver, type AutoResolverProjection } from "@/lib/autoResolver";
import { evaluateBattleFun, funSideSummary, type BattleFunStatus } from "@/lib/funBattle";
import { formatNumber } from "@/lib/format";
import type { Snapshot, WarMapActionGame, WarMapFactionResources } from "@/lib/api";
import { buildTerritoryGeometry } from "@/lib/territoryGeometry";
import { cn } from "@/lib/utils";
import {
  BATTLEFIELDS_BY_ID,
  CAPITAL_IDS,
  LIVE_ACTION_COLOR,
  MAP_DATA,
  MAP_SIZE,
  battleParticipantIds,
  buildActionGames,
  buildConnectionPaths,
  buildOwnerByBattlefield,
  buildSkirmishRows,
  clamp,
  factionColor as factionColorFor,
  factionLabel,
  factionShort,
  skirmishParticipantIds,
  type SkirmishRow,
  type StaticBattlefield,
} from "@/lib/warMap";
import {
  clampView,
  dragViewAt,
  fitView,
  fitWidthFor,
  minWidthFor,
  zoomViewBy,
  type MapView,
} from "@/lib/warMapViewport";

interface WarMapPanelProps {
  latest: Snapshot | null | undefined;
  palette: Palette;
}

export function WarMapPanel({ latest, palette }: WarMapPanelProps) {
  const war = latest?.wars?.[0] ?? null;
  const warMap = latest?.warMap ?? null;
  const hasMap = Boolean(war || warMap);
  const mapUid = useId().replace(/:/g, "");
  const battleGlowFilterId = `warmap-battle-glow-${mapUid}`;
  const liveGlowFilterId = `warmap-live-glow-${mapUid}`;
  const territoryClipId = `warmap-territory-clip-${mapUid}`;
  const [aspect, setAspect] = useState(1);
  const [view, setView] = useState<MapView>(() => fitView(1));
  const [dragging, setDragging] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedBattleId, setSelectedBattleId] = useState<string | null>(null);
  const [selectedSkirmishId, setSelectedSkirmishId] = useState<string | null>(null);
  const [unfunOnly, setUnfunOnly] = useState(false);
  const [arSoonOnly, setArSoonOnly] = useState(false);
  const now = useNow(30_000);
  const toggleUnfunOnly = () => {
    const next = !unfunOnly;
    setUnfunOnly(next);
    if (next) setArSoonOnly(false);
  };
  const toggleArSoonOnly = () => {
    const next = !arSoonOnly;
    setArSoonOnly(next);
    if (next) setUnfunOnly(false);
  };
  const {
    filter: factionFilter,
    setFilter: setFactionFilter,
    templateId: selectedFactionTemplateId,
  } = useWarMapFilter();
  const autoAlertFilterLabel =
    factionFilter === "all" ? null : WAR_MAP_FACTION_LABELS[factionFilter];
  const [mapWidth, setMapWidth] = useState(0);
  const [autoAlertPending, setAutoAlertPending] = useState(false);
  const { autoWatchAll, toggleAutoWatchAll } = useBattleAlerts();
  const mapRef = useRef<HTMLDivElement | null>(null);
  const mapStageRef = useRef<HTMLDivElement | null>(null);
  const widgetRef = useRef<HTMLDivElement | null>(null);
  const { fullscreen, toggleFullscreen } = useFullscreen(widgetRef);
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
  const viewRef = useRef(view);
  viewRef.current = view;
  const viewAnimRef = useRef<number | null>(null);
  const cancelViewAnimation = () => {
    if (viewAnimRef.current !== null) {
      cancelAnimationFrame(viewAnimRef.current);
      viewAnimRef.current = null;
    }
  };
  useEffect(() => () => cancelViewAnimation(), []);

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

  const { cellPaths, coveragePath } = useMemo(
    () => buildTerritoryGeometry(mapBattlefields),
    [mapBattlefields],
  );
  const battlefieldsById = BATTLEFIELDS_BY_ID;

  const ownerByBattlefield = useMemo(() => buildOwnerByBattlefield(war, warMap), [war, warMap]);

  const allSkirmishRows = useMemo(
    () => buildSkirmishRows(warMap?.skirmishes, mapBattlefields),
    [mapBattlefields, warMap],
  );
  const allActionGames = useMemo(() => buildActionGames(warMap?.actionGames), [warMap]);
  const allActiveBattles = useMemo(() => new Set(warMap?.activeBattles ?? []), [warMap]);
  const battleResourcesById = useMemo(
    () => new Map((warMap?.battleResources ?? []).map((battle) => [battle.battlefieldId, battle])),
    [warMap],
  );
  const arProjectionByBattlefieldId = useMemo(
    () =>
      new Map(
        (warMap?.battleResources ?? []).map((battle) => [
          battle.battlefieldId,
          projectAutoResolver(battle.resources),
        ]),
      ),
    [warMap],
  );

  const activeBattles = useMemo(() => {
    if (selectedFactionTemplateId === null) return allActiveBattles;
    const visible = new Set<string>();
    for (const battlefieldId of allActiveBattles) {
      const owner = ownerByBattlefield.get(battlefieldId) ?? 0;
      const participants = battleParticipantIds(battleResourcesById.get(battlefieldId), owner);
      if (participants.has(selectedFactionTemplateId)) visible.add(battlefieldId);
    }
    return visible;
  }, [allActiveBattles, battleResourcesById, ownerByBattlefield, selectedFactionTemplateId]);

  const actionGames = useMemo(() => {
    if (selectedFactionTemplateId === null) return allActionGames;
    const visible = new Map<string, WarMapActionGame>();
    for (const [battlefieldId, game] of allActionGames) {
      const owner = ownerByBattlefield.get(battlefieldId) ?? 0;
      const participants = battleParticipantIds(battleResourcesById.get(battlefieldId), owner);
      if (participants.has(selectedFactionTemplateId)) visible.set(battlefieldId, game);
    }
    return visible;
  }, [allActionGames, battleResourcesById, ownerByBattlefield, selectedFactionTemplateId]);

  const arProjectionBySkirmishId = useMemo(
    () => new Map(allSkirmishRows.map((row) => [row.id, projectAutoResolver(row.resources)])),
    [allSkirmishRows],
  );

  const skirmishRows = useMemo(() => {
    if (selectedFactionTemplateId === null) return allSkirmishRows;
    return allSkirmishRows.filter((row) =>
      skirmishParticipantIds(row, ownerByBattlefield).has(selectedFactionTemplateId),
    );
  }, [allSkirmishRows, ownerByBattlefield, selectedFactionTemplateId]);

  // Fun/unfun tickets only make sense for battles that have not started yet.
  // Running action games are excluded from the ticket calculation everywhere.
  const funBattleByBattlefieldId = useMemo(
    () =>
      new Map<string, BattleFunStatus>(
        (warMap?.battleResources ?? [])
          .filter((battle) => !allActionGames.has(battle.battlefieldId))
          .map((battle) => [battle.battlefieldId, evaluateBattleFun(battle.resources, "battle")]),
      ),
    [allActionGames, warMap],
  );

  const funBattleBySkirmishId = useMemo(
    () =>
      new Map<string, BattleFunStatus>(
        allSkirmishRows.map((skirmish) => [
          skirmish.id,
          evaluateBattleFun(skirmish.resources, "skirmish"),
        ]),
      ),
    [allSkirmishRows],
  );

  const resourcesByBattlefield = useMemo(
    () =>
      new Map(
        (warMap?.battleResources ?? []).map((battle) => [battle.battlefieldId, battle.resources]),
      ),
    [warMap],
  );

  const unfunBattlefieldIds = useMemo(
    () =>
      new Set(
        [...funBattleByBattlefieldId.entries()]
          .filter(([, fun]) => fun.anyUnfun)
          .map(([battlefieldId]) => battlefieldId),
      ),
    [funBattleByBattlefieldId],
  );

  const unfunSkirmishIds = useMemo(
    () =>
      new Set(
        [...funBattleBySkirmishId.entries()]
          .filter(([, fun]) => fun.anyUnfun)
          .map(([skirmishId]) => skirmishId),
      ),
    [funBattleBySkirmishId],
  );

  const unfunBattleCount = useMemo(
    () => [...activeBattles].filter((id) => unfunBattlefieldIds.has(id)).length,
    [activeBattles, unfunBattlefieldIds],
  );
  const unfunSkirmishCount = useMemo(
    () => skirmishRows.filter((row) => unfunSkirmishIds.has(row.id)).length,
    [skirmishRows, unfunSkirmishIds],
  );

  const arSoonBattlefieldIds = useMemo(
    () =>
      new Set(
        (warMap?.battleResources ?? [])
          .filter(
            (battle) =>
              Boolean(funBattleByBattlefieldId.get(battle.battlefieldId)?.allFun) &&
              isArSoon(
                {
                  activationTimeMs: battle.activationTimeMs,
                  startTimeMs: battle.startTimeMs,
                },
                now,
              ),
          )
          .map((battle) => battle.battlefieldId),
      ),
    [funBattleByBattlefieldId, now, warMap],
  );

  const arSoonSkirmishIds = useMemo(
    () =>
      new Set(
        allSkirmishRows
          .filter(
            (row) =>
              row.players === 0 &&
              Boolean(funBattleBySkirmishId.get(row.id)?.allFun) &&
              isArSoon(
                {
                  activationTimeMs: row.activationTimeMs,
                  startTimeMs: row.startTimeMs,
                },
                now,
              ),
          )
          .map((row) => row.id),
      ),
    [allSkirmishRows, funBattleBySkirmishId, now],
  );

  const arSoonBattleCount = useMemo(
    () => [...activeBattles].filter((id) => arSoonBattlefieldIds.has(id)).length,
    [activeBattles, arSoonBattlefieldIds],
  );
  const arSoonSkirmishCount = useMemo(
    () => skirmishRows.filter((row) => arSoonSkirmishIds.has(row.id)).length,
    [arSoonSkirmishIds, skirmishRows],
  );

  const visibleActiveBattles = useMemo(() => {
    if (!unfunOnly && !arSoonOnly) return activeBattles;
    const visible = new Set<string>();
    const targetIds = unfunOnly ? unfunBattlefieldIds : arSoonBattlefieldIds;
    for (const battlefieldId of activeBattles) {
      if (targetIds.has(battlefieldId)) visible.add(battlefieldId);
    }
    return visible;
  }, [activeBattles, arSoonBattlefieldIds, arSoonOnly, unfunBattlefieldIds, unfunOnly]);

  // Running action games are excluded from fun/unfun/AR-soon calculations, so
  // none of them are shown while one of those filters is active.
  const visibleActionGames = useMemo(() => {
    if (!unfunOnly && !arSoonOnly) return actionGames;
    return new Map<string, WarMapActionGame>();
  }, [actionGames, arSoonOnly, unfunOnly]);

  const visibleSkirmishRows = useMemo(() => {
    if (unfunOnly) return skirmishRows.filter((row) => unfunSkirmishIds.has(row.id));
    if (arSoonOnly) return skirmishRows.filter((row) => arSoonSkirmishIds.has(row.id));
    return skirmishRows;
  }, [arSoonOnly, arSoonSkirmishIds, skirmishRows, unfunOnly, unfunSkirmishIds]);

  const skirmishByBattlefieldId = useMemo(() => {
    const map = new Map<
      string,
      {
        id: string;
        otherName: string;
        resources: WarMapFactionResources[];
        fun?: BattleFunStatus;
        players: number;
        ending: boolean;
        startTimeMs: number | null;
        activationTimeMs: number | null;
      }
    >();
    for (const skirmish of visibleSkirmishRows) {
      const fun = funBattleBySkirmishId.get(skirmish.id);
      const entry = {
        id: skirmish.id,
        resources: skirmish.resources,
        fun,
        players: skirmish.players,
        ending: skirmish.ending,
        startTimeMs: skirmish.startTimeMs,
        activationTimeMs: skirmish.activationTimeMs,
      };
      map.set(skirmish.from.id, {
        ...entry,
        otherName: skirmish.to.name,
      });
      map.set(skirmish.to.id, {
        ...entry,
        otherName: skirmish.from.name,
      });
    }
    return map;
  }, [funBattleBySkirmishId, visibleSkirmishRows]);

  const connectionPaths = useMemo(
    () =>
      buildConnectionPaths({
        battlefields: mapBattlefields,
        supplyLines: warMap?.supplyLines,
        skirmishRows: visibleSkirmishRows,
        ownerByBattlefield,
      }),
    [mapBattlefields, ownerByBattlefield, visibleSkirmishRows, warMap],
  );

  const factionColor = (templateId: number) => factionColorFor(palette, templateId);

  const factionFilterOptions = useMemo<SectionTabOption<WarMapFactionFilter>[]>(
    () => [
      { value: "all", label: "All" },
      ...(
        [
          { value: "us", label: "US", templateId: 1 },
          { value: "de", label: "GE", templateId: 2 },
          { value: "su", label: "SU", templateId: 3 },
        ] as const
      ).map((option) => ({
        value: option.value,
        label: (
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block h-2.5 w-2.5 border border-[var(--border-hard)]"
              style={{ backgroundColor: factionColorFor(palette, option.templateId) }}
            />
            {option.label}
          </span>
        ),
      })),
    ],
    [palette],
  );

  useEffect(() => {
    if (selectedBattleId && !visibleActiveBattles.has(selectedBattleId)) {
      setSelectedBattleId(null);
    }
    if (
      selectedSkirmishId &&
      !visibleSkirmishRows.some((skirmish) => skirmish.id === selectedSkirmishId)
    ) {
      setSelectedSkirmishId(null);
    }
  }, [visibleActiveBattles, selectedBattleId, selectedSkirmishId, visibleSkirmishRows]);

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
            inBattle: visibleActiveBattles.has(capital.battlefieldId),
            actionGame: visibleActionGames.get(capital.battlefieldId),
          };
        })
        .filter((capital) => battlefieldsById.has(capital.battlefieldId))
        .sort((a, b) => a.owner - b.owner || a.name.localeCompare(b.name)),
    [visibleActionGames, visibleActiveBattles, battlefieldsById, ownerByBattlefield],
  );

  const activeBattleRows = useMemo(
    () =>
      [...visibleActiveBattles]
        .map((id) => battlefieldsById.get(id))
        .filter((battlefield): battlefield is StaticBattlefield => Boolean(battlefield))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [visibleActiveBattles, battlefieldsById],
  );

  const startingBattleRows = useMemo(
    () => activeBattleRows.filter((battlefield) => !visibleActionGames.has(battlefield.id)),
    [visibleActionGames, activeBattleRows],
  );

  const capitalIds = CAPITAL_IDS;

  const liveActionRows = useMemo(
    () =>
      [...visibleActionGames.values()]
        .map((game) => {
          const battlefield = battlefieldsById.get(game.battlefieldId);
          return battlefield ? { battlefield, game } : null;
        })
        .filter(
          (row): row is { battlefield: StaticBattlefield; game: WarMapActionGame } => row !== null,
        )
        .sort((a, b) => a.battlefield.name.localeCompare(b.battlefield.name)),
    [visibleActionGames, battlefieldsById],
  );

  const runningSkirmishRows = useMemo(
    () =>
      visibleSkirmishRows
        .filter((skirmish) => skirmish.players > 0)
        .sort(
          (a, b) =>
            Number(a.ending) - Number(b.ending) ||
            a.from.name.localeCompare(b.from.name) ||
            a.to.name.localeCompare(b.to.name),
        ),
    [visibleSkirmishRows],
  );

  const unfunStartingCount = startingBattleRows.filter(
    (battlefield) => funBattleByBattlefieldId.get(battlefield.id)?.anyUnfun,
  ).length;
  const arSoonStartingCount = startingBattleRows.filter((battlefield) =>
    arSoonBattlefieldIds.has(battlefield.id),
  ).length;

  const railMin = (rows: number, rowHeight: number, emptyHeight = 110, cap = 300) =>
    rows === 0 ? emptyHeight : Math.min(cap, 44 + rows * rowHeight);
  const liveRailStyle = {
    "--rail-min": `${railMin(liveActionRows.length + runningSkirmishRows.length, 68)}px`,
  } as CSSProperties;
  const startingRailStyle = {
    "--rail-min": `${railMin(startingBattleRows.length, 132)}px`,
  } as CSSProperties;
  const skirmishRailStyle = {
    "--rail-min": `${railMin(visibleSkirmishRows.length, 82)}px`,
  } as CSSProperties;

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
    if (!hasMap) return;
    const element = mapRef.current;
    if (!element) return;
    const updateWidth = () => setMapWidth(element.clientWidth);
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasMap]);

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
    cancelViewAnimation();
    setView(fitView(aspect));
  }, [aspect]);

  useMapWheelZoom({
    mapRef,
    aspect,
    enabled: hasMap,
    setView,
    onBeforeZoom: cancelViewAnimation,
  });

  const animateViewTo = (target: MapView, duration = 280) => {
    cancelViewAnimation();
    const prefersReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const from = viewRef.current;
    if (prefersReduced || duration <= 0) {
      setView(target);
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      if (progress < 1) {
        setView({
          x: from.x + (target.x - from.x) * eased,
          y: from.y + (target.y - from.y) * eased,
          width: from.width + (target.width - from.width) * eased,
          height: from.height + (target.height - from.height) * eased,
        });
        viewAnimRef.current = requestAnimationFrame(step);
      } else {
        viewAnimRef.current = null;
        setView(target);
      }
    };
    viewAnimRef.current = requestAnimationFrame(step);
  };

  const zoomBy = (factor: number) => {
    cancelViewAnimation();
    setView((previous) => zoomViewBy(previous, aspect, factor));
  };

  const focusOn = (x: number, y: number, size = 760) => {
    const nextWidth = clamp(size * Math.max(1, aspect), minWidthFor(aspect), fitWidthFor(aspect));
    const nextHeight = nextWidth / aspect;
    animateViewTo(
      clampView({
        x: x - nextWidth / 2,
        y: y - nextHeight / 2,
        width: nextWidth,
        height: nextHeight,
      }),
    );
  };

  const fittedView = fitView(aspect);
  const resetView = () => animateViewTo(fittedView);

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
    cancelViewAnimation();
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
      setView(dragViewAt(drag, event.clientX, event.clientY, rect));
      return;
    }
    const px = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const py = clamp((event.clientY - rect.top) / rect.height, 0, 1);
    const nearest = pickNearestBattlefield(view.x + px * view.width, view.y + py * view.height);
    setHoveredId(nearest?.id ?? null);
  };

  const cancelDrag = (event: PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (drag?.pointerId === event.pointerId) {
      dragRef.current = null;
      setDragging(false);
    }
  };

  const endDrag = (event: PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (drag && drag.pointerId !== event.pointerId) return;
    cancelDrag(event);
    if (drag && !drag.moved) {
      const rect = event.currentTarget.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const px = clamp((event.clientX - rect.left) / rect.width, 0, 1);
        const py = clamp((event.clientY - rect.top) / rect.height, 0, 1);
        const nearest = pickNearestBattlefield(view.x + px * view.width, view.y + py * view.height);
        if (nearest && visibleActiveBattles.has(nearest.id)) {
          setSelectedSkirmishId(null);
          setSelectedBattleId(nearest.id);
        }
      }
    }
  };

  const hoveredBattlefield = hoveredId ? battlefieldsById.get(hoveredId) : undefined;
  const hoveredOwner = hoveredBattlefield
    ? (ownerByBattlefield.get(hoveredBattlefield.id) ?? 0)
    : 0;
  const hoveredInBattle = hoveredBattlefield
    ? visibleActiveBattles.has(hoveredBattlefield.id)
    : false;
  const hoveredActionGame = hoveredBattlefield
    ? visibleActionGames.get(hoveredBattlefield.id)
    : undefined;
  const hoveredSkirmish = hoveredBattlefield
    ? skirmishByBattlefieldId.get(hoveredBattlefield.id)
    : undefined;
  const hoveredResources = hoveredBattlefield
    ? (resourcesByBattlefield.get(hoveredBattlefield.id) ?? [])
    : [];
  const hoveredBattleFun = hoveredBattlefield
    ? funBattleByBattlefieldId.get(hoveredBattlefield.id)
    : undefined;
  const hoveredSkirmishFun = hoveredSkirmish?.fun;
  const selectedBattlefield = selectedBattleId ? battlefieldsById.get(selectedBattleId) : undefined;
  const selectedSkirmish = selectedSkirmishId
    ? visibleSkirmishRows.find((skirmish) => skirmish.id === selectedSkirmishId)
    : undefined;
  const selectedBattleFun = selectedBattleId
    ? funBattleByBattlefieldId.get(selectedBattleId)
    : undefined;
  const selectedBattleRecord = selectedBattleId
    ? battleResourcesById.get(selectedBattleId)
    : undefined;
  const selectedSkirmishFun = selectedSkirmish
    ? funBattleBySkirmishId.get(selectedSkirmish.id)
    : undefined;

  const hoveredBattleRecord = hoveredBattlefield
    ? battleResourcesById.get(hoveredBattlefield.id)
    : undefined;
  const hoveredBattleAr = hoveredBattlefield
    ? arProjectionByBattlefieldId.get(hoveredBattlefield.id)
    : undefined;
  const hoveredSkirmishAr = hoveredSkirmish
    ? arProjectionBySkirmishId.get(hoveredSkirmish.id)
    : undefined;

  const renderArProjection = (
    projection: AutoResolverProjection | undefined,
    compact = false,
  ): ReactNode => {
    if (!projection?.hasData) return null;
    const ranked = [...projection.sides].sort(
      (a, b) => b.warfundTotal - a.warfundTotal || a.factionTemplateId - b.factionTemplateId,
    );
    const winner = projection.winnerFactionTemplateId ?? 0;
    return (
      <div
        className={cn(
          "font-mono font-bold tracking-[0.04em] text-[var(--text-secondary)] uppercase",
          compact ? "text-[10px] leading-relaxed" : "text-[10px]",
        )}
      >
        <span
          className={cn(
            "font-black",
            projection.tie ? "text-[var(--text-muted)]" : "text-[var(--text)]",
          )}
        >
          AR {projection.tie ? "TIE" : `PICK ${factionShort(winner)}`}
        </span>
        {ranked.map((side) => (
          <span
            key={side.factionTemplateId}
            className={cn(
              "ml-1.5",
              side.factionTemplateId === winner && !projection.tie
                ? "text-[var(--text)]"
                : "text-[var(--text-muted)]",
            )}
          >
            {factionShort(side.factionTemplateId)} {formatNumber(side.warfundTotal)}
          </span>
        ))}
        {!projection.tie && projection.margin > 0 ? (
          <span className="ml-1.5 text-[var(--text-muted)]">
            +{formatNumber(projection.margin)}
          </span>
        ) : null}
      </div>
    );
  };

  const renderFunStatus = (fun: BattleFunStatus | undefined, compact = false): ReactNode => {
    if (!fun) return null;
    return (
      <div
        className={cn(
          "font-mono font-bold uppercase tracking-[0.04em]",
          compact ? "text-[10px] leading-relaxed" : "text-[10px]",
        )}
      >
        <span
          className="font-black"
          style={{ color: fun.anyUnfun ? "var(--unfun)" : "var(--fun)" }}
        >
          {fun.anyUnfun ? "UNFUN" : "FUN"} // {fun.ticketsRequired} TICKETS
          {fun.encounter ? " // ENCOUNTER" : ""}
        </span>
        <span className="ml-1 text-[var(--text-secondary)]">
          {fun.sides
            .map(
              (side) =>
                `${factionShort(side.factionTemplateId)} ${funSideSummary(side)} ${side.isFun ? "OK" : "SHORT"}`,
            )
            .join(" // ")}
        </span>
      </div>
    );
  };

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
        left: `clamp(120px, ${((hoveredBattlefield.x - view.x) / view.width) * 100}%, calc(100% - 120px))`,
        top: `clamp(130px, ${((hoveredBattlefield.y - view.y) / view.height) * 100}%, calc(100% - 8px))`,
      }
    : undefined;

  if (!hasMap) {
    return (
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>Live War Map</CardTitle>
          <span className="brut-tag-muted">No active war</span>
        </CardHeader>
        <CardContent>
          <div className="py-10 text-center font-mono text-[11px] font-bold tracking-[0.05em] text-[var(--text-muted)] uppercase">
            War map data unavailable
          </div>
        </CardContent>
      </Card>
    );
  }

  const panelHeaderClass =
    "flex shrink-0 items-center justify-between gap-2 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-2.5";

  return (
    <div
      ref={widgetRef}
      className={cn(
        "min-w-0",
        fullscreen && "flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg)]",
      )}
    >
      <Card
        className={cn(
          "overflow-hidden",
          fullscreen && "flex min-h-0 flex-1 flex-col border-0 shadow-none",
        )}
      >
        <CardHeader className="flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-[15px] sm:text-base">Live War Map</CardTitle>
              <span className={warMap ? "brut-tag-live" : "brut-tag-muted"}>
                {warMap ? "Live" : "Capitals fallback"}
              </span>
            </div>
            <p className="mt-1 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-muted)] uppercase">
              {warMap
                ? "Scroll to zoom // drag to pan // click a battle or skirmish for details"
                : "No live map status // showing faction capitals only"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <BattleAlertOptions />
            <button
              type="button"
              onClick={async () => {
                if (autoAlertPending) return;
                setAutoAlertPending(true);
                try {
                  await toggleAutoWatchAll();
                } finally {
                  setAutoAlertPending(false);
                }
              }}
              disabled={autoAlertPending}
              aria-pressed={autoWatchAll}
              aria-label={
                autoAlertFilterLabel
                  ? `Automatically notify for active battles involving ${autoAlertFilterLabel}`
                  : "Automatically notify for every active battle"
              }
              title={
                autoWatchAll
                  ? autoAlertFilterLabel
                    ? `Auto-alerts are ON for ${autoAlertFilterLabel} battles only. Change View as to All to cover every battle, or click to disable auto-subscribing.`
                    : "Auto-alerts are ON: every battle that becomes active is subscribed automatically while this tab is open. Click to disable auto-subscribing for new battles."
                  : autoAlertFilterLabel
                    ? `Auto-alerts: subscribe every active battle involving ${autoAlertFilterLabel}. The tab must stay open so this page can send new push subscriptions.`
                    : "Auto-alerts: subscribe every battle that becomes active. The tab must stay open so this page can send new push subscriptions."
              }
              className={cn(
                "inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-2 border-2 border-[var(--border-hard)] px-3 font-mono text-[10px] font-black uppercase tracking-[0.05em] shadow-[2px_2px_0_var(--shadow-hard)] transition-colors disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none",
                autoWatchAll
                  ? "bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-strong)]"
                  : "bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]",
              )}
            >
              {autoWatchAll ? <BellRing className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
              <span>
                {autoAlertPending
                  ? "Working..."
                  : autoWatchAll
                    ? autoAlertFilterLabel
                      ? `Auto-alerts on // ${autoAlertFilterLabel}`
                      : "Auto-alerts on"
                    : autoAlertFilterLabel
                      ? `Auto-alerts // ${autoAlertFilterLabel}`
                      : "Auto-alerts"}
              </span>
            </button>
            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen war map"}
              title={fullscreen ? "Exit fullscreen" : "Fullscreen war map"}
              className="inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-2 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 font-mono text-[10px] font-black tracking-[0.05em] text-[var(--text)] uppercase shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
            >
              {fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              <span>{fullscreen ? "Exit" : "Fullscreen"}</span>
            </button>
          </div>
        </CardHeader>
        <CardContent
          className={cn(
            "p-0",
            fullscreen && "flex min-h-0 flex-1 flex-col overflow-y-auto xl:overflow-hidden",
          )}
        >
          <div className="shrink-0 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] px-4 py-3 sm:px-5">
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="mr-1 font-mono text-[10px] font-black tracking-[0.09em] text-[var(--text-secondary)] uppercase">
                    View as
                  </span>
                  <SectionTabs
                    value={factionFilter}
                    options={factionFilterOptions}
                    onChange={setFactionFilter}
                    ariaLabel="Filter war map by faction"
                    className="pb-1"
                    itemClassName="h-9 px-2.5 sm:px-3"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1.5 border border-[var(--live)]/40 bg-[var(--live-tint)] px-2 py-1 font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--live)] uppercase">
                    Running{" "}
                    <span className="font-black tabular-nums">
                      {formatNumber(liveActionRows.length + runningSkirmishRows.length)}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 border border-[var(--starting)]/40 bg-[var(--starting-tint)] px-2 py-1 font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--starting)] uppercase">
                    Starting{" "}
                    <span className="font-black tabular-nums">
                      {formatNumber(startingBattleRows.length)}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 border border-[var(--skirmish)]/40 bg-[var(--skirmish-tint)] px-2 py-1 font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--skirmish)] uppercase">
                    Skirmishes{" "}
                    <span className="font-black tabular-nums">
                      {formatNumber(visibleSkirmishRows.length)}
                    </span>
                  </span>
                  <button
                    type="button"
                    aria-pressed={unfunOnly}
                    aria-label={unfunOnly ? "Show all battles" : "Show only unfun battles"}
                    title={
                      unfunOnly
                        ? "Unfun filter is ON. Click to show all battles."
                        : "Click to show only unfun battles."
                    }
                    onClick={toggleUnfunOnly}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 border px-2 py-1 font-mono text-[10px] font-bold tracking-[0.04em] uppercase transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
                      unfunOnly
                        ? "border-[var(--unfun)] bg-[var(--unfun)] text-[var(--error-fg)] shadow-[2px_2px_0_var(--shadow-hard)]"
                        : "border-[var(--unfun)]/40 bg-[var(--unfun-tint)] text-[var(--unfun)] hover:border-[var(--unfun)] hover:bg-[var(--unfun)]/15",
                    )}
                  >
                    Unfun{" "}
                    <span className="font-black tabular-nums">
                      {formatNumber(unfunBattleCount + unfunSkirmishCount)}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={arSoonOnly}
                    aria-label={arSoonOnly ? "Show all battles" : "Show only AR soon engagements"}
                    title={
                      arSoonOnly
                        ? "AR SOON filter is ON: showing only fun battles and skirmishes with Auto-Resolver due within 30 minutes. Click to show all."
                        : "AR SOON = fun battles and skirmishes with an Auto-Resolver countdown under 30 minutes. Click to show only AR soon engagements."
                    }
                    onClick={toggleArSoonOnly}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 border px-2 py-1 font-mono text-[10px] font-bold tracking-[0.04em] uppercase transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
                      arSoonOnly
                        ? "border-[var(--warning)] bg-[var(--warning)] text-[var(--warning-fg)] shadow-[2px_2px_0_var(--shadow-hard)]"
                        : "border-[var(--warning)]/40 bg-[var(--warning-tint)] text-[var(--warning)] hover:border-[var(--warning)] hover:bg-[var(--warning)]/15",
                    )}
                  >
                    AR Soon{" "}
                    <span className="font-black tabular-nums">
                      {formatNumber(arSoonBattleCount + arSoonSkirmishCount)}
                    </span>
                  </button>
                  {war?.pointsNeededForVictory ? (
                    <span className="brut-tag-muted">
                      {formatNumber(war.pointsNeededForVictory)} VP target
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="mr-1 font-mono text-[10px] font-black tracking-[0.09em] text-[var(--text-secondary)] uppercase">
                  Capital control
                </span>
                {[1, 2, 3, 0].map((templateId) => (
                  <div
                    key={templateId}
                    className="flex items-center gap-2 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2.5 py-1.5"
                  >
                    <span
                      aria-hidden="true"
                      className="inline-block h-3 w-3 border border-[var(--border-hard)]"
                      style={{ backgroundColor: factionColor(templateId) }}
                    />
                    <span className="font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-secondary)] uppercase">
                      {templateId === 0 ? "NEU" : factionShort(templateId)}
                    </span>
                    <span className="font-sans text-[16px] leading-none font-black tabular-nums text-[var(--text)]">
                      {formatNumber(ownedCounts[templateId] ?? 0)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div
            className={cn(
              "grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_340px]",
              fullscreen && "min-h-0 flex-1 xl:grid-rows-[minmax(0,1fr)]",
            )}
          >
            <div
              ref={mapStageRef}
              className={cn("flex min-w-0 flex-col", fullscreen && "min-h-0 overflow-hidden")}
            >
              <div
                ref={mapRef}
                className={cn(
                  "relative touch-none overflow-hidden border-b-2 border-[var(--border-hard)] bg-[#0f1a21] select-none xl:border-r-2 xl:border-b-0",
                  fullscreen && "min-h-0 w-full flex-1 border-b-0 xl:border-b-0",
                )}
              >
                <svg
                  viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
                  preserveAspectRatio="none"
                  className={cn(
                    fullscreen ? "block h-full w-full" : "block aspect-square w-full",
                    dragging
                      ? "cursor-grabbing"
                      : hoveredBattlefield
                        ? "cursor-pointer"
                        : "cursor-grab",
                  )}
                  role="img"
                  aria-label="Heroes and Generals war map with zoom, pan, faction territory, capitals, and active action games"
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={endDrag}
                  onPointerCancel={cancelDrag}
                  onMouseLeave={() => setHoveredId(null)}
                >
                  <WarMapSvgDefs
                    battleGlowFilterId={battleGlowFilterId}
                    liveGlowFilterId={liveGlowFilterId}
                    clipPathId={territoryClipId}
                    clipPathData={coveragePath}
                    markerScale={markerScale}
                  />
                  <image
                    href="/warmap-background.webp"
                    x={0}
                    y={0}
                    width={MAP_SIZE}
                    height={MAP_SIZE}
                    preserveAspectRatio="none"
                  />
                  <g opacity={0.2} clipPath={`url(#${territoryClipId})`}>
                    {mapBattlefields.map((battlefield, index) => (
                      <path
                        key={battlefield.id}
                        d={cellPaths[index]}
                        fill={factionColor(ownerByBattlefield.get(battlefield.id) ?? 0)}
                        stroke="rgba(0,0,0,0.18)"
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
                  <WarMapConnectionsLayer
                    paths={connectionPaths}
                    markerScale={markerScale}
                    palette={palette}
                  />
                  <WarMapCityDotsLayer
                    battlefields={mapBattlefields}
                    ownerByBattlefield={ownerByBattlefield}
                    hoveredId={hoveredId}
                    markerScale={markerScale}
                    palette={palette}
                  />
                  <WarMapSkirmishLayer
                    rows={visibleSkirmishRows}
                    markerScale={markerScale}
                    battleGlowFilterId={battleGlowFilterId}
                    liveGlowFilterId={liveGlowFilterId}
                    unfunIds={unfunSkirmishIds}
                    onSelect={(skirmish: SkirmishRow) => {
                      setSelectedBattleId(null);
                      setSelectedSkirmishId(skirmish.id);
                    }}
                  />
                  <WarMapCapitalsLayer
                    ownerByBattlefield={ownerByBattlefield}
                    activeBattles={visibleActiveBattles}
                    actionGames={visibleActionGames}
                    hoveredId={hoveredId}
                    markerScale={markerScale}
                    palette={palette}
                    liveGlowFilterId={liveGlowFilterId}
                    unfunBattlefieldIds={unfunBattlefieldIds}
                  />
                  <WarMapActiveBattleMarkersLayer
                    battlefields={activeBattleRows}
                    hoveredId={hoveredId}
                    markerScale={markerScale}
                    battleGlowFilterId={battleGlowFilterId}
                    unfunBattlefieldIds={unfunBattlefieldIds}
                  />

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
                          filter={`url(#${liveGlowFilterId})`}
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

                  <WarMapCapitalLabelsLayer
                    hoveredId={hoveredId}
                    markerScale={markerScale}
                    activeBattles={visibleActiveBattles}
                  />
                </svg>

                <div className="absolute top-3 right-3 flex items-center gap-1">
                  <button
                    type="button"
                    aria-label="Zoom out"
                    title="Zoom out"
                    onClick={() => zoomBy(1.25)}
                    className="flex h-9 w-9 cursor-pointer items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] font-mono text-[18px] leading-none font-black text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                  >
                    −
                  </button>
                  <span className="flex h-9 min-w-[58px] items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2 font-mono text-[11px] font-black tabular-nums text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)]">
                    {Math.round((MAP_SIZE / view.width) * 100)}%
                  </span>
                  <button
                    type="button"
                    aria-label="Zoom in"
                    title="Zoom in"
                    onClick={() => zoomBy(1 / 1.25)}
                    className="flex h-9 w-9 cursor-pointer items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] font-mono text-[18px] leading-none font-black text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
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

                {hoveredBattlefield ? (
                  <div
                    className="hng-popover-in pointer-events-none absolute z-20 w-[250px] max-w-[calc(100%-16px)] -translate-x-1/2 -translate-y-[125%] border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3.5 py-3 shadow-[4px_4px_0_var(--shadow-hard)]"
                    style={hoveredStyle}
                  >
                    <div className="font-sans text-[13px] leading-tight font-black tracking-[-0.01em] text-[var(--text)] uppercase">
                      {hoveredBattlefield.name}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-secondary)] uppercase">
                      <span
                        className="inline-block h-2.5 w-2.5 border border-[var(--border-hard)]"
                        style={{ backgroundColor: factionColor(hoveredOwner) }}
                      />
                      {factionLabel(hoveredOwner)}
                    </div>
                    {hoveredActionGame ? (
                      <div
                        className="mt-1.5 font-mono text-[10px] font-black tracking-[0.05em] uppercase"
                        style={{ color: "var(--live)" }}
                      >
                        {hoveredActionGame.ending ? "Battle ending" : "Battle running"} //{" "}
                        {formatNumber(hoveredActionGame.players)} players
                      </div>
                    ) : (
                      <div
                        className={cn(
                          "mt-1.5 font-mono text-[10px] font-black tracking-[0.05em] uppercase",
                          hoveredInBattle ? "text-[var(--starting)]" : "text-[var(--text-muted)]",
                        )}
                      >
                        {hoveredInBattle
                          ? "Battle starting // no players on action server"
                          : "No battle starting"}
                      </div>
                    )}
                    {hoveredBattlefield &&
                    hoveredInBattle &&
                    CAPITAL_IDS.has(hoveredBattlefield.id) ? (
                      <div className="mt-1.5 font-mono text-[10px] font-black tracking-[0.05em] text-[var(--skirmish)] uppercase">
                        Capital battle
                      </div>
                    ) : null}
                    {hoveredSkirmish ? (
                      <div className="mt-1.5">
                        <div className="font-mono text-[10px] font-black tracking-[0.05em] text-[var(--skirmish)] uppercase">
                          Skirmish // {hoveredSkirmish.otherName}
                        </div>
                        {hoveredSkirmish.players > 0 ? (
                          <div
                            className="mt-1.5 font-mono text-[10px] font-black tracking-[0.05em] uppercase"
                            style={{ color: "var(--live)" }}
                          >
                            {hoveredSkirmish.ending ? "Skirmish ending" : "Skirmish running"} //{" "}
                            {formatNumber(hoveredSkirmish.players)} players
                          </div>
                        ) : null}
                        {hoveredSkirmish.resources.length > 0 ? (
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--text-secondary)] uppercase">
                            <span className="text-[var(--text-muted)]">Skirmish ATs:</span>
                            {renderResources(hoveredSkirmish.resources)}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {hoveredResources.length > 0 ? (
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--text-secondary)] uppercase">
                        <span className="text-[var(--text-muted)]">Battle ATs:</span>
                        {renderResources(hoveredResources)}
                      </div>
                    ) : null}
                    {hoveredBattleFun || hoveredSkirmishFun ? (
                      <div className="mt-2 space-y-1 border-t border-[var(--border)] pt-2">
                        {hoveredBattleFun ? renderFunStatus(hoveredBattleFun, true) : null}
                        {hoveredSkirmishFun ? renderFunStatus(hoveredSkirmishFun, true) : null}
                      </div>
                    ) : null}
                    {hoveredBattleAr?.hasData || hoveredSkirmishAr?.hasData ? (
                      <div className="mt-2 space-y-1.5 border-t border-[var(--border)] pt-2">
                        {hoveredBattleAr?.hasData ? (
                          <div>
                            {renderArProjection(hoveredBattleAr, true)}
                            {hoveredInBattle &&
                            !hoveredActionGame &&
                            hoveredBattleFun?.allFun &&
                            hoveredBattleRecord ? (
                              <div className="mt-1">
                                <ArCountdown
                                  timing={{
                                    activationTimeMs: hoveredBattleRecord.activationTimeMs,
                                    startTimeMs: hoveredBattleRecord.startTimeMs,
                                  }}
                                />
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                        {hoveredSkirmishAr?.hasData ? (
                          <div>
                            {renderArProjection(hoveredSkirmishAr, true)}
                            {hoveredSkirmish &&
                            hoveredSkirmish.players === 0 &&
                            hoveredSkirmish.fun?.allFun ? (
                              <div className="mt-1">
                                <ArCountdown
                                  timing={{
                                    activationTimeMs: hoveredSkirmish.activationTimeMs,
                                    startTimeMs: hoveredSkirmish.startTimeMs,
                                  }}
                                />
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-2.5 xl:border-b-0">
                <span className="font-mono text-[10px] font-black tracking-[0.08em] text-[var(--text-secondary)] uppercase">
                  Legend
                </span>
                {[
                  { id: 1, label: "US" },
                  { id: 2, label: "GE" },
                  { id: 3, label: "SU" },
                  { id: 0, label: "Neutral" },
                ].map((item) => (
                  <span
                    key={item.id}
                    className="inline-flex items-center gap-1.5 font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--text-secondary)] uppercase"
                  >
                    <span
                      className="inline-block h-2.5 w-2.5 border border-[var(--border-hard)]"
                      style={{ backgroundColor: factionColor(item.id) }}
                    />
                    {item.label}
                  </span>
                ))}
                <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--text-secondary)] uppercase">
                  <span className="inline-block h-2.5 w-2.5 rotate-45 border border-[var(--border-hard)] bg-[#ff4d00]" />
                  Starting
                </span>
                <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--text-secondary)] uppercase">
                  <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-[#00e5ff]" />
                  Running
                </span>
                <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--text-secondary)] uppercase">
                  <span className="text-[12px] leading-none font-black text-[#ffd400]">✕</span>
                  Skirmish
                </span>
                <button
                  type="button"
                  aria-pressed={unfunOnly}
                  aria-label={unfunOnly ? "Show all battles" : "Show only unfun battles"}
                  onClick={toggleUnfunOnly}
                  title={
                    unfunOnly
                      ? "UNFUN filter is ON: showing only unfun battles and skirmishes. Click to show all."
                      : "UNFUN = fails Battle Director ticket criteria; battles already running in an action game are excluded; dashed red ring on map. Click to show only unfun battles."
                  }
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 border px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-[0.04em] uppercase transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
                    unfunOnly
                      ? "border-[var(--unfun)] bg-[var(--unfun)] text-[var(--error-fg)]"
                      : "border-[var(--unfun)]/40 bg-[var(--unfun-tint)] text-[var(--unfun)] hover:border-[var(--unfun)]",
                  )}
                >
                  <span className="inline-block h-3 w-3 rounded-full border-2 border-dashed border-[#ff3b30]" />
                  Unfun
                </button>
                <button
                  type="button"
                  aria-pressed={arSoonOnly}
                  aria-label={arSoonOnly ? "Show all battles" : "Show only AR soon engagements"}
                  onClick={toggleArSoonOnly}
                  title={
                    arSoonOnly
                      ? "AR SOON filter is ON: showing only fun battles and skirmishes with Auto-Resolver due within 30 minutes. Click to show all."
                      : "AR SOON = fun battles and skirmishes with an Auto-Resolver countdown under 30 minutes."
                  }
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 border px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-[0.04em] uppercase transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
                    arSoonOnly
                      ? "border-[var(--warning)] bg-[var(--warning)] text-[var(--warning-fg)]"
                      : "border-[var(--warning)]/40 bg-[var(--warning-tint)] text-[var(--warning)] hover:border-[var(--warning)]",
                  )}
                >
                  <span className="inline-block h-3 w-3 border-2 border-current" />
                  AR Soon
                </button>
              </div>
            </div>

            <div className="relative min-h-0">
              <div className="flex flex-col xl:absolute xl:inset-0">
                <div
                  className="warmap-rail-section flex min-h-0 flex-col border-b-2 border-[var(--border-hard)]"
                  style={liveRailStyle}
                >
                  <div className={panelHeaderClass}>
                    <span className="inline-flex items-center gap-2 font-mono text-[11px] font-black tracking-[0.06em] text-[var(--text)] uppercase">
                      <span
                        className="inline-block h-2 w-2 rounded-full bg-[var(--live)]"
                        aria-hidden="true"
                      />
                      Battles running
                    </span>
                    <span className="brut-tag-live">
                      {formatNumber(liveActionRows.length + runningSkirmishRows.length)} total
                    </span>
                  </div>
                  <div className="max-h-[260px] overflow-y-auto xl:max-h-none xl:min-h-0 xl:flex-1">
                    {liveActionRows.length + runningSkirmishRows.length === 0 ? (
                      <div className="px-4 py-5 font-mono text-[11px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                        {unfunOnly
                          ? "No unfun battles running"
                          : arSoonOnly
                            ? "AR soon filter hides running battles"
                            : "No battles running"}
                      </div>
                    ) : (
                      <div className="divide-y divide-[var(--border)]">
                        {liveActionRows.map(({ battlefield, game }) => {
                          const resources = resourcesByBattlefield.get(battlefield.id);
                          return (
                            <button
                              key={`live-row-${battlefield.id}`}
                              type="button"
                              aria-current={
                                selectedBattleId === battlefield.id ? "true" : undefined
                              }
                              onMouseEnter={() => setHoveredId(battlefield.id)}
                              onMouseLeave={() =>
                                setHoveredId((current) =>
                                  current === battlefield.id ? null : current,
                                )
                              }
                              onClick={() => {
                                focusOn(battlefield.x, battlefield.y);
                                setSelectedSkirmishId(null);
                                setSelectedBattleId(battlefield.id);
                              }}
                              className={cn(
                                "flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-[var(--live-tint)]",
                                selectedBattleId === battlefield.id && "bg-[var(--live-tint)]",
                              )}
                              title={`Battle resources: ${battlefield.name}`}
                            >
                              <span className="flex min-w-0 flex-col gap-1">
                                <span className="flex min-w-0 items-center gap-2">
                                  <span className="relative inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                                    <span className="absolute inset-0 rounded-full border-2 border-[var(--live)]" />
                                    <span className="absolute inset-[3px] rounded-full bg-[var(--live)]" />
                                  </span>
                                  <span className="truncate text-[12px] font-semibold text-[var(--text)]">
                                    {battlefield.name}
                                  </span>
                                  {CAPITAL_IDS.has(battlefield.id) ? (
                                    <span
                                      className="brut-tag-skirmish shrink-0"
                                      title="Capital battle"
                                    >
                                      Capital
                                    </span>
                                  ) : null}
                                </span>
                                {resources && resources.length > 0 ? (
                                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-5 font-mono text-[10px] font-bold tracking-[0.03em] text-[var(--text-muted)] uppercase">
                                    <span className="text-[var(--text-secondary)]">ATs:</span>
                                    {renderResources(resources)}
                                  </span>
                                ) : null}
                              </span>
                              <span className="shrink-0 font-mono text-[10px] font-black tracking-[0.04em] text-[var(--live)] uppercase">
                                {game.ending ? "Ending // " : ""}
                                {formatNumber(game.players)} players
                              </span>
                            </button>
                          );
                        })}
                        {runningSkirmishRows.map((skirmish) => {
                          const resources = skirmish.resources;
                          return (
                            <button
                              key={`live-skirmish-row-${skirmish.id}`}
                              type="button"
                              aria-current={selectedSkirmishId === skirmish.id ? "true" : undefined}
                              onMouseEnter={() => setHoveredId(skirmish.from.id)}
                              onMouseLeave={() =>
                                setHoveredId((current) =>
                                  current === skirmish.from.id ? null : current,
                                )
                              }
                              onClick={() => {
                                focusOn(skirmish.x, skirmish.y, 620);
                                setSelectedBattleId(null);
                                setSelectedSkirmishId(skirmish.id);
                              }}
                              className={cn(
                                "flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-[var(--live-tint)]",
                                selectedSkirmishId === skirmish.id && "bg-[var(--live-tint)]",
                              )}
                              title={`Running skirmish: ${skirmish.from.name} - ${skirmish.to.name}`}
                            >
                              <span className="flex min-w-0 flex-col gap-1">
                                <span className="flex min-w-0 items-center gap-2">
                                  <span className="relative inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                                    <span className="absolute inset-0 rounded-full border-2 border-[var(--live)]" />
                                    <span className="absolute inset-[3px] rounded-full bg-[var(--live)]" />
                                  </span>
                                  <span className="truncate text-[12px] font-semibold text-[var(--text)]">
                                    {skirmish.from.name} - {skirmish.to.name}
                                  </span>
                                  <span
                                    className="brut-tag-skirmish shrink-0"
                                    title="Supply line skirmish"
                                  >
                                    Skirmish
                                  </span>
                                </span>
                                {resources.length > 0 ? (
                                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-5 font-mono text-[10px] font-bold tracking-[0.03em] text-[var(--text-muted)] uppercase">
                                    <span className="text-[var(--text-secondary)]">
                                      Skirmish ATs:
                                    </span>
                                    {renderResources(resources)}
                                  </span>
                                ) : null}
                              </span>
                              <span className="shrink-0 font-mono text-[10px] font-black tracking-[0.04em] text-[var(--live)] uppercase">
                                {skirmish.ending ? "Ending // " : ""}
                                {formatNumber(skirmish.players)} players
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                <div
                  className="warmap-rail-section flex min-h-0 flex-col border-b-2 border-[var(--border-hard)]"
                  style={startingRailStyle}
                >
                  <div className={panelHeaderClass}>
                    <span className="inline-flex items-center gap-2 font-mono text-[11px] font-black tracking-[0.06em] text-[var(--text)] uppercase">
                      <span
                        className="inline-block h-2 w-2 rotate-45 bg-[var(--starting)]"
                        aria-hidden="true"
                      />
                      Battles starting
                    </span>
                    <span className="flex flex-wrap items-center gap-1.5">
                      {arSoonStartingCount > 0 ? (
                        <button
                          type="button"
                          aria-pressed={arSoonOnly}
                          aria-label={
                            arSoonOnly ? "Show all battles" : "Show only AR soon engagements"
                          }
                          title={
                            arSoonOnly
                              ? "AR SOON filter is ON. Click to show all battles."
                              : "Click to show only AR soon engagements."
                          }
                          onClick={toggleArSoonOnly}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1 border px-1.5 py-0.5 font-mono text-[10px] font-black tracking-[0.04em] uppercase transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
                            arSoonOnly
                              ? "border-[var(--warning)] bg-[var(--warning)] text-[var(--warning-fg)] ring-2 ring-[var(--warning)] ring-offset-2 ring-offset-[var(--surface-muted)]"
                              : "border-[var(--warning)]/50 bg-[var(--warning-tint)] text-[var(--warning)] hover:border-[var(--warning)]",
                          )}
                        >
                          {formatNumber(arSoonStartingCount)} AR soon
                        </button>
                      ) : null}
                      {unfunStartingCount > 0 ? (
                        <button
                          type="button"
                          aria-pressed={unfunOnly}
                          aria-label={unfunOnly ? "Show all battles" : "Show only unfun battles"}
                          title={
                            unfunOnly
                              ? "Unfun filter is ON. Click to show all battles."
                              : "Click to show only unfun battles."
                          }
                          onClick={toggleUnfunOnly}
                          className={cn(
                            "brut-tag-unfun cursor-pointer transition-[filter] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
                            unfunOnly &&
                              "ring-2 ring-[var(--unfun)] ring-offset-2 ring-offset-[var(--surface-muted)]",
                          )}
                        >
                          {formatNumber(unfunStartingCount)} unfun
                        </button>
                      ) : null}
                      <span className="brut-tag-muted">
                        {formatNumber(startingBattleRows.length)} total
                      </span>
                    </span>
                  </div>
                  <div className="max-h-[260px] overflow-y-auto xl:max-h-none xl:min-h-0 xl:flex-1">
                    {startingBattleRows.length === 0 ? (
                      <div className="px-4 py-5 font-mono text-[11px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                        {unfunOnly
                          ? "No unfun battles starting"
                          : arSoonOnly
                            ? "No AR soon battles starting"
                            : "No battles starting"}
                      </div>
                    ) : (
                      <div className="divide-y divide-[var(--border)]">
                        {startingBattleRows.map((battlefield) => {
                          const resources = resourcesByBattlefield.get(battlefield.id);
                          const fun = funBattleByBattlefieldId.get(battlefield.id);
                          const battleRecord = battleResourcesById.get(battlefield.id);
                          const ar = arProjectionByBattlefieldId.get(battlefield.id);
                          return (
                            <button
                              key={`active-row-${battlefield.id}`}
                              type="button"
                              aria-current={
                                selectedBattleId === battlefield.id ? "true" : undefined
                              }
                              onMouseEnter={() => setHoveredId(battlefield.id)}
                              onMouseLeave={() =>
                                setHoveredId((current) =>
                                  current === battlefield.id ? null : current,
                                )
                              }
                              onClick={() => {
                                focusOn(battlefield.x, battlefield.y);
                                setSelectedSkirmishId(null);
                                setSelectedBattleId(battlefield.id);
                              }}
                              className={cn(
                                "flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-[var(--starting-tint)]",
                                selectedBattleId === battlefield.id && "bg-[var(--starting-tint)]",
                              )}
                              title={`Battle resources: ${battlefield.name}`}
                            >
                              <span className="flex min-w-0 flex-col gap-1">
                                <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                                  <span className="inline-block h-2.5 w-2.5 shrink-0 rotate-45 border border-[var(--border-hard)] bg-[var(--starting)]" />
                                  <span className="truncate text-[12px] font-semibold text-[var(--text)]">
                                    {battlefield.name}
                                  </span>
                                  {CAPITAL_IDS.has(battlefield.id) ? (
                                    <span
                                      className="brut-tag-skirmish shrink-0"
                                      title="Capital battle"
                                    >
                                      Capital
                                    </span>
                                  ) : null}
                                  {fun ? (
                                    <Tag className="shrink-0" tone={fun.anyUnfun ? "unfun" : "fun"}>
                                      {fun.anyUnfun ? "Unfun" : "Fun"}
                                    </Tag>
                                  ) : null}
                                  {fun?.allFun && battleRecord ? (
                                    <ArCountdown
                                      timing={{
                                        activationTimeMs: battleRecord.activationTimeMs,
                                        startTimeMs: battleRecord.startTimeMs,
                                      }}
                                    />
                                  ) : null}
                                </span>
                                {resources && resources.length > 0 ? (
                                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-[18px] font-mono text-[10px] font-bold tracking-[0.03em] text-[var(--text-muted)] uppercase">
                                    <span className="text-[var(--text-secondary)]">ATs:</span>
                                    {renderResources(resources)}
                                  </span>
                                ) : null}
                                {fun ? (
                                  <span className="pl-[18px]">{renderFunStatus(fun, true)}</span>
                                ) : null}
                                {ar?.hasData ? (
                                  <span className="pl-[18px]">{renderArProjection(ar, true)}</span>
                                ) : null}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                <div
                  className="warmap-rail-section flex min-h-0 flex-col"
                  style={skirmishRailStyle}
                >
                  <div className={panelHeaderClass}>
                    <span className="inline-flex items-center gap-2 font-mono text-[11px] font-black tracking-[0.06em] text-[var(--text)] uppercase">
                      <span
                        className="text-[13px] leading-none font-black text-[var(--skirmish)]"
                        aria-hidden="true"
                      >
                        ✕
                      </span>
                      Skirmishes
                    </span>
                    <span className="flex flex-wrap items-center gap-1.5">
                      {arSoonSkirmishCount > 0 ? (
                        <button
                          type="button"
                          aria-pressed={arSoonOnly}
                          aria-label={
                            arSoonOnly ? "Show all battles" : "Show only AR soon engagements"
                          }
                          title={
                            arSoonOnly
                              ? "AR SOON filter is ON. Click to show all battles."
                              : "Click to show only AR soon engagements."
                          }
                          onClick={toggleArSoonOnly}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1 border px-1.5 py-0.5 font-mono text-[10px] font-black tracking-[0.04em] uppercase transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
                            arSoonOnly
                              ? "border-[var(--warning)] bg-[var(--warning)] text-[var(--warning-fg)] ring-2 ring-[var(--warning)] ring-offset-2 ring-offset-[var(--surface-muted)]"
                              : "border-[var(--warning)]/50 bg-[var(--warning-tint)] text-[var(--warning)] hover:border-[var(--warning)]",
                          )}
                        >
                          {formatNumber(arSoonSkirmishCount)} AR soon
                        </button>
                      ) : null}
                      {unfunSkirmishCount > 0 ? (
                        <button
                          type="button"
                          aria-pressed={unfunOnly}
                          aria-label={unfunOnly ? "Show all battles" : "Show only unfun battles"}
                          title={
                            unfunOnly
                              ? "Unfun filter is ON. Click to show all battles."
                              : "Click to show only unfun battles."
                          }
                          onClick={toggleUnfunOnly}
                          className={cn(
                            "brut-tag-unfun cursor-pointer transition-[filter] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
                            unfunOnly &&
                              "ring-2 ring-[var(--unfun)] ring-offset-2 ring-offset-[var(--surface-muted)]",
                          )}
                        >
                          {formatNumber(unfunSkirmishCount)} unfun
                        </button>
                      ) : null}
                      <span className="brut-tag-muted">
                        {formatNumber(visibleSkirmishRows.length)} total
                      </span>
                    </span>
                  </div>
                  <div className="max-h-[260px] overflow-y-auto xl:max-h-none xl:min-h-0 xl:flex-1">
                    {visibleSkirmishRows.length === 0 ? (
                      <div className="px-4 py-5 font-mono text-[11px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                        {unfunOnly
                          ? "No unfun skirmishes"
                          : arSoonOnly
                            ? "No AR soon skirmishes"
                            : "No skirmishes"}
                      </div>
                    ) : (
                      <div className="divide-y divide-[var(--border)]">
                        {[...visibleSkirmishRows]
                          .sort((a, b) => {
                            const aLive = a.players > 0 ? 0 : 1;
                            const bLive = b.players > 0 ? 0 : 1;
                            const aUnfun = funBattleBySkirmishId.get(a.id)?.anyUnfun ? 0 : 1;
                            const bUnfun = funBattleBySkirmishId.get(b.id)?.anyUnfun ? 0 : 1;
                            return (
                              aLive - bLive ||
                              aUnfun - bUnfun ||
                              a.from.name.localeCompare(b.from.name) ||
                              a.to.name.localeCompare(b.to.name)
                            );
                          })
                          .map((skirmish) => {
                            const fun = funBattleBySkirmishId.get(skirmish.id);
                            const ar = arProjectionBySkirmishId.get(skirmish.id);
                            return (
                              <button
                                key={`skirmish-row-${skirmish.id}`}
                                type="button"
                                aria-current={
                                  selectedSkirmishId === skirmish.id ? "true" : undefined
                                }
                                onMouseEnter={() => setHoveredId(skirmish.from.id)}
                                onMouseLeave={() =>
                                  setHoveredId((current) =>
                                    current === skirmish.from.id ? null : current,
                                  )
                                }
                                onClick={() => {
                                  focusOn(skirmish.x, skirmish.y, 620);
                                  setSelectedBattleId(null);
                                  setSelectedSkirmishId(skirmish.id);
                                }}
                                className={cn(
                                  "flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-[var(--skirmish-tint)]",
                                  selectedSkirmishId === skirmish.id && "bg-[var(--skirmish-tint)]",
                                )}
                                title={`Skirmish: ${skirmish.from.name} - ${skirmish.to.name}${skirmish.players > 0 ? ` // ${skirmish.ending ? "ENDING" : "LIVE"} ${skirmish.players}` : ""}`}
                              >
                                <span className="flex min-w-0 flex-col gap-1">
                                  <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                                    <span
                                      className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center font-mono text-[12px] leading-none font-black"
                                      style={{ color: "var(--skirmish)" }}
                                      aria-hidden="true"
                                    >
                                      ✕
                                    </span>
                                    <span className="truncate text-[12px] font-semibold text-[var(--text)]">
                                      {skirmish.from.name} - {skirmish.to.name}
                                    </span>
                                    {skirmish.players > 0 ? (
                                      <Tag className="shrink-0" tone="live">
                                        {skirmish.ending ? "Ending" : "Live"}
                                      </Tag>
                                    ) : null}
                                    {fun ? (
                                      <Tag
                                        className="shrink-0"
                                        tone={fun.anyUnfun ? "unfun" : "fun"}
                                      >
                                        {fun.anyUnfun ? "Unfun" : "Fun"}
                                      </Tag>
                                    ) : null}
                                    {fun?.allFun && skirmish.players === 0 ? (
                                      <ArCountdown
                                        timing={{
                                          activationTimeMs: skirmish.activationTimeMs,
                                          startTimeMs: skirmish.startTimeMs,
                                        }}
                                      />
                                    ) : null}
                                  </span>
                                  {fun ? (
                                    <span className="pl-5">{renderFunStatus(fun, true)}</span>
                                  ) : null}
                                  {ar?.hasData ? (
                                    <span className="pl-5">{renderArProjection(ar, true)}</span>
                                  ) : null}
                                </span>
                                {skirmish.players > 0 ? (
                                  <span className="shrink-0 font-mono text-[10px] font-black tracking-[0.04em] text-[var(--live)] uppercase">
                                    {formatNumber(skirmish.players)} players
                                  </span>
                                ) : null}
                              </button>
                            );
                          })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
      {selectedBattlefield ? (
        <WarMapBattleModal
          battlefieldId={selectedBattlefield.id}
          battlefieldName={selectedBattlefield.name}
          owner={ownerByBattlefield.get(selectedBattlefield.id) ?? 0}
          actionGame={visibleActionGames.get(selectedBattlefield.id)}
          resources={resourcesByBattlefield.get(selectedBattlefield.id)}
          funStatus={selectedBattleFun}
          arTiming={
            selectedBattleRecord
              ? {
                  activationTimeMs: selectedBattleRecord.activationTimeMs,
                  startTimeMs: selectedBattleRecord.startTimeMs,
                }
              : null
          }
          isCapital={CAPITAL_IDS.has(selectedBattlefield.id)}
          palette={palette}
          onClose={() => setSelectedBattleId(null)}
        />
      ) : selectedSkirmish ? (
        <WarMapBattleModal
          mode="skirmish"
          skirmish={{
            fromName: selectedSkirmish.from.name,
            toName: selectedSkirmish.to.name,
            excludedFactionTemplateId: selectedSkirmish.excludedFactionTemplateId,
          }}
          actionGame={
            selectedSkirmish.players > 0
              ? {
                  battlefieldId: selectedSkirmish.id,
                  players: selectedSkirmish.players,
                  ending: selectedSkirmish.ending,
                }
              : undefined
          }
          resources={selectedSkirmish.resources}
          funStatus={selectedSkirmishFun}
          arTiming={{
            activationTimeMs: selectedSkirmish.activationTimeMs,
            startTimeMs: selectedSkirmish.startTimeMs,
          }}
          palette={palette}
          onClose={() => setSelectedSkirmishId(null)}
        />
      ) : null}
    </div>
  );
}
