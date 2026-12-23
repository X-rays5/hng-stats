import { useMemo } from "react";
import { Delaunay } from "d3-delaunay";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import warMapData from "@/data/warMap.json";
import type { Palette } from "@/lib/colors";
import { formatNumber } from "@/lib/format";
import type { Snapshot } from "@/lib/api";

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

const FACTION_LABELS: Record<number, string> = {
  0: "Neutral",
  1: "United States",
  2: "Germany",
  3: "Soviet Union",
};

function factionLabel(templateId: number): string {
  return FACTION_LABELS[templateId] ?? "Neutral";
}

interface WarMapPanelProps {
  latest: Snapshot | null | undefined;
  palette: Palette;
}

export function WarMapPanel({ latest, palette }: WarMapPanelProps) {
  const war = latest?.wars?.[0] ?? null;
  const warMap = latest?.warMap ?? null;

  const voronoi = useMemo(() => {
    const points = MAP_DATA.battlefields.map((battlefield) => [battlefield.x, battlefield.y] as [number, number]);
    const delaunay = Delaunay.from(points);
    return delaunay.voronoi([0, 0, MAP_DATA.mapSize, MAP_DATA.mapSize]);
  }, []);

  const cellPaths = useMemo(
    () => MAP_DATA.battlefields.map((_, index) => voronoi.renderCell(index) ?? ""),
    [voronoi],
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

  const battlefieldsById = useMemo(
    () => new Map(MAP_DATA.battlefields.map((battlefield) => [battlefield.id, battlefield])),
    [],
  );

  const capitalRows = useMemo(
    () =>
      MAP_DATA.capitals
        .map((capital) => ({
          ...capital,
          owner: ownerByBattlefield.get(capital.battlefieldId) ?? 0,
          inBattle: activeBattles.has(capital.battlefieldId),
        }))
        .sort((a, b) => a.owner - b.owner || a.name.localeCompare(b.name)),
    [activeBattles, ownerByBattlefield],
  );

  const ownedCounts = useMemo(() => {
    const counts: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
    for (const capital of capitalRows) {
      counts[capital.owner] = (counts[capital.owner] ?? 0) + 1;
    }
    return counts;
  }, [capitalRows]);

  const activeBattleLocations = useMemo(
    () =>
      [...activeBattles]
        .map((id) => battlefieldsById.get(id))
        .filter((battlefield): battlefield is StaticBattlefield => Boolean(battlefield)),
    [activeBattles, battlefieldsById],
  );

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
          {warMap ? "LIVE WARFARE CONTROL" : "CAPITALS FALLBACK // NO LIVE MAP STATUS"}
        </span>
      </CardHeader>
      <CardContent className="p-0">
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_290px]">
          <div className="relative overflow-hidden border-b-2 border-[var(--border-hard)] bg-[#1f2c32] xl:border-r-2 xl:border-b-0">
            <svg
              viewBox={`0 0 ${MAP_DATA.mapSize} ${MAP_DATA.mapSize}`}
              className="block aspect-square w-full"
              role="img"
              aria-label="Heroes and Generals war map with faction territory and capital control"
            >
              <image
                href="/warmap-background.webp"
                x={0}
                y={0}
                width={MAP_DATA.mapSize}
                height={MAP_DATA.mapSize}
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
                  >
                    <title>{`${battlefield.name} - ${factionLabel(ownerByBattlefield.get(battlefield.id) ?? 0)}`}</title>
                  </path>
                ))}
              </g>
              <image
                href="/warmap-water.webp"
                x={0}
                y={0}
                width={MAP_DATA.mapSize}
                height={MAP_DATA.mapSize}
                preserveAspectRatio="none"
              />

              {activeBattleLocations.map((battlefield) => (
                <g key={`battle-${battlefield.id}`}>
                  <circle
                    cx={battlefield.x}
                    cy={battlefield.y}
                    r={28}
                    fill="none"
                    stroke="#ff4d00"
                    strokeWidth={8}
                    opacity={0.95}
                  >
                    <title>{`Active battle: ${battlefield.name}`}</title>
                  </circle>
                  <circle cx={battlefield.x} cy={battlefield.y} r={11} fill="#ff4d00" stroke="#ffffff" strokeWidth={4}>
                    <title>{`Active battle: ${battlefield.name}`}</title>
                  </circle>
                </g>
              ))}

              {MAP_DATA.capitals.map((capital) => {
                const battlefield = battlefieldsById.get(capital.battlefieldId);
                if (!battlefield) return null;
                const owner = ownerByBattlefield.get(capital.battlefieldId) ?? 0;
                const inBattle = activeBattles.has(capital.battlefieldId);
                return (
                  <g key={`capital-${capital.battlefieldId}`}>
                    <circle
                      cx={battlefield.x}
                      cy={battlefield.y}
                      r={inBattle ? 24 : 19}
                      fill={factionColor(owner)}
                      stroke={inBattle ? "#ff4d00" : "#0b0b0b"}
                      strokeWidth={inBattle ? 8 : 5}
                    >
                      <title>{`${capital.name} - ${factionLabel(owner)}${inBattle ? " - UNDER ATTACK" : ""}`}</title>
                    </circle>
                    <text
                      x={battlefield.x}
                      y={battlefield.y - 30}
                      textAnchor="middle"
                      className="pointer-events-none select-none"
                      fill="#ffffff"
                      stroke="#000000"
                      strokeWidth={5}
                      paintOrder="stroke"
                      style={{
                        fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
                        fontSize: 28,
                        fontWeight: 800,
                        letterSpacing: "-0.03em",
                      }}
                    >
                      {capital.name}
                    </text>
                  </g>
                );
              })}
            </svg>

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
                      {templateId === 0 ? "NEU" : templateId === 1 ? "US" : templateId === 2 ? "DE" : "SU"}
                    </div>
                    <div className="mt-0.5 font-sans text-[18px] font-black leading-none tabular-nums text-[var(--text)]">
                      {formatNumber(ownedCounts[templateId] ?? 0)}
                    </div>
                  </div>
                ))}
              </div>
              {war ? (
                <div className="mt-2 font-mono text-[9px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                  ACTIVE BATTLES: {formatNumber(activeBattles.size)}
                  {war.pointsNeededForVictory ? ` // ${formatNumber(war.pointsNeededForVictory)} VP TARGET` : ""}
                </div>
              ) : null}
            </div>

            <div className="max-h-[520px] divide-y divide-[var(--border)] overflow-y-auto">
              {capitalRows.map((capital) => (
                <div
                  key={capital.battlefieldId}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-[var(--surface-muted)]"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className="inline-block h-3 w-3 shrink-0 border-2 border-[var(--border-hard)]"
                      style={{ backgroundColor: factionColor(capital.owner) }}
                    />
                    <span className="truncate font-medium text-[12px] text-[var(--text)]">{capital.name}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {capital.inBattle ? <span className="brut-tag">BATTLE</span> : null}
                    <span className="font-mono text-[9px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      {capital.owner === 0 ? "NEUTRAL" : capital.owner === 1 ? "US" : capital.owner === 2 ? "DE" : "SU"}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
