import { Fragment, useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { ChartCard } from "@/components/ChartCard";
import { RangeToggle } from "@/components/RangeToggle";
import { StatCard } from "@/components/StatCard";
import { StatGrid } from "@/components/StatGrid";
import { StatusBanner } from "@/components/StatusBanner";
import { TimeSeriesChart, type SeriesDef } from "@/components/TimeSeriesChart";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { WarHistoryPanel } from "@/components/WarHistoryPanel";
import { WarMapPanel } from "@/components/WarMapPanel";
import type { FactionStats, HistoryResponse, Snapshot, TimeRange } from "@/lib/api";
import type { Palette } from "@/lib/colors";
import { formatNumber } from "@/lib/format";
import { rangeLabel as formatRangeLabel } from "@/lib/range";
import {
  armyResourceMeta,
  deriveHistoryRow,
  FACTIONS,
  factionColor,
  factionField,
  isDeployableArmyResource,
  sharePct,
  sumNullable,
} from "@/lib/stats";

interface WarViewProps {
  latest: Snapshot | null | undefined;
  latestError: string | null | undefined;
  latestLoading: boolean;
  history: HistoryResponse | undefined;
  historyLoading: boolean;
  range: TimeRange;
  onRangeChange: (range: TimeRange) => void;
  palette: Palette;
}

interface ResourceRow {
  id: string;
  label: string;
  groupKey: string;
  groupLabel: string;
  groupOrder: number;
  order: number;
  totals: Record<string, { deployed: number; stockpile: number }>;
}

type WarSection = "overview" | "map" | "trends" | "history" | "logistics";

const WAR_SECTIONS: { value: WarSection; label: string }[] = [
  { value: "overview", label: "Overview" },
  { value: "map", label: "Map" },
  { value: "trends", label: "Trends" },
  { value: "history", label: "History" },
  { value: "logistics", label: "Army" },
];

function isWarSection(value: string): value is WarSection {
  return WAR_SECTIONS.some((section) => section.value === value);
}

function warSectionFromLocation(): WarSection {
  if (typeof window === "undefined") return "overview";
  const segments = window.location.pathname.replace(/^\/+|\/+$/g, "").split("/");
  if (segments[0]?.toLowerCase() === "war" && segments[1]) {
    const candidate = segments[1].toLowerCase();
    if (isWarSection(candidate)) return candidate;
  }
  return "overview";
}

export function WarView({
  latest,
  latestError,
  latestLoading,
  history,
  historyLoading,
  range,
  onRangeChange,
  palette,
}: WarViewProps) {
  const chartRangeLabel = formatRangeLabel(range);
  const war = latest?.wars?.[0] ?? null;
  const monitor = latest?.monitor ?? null;
  const rows = history?.rows ?? [];
  const chartRows = useMemo(() => rows.map(deriveHistoryRow), [rows]);
  const pointMeta = rows.length > 0 ? `${rows.length} PTS` : undefined;
  const [section, setSection] = useState<WarSection>(warSectionFromLocation);

  useEffect(() => {
    const onPopState = () => setSection(warSectionFromLocation());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const target = `/war/${section}`;
    if (window.location.pathname !== target) {
      window.history.replaceState(null, "", target + window.location.search + window.location.hash);
    }
  }, [section]);

  const changeSection = (next: WarSection) => {
    if (next === section) return;
    setSection(next);
    const target = `/war/${next}`;
    if (window.location.pathname !== target) {
      window.history.pushState(null, "", target + window.location.search + window.location.hash);
    }
  };

  const faction = (templateId: number) => war?.factions.find((f) => f.factionTemplateId === templateId);
  const liveFactions = FACTIONS.map((f) => ({ meta: f, stats: faction(f.templateId), templateId: f.templateId }));

  const leader = war?.factions.reduce<FactionStats | undefined>(
    (best, current) => (!best || current.victoryPoints > best.victoryPoints ? current : best),
    undefined,
  );

  const monitorOnline = (templateId: number): number | null => {
    if (!monitor) return null;
    return monitor.wars.reduce(
      (sum, w) => sum + (w.factions.find((f) => f.factionTemplateId === templateId)?.playersOnline ?? 0),
      0,
    );
  };

  const warFactions = war?.factions ?? [];
  const totalCities = sumNullable(warFactions.map((f) => f.ownedMajorCities.length));
  const totalCasualties = sumNullable(
    warFactions.map((f) =>
      sumNullable([f.infantryLost, f.vehiclesLost, f.tanksLost, f.planesLost]),
    ),
  );
  const totalCommandPoints = sumNullable(
    warFactions.map((f) =>
      sumNullable([f.commandPointsInfantry, f.commandPointsArmor, f.commandPointsAir]),
    ),
  );

  const series = (key: string, label: string, color: string, dashed = false, suffix?: string): SeriesDef => ({
    key,
    label,
    color,
    dashed,
    suffix,
  });

  const factionSeries = (suffix: string, unit?: string): SeriesDef[] =>
    FACTIONS.map((f) =>
      series(factionField(f.key, suffix), f.label, factionColor(palette, f.key), false, unit),
    );

  const battlefieldsSeries = factionSeries("Battlefields");
  const victorySeries = factionSeries("VictoryPoints");
  const warPlayersSeries = factionSeries("WarPlayers");
  const bonusSeries = factionSeries("Bonus");
  const monitorOnlineSeries = FACTIONS.map((f) => {
    const cap = `${f.key.charAt(0).toUpperCase()}${f.key.slice(1)}`;
    return series(`monitor${cap}Online`, f.label, factionColor(palette, f.key));
  });
  const wonSeries = factionSeries("BattlesWon");
  const lostSeries = factionSeries("BattlesLost");
  const citySeries = factionSeries("MajorCities");
  const shareSeries = factionSeries("WarShare", "%");
  const vpShareSeries = factionSeries("VpShare", "%");
  const bfShareSeries = factionSeries("BfShare", "%");
  const totalCasualtiesSeries = factionSeries("Casualties");
  const infantryLostSeries = factionSeries("InfantryLost");
  const vehiclesLostSeries = factionSeries("VehiclesLost");
  const tanksLostSeries = factionSeries("TanksLost");
  const planesLostSeries = factionSeries("PlanesLost");
  const cpTotalSeries = factionSeries("CpTotal");
  const cpInfantrySeries = factionSeries("CpInfantry");
  const cpArmorSeries = factionSeries("CpArmor");
  const cpAirSeries = factionSeries("CpAir");



  const resourceRows = useMemo<ResourceRow[]>(() => {
    if (!monitor) return [];
    const map = new Map<string, ResourceRow>();
    for (const mWar of monitor.wars) {
      for (const resource of mWar.resources) {
        const id = resource.armyResourceCategoryId;
        if (!isDeployableArmyResource(id)) continue;
        let row = map.get(id);
        if (!row) {
          const meta = armyResourceMeta(id);
          row = {
            id,
            label: meta.label,
            groupKey: meta.groupKey,
            groupLabel: meta.groupLabel,
            groupOrder: meta.groupOrder,
            order: meta.order,
            totals: {},
          };
          map.set(id, row);
        }
        const key = String(resource.factionTemplateId);
        const current = row.totals[key] ?? { deployed: 0, stockpile: 0 };
        if (resource.hq) {
          current.stockpile += resource.count;
        } else {
          current.deployed += resource.count;
        }
        row.totals[key] = current;
      }
    }
    return [...map.values()].sort(
      (a, b) => a.groupOrder - b.groupOrder || a.order - b.order || Number(a.id) - Number(b.id),
    );
  }, [monitor]);

  return (
    <div className="space-y-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <span className="brut-tag max-w-full truncate">// WAR & FACTIONS // TERRITORY, LOSSES, LOGISTICS</span>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 sm:justify-end">
          {section === "trends" ? <RangeToggle range={range} onChange={onRangeChange} /> : null}
          <div className="max-w-full overflow-x-auto overscroll-x-contain pb-1">
            <ToggleGroup
              type="single"
              value={section}
              className="w-max"
              onValueChange={(value) => {
                if (value && isWarSection(value)) changeSection(value);
              }}
              aria-label="War section"
            >
              {WAR_SECTIONS.map((item) => (
                <ToggleGroupItem key={item.value} value={item.value}>
                  {item.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        </div>
      </div>

      <StatusBanner latest={latest} latestError={latestError} />

      <div key={section} className="hng-view-enter space-y-4">
      {section === "overview" ? (
      <>
      {latestLoading && !latest ? (
        <StatGrid className="grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="bg-[var(--surface)] p-5">
              <Skeleton className="h-[76px] border-0 bg-[var(--surface-muted)]" />
            </div>
          ))}
        </StatGrid>
      ) : latest ? (
        <StatGrid className="grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
          <StatCard
            label="War leader"
            value={leader?.factionTag ?? "-"}
            sublabel={
              war
                ? `${formatNumber(war.pointsNeededForVictory)} VP to win`
                : "no active war"
            }
            markColor={palette.accent}
          />
          {liveFactions.map(({ meta, stats }) => (
            <StatCard
              key={meta.key}
              label={`${meta.short} victory points`}
              value={formatNumber(stats?.victoryPoints)}
              sublabel={`${formatNumber(stats?.ownedMajorCities.length)} capitals / bonus ${formatNumber(stats?.bonus)}`}
              markColor={factionColor(palette, meta.key)}
            />
          ))}
          <StatCard
            label="Capitals held"
            value={formatNumber(totalCities)}
            sublabel="major cities across factions"
            markColor={palette.text}
          />
          <StatCard
            label="War casualties"
            value={formatNumber(totalCasualties)}
            sublabel={`${formatNumber(totalCommandPoints)} command points deployed`}
            markColor={palette.error}
          />
        </StatGrid>
      ) : (
        <div className="flex items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-10 shadow-[4px_4px_0_var(--shadow-hard)]">
          <LoadingSpinner label="WAITING FOR FIRST POLL" />
        </div>
      )}

      {latest && war ? (
        <Card>
          <CardHeader className="flex-row items-center justify-between gap-2">
            <CardTitle>Faction Snapshot</CardTitle>
            <span className="font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
              {war.name} // {war.wartime}
            </span>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12px]">
                <thead className="border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Faction</th>
                    <th className="px-4 py-2.5 font-medium">Online (war channel)</th>
                    <th className="px-4 py-2.5 font-medium">Monitor online</th>
                    <th className="px-4 py-2.5 font-medium">War signups</th>
                    <th className="px-4 py-2.5 font-medium">Signup share</th>
                    <th className="px-4 py-2.5 font-medium">Bonus</th>
                    <th className="px-4 py-2.5 font-medium">Victory pts</th>
                    <th className="px-4 py-2.5 font-medium">Battlefields</th>
                    <th className="px-4 py-2.5 font-medium">Won / lost</th>
                    <th className="px-4 py-2.5 font-medium">Capitals</th>
                    <th className="px-4 py-2.5 font-medium">Command points (inf / arm / air)</th>
                    <th className="px-4 py-2.5 font-medium">Losses (inf / veh / tanks / planes)</th>
                  </tr>
                </thead>
                <tbody>
                  {liveFactions.map(({ meta, stats, templateId }) => {
                    const statsValue = stats;
                    const share = sharePct(statsValue?.playerCount, war.playerCount);
                    return (
                      <tr
                        key={meta.key}
                        className="border-t border-[var(--border)] align-top hover:bg-[var(--surface-muted)]"
                      >
                        <td className="px-4 py-3 font-bold text-[var(--text)]">
                          <span className="inline-flex items-center gap-2">
                            <span
                              className="inline-block h-2.5 w-2.5 border border-[var(--border-hard)]"
                              style={{ backgroundColor: factionColor(palette, meta.key) }}
                            />
                            {meta.label}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] tabular-nums">{formatNumber(statsValue?.ircOnline)}</td>
                        <td className="px-4 py-3 font-mono text-[11px] tabular-nums">{formatNumber(monitorOnline(templateId))}</td>
                        <td className="px-4 py-3 font-mono text-[11px] tabular-nums">{formatNumber(statsValue?.playerCount)}</td>
                        <td className="px-4 py-3 font-mono text-[11px] tabular-nums">{share !== null ? `${share}%` : "-"}</td>
                        <td className="px-4 py-3 font-mono text-[11px] tabular-nums">{formatNumber(statsValue?.bonus)}</td>
                        <td className="px-4 py-3 font-mono text-[11px] tabular-nums">{formatNumber(statsValue?.victoryPoints)}</td>
                        <td className="px-4 py-3 font-mono text-[11px] tabular-nums">{formatNumber(statsValue?.battlefieldsControlled)}</td>
                        <td className="px-4 py-3 font-mono text-[11px] tabular-nums">
                          {formatNumber(statsValue?.battlesWon)} / {formatNumber(statsValue?.battlesLost)}
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] tabular-nums">
                          {formatNumber(statsValue?.ownedMajorCities.length)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] tabular-nums">
                          {formatNumber(statsValue?.commandPointsInfantry)} / {formatNumber(statsValue?.commandPointsArmor)} / {formatNumber(statsValue?.commandPointsAir)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] tabular-nums">
                          {formatNumber(statsValue?.infantryLost)} / {formatNumber(statsValue?.vehiclesLost)} / {formatNumber(statsValue?.tanksLost)} / {formatNumber(statsValue?.planesLost)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {war ? (
        <Card>
          <CardHeader className="flex-row items-center justify-between gap-2">
            <CardTitle>War Army Totals</CardTitle>
            <span className="font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
              CURRENT // TOTAL FORCES
            </span>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12px]">
                <thead className="border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Category</th>
                    <th className="px-4 py-2.5 font-medium">War total</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    { label: "Players signed up", value: war.playerCount },
                    { label: "Infantry", value: war.infantryCount },
                    { label: "Vehicles", value: war.vehicleCount },
                    { label: "Tanks", value: war.tankCount },
                    { label: "Planes", value: war.planeCount },
                  ].map((row) => (
                    <tr key={row.label} className="border-t border-[var(--border)] hover:bg-[var(--surface-muted)]">
                      <td className="px-4 py-2.5 font-medium text-[var(--text)]">{row.label}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">{formatNumber(row.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      ) : null}
      </>
      ) : null}

      {section === "map" ? <WarMapPanel latest={latest} palette={palette} /> : null}

      {section === "trends" ? (
      <>
      {historyLoading && !history ? (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-[360px]" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <ChartCard title="War Signup Share" tag="// 01" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={shareSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Faction Bonus & Balance" tag="// 02" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={bonusSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Faction Online (Game Monitor)" tag="// 03" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={monitorOnlineSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Faction War Signups" tag="// 04" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={warPlayersSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Faction Victory Points" tag="// 05" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={victorySeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Victory Point Share" tag="// 06" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={vpShareSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Battlefields Controlled" tag="// 07" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={battlefieldsSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Battlefield Share" tag="// 08" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={bfShareSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Battles Won" tag="// 09" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={wonSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Battles Lost" tag="// 10" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={lostSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Faction Total Casualties" tag="// 11" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={totalCasualtiesSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Infantry Lost" tag="// 12" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={infantryLostSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Vehicles Lost" tag="// 13" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={vehiclesLostSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Tanks Lost" tag="// 14" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={tanksLostSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Planes Lost" tag="// 15" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={planesLostSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Command Points Deployed" tag="// 16" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={cpTotalSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Command Points: Infantry" tag="// 17" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={cpInfantrySeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Command Points: Armor" tag="// 18" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={cpArmorSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Command Points: Air" tag="// 19" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={cpAirSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Capitals Controlled" tag="// 20" meta={pointMeta} className="xl:col-span-2">
            <TimeSeriesChart rows={chartRows} series={citySeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
        </div>
      )}
      </>
      ) : null}

      {section === "history" ? <WarHistoryPanel currentWarId={war?.id ?? null} palette={palette} /> : null}

      {section === "logistics" ? (
      <Card>
        <CardHeader className="flex-row items-center justify-between gap-2">
          <CardTitle>Army Resources</CardTitle>
          <span className="font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
            CURRENT SNAPSHOT
          </span>
        </CardHeader>
        <CardContent className="p-0">
          {resourceRows.length === 0 ? (
            <div className="px-4 py-8 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              NO MONITOR RESOURCE DATA YET
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12px]">
                <thead className="border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Resource category</th>
                    {FACTIONS.map((f) => (
                      <th key={f.key} className="px-4 py-2.5 font-medium">
                        {f.short}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {resourceRows.map((row, index) => (
                    <Fragment key={row.id}>
                      {index === 0 || resourceRows[index - 1].groupKey !== row.groupKey ? (
                        <tr className="border-t border-[var(--border)] bg-[var(--surface-muted)]">
                          <td
                            colSpan={1 + FACTIONS.length}
                            className="px-4 py-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]"
                          >
                            {row.groupLabel}
                          </td>
                        </tr>
                      ) : null}
                      <tr className="border-t border-[var(--border)] hover:bg-[var(--surface-muted)]">
                        <td className="px-4 py-2.5 pl-6 font-medium text-[var(--text)]">{row.label}</td>
                        {FACTIONS.map((f) => {
                          const totals = row.totals[String(f.templateId)];
                          return (
                            <td key={f.key} className="px-4 py-2.5 font-mono text-[11px] tabular-nums">
                              {formatNumber(totals?.deployed ?? 0)}
                              {totals && totals.stockpile > 0 ? (
                                <span className="ml-1 text-[10px] text-[var(--text-muted)]">
                                  ({formatNumber(totals.stockpile)} STOCKPILE)
                                </span>
                              ) : null}
                            </td>
                          );
                        })}
                      </tr>
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
      ) : null}
      </div>
    </div>
  );
}
