import { Skeleton } from "@/components/ui/skeleton";
import { ChartCard } from "@/components/ChartCard";
import { RangeToggle } from "@/components/RangeToggle";
import { StatCard } from "@/components/StatCard";
import { StatGrid } from "@/components/StatGrid";
import { StatusBanner } from "@/components/StatusBanner";
import { TimeSeriesChart, type SeriesDef } from "@/components/TimeSeriesChart";
import type { HistoryResponse, Snapshot } from "@/lib/api";
import type { Palette } from "@/lib/colors";
import { formatNumber } from "@/lib/format";

interface DashboardProps {
  latest: Snapshot | null | undefined;
  latestError: string | null | undefined;
  latestLoading: boolean;
  history: HistoryResponse | undefined;
  historyLoading: boolean;
  hours: number;
  onHoursChange: (hours: number) => void;
  palette: Palette;
}

export function Dashboard({
  latest,
  latestError,
  latestLoading,
  history,
  historyLoading,
  hours,
  onHoursChange,
  palette,
}: DashboardProps) {
  const war = latest?.wars?.[0] ?? null;
  const faction = (templateId: number) => war?.factions.find((f) => f.factionTemplateId === templateId);
  const us = faction(1);
  const de = faction(2);
  const su = faction(3);
  const rows = history?.rows ?? [];
  const chartRows = rows.map((row) => {
    const total = row.totalOnline;
    const factionTotal = (row.usOnline ?? 0) + (row.deOnline ?? 0) + (row.suOnline ?? 0);
    return {
      ...row,
      noFactionOnline: total === null || total === undefined ? null : Math.max(0, total - factionTotal),
    };
  });
  const pointMeta = rows.length > 0 ? `${rows.length} PTS` : undefined;

  const series = (key: string, label: string, color: string, dashed = false): SeriesDef => ({
    key,
    label,
    color,
    dashed,
  });

  const activeSeries = [
    series("totalOnline", "Total online", palette.accent),

    series("ircUsers", "Chat users", palette.neutral),
    series("playersInWar", "Players in war", palette.neutralSoft, true),
  ];
  const factionOnlineSeries = [
    series("usOnline", "United States", palette.us),
    series("deOnline", "Germany", palette.de),
    series("suOnline", "Soviet Union", palette.su),
    series("noFactionOnline", "No faction", palette.text),
  ];
  const factionWarSeries = [
    series("usWarPlayers", "United States", palette.us),
    series("deWarPlayers", "Germany", palette.de),
    series("suWarPlayers", "Soviet Union", palette.su),
  ];
  const unitSeries = [
    series("warPlayerCount", "Players", palette.accent),
    series("warGeneralCount", "Generals", palette.text),
    series("warInfantryCount", "Infantry", palette.neutral),
    series("warTankCount", "Tanks", palette.neutralSoft),
    series("warPlaneCount", "Planes", palette.de),
    series("warVehicleCount", "Vehicles", palette.su),
  ];
  const battlefieldSeries = [
    series("usBattlefields", "United States", palette.us),
    series("deBattlefields", "Germany", palette.de),
    series("suBattlefields", "Soviet Union", palette.su),
  ];
  const victorySeries = [
    series("usVictoryPoints", "United States", palette.us),
    series("deVictoryPoints", "Germany", palette.de),
    series("suVictoryPoints", "Soviet Union", palette.su),
  ];
  const wonSeries = [
    series("usBattlesWon", "United States", palette.us),
    series("deBattlesWon", "Germany", palette.de),
    series("suBattlesWon", "Soviet Union", palette.su),
  ];
  const lostSeries = [
    series("usBattlesLost", "United States", palette.us),
    series("deBattlesLost", "Germany", palette.de),
    series("suBattlesLost", "Soviet Union", palette.su),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="brut-tag">// OVERVIEW // 5 MIN POLL</span>
        <RangeToggle hours={hours} onChange={onHoursChange} />
      </div>

      <StatusBanner latest={latest} latestError={latestError} />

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
            label="Total online"
            value={formatNumber(latest.totalOnline)}
            sublabel={`server ${latest.server?.version ?? "—"}`}
            markColor={palette.accent}
          />
          <StatCard
            label="Chat users"
            value={formatNumber(latest.irc.totalUsers)}
            sublabel={`${latest.irc.channelsFormed ?? "—"} channels`}
            markColor={palette.neutral}
          />
          <StatCard
            label="US online"
            value={formatNumber(us?.ircOnline)}
            sublabel={`${formatNumber(us?.playerCount)} in war`}
            markColor={palette.us}
          />
          <StatCard
            label="DE online"
            value={formatNumber(de?.ircOnline)}
            sublabel={`${formatNumber(de?.playerCount)} in war`}
            markColor={palette.de}
          />
          <StatCard
            label="SU online"
            value={formatNumber(su?.ircOnline)}
            sublabel={`${formatNumber(su?.playerCount)} in war`}
            markColor={palette.su}
          />
          <StatCard
            label="War players"
            value={formatNumber(war?.playerCount)}
            sublabel={`${formatNumber(war?.battlefieldCount)} battlefields`}
            markColor={palette.text}
          />
        </StatGrid>
      ) : (
        <div className="border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-8 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] shadow-[4px_4px_0_var(--shadow-hard)]">
          WAITING FOR FIRST POLL
        </div>
      )}

      {historyLoading && !history ? (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className={i === 0 ? "h-[360px] xl:col-span-2" : "h-[360px]"} />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <ChartCard title="Active Players" tag="// 01" meta={pointMeta} className="xl:col-span-2">
            <TimeSeriesChart rows={chartRows} series={activeSeries} palette={palette} rangeHours={hours} height={280} />
          </ChartCard>
          <ChartCard title="Faction Online" tag="// 02" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={factionOnlineSeries} palette={palette} rangeHours={hours} />
          </ChartCard>
          <ChartCard title="Faction War Participants" tag="// 03" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={factionWarSeries} palette={palette} rangeHours={hours} />
          </ChartCard>
          <ChartCard title="War Unit Breakdown" tag="// 04" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={unitSeries} palette={palette} rangeHours={hours} />
          </ChartCard>
          <ChartCard title="Battlefields Controlled" tag="// 05" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={battlefieldSeries} palette={palette} rangeHours={hours} />
          </ChartCard>
          <ChartCard title="Victory Points" tag="// 06" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={victorySeries} palette={palette} rangeHours={hours} />
          </ChartCard>
          <ChartCard title="Battles Won" tag="// 07" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={wonSeries} palette={palette} rangeHours={hours} />
          </ChartCard>
          <ChartCard title="Battles Lost" tag="// 08" meta={pointMeta}>
            <TimeSeriesChart rows={chartRows} series={lostSeries} palette={palette} rangeHours={hours} />
          </ChartCard>
        </div>
      )}
    </div>
  );
}

