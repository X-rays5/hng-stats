import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { StatCard } from "@/components/StatCard";
import { StatGrid } from "@/components/StatGrid";
import type { ServerSampleRow, StatusLatest } from "@/lib/api";
import { formatClock, formatLatency, formatNumber, formatRelative } from "@/lib/format";

interface StatusViewProps {
  status: StatusLatest | undefined;
  isLoading: boolean;
  error: string | null | undefined;
}

type Category = "all" | "game" | "chat" | "file" | "action" | "web";

const CATEGORIES: { value: Category; label: string }[] = [
  { value: "all", label: "All" },
  { value: "game", label: "Game" },
  { value: "chat", label: "Chat" },
  { value: "file", label: "File" },
  { value: "action", label: "Action" },
  { value: "web", label: "Web" },
];

const TYPE_LABEL: Record<Exclude<Category, "all">, string> = {
  game: "game",
  chat: "chat",
  file: "file",
  action: "action",
  web: "web",
};

function categoryOf(type: ServerSampleRow["serverType"]): Exclude<Category, "all"> {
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

function typeVariant(category: Exclude<Category, "all">): BadgeProps["variant"] {
  if (category === "game") return "accent";
  if (category === "action") return "default";
  if (category === "chat") return "muted";
  return "muted";
}

function usage(s: ServerSampleRow): string {
  const cat = categoryOf(s.serverType);
  if (cat === "game") {
    return `${formatNumber(s.onlinePlayers)} online · ${formatNumber(s.playersInWar)} in war`;
  }
  if (cat === "chat") {
    return `${formatNumber(s.ircUsers)} users · ${formatNumber(s.ircChannels)} channels`;
  }
  if (cat === "action") {
    if (!s.details) return "—";
    return `${formatNumber(s.details.runningServers)} missions · ${formatNumber(s.details.players)} players`;
  }
  if (cat === "file" || cat === "web") {
    return s.httpStatus !== null ? `HTTP ${s.httpStatus}` : "—";
  }
  return "—";
}

function subUsage(s: ServerSampleRow): string | null {
  const cat = categoryOf(s.serverType);
  if (cat === "action" && s.details) {
    return `${formatNumber(s.details.free)} free · ${formatNumber(s.details.busy)} busy · ${formatNumber(s.details.reserved)} reserved`;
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

export function StatusView({ status, isLoading, error }: StatusViewProps) {
  const [filter, setFilter] = useState<Category>("all");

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

  if (error) {
    return (
      <Alert variant="error">
        <span>API ERROR</span>
        <span className="normal-case">{error}</span>
      </Alert>
    );
  }
  if (isLoading && !status) {
    return (
      <div className="space-y-4">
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
        <span className="normal-case">Wait for the next 5-minute poll or trigger /api/refresh.</span>
      </Alert>
    );
  }

  const { servers, capturedAt } = status;
  const visible = filter === "all" ? servers : servers.filter((s) => categoryOf(s.serverType) === filter);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="brut-tag">// NETWORK STATUS // DISCOVERED ENDPOINTS</span>
        <span className="brut-tag-muted">{servers.length} MONITORED</span>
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
          value={formatRelative(capturedAt)}
          sublabel={formatClock(capturedAt)}
          markColor="var(--text)"
        />
      </StatGrid>

      <Card>
        <CardHeader className="flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle>Monitored Servers</CardTitle>
          <div className="max-w-full overflow-x-auto pb-1 sm:pb-0">
            <ToggleGroup
              type="single"
              value={filter}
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
                  <th className="px-4 py-2.5 font-medium">Usage</th>
                  <th className="px-4 py-2.5 font-medium">Checked</th>
                  <th className="px-4 py-2.5 font-medium">Error</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((s) => {
                  const cat = categoryOf(s.serverType);
                  const label = s.label && s.label !== s.address ? s.label : null;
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
                        <div className="text-[var(--text)]">{s.country ?? "—"}</div>
                        {s.ip ? <div className="font-mono text-[10px] text-[var(--text-muted)]">{s.ip}</div> : null}
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={statusVariant(s.status)}>{s.status}</Badge>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                        {formatLatency(s.latencyMs)}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-[var(--text-secondary)]">
                        <div className="whitespace-nowrap">{usage(s)}</div>
                        {subUsage(s) ? (
                          <div className="text-[10px] text-[var(--text-muted)]">{subUsage(s)}</div>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap font-mono text-[10px] text-[var(--text-muted)]">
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
    </div>
  );
}
