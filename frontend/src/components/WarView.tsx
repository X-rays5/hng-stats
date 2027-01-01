import { Fragment, Suspense, lazy, useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { DataErrorState } from "@/components/DataErrorState";
import { LoadingPanel } from "@/components/LoadingPanel";
import {
  MetricExplorer,
  type ExplorerGroup,
  type ExplorerMetric,
} from "@/components/MetricExplorer";
import { PageHeader } from "@/components/PageHeader";
import { RangeToggle } from "@/components/RangeToggle";
import { SectionTabs } from "@/components/SectionTabs";
import { StatCard } from "@/components/StatCard";
import { StatGrid } from "@/components/StatGrid";
import { StatGridSkeleton } from "@/components/StatGridSkeleton";
import { StatusBanner } from "@/components/StatusBanner";
import { seriesDef, type SeriesDef } from "@/components/TimeSeriesChart";
import { WarArmyTotals } from "@/components/WarArmyTotals";
import { WarHistoryPanel } from "@/components/WarHistoryPanel";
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
import { WAR_SECTIONS, warSectionFromLocation, type WarSection } from "@/lib/warSection";

const WarMapPanel = lazy(() =>
  import("@/components/WarMapPanel").then((module) => ({ default: module.WarMapPanel })),
);

const TREND_GROUPS: ExplorerGroup[] = [
  { id: "territory", label: "Territory" },
  { id: "battles", label: "Battles" },
  { id: "losses", label: "Losses" },
  { id: "command", label: "Command" },
];

interface WarViewProps {
  latest: Snapshot | null | undefined;
  latestError: string | null | undefined;
  latestLoading: boolean;
  history: HistoryResponse | undefined;
  historyLoading: boolean;
  historyError?: string | null;
  range: TimeRange;
  onRangeChange: (range: TimeRange) => void;
  palette: Palette;
  onRetry?: () => void;
  onSectionChange?: (section: WarSection) => void;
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

export function WarView({
  latest,
  latestError,
  latestLoading,
  history,
  historyLoading,
  historyError,
  range,
  onRangeChange,
  palette,
  onRetry,
  onSectionChange,
}: WarViewProps) {
  const chartRangeLabel = formatRangeLabel(range);
  const war = latest?.wars?.[0] ?? null;
  const monitor = latest?.monitor ?? null;
  const rows = history?.rows ?? [];
  const chartRows = useMemo(() => rows.map(deriveHistoryRow), [rows]);
  const pointMeta = rows.length > 0 ? `${rows.length} PTS` : undefined;
  const [section, setSection] = useState<WarSection>(warSectionFromLocation);

  useEffect(() => {
    const onPopState = () => {
      const next = warSectionFromLocation();
      setSection(next);
      onSectionChange?.(next);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [onSectionChange]);

  useEffect(() => {
    onSectionChange?.(section);
    const target = `/war/${section}`;
    if (window.location.pathname !== target) {
      window.history.replaceState(null, "", target + window.location.search + window.location.hash);
    }
  }, [onSectionChange, section]);

  const changeSection = (next: WarSection) => {
    if (next === section) return;
    setSection(next);
    onSectionChange?.(next);
    const target = `/war/${next}`;
    if (window.location.pathname !== target) {
      window.history.pushState(null, "", target + window.location.search + window.location.hash);
    }
  };

  const faction = (templateId: number) =>
    war?.factions.find((f) => f.factionTemplateId === templateId);
  const liveFactions = FACTIONS.map((f) => ({
    meta: f,
    stats: faction(f.templateId),
    templateId: f.templateId,
  }));
  const leader = war?.factions.reduce<FactionStats | undefined>(
    (best, current) => (!best || current.victoryPoints > best.victoryPoints ? current : best),
    undefined,
  );
  const leaderShort =
    FACTIONS.find((f) => f.templateId === leader?.factionTemplateId)?.short ??
    leader?.factionTag ??
    "-";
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

  const trendMetrics = useMemo<ExplorerMetric[]>(() => {
    const factionSeries = (suffix: string, unit?: string, shareSuffix?: string): SeriesDef[] =>
      FACTIONS.map((f) => ({
        ...seriesDef(
          factionField(f.key, suffix),
          f.label,
          factionColor(palette, f.key),
          false,
          unit,
        ),
        shareKey: shareSuffix ? factionField(f.key, shareSuffix) : undefined,
      }));
    const monitorOnlineSeries = FACTIONS.map((f) => {
      const cap = `${f.key.charAt(0).toUpperCase()}${f.key.slice(1)}`;
      return seriesDef(`monitor${cap}Online`, f.label, factionColor(palette, f.key));
    });
    return [
      {
        id: "online",
        tag: "01",
        group: "territory",
        label: "Faction Online",
        description: "Faction online counts from the game monitor.",
        series: monitorOnlineSeries,
        summary: { mode: "sum", label: "Latest total online" },
      },
      {
        id: "signups",
        tag: "02",
        group: "territory",
        label: "Faction War Signups",
        description: "War signups and share by faction.",
        series: factionSeries("WarPlayers", undefined, "WarShare"),
        summary: { mode: "sum", label: "Latest total signups" },
      },
      {
        id: "victory",
        tag: "03",
        group: "territory",
        label: "Faction Victory Points",
        description: "Victory points and share by faction.",
        series: factionSeries("VictoryPoints", undefined, "VpShare"),
        summary: { mode: "sum", label: "Latest total victory points" },
      },
      {
        id: "battlefields",
        tag: "04",
        group: "territory",
        label: "Battlefields Controlled",
        description: "Battlefields held and share by faction.",
        series: factionSeries("Battlefields", undefined, "BfShare"),
        summary: { mode: "sum", label: "Latest total battlefields" },
      },
      {
        id: "won",
        tag: "05",
        group: "battles",
        label: "Battles Won",
        description: "Battles won by faction.",
        series: factionSeries("BattlesWon"),
        summary: { mode: "sum", label: "Latest total battles won" },
      },
      {
        id: "lost",
        tag: "06",
        group: "battles",
        label: "Battles Lost",
        description: "Battles lost by faction.",
        series: factionSeries("BattlesLost"),
        summary: { mode: "sum", label: "Latest total battles lost" },
      },
      {
        id: "casualties",
        tag: "07",
        group: "losses",
        label: "Total Casualties",
        description: "All casualties by faction.",
        series: factionSeries("Casualties"),
        summary: { mode: "sum", label: "Latest total casualties" },
      },
      {
        id: "infantry-lost",
        tag: "08",
        group: "losses",
        label: "Infantry Lost",
        description: "Infantry losses by faction.",
        series: factionSeries("InfantryLost"),
        summary: { mode: "sum", label: "Latest infantry losses" },
      },
      {
        id: "vehicles-lost",
        tag: "09",
        group: "losses",
        label: "Vehicles Lost",
        description: "Vehicle losses by faction.",
        series: factionSeries("VehiclesLost"),
        summary: { mode: "sum", label: "Latest vehicle losses" },
      },
      {
        id: "tanks-lost",
        tag: "10",
        group: "losses",
        label: "Tanks Lost",
        description: "Tank losses by faction.",
        series: factionSeries("TanksLost"),
        summary: { mode: "sum", label: "Latest tank losses" },
      },
      {
        id: "planes-lost",
        tag: "11",
        group: "losses",
        label: "Planes Lost",
        description: "Aircraft losses by faction.",
        series: factionSeries("PlanesLost"),
        summary: { mode: "sum", label: "Latest plane losses" },
      },
      {
        id: "cp-total",
        tag: "12",
        group: "command",
        label: "Command Points Deployed",
        description: "Total command points deployed by faction.",
        series: factionSeries("CpTotal"),
        summary: { mode: "sum", label: "Latest command points" },
      },
      {
        id: "cp-infantry",
        tag: "13",
        group: "command",
        label: "Command Points: Infantry",
        description: "Infantry command points deployed.",
        series: factionSeries("CpInfantry"),
        summary: { mode: "sum", label: "Latest infantry command points" },
      },
      {
        id: "cp-armor",
        tag: "14",
        group: "command",
        label: "Command Points: Armor",
        description: "Armor command points deployed.",
        series: factionSeries("CpArmor"),
        summary: { mode: "sum", label: "Latest armor command points" },
      },
      {
        id: "cp-air",
        tag: "15",
        group: "command",
        label: "Command Points: Air",
        description: "Air command points deployed.",
        series: factionSeries("CpAir"),
        summary: { mode: "sum", label: "Latest air command points" },
      },
    ];
  }, [palette]);

  const resourceRows = useMemo<ResourceRow[]>(() => {
    const activeMonitorWar = war ? monitor?.wars.find((mWar) => mWar.name === war.name) : null;
    if (!activeMonitorWar) return [];
    const map = new Map<string, ResourceRow>();
    for (const resource of activeMonitorWar.resources) {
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
      if (resource.hq) current.stockpile += resource.count;
      else current.deployed += resource.count;
      row.totals[key] = current;
    }
    return [...map.values()].sort(
      (a, b) => a.groupOrder - b.groupOrder || a.order - b.order || Number(a.id) - Number(b.id),
    );
  }, [monitor, war]);

  const factionSnapshot = war ? (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>Faction Snapshot</CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          <span className="brut-tag-muted">{war.name}</span>
          <span className="brut-tag-muted">{war.wartime}</span>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        <TableWrap>
          <Table className="hng-table-sticky min-w-[1040px]">
            <THead>
              <TR>
                <TH rowSpan={2} className="align-bottom">
                  Faction
                </TH>
                <TH rowSpan={2} className="text-right align-bottom">
                  Online
                </TH>
                <TH rowSpan={2} className="text-right align-bottom">
                  Signups
                </TH>
                <TH rowSpan={2} className="align-bottom">
                  Share
                </TH>
                <TH rowSpan={2} className="text-right align-bottom">
                  Victory pts
                </TH>
                <TH rowSpan={2} className="text-right align-bottom">
                  Battlefields
                </TH>
                <TH rowSpan={2} className="text-right align-bottom">
                  Win rate
                </TH>
                <TH rowSpan={2} className="text-right align-bottom">
                  Battles
                </TH>
                <TH colSpan={3} className="border-l border-[var(--border)] text-center">
                  Command points
                </TH>
                <TH colSpan={4} className="border-l border-[var(--border)] text-center">
                  Losses
                </TH>
              </TR>
              <TR>
                <TH className="border-l border-[var(--border)] text-right">Inf</TH>
                <TH className="text-right">Arm</TH>
                <TH className="text-right">Air</TH>
                <TH className="border-l border-[var(--border)] text-right">Inf</TH>
                <TH className="text-right">Veh</TH>
                <TH className="text-right">Tanks</TH>
                <TH className="text-right">Planes</TH>
              </TR>
            </THead>
            <TBody>
              {liveFactions.map(({ meta, stats }) => {
                const share = sharePct(stats?.playerCount, war.playerCount);
                const battlesPlayed = stats ? stats.battlesWon + stats.battlesLost : null;
                const winRate = stats ? sharePct(stats.battlesWon, battlesPlayed ?? 0) : null;
                const color = factionColor(palette, meta.key);
                const num = (value: number | null | undefined) => (
                  <TD className="text-right font-mono text-[12px] tabular-nums">
                    {formatNumber(value)}
                  </TD>
                );
                return (
                  <TR key={meta.key}>
                    <TH scope="row" className="font-semibold text-[var(--text)]">
                      <span className="inline-flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="inline-block h-3 w-3 shrink-0 border border-[var(--border-hard)]"
                          style={{ backgroundColor: color }}
                        />
                        {meta.label}
                      </span>
                    </TH>
                    {num(stats?.ircOnline)}
                    {num(stats?.playerCount)}
                    <TD>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[12px] tabular-nums">
                          {share !== null ? `${share}%` : "-"}
                        </span>
                        {share !== null ? (
                          <span
                            className="hidden h-1.5 w-16 bg-[var(--surface-muted)] lg:inline-block"
                            aria-hidden="true"
                          >
                            <span
                              className="hng-bar-grow block h-full"
                              style={{ width: `${Math.min(100, share)}%`, backgroundColor: color }}
                            />
                          </span>
                        ) : null}
                      </div>
                    </TD>
                    <TD className="text-right font-mono text-[12px] font-semibold tabular-nums">
                      {formatNumber(stats?.victoryPoints)}
                    </TD>
                    {num(stats?.battlefieldsControlled)}
                    <TD className="text-right font-mono text-[12px] tabular-nums">
                      {winRate !== null ? `${winRate}%` : "-"}
                    </TD>
                    {num(battlesPlayed)}
                    <TD className="border-l border-[var(--border)] text-right font-mono text-[12px] tabular-nums">
                      {formatNumber(stats?.commandPointsInfantry)}
                    </TD>
                    {num(stats?.commandPointsArmor)}
                    {num(stats?.commandPointsAir)}
                    <TD className="border-l border-[var(--border)] text-right font-mono text-[12px] tabular-nums">
                      {formatNumber(stats?.infantryLost)}
                    </TD>
                    {num(stats?.vehiclesLost)}
                    {num(stats?.tanksLost)}
                    {num(stats?.planesLost)}
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </TableWrap>
      </CardContent>
    </Card>
  ) : null;

  const armyResourceTable = (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>Army Resources</CardTitle>
        <span className="brut-tag-muted">
          {war ? `Active war // ${war.name}` : "No active war"}
        </span>
      </CardHeader>
      <CardContent className="p-0">
        {resourceRows.length === 0 ? (
          <div className="px-4 py-10 text-center font-mono text-[11px] font-bold tracking-[0.05em] text-[var(--text-muted)] uppercase">
            No monitor resource data for the active war
          </div>
        ) : (
          <TableWrap>
            <Table className="hng-table-sticky">
              <THead>
                <TR>
                  <TH>Resource category</TH>
                  {FACTIONS.map((f) => (
                    <TH key={f.key} className="text-right">
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="inline-block h-2.5 w-2.5 border border-[var(--border-hard)]"
                          style={{ backgroundColor: factionColor(palette, f.key) }}
                        />
                        {f.short}
                      </span>
                    </TH>
                  ))}
                </TR>
              </THead>
              <TBody>
                {resourceRows.map((row, index) => (
                  <Fragment key={row.id}>
                    {index === 0 || resourceRows[index - 1].groupKey !== row.groupKey ? (
                      <TR>
                        <TH
                          scope="colgroup"
                          colSpan={1 + FACTIONS.length}
                          className="bg-[var(--surface-muted)] py-2 font-mono text-[10px] font-bold tracking-[0.08em] text-[var(--text-secondary)] uppercase"
                        >
                          {row.groupLabel}
                        </TH>
                      </TR>
                    ) : null}
                    <TR>
                      <TH scope="row" className="pl-7 font-medium text-[var(--text)]">
                        {row.label}
                      </TH>
                      {FACTIONS.map((f) => {
                        const totals = row.totals[String(f.templateId)];
                        return (
                          <TD key={f.key} className="text-right font-mono text-[12px] tabular-nums">
                            <div className="font-semibold text-[var(--text)]">
                              {formatNumber(totals?.deployed ?? 0)}
                            </div>
                            {totals && totals.stockpile > 0 ? (
                              <div className="text-[10px] font-medium text-[var(--text-muted)]">
                                {formatNumber(totals.stockpile)} stockpile
                              </div>
                            ) : null}
                          </TD>
                        );
                      })}
                    </TR>
                  </Fragment>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        )}
      </CardContent>
    </Card>
  );

  return (
    <div className="hng-page space-y-4 sm:space-y-5">
      <PageHeader
        eyebrow="War // Active conflict"
        title="War & Factions"
        description={
          war
            ? `${war.name} // ${war.wartime}. Territory, victory points, losses, logistics, and live map control.`
            : "Territory, victory points, losses, and logistics for the active war."
        }
        actions={
          section === "trends" ? (
            <RangeToggle range={range} onChange={onRangeChange} />
          ) : war ? (
            <>
              <span className="brut-tag-muted">{war.name}</span>
              <span className="brut-tag">Active war</span>
            </>
          ) : undefined
        }
      />

      <SectionTabs
        value={section}
        options={WAR_SECTIONS}
        onChange={changeSection}
        ariaLabel="War section"
      />

      <StatusBanner latest={latest} latestError={latestError} />

      <div key={section} className="hng-view-enter space-y-4 sm:space-y-5">
        {section === "overview" ? (
          <>
            {latestError && !latest ? (
              <DataErrorState
                title="War data unavailable"
                message={latestError}
                onRetry={onRetry}
              />
            ) : latestLoading && !latest ? (
              <StatGridSkeleton />
            ) : latest ? (
              <StatGrid className="grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
                <StatCard
                  label="War leader"
                  value={leaderShort}
                  sublabel={
                    war ? `${formatNumber(war.pointsNeededForVictory)} VP to win` : "no active war"
                  }
                  markColor={palette.accent}
                />
                {liveFactions.map(({ meta, stats }) => (
                  <StatCard
                    key={meta.key}
                    label={`${meta.short} victory points`}
                    value={formatNumber(stats?.victoryPoints)}
                    sublabel={`${formatNumber(stats?.battlefieldsControlled)} battlefields`}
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
              <LoadingPanel label="WAITING FOR FIRST POLL" />
            )}

            {latest ? factionSnapshot : null}

            {war ? <WarArmyTotals totals={war} meta="All factions // current" /> : null}
          </>
        ) : null}

        {section === "map" ? (
          <Suspense fallback={<LoadingPanel label="LOADING WAR MAP" className="py-14" />}>
            <WarMapPanel latest={latest} palette={palette} />
          </Suspense>
        ) : null}

        {section === "trends" ? (
          <>
            {historyError ? (
              <Alert variant="warning">
                <span className="font-black">HISTORY UNAVAILABLE</span>
                <span className="ml-2 font-medium normal-case tracking-normal">{historyError}</span>
              </Alert>
            ) : null}

            <MetricExplorer
              title="War Trends"
              eyebrow="Trend explorer"
              metrics={trendMetrics}
              groups={TREND_GROUPS}
              rows={chartRows}
              palette={palette}
              rangeLabel={chartRangeLabel}
              meta={pointMeta}
              height={350}
              loading={historyLoading && !history}
            />
          </>
        ) : null}

        {section === "history" ? (
          <WarHistoryPanel currentWarId={war?.id ?? null} palette={palette} />
        ) : null}
        {section === "logistics" ? armyResourceTable : null}
      </div>
    </div>
  );
}
