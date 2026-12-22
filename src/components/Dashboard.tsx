import { Skeleton } from "@/components/ui/skeleton";
import { ChartCard } from "@/components/ChartCard";
import { RangeToggle } from "@/components/RangeToggle";
import { StatCard } from "@/components/StatCard";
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
  const pointMeta = rows.length > 0 ? `${rows.length} PTS` : undefined;

  const series = (key: string, label: string, color: string, dashed = false): SeriesDef => ({
    key,
    label,
    color,
    dashed,
  });

  const activeSeries = [
    series("totalOnline", "Total online", palette.accent),
    series("ircUsers", "IRC users", palette.neutral),
    series("playersInWar", "Players in war", palette.neutralSoft, true),
  ];
  const factionOnlineSeries = [
    series("usOnline", "United States", palette.us),
    series("deOnline", "Germany", palette.de),
    series("suOnline", "Soviet Union", palette.su),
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
        <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-muted)]">
          OVERVIEW // 5 MIN POLL
        </div>
        <RangeToggle hours={hours} onChange={onHoursChange} />
      </div>

      <StatusBanner latest={latest} latestError={latestError} />

      {latestLoading && !latest ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-[104px]" />
          ))}
        </div>
      ) : latest ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <StatCard
            label="Total online"
            value={formatNumber(latest.totalOnline)}
            sublabel={`server ${latest.server?.version ?? "—"}`}
            markColor={palette.accent}
          />
          <StatCard
            label="IRC users"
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
        </div>
      ) : (
        <div className="border border-[var(--border)] bg-[var(--surface)] px-4 py-6 text-center font-mono text-xs text-[var(--text-muted)]">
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
          <ChartCard title="Active Players" meta={pointMeta} className="xl:col-span-2">
            <TimeSeriesChart rows={rows} series={activeSeries} palette={palette} rangeHours={hours} height={280} />
          </ChartCard>
          <ChartCard title="Faction Online (IRC)" meta={pointMeta}>
            <TimeSeriesChart rows={rows} series={factionOnlineSeries} palette={palette} rangeHours={hours} />
          </ChartCard>
          <ChartCard title="Faction War Participants" meta={pointMeta}>
            <TimeSeriesChart rows={rows} series={factionWarSeries} palette={palette} rangeHours={hours} />
          </ChartCard>
          <ChartCard title="War Unit Breakdown" meta={pointMeta}>
            <TimeSeriesChart rows={rows} series={unitSeries} palette={palette} rangeHours={hours} />
          </ChartCard>
          <ChartCard title="Battlefields Controlled" meta={pointMeta}>
            <TimeSeriesChart rows={rows} series={battlefieldSeries} palette={palette} rangeHours={hours} />
          </ChartCard>
          <ChartCard title="Victory Points" meta={pointMeta}>
            <TimeSeriesChart rows={rows} series={victorySeries} palette={palette} rangeHours={hours} />
          </ChartCard>
          <ChartCard title="Battles Won" meta={pointMeta}>
            <TimeSeriesChart rows={rows} series={wonSeries} palette={palette} rangeHours={hours} />
          </ChartCard>
          <ChartCard title="Battles Lost" meta={pointMeta}>
            <TimeSeriesChart rows={rows} series={lostSeries} palette={palette} rangeHours={hours} />
          </ChartCard>
        </div>
      )}
    </div>
  );
}
