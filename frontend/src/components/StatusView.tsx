import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
import { DataErrorState } from "@/components/DataErrorState";
import { RetryButton } from "@/components/RetryButton";
import { MetricExplorer, type ExplorerMetric } from "@/components/MetricExplorer";
import { SectionTabs } from "@/components/SectionTabs";
import { StatGridSkeleton } from "@/components/StatGridSkeleton";
import { PageHeader } from "@/components/PageHeader";
import { RangeToggle } from "@/components/RangeToggle";
import { StatCard } from "@/components/StatCard";
import { StatGrid } from "@/components/StatGrid";
import { RelativeTime } from "@/components/RelativeTime";
import { seriesDef } from "@/components/TimeSeriesChart";
import { useStatusTrends } from "@/hooks/useStats";
import type {
  HistoryRow,
  ServerSampleRow,
  StatusCategory,
  StatusLatest,
  StatusTrends,
  TimeRange,
} from "@/lib/api";
import type { Palette } from "@/lib/colors";
import { errorMessage } from "@/lib/errors";
import { formatClock, formatDateTime, formatLatency, formatNumber } from "@/lib/format";
import { rangeLabel as formatRangeLabel } from "@/lib/range";
import { cn } from "@/lib/utils";

interface StatusViewProps {
  status: StatusLatest | undefined;
  isLoading: boolean;
  error: string | null | undefined;
  range: TimeRange;
  onRangeChange: (range: TimeRange) => void;
  palette: Palette;
  refetchInterval?: number;
  onRetry?: () => void;
}

type Category = "all" | StatusCategory;

const CATEGORIES: { value: Category; label: string }[] = [
  { value: "all", label: "All" },
  { value: "game", label: "Game" },
  { value: "chat", label: "Chat" },
  { value: "file", label: "File" },
  { value: "action", label: "Action" },
  { value: "web", label: "Web" },
];

const EMPTY_SERVERS: ServerSampleRow[] = [];

const TYPE_LABEL: Record<StatusCategory, string> = {
  game: "game",
  chat: "chat",
  file: "file",
  action: "action",
  web: "web",
};

function categoryOf(type: ServerSampleRow["serverType"]): StatusCategory {
  if (type === "game") return "game";
  if (type === "chat" || type === "irc") return "chat";
  if (type === "file") return "file";
  if (type === "action") return "action";
  return "web";
}

function statusVariant(status: ServerSampleRow["status"]): BadgeProps["variant"] {
  if (status === "up") return "success";
  if (status === "degraded") return "warning";
  return "error";
}

function typeVariant(category: StatusCategory): BadgeProps["variant"] {
  if (category === "game") return "accent";
  if (category === "chat") return "success";
  if (category === "file") return "warning";
  if (category === "action") return "default";
  return "muted";
}

function serverKey(serverType: string, address: string, label: string | null): string {
  return `${serverType}|${address}|${label ?? ""}`;
}

function usage(s: ServerSampleRow): string {
  const cat = categoryOf(s.serverType);
  if (cat === "game") {
    return `${formatNumber(s.onlinePlayers)} online`;
  }
  if (cat === "chat") {
    return `${formatNumber(s.ircUsers)} users / ${formatNumber(s.ircChannels)} channels`;
  }
  if (cat === "action") {
    if (!s.details) return "-";
    return `${formatNumber(s.details.runningServers)} action games / ${formatNumber(s.details.players)} players`;
  }
  if (cat === "file" || cat === "web") {
    return s.httpStatus !== null ? `HTTP ${s.httpStatus}` : "-";
  }
  return "-";
}

function subUsage(s: ServerSampleRow, trend?: StatusTrends["servers"][number]): string | null {
  const cat = categoryOf(s.serverType);
  if (cat === "action" && s.details) {
    return `${formatNumber(s.details.free)} free / ${formatNumber(s.details.busy)} busy / ${formatNumber(s.details.reserved)} reserved`;
  }
  if ((cat === "file" || cat === "web") && trend && trend.httpStatuses.length > 0) {
    return trend.httpStatuses.map((h) => `${h.status} x${h.count}`).join(" / ");
  }
  if (s.version) return `v${s.version}`;
  return null;
}

function OverallBanner({ status }: { status: StatusLatest["overallStatus"] }) {
  if (status === "operational") {
    return (
      <Alert variant="success" className="flex-1 items-center">
        <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>ALL SYSTEMS OPERATIONAL</span>
      </Alert>
    );
  }
  if (status === "degraded") {
    return (
      <Alert variant="warning" className="flex-1 items-center">
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>DEGRADED SERVICE</span>
      </Alert>
    );
  }
  if (status === "outage") {
    return (
      <Alert variant="error" className="flex-1 items-center">
        <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>SERVICE OUTAGE</span>
      </Alert>
    );
  }
  return (
    <Alert variant="default" className="flex-1 items-center">
      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>NO STATUS DATA YET</span>
    </Alert>
  );
}

interface CountryRow {
  country: string;
  total: number;
  up: number;
  degraded: number;
  down: number;
  action: number;
}

function buildCountryRows(servers: ServerSampleRow[]): CountryRow[] {
  const map = new Map<string, CountryRow>();
  for (const s of servers) {
    const country = s.country ?? "Unknown";
    let row = map.get(country);
    if (!row) {
      row = { country, total: 0, up: 0, degraded: 0, down: 0, action: 0 };
      map.set(country, row);
    }
    row.total += 1;
    if (s.status === "up") row.up += 1;
    else if (s.status === "degraded") row.degraded += 1;
    else row.down += 1;
    if (categoryOf(s.serverType) === "action") row.action += 1;
  }
  return [...map.values()].sort((a, b) => b.total - a.total || a.country.localeCompare(b.country));
}

function buildTrendRows(trends: StatusTrends | undefined): HistoryRow[] {
  if (!trends) return [];
  return trends.points.map<HistoryRow>((point) => ({
    ts: point.ts,
    uptimePct: point.uptimePct,
    avgLatencyMs: point.avgLatencyMs,
    gameUptime: point.categories.game.uptimePct,
    chatUptime: point.categories.chat.uptimePct,
    fileUptime: point.categories.file.uptimePct,
    actionUptime: point.categories.action.uptimePct,
    webUptime: point.categories.web.uptimePct,
    gameLatency: point.categories.game.avgLatencyMs,
    chatLatency: point.categories.chat.avgLatencyMs,
    fileLatency: point.categories.file.avgLatencyMs,
    actionLatency: point.categories.action.avgLatencyMs,
    webLatency: point.categories.web.avgLatencyMs,
  }));
}

export function StatusView({
  status,
  isLoading,
  error,
  range,
  onRangeChange,
  palette,
  refetchInterval,
  onRetry,
}: StatusViewProps) {
  const chartRangeLabel = formatRangeLabel(range);
  const [filter, setFilter] = useState<Category>("all");
  const trendsQuery = useStatusTrends(range, refetchInterval);
  const trends = trendsQuery.data;
  const trendsError = errorMessage(trendsQuery.error);
  const servers = useMemo(() => status?.servers ?? EMPTY_SERVERS, [status]);

  const categoryCounts = useMemo(() => {
    const counts: Record<Category, { total: number; up: number }> = {
      all: { total: 0, up: 0 },
      game: { total: 0, up: 0 },
      chat: { total: 0, up: 0 },
      file: { total: 0, up: 0 },
      action: { total: 0, up: 0 },
      web: { total: 0, up: 0 },
    };
    for (const s of servers) {
      const cat = categoryOf(s.serverType);
      counts.all.total += 1;
      counts[cat].total += 1;
      if (s.status === "up") {
        counts.all.up += 1;
        counts[cat].up += 1;
      }
    }
    return counts;
  }, [servers]);

  const visible = useMemo(
    () => (filter === "all" ? servers : servers.filter((s) => categoryOf(s.serverType) === filter)),
    [filter, servers],
  );
  const countries = useMemo(() => buildCountryRows(servers), [servers]);
  const gameServers = useMemo(() => servers.filter((s) => s.serverType === "game"), [servers]);
  const versions = useMemo(
    () => [...new Set(gameServers.map((s) => s.version).filter((v): v is string => Boolean(v)))],
    [gameServers],
  );
  const versionDrift = versions.length > 1;

  const trendServers = useMemo(() => {
    const map = new Map<string, StatusTrends["servers"][number]>();
    for (const row of trends?.servers ?? []) {
      map.set(serverKey(row.serverType, row.address, row.label), row);
    }
    return map;
  }, [trends]);

  const trendRows = useMemo(() => buildTrendRows(trends), [trends]);
  const pointMeta = trendRows.length > 0 ? `${trendRows.length} PTS` : undefined;

  const { catColor, explorerMetrics } = useMemo(() => {
    const catColor: Record<StatusCategory, string> = {
      game: palette.accent,
      chat: palette.success,
      file: palette.warning,
      action: palette.neutral,
      web: palette.neutralSoft,
    };
    const uptimeSeries = [seriesDef("uptimePct", "Fleet uptime", palette.accent, false, "%")];
    const categoryUptimeSeries = [
      seriesDef("gameUptime", "Game", catColor.game, false, "%"),
      seriesDef("chatUptime", "Chat", catColor.chat, false, "%"),
      seriesDef("fileUptime", "File", catColor.file, false, "%"),
      seriesDef("actionUptime", "Action", catColor.action, false, "%"),
      seriesDef("webUptime", "Web", catColor.web, false, "%"),
    ];
    const categoryLatencySeries = [
      seriesDef("gameLatency", "Game", catColor.game, false, "ms"),
      seriesDef("chatLatency", "Chat", catColor.chat, false, "ms"),
      seriesDef("fileLatency", "File", catColor.file, false, "ms"),
      seriesDef("actionLatency", "Action", catColor.action, false, "ms"),
      seriesDef("webLatency", "Web", catColor.web, false, "ms"),
    ];
    const explorerMetrics: ExplorerMetric[] = [
      {
        id: "uptime",
        tag: "01",
        label: "Fleet Uptime",
        description: "Overall monitored fleet uptime percentage across the selected range.",
        series: uptimeSeries,
        summary: { key: "uptimePct", label: "Latest fleet uptime" },
      },
      {
        id: "category-uptime",
        tag: "02",
        label: "Uptime by Category",
        description: "Uptime split by game, chat, file, action, and web services.",
        series: categoryUptimeSeries,
        summary: { key: "gameUptime", label: "Latest Game uptime" },
      },
      {
        id: "category-latency",
        tag: "03",
        label: "Average Latency by Category",
        description: "Average probing latency in milliseconds for each service category.",
        series: categoryLatencySeries,
        summary: { key: "gameLatency", label: "Latest Game latency" },
      },
    ];
    return { catColor, explorerMetrics };
  }, [palette]);

  const header = (
    <PageHeader
      eyebrow="Servers // Network status"
      title="Servers"
      description="Discovered game gateways, chat, file mirrors, action servers, and web services with uptime and latency history."
      actions={
        <>
          {status ? (
            <span className="brut-tag-muted">{status.servers.length} monitored</span>
          ) : null}
          <RangeToggle range={range} onChange={onRangeChange} />
        </>
      }
    />
  );

  if (error && !status) {
    return (
      <div className="hng-page space-y-4 sm:space-y-5">
        {header}
        <DataErrorState title="Status data unavailable" message={error} onRetry={onRetry} />
      </div>
    );
  }
  if (isLoading && !status) {
    return (
      <div className="hng-page space-y-4 sm:space-y-5">
        {header}
        <StatGridSkeleton />
        <Skeleton className="h-72" />
      </div>
    );
  }
  if (!status || status.servers.length === 0) {
    return (
      <div className="hng-page space-y-4 sm:space-y-5">
        {header}
        <EmptyState
          title="No server samples yet"
          description="Wait for the next poll or trigger a refresh to discover monitored endpoints."
          action={onRetry ? <RetryButton onClick={onRetry} /> : undefined}
        />
      </div>
    );
  }

  const { capturedAt } = status;
  const hasVisibleErrors = visible.some((s) => Boolean(s.error));

  return (
    <div className="hng-page space-y-4 sm:space-y-5">
      {header}

      <div className="flex flex-wrap items-center gap-3">
        <OverallBanner status={status.overallStatus} />
        <span className="font-mono text-[10px] font-bold tracking-[0.06em] text-[var(--text-muted)] uppercase">
          Last check <RelativeTime ts={capturedAt} /> // {formatClock(capturedAt)}
        </span>
      </div>

      <StatGrid className="grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
        <StatCard
          label="Game gateways"
          value={`${categoryCounts.game.up} / ${categoryCounts.game.total}`}
          sublabel="up / discovered"
          markColor={catColor.game}
        />
        <StatCard
          label="Chat servers"
          value={`${categoryCounts.chat.up} / ${categoryCounts.chat.total}`}
          sublabel="up / discovered"
          markColor={catColor.chat}
        />
        <StatCard
          label="File mirrors"
          value={`${categoryCounts.file.up} / ${categoryCounts.file.total}`}
          sublabel="up / discovered"
          markColor={catColor.file}
        />
        <StatCard
          label="Action servers"
          value={`${categoryCounts.action.up} / ${categoryCounts.action.total}`}
          sublabel="up / discovered"
          markColor={catColor.action}
        />
        <StatCard
          label="Web services"
          value={`${categoryCounts.web.up} / ${categoryCounts.web.total}`}
          sublabel="up / discovered"
          markColor={catColor.web}
        />
        <StatCard
          label="Last check"
          value={<RelativeTime ts={capturedAt} />}
          sublabel={formatClock(capturedAt)}
          markColor={palette.neutralSoft}
        />
      </StatGrid>

      {trendsError && !trends ? (
        <Alert variant="warning">
          <span className="font-black">STATUS TRENDS UNAVAILABLE</span>
          <span className="ml-2 font-medium normal-case tracking-normal">{trendsError}</span>
        </Alert>
      ) : (
        <MetricExplorer
          title="Network Trends"
          metrics={explorerMetrics}
          rows={trendRows}
          palette={palette}
          rangeLabel={chartRangeLabel}
          meta={pointMeta}
          height={320}
          loading={trendsQuery.isPending}
        />
      )}

      <Card>
        <CardHeader className="flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <CardTitle>Monitored Servers</CardTitle>
          <SectionTabs
            value={filter}
            onChange={setFilter}
            ariaLabel="Filter servers by category"
            options={CATEGORIES.map((c) => ({
              value: c.value,
              label: (
                <>
                  {c.label}
                  <span className="tabular-nums opacity-80">{categoryCounts[c.value].total}</span>
                </>
              ),
            }))}
          />
        </CardHeader>
        <CardContent className="p-0">
          <TableWrap>
            <Table className="hng-table-sticky min-w-[980px]">
              <THead>
                <TR>
                  <TH>Type</TH>
                  <TH>Server</TH>
                  <TH>Location</TH>
                  <TH>Status</TH>
                  <TH>Latency</TH>
                  <TH>Uptime</TH>
                  <TH>Usage</TH>
                  <TH>Checked</TH>
                  {hasVisibleErrors ? <TH>Error</TH> : null}
                </TR>
              </THead>
              <TBody>
                {visible.map((s) => {
                  const cat = categoryOf(s.serverType);
                  const label = s.label && s.label !== s.address ? s.label : null;
                  const trend = trendServers.get(
                    serverKey(s.serverType, s.address, s.label ?? null),
                  );
                  const sub = subUsage(s, trend);
                  return (
                    <TR key={`${s.serverType}-${s.address}-${s.label ?? ""}`}>
                      <TD>
                        <Badge variant={typeVariant(cat)}>{TYPE_LABEL[cat]}</Badge>
                      </TD>
                      <TD>
                        {label ? (
                          <div className="font-semibold text-[var(--text)]">{label}</div>
                        ) : null}
                        <div
                          className={
                            label
                              ? "font-mono text-[11px] text-[var(--text-secondary)]"
                              : "font-mono text-[12px] text-[var(--text)]"
                          }
                        >
                          {s.address}
                        </div>
                      </TD>
                      <TD>
                        <div className="text-[var(--text)]">{s.country ?? "-"}</div>
                        {s.ip ? (
                          <div className="font-mono text-[11px] text-[var(--text-muted)]">
                            {s.ip}
                          </div>
                        ) : null}
                        {s.isp ? (
                          <div
                            className="max-w-[220px] truncate font-mono text-[11px] text-[var(--text-secondary)]"
                            title={s.isp}
                          >
                            {s.isp}
                          </div>
                        ) : null}
                      </TD>
                      <TD>
                        <Badge variant={statusVariant(s.status)}>{s.status}</Badge>
                      </TD>
                      <TD className="font-mono text-[12px] tabular-nums text-[var(--text-secondary)]">
                        {formatLatency(s.latencyMs)}
                      </TD>
                      <TD className="font-mono text-[12px] tabular-nums text-[var(--text-secondary)]">
                        {trend ? (
                          <>
                            <div className="font-semibold text-[var(--text)]">
                              {trend.uptimePct}%
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                              {formatNumber(trend.upSamples)} / {formatNumber(trend.samples)}
                            </div>
                          </>
                        ) : (
                          "-"
                        )}
                      </TD>
                      <TD className="font-mono text-[12px] text-[var(--text-secondary)]">
                        <div className="whitespace-nowrap">{usage(s)}</div>
                        {sub ? (
                          <div className="text-[11px] text-[var(--text-muted)]">{sub}</div>
                        ) : null}
                      </TD>
                      <TD className="font-mono text-[11px] whitespace-nowrap text-[var(--text-muted)]">
                        {formatClock(s.capturedAt)}
                      </TD>
                      {hasVisibleErrors ? (
                        <TD className="max-w-[280px] font-mono text-[11px] whitespace-normal text-[var(--error)]">
                          {s.error ?? ""}
                        </TD>
                      ) : null}
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </TableWrap>
          {visible.length === 0 ? (
            <div className="px-4 py-8 text-center font-mono text-[11px] font-bold tracking-[0.05em] text-[var(--text-muted)] uppercase">
              No servers in this category
            </div>
          ) : null}
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle>Countries</CardTitle>
            <span className="brut-tag-muted">{countries.length} locations</span>
          </CardHeader>
          <CardContent className="p-0">
            <TableWrap className="max-h-[420px] overflow-auto">
              <Table className="hng-table-compact">
                <THead className="sticky top-0 z-10">
                  <TR>
                    <TH>Country</TH>
                    <TH className="text-right">Total</TH>
                    <TH className="text-right">Up</TH>
                    <TH className="text-right">Degraded</TH>
                    <TH className="text-right">Down</TH>
                    <TH className="text-right" title="Action servers hosted in this country">
                      Action
                    </TH>
                  </TR>
                </THead>
                <TBody>
                  {countries.map((row) => (
                    <TR key={row.country}>
                      <TD className="font-medium text-[var(--text)]">{row.country}</TD>
                      <TD className="text-right font-mono text-[12px] tabular-nums">
                        {formatNumber(row.total)}
                      </TD>
                      {(
                        [
                          [row.up, "text-[var(--success)]"],
                          [row.degraded, "text-[var(--warning)]"],
                          [row.down, "text-[var(--error)]"],
                        ] as const
                      ).map(([value, tone], index) => (
                        <TD
                          key={index}
                          className={cn(
                            "text-right font-mono text-[12px] tabular-nums",
                            value > 0 ? `font-semibold ${tone}` : "text-[var(--text-muted)]",
                          )}
                        >
                          {formatNumber(value)}
                        </TD>
                      ))}
                      <TD className="text-right font-mono text-[12px] tabular-nums">
                        {formatNumber(row.action)}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </TableWrap>
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle>Gateway Versions &amp; Clock</CardTitle>
            <span
              className={
                versionDrift
                  ? "badge-warning inline-flex border-2 px-2 py-[3px] font-mono text-[10px] font-bold uppercase"
                  : "brut-tag-muted"
              }
            >
              {versions.length === 0
                ? "No versions"
                : versionDrift
                  ? `Drift // ${versions.length} versions`
                  : `Uniform // ${versions[0]}`}
            </span>
          </CardHeader>
          <CardContent className="p-0">
            <TableWrap>
              <Table className="hng-table-compact">
                <THead>
                  <TR>
                    <TH>Game gateway</TH>
                    <TH>Version</TH>
                    <TH>Server time</TH>
                    <TH>Clock offset</TH>
                  </TR>
                </THead>
                <TBody>
                  {gameServers.map((s) => {
                    const serverTimeMs = s.serverTime ? Number(s.serverTime) : NaN;
                    const offsetSeconds = Number.isFinite(serverTimeMs)
                      ? (serverTimeMs - s.capturedAt) / 1000
                      : null;
                    return (
                      <TR key={`${s.serverType}-${s.address}-${s.label ?? ""}`}>
                        <TD>
                          {s.label ? (
                            <div className="font-semibold text-[var(--text)]">{s.label}</div>
                          ) : null}
                          <div className="font-mono text-[11px] text-[var(--text-secondary)]">
                            {s.address}
                          </div>
                        </TD>
                        <TD className="font-mono text-[12px]">{s.version ?? "-"}</TD>
                        <TD className="font-mono text-[12px]">
                          {Number.isFinite(serverTimeMs)
                            ? formatDateTime(serverTimeMs)
                            : (s.serverTime ?? "-")}
                        </TD>
                        <TD className="font-mono text-[12px] tabular-nums">
                          {offsetSeconds === null
                            ? "-"
                            : `${offsetSeconds >= 0 ? "+" : ""}${offsetSeconds.toFixed(1)}s`}
                        </TD>
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
            </TableWrap>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
