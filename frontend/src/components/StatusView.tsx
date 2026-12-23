import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { useNotifications } from "@/components/NotificationCenter";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ChartCard } from "@/components/ChartCard";
import { RangeToggle } from "@/components/RangeToggle";
import { StatCard } from "@/components/StatCard";
import { StatGrid } from "@/components/StatGrid";
import { TimeSeriesChart, type SeriesDef } from "@/components/TimeSeriesChart";
import { useNow } from "@/hooks/useNow";
import { useStatusTrends } from "@/hooks/useStats";
import type { HistoryRow, ServerSampleRow, StatusCategory, StatusLatest, StatusTrends, TimeRange } from "@/lib/api";
import type { Palette } from "@/lib/colors";
import { formatClock, formatDateTime, formatLatency, formatNumber, formatRelative } from "@/lib/format";
import { rangeLabel as formatRangeLabel } from "@/lib/range";

interface StatusViewProps {
  status: StatusLatest | undefined;
  isLoading: boolean;
  error: string | null | undefined;
  range: TimeRange;
  onRangeChange: (range: TimeRange) => void;
  palette: Palette;
  refetchInterval?: number;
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
  if (category === "action") return "default";
  if (category === "chat") return "muted";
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
      <Alert variant="success">
        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>ALL SYSTEMS OPERATIONAL</span>
      </Alert>
    );
  }
  if (status === "degraded") {
    return (
      <Alert variant="warning">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>DEGRADED SERVICE</span>
      </Alert>
    );
  }
  if (status === "outage") {
    return (
      <Alert variant="error">
        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>SERVICE OUTAGE</span>
      </Alert>
    );
  }
  return (
    <Alert variant="default">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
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

export function StatusView({ status, isLoading, error, range, onRangeChange, palette, refetchInterval }: StatusViewProps) {
  const chartRangeLabel = formatRangeLabel(range);
  const [filter, setFilter] = useState<Category>("all");
  const trendsQuery = useStatusTrends(range, refetchInterval);
  const trends = trendsQuery.data;
  const now = useNow(15_000);
  const { notify, dismiss } = useNotifications();

  useEffect(() => {
    if (error) {
      notify({ key: "status-latest", title: "API ERROR", message: error, variant: "error" });
    } else {
      dismiss("status-latest");
    }
  }, [dismiss, error, notify]);

  const trendsError = trendsQuery.error instanceof Error ? trendsQuery.error.message : trendsQuery.error ? String(trendsQuery.error) : null;

  useEffect(() => {
    if (trendsError) {
      notify({ key: "status-trends", title: "TRENDS ERROR", message: trendsError, variant: "error" });
    } else {
      dismiss("status-trends");
    }
  }, [dismiss, notify, trendsError]);

  const categoryCounts = useMemo(() => {
    const counts: Record<Category, { total: number; up: number }> = {
      all: { total: 0, up: 0 },
      game: { total: 0, up: 0 },
      chat: { total: 0, up: 0 },
      file: { total: 0, up: 0 },
      action: { total: 0, up: 0 },
      web: { total: 0, up: 0 },
    };
    for (const s of status?.servers ?? []) {
      const cat = categoryOf(s.serverType);
      counts.all.total += 1;
      counts[cat].total += 1;
      if (s.status === "up") {
        counts.all.up += 1;
        counts[cat].up += 1;
      }
    }
    return counts;
  }, [status]);

  const trendServers = useMemo(() => {
    const map = new Map<string, StatusTrends["servers"][number]>();
    for (const row of trends?.servers ?? []) {
      map.set(serverKey(row.serverType, row.address, row.label), row);
    }
    return map;
  }, [trends]);

  const trendRows = useMemo(() => buildTrendRows(trends), [trends]);
  const pointMeta = trendRows.length > 0 ? `${trendRows.length} PTS` : undefined;

  const series = (key: string, label: string, color: string, dashed = false, suffix?: string): SeriesDef => ({
    key,
    label,
    color,
    dashed,
    suffix,
  });

  const uptimeSeries = [
    series("uptimePct", "Fleet uptime", palette.accent, false, "%"),
  ];
  const categoryUptimeSeries = [
    series("gameUptime", "Game", palette.us, false, "%"),
    series("chatUptime", "Chat", palette.success, false, "%"),
    series("fileUptime", "File", palette.warning, false, "%"),
    series("actionUptime", "Action", palette.accent, false, "%"),
    series("webUptime", "Web", palette.neutral, false, "%"),
  ];
  const categoryLatencySeries = [
    series("gameLatency", "Game", palette.us, false, "ms"),
    series("chatLatency", "Chat", palette.success, false, "ms"),
    series("fileLatency", "File", palette.warning, false, "ms"),
    series("actionLatency", "Action", palette.accent, false, "ms"),
    series("webLatency", "Web", palette.neutral, false, "ms"),
  ];

  if (error && !status) {
    return (
      <div className="flex items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-10 font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] shadow-[4px_4px_0_var(--shadow-hard)]">
        STATUS DATA UNAVAILABLE
      </div>
    );
  }
  if (isLoading && !status) {
    return (
      <div className="space-y-4">
        <div className="flex justify-center">
          <LoadingSpinner label="LOADING SERVER STATUS" />
        </div>
        <Skeleton className="h-12" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-[104px]" />
          ))}
        </div>
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (!status || status.servers.length === 0) {
    return (
      <Alert variant="default">
        <span>NO SERVER SAMPLES YET</span>
        <span className="normal-case">Wait for the next poll or trigger /api/refresh.</span>
      </Alert>
    );
  }

  const { servers, capturedAt } = status;
  const visible = filter === "all" ? servers : servers.filter((s) => categoryOf(s.serverType) === filter);
  const countries = buildCountryRows(servers);
  const gameServers = servers.filter((s) => s.serverType === "game");
  const versions = [...new Set(gameServers.map((s) => s.version).filter((v): v is string => Boolean(v)))];
  const versionDrift = versions.length > 1;

  return (
    <div className="space-y-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <span className="brut-tag max-w-full truncate">// NETWORK STATUS // DISCOVERED ENDPOINTS</span>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <span className="brut-tag-muted">{servers.length} MONITORED</span>
          <RangeToggle range={range} onChange={onRangeChange} />
        </div>
      </div>

      <OverallBanner status={status.overallStatus} />

      <StatGrid className="grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
        <StatCard
          label="Game gateways"
          value={`${categoryCounts.game.up} / ${categoryCounts.game.total}`}
          sublabel="UP / DISCOVERED"
          markColor="var(--accent)"
        />
        <StatCard
          label="Chat servers"
          value={`${categoryCounts.chat.up} / ${categoryCounts.chat.total}`}
          sublabel="UP / DISCOVERED"
          markColor="var(--success)"
        />
        <StatCard
          label="File mirrors"
          value={`${categoryCounts.file.up} / ${categoryCounts.file.total}`}
          sublabel="UP / DISCOVERED"
          markColor="var(--success)"
        />
        <StatCard
          label="Action servers"
          value={`${categoryCounts.action.up} / ${categoryCounts.action.total}`}
          sublabel="UP / DISCOVERED"
          markColor="var(--warning)"
        />
        <StatCard
          label="Web services"
          value={`${categoryCounts.web.up} / ${categoryCounts.web.total}`}
          sublabel="UP / DISCOVERED"
          markColor="var(--text)"
        />
        <StatCard
          label="Last check"
          value={formatRelative(capturedAt, now)}
          sublabel={formatClock(capturedAt)}
          markColor="var(--text)"
        />
      </StatGrid>

      {trendsQuery.isLoading && !trends ? (
        <div className="space-y-3">
          <div className="flex justify-center">
            <LoadingSpinner label="LOADING STATUS TRENDS" />
          </div>
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <Skeleton className="h-[360px] xl:col-span-2" />
            <Skeleton className="h-[360px]" />
            <Skeleton className="h-[360px]" />
          </div>
        </div>
      ) : trendsQuery.error && !trends ? (
        <div className="border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-8 text-center font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] shadow-[4px_4px_0_var(--shadow-hard)]">
          STATUS TRENDS UNAVAILABLE
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <ChartCard title="Fleet Uptime" tag="// N1" meta={pointMeta} className="xl:col-span-2">
            <TimeSeriesChart rows={trendRows} series={uptimeSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Uptime by Category" tag="// N2" meta={pointMeta}>
            <TimeSeriesChart rows={trendRows} series={categoryUptimeSeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
          <ChartCard title="Average Latency by Category" tag="// N3" meta={pointMeta}>
            <TimeSeriesChart rows={trendRows} series={categoryLatencySeries} palette={palette} rangeLabel={chartRangeLabel} />
          </ChartCard>
        </div>
      )}

      <Card>
        <CardHeader className="flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle>Monitored Servers</CardTitle>
          <div className="max-w-full overflow-x-auto pb-1 sm:pb-0">
            <ToggleGroup
              type="single"
              value={filter}
              className="w-max"
              onValueChange={(value) => {
                if (value) setFilter(value as Category);
              }}
              aria-label="Filter servers by category"
            >
              {CATEGORIES.map((c) => (
                <ToggleGroupItem key={c.value} value={c.value}>
                  {c.label} <span className="ml-1 opacity-70">{categoryCounts[c.value].total}</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[12px]">
              <thead className="border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Type</th>
                  <th className="px-4 py-2.5 font-medium">Server</th>
                  <th className="px-4 py-2.5 font-medium">Location</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Latency</th>
                  <th className="px-4 py-2.5 font-medium">Uptime</th>
                  <th className="px-4 py-2.5 font-medium">Usage</th>
                  <th className="px-4 py-2.5 font-medium">Checked</th>
                  <th className="px-4 py-2.5 font-medium">Error</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((s) => {
                  const cat = categoryOf(s.serverType);
                  const label = s.label && s.label !== s.address ? s.label : null;
                  const trend = trendServers.get(serverKey(s.serverType, s.address, s.label ?? null));
                  return (
                    <tr
                      key={`${s.serverType}-${s.address}-${s.label ?? ""}`}
                      className="border-t border-[var(--border)] align-top hover:bg-[var(--surface-muted)]"
                    >
                      <td className="px-4 py-3">
                        <Badge variant={typeVariant(cat)}>{TYPE_LABEL[cat]}</Badge>
                      </td>
                      <td className="px-4 py-3">
                        {label ? <div className="font-medium text-[var(--text)]">{label}</div> : null}
                        <div className={label ? "font-mono text-[10px] text-[var(--text-secondary)]" : "font-mono text-[11px] text-[var(--text)]"}>
                          {s.address}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-[var(--text)]">{s.country ?? "-"}</div>
                        {s.ip ? <div className="font-mono text-[10px] text-[var(--text-muted)]">{s.ip}</div> : null}
                        {s.isp ? (
                          <div
                            className="max-w-[220px] truncate font-mono text-[10px] text-[var(--text-secondary)]"
                            title={s.isp}
                          >
                            {s.isp}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={statusVariant(s.status)}>{s.status}</Badge>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                        {formatLatency(s.latencyMs)}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                        {trend ? (
                          <>
                            <div>{trend.uptimePct}%</div>
                            <div className="text-[10px] text-[var(--text-muted)]">
                              {formatNumber(trend.upSamples)} / {formatNumber(trend.samples)}
                            </div>
                          </>
                        ) : (
                          "-"
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-[var(--text-secondary)]">
                        <div className="whitespace-nowrap">{usage(s)}</div>
                        {subUsage(s, trend) ? (
                          <div className="text-[10px] text-[var(--text-muted)]">{subUsage(s, trend)}</div>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-[10px] text-[var(--text-muted)]">
                        {formatClock(s.capturedAt)}
                      </td>
                      <td className="max-w-[280px] whitespace-normal px-4 py-3 font-mono text-[10px] text-[var(--error)]">
                        {s.error ?? ""}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center justify-between gap-2">
            <CardTitle>Countries</CardTitle>
            <span className="font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-muted)]">
              {countries.length} LOCATIONS
            </span>
          </CardHeader>
          <CardContent className="p-0">
            <div className="max-h-[420px] overflow-auto">
              <table className="w-full border-collapse text-left text-[12px]">
                <thead className="sticky top-0 border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Country</th>
                    <th className="px-4 py-2.5 font-medium">Total</th>
                    <th className="px-4 py-2.5 font-medium">Up</th>
                    <th className="px-4 py-2.5 font-medium">Degraded</th>
                    <th className="px-4 py-2.5 font-medium">Down</th>
                    <th className="px-4 py-2.5 font-medium">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {countries.map((row) => (
                    <tr key={row.country} className="border-t border-[var(--border)] hover:bg-[var(--surface-muted)]">
                      <td className="px-4 py-2.5 font-medium text-[var(--text)]">{row.country}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">{formatNumber(row.total)}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums text-[var(--success)]">{formatNumber(row.up)}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums text-[var(--warning)]">{formatNumber(row.degraded)}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums text-[var(--error)]">{formatNumber(row.down)}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">{formatNumber(row.action)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between gap-2">
            <CardTitle>Gateway Versions & Clock</CardTitle>
            <span
              className={`brut-tag-muted ${versionDrift ? "border-[var(--warning)] text-[var(--warning)]" : ""}`}
            >
              {versions.length === 0 ? "NO VERSIONS" : versionDrift ? `DRIFT // ${versions.length} VERSIONS` : `UNIFORM // ${versions[0]}`}
            </span>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12px]">
                <thead className="border-b-2 border-[var(--border-hard)] bg-[var(--surface-muted)] font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Game gateway</th>
                    <th className="px-4 py-2.5 font-medium">Version</th>
                    <th className="px-4 py-2.5 font-medium">Server time</th>
                    <th className="px-4 py-2.5 font-medium">Clock offset</th>
                  </tr>
                </thead>
                <tbody>
                  {gameServers.map((s) => {
                    const serverTimeMs = s.serverTime ? Number(s.serverTime) : NaN;
                    const offsetSeconds = Number.isFinite(serverTimeMs) ? (serverTimeMs - s.capturedAt) / 1000 : null;
                    return (
                      <tr
                        key={`${s.serverType}-${s.address}-${s.label ?? ""}`}
                        className="border-t border-[var(--border)] hover:bg-[var(--surface-muted)]"
                      >
                        <td className="px-4 py-2.5">
                          {s.label ? <div className="font-medium text-[var(--text)]">{s.label}</div> : null}
                          <div className="font-mono text-[10px] text-[var(--text-secondary)]">{s.address}</div>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11px]">{s.version ?? "-"}</td>
                        <td className="px-4 py-2.5 font-mono text-[11px]">
                          {Number.isFinite(serverTimeMs) ? formatDateTime(serverTimeMs) : s.serverTime ?? "-"}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums">
                          {offsetSeconds === null ? "-" : `${offsetSeconds >= 0 ? "+" : ""}${offsetSeconds.toFixed(1)}s`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
