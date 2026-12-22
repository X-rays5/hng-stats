import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { StatCard } from "@/components/StatCard";
import type { ServerSampleRow, StatusLatest } from "@/lib/api";
import { formatClock, formatLatency, formatNumber, formatRelative } from "@/lib/format";

interface StatusViewProps {
  status: StatusLatest | undefined;
  isLoading: boolean;
  error: string | null | undefined;
}

function statusVariant(status: ServerSampleRow["status"]): BadgeProps["variant"] {
  if (status === "up") return "success";
  if (status === "degraded") return "warning";
  return "error";
}

function typeVariant(type: ServerSampleRow["serverType"]): BadgeProps["variant"] {
  if (type === "game") return "accent";
  if (type === "irc") return "muted";
  return "default";
}

function usage(s: ServerSampleRow): string {
  if (s.serverType === "game") {
    return `${formatNumber(s.onlinePlayers)} online · ${formatNumber(s.playersInWar)} in war`;
  }
  if (s.serverType === "irc") {
    return `${formatNumber(s.ircUsers)} users · ${formatNumber(s.ircChannels)} ch`;
  }
  return "—";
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
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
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

  const { summary, servers, capturedAt } = status;
  return (
    <div className="space-y-4">
      <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-muted)]">
        SERVER STATUS // DISCOVERED ENDPOINTS
      </div>

      <OverallBanner status={status.overallStatus} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="Game servers"
          value={`${summary.gameServersUp} / ${summary.gameServersTotal}`}
          sublabel="UP / DISCOVERED"
          markColor="var(--accent)"
        />
        <StatCard
          label="IRC servers"
          value={`${summary.ircServersUp} / ${summary.ircServersTotal}`}
          sublabel="UP / DISCOVERED"
          markColor="var(--success)"
        />
        <StatCard
          label="Settings endpoint"
          value={summary.settingsOk ? "OK" : "DOWN"}
          sublabel="settings.js"
          markColor={summary.settingsOk ? "var(--success)" : "var(--error)"}
        />
        <StatCard
          label="Last check"
          value={formatRelative(capturedAt)}
          sublabel={formatClock(capturedAt)}
          markColor="var(--text)"
        />
      </div>

      <Card>
        <CardHeader className="flex-row items-center justify-between gap-2">
          <CardTitle>Discovered Servers</CardTitle>
          <span className="font-mono text-[10px] text-[var(--text-muted)]">{servers.length} MONITORED</span>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left font-mono text-[11px]">
              <thead className="bg-[var(--surface-muted)] text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                <tr>
                  <th className="px-4 py-2 font-medium">Type</th>
                  <th className="px-4 py-2 font-medium">Endpoint</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 font-medium">Latency</th>
                  <th className="px-4 py-2 font-medium">Version</th>
                  <th className="px-4 py-2 font-medium">Usage</th>
                  <th className="px-4 py-2 font-medium">Checked</th>
                  <th className="px-4 py-2 font-medium">Error</th>
                </tr>
              </thead>
              <tbody>
                {servers.map((s) => (
                  <tr key={`${s.serverType}-${s.address}`} className="border-t border-[var(--border)] align-top">
                    <td className="px-4 py-2.5">
                      <Badge variant={typeVariant(s.serverType)}>{s.serverType}</Badge>
                    </td>
                    <td className="px-4 py-2.5 text-[var(--text)]">{s.address}</td>
                    <td className="px-4 py-2.5">
                      <Badge variant={statusVariant(s.status)}>{s.status}</Badge>
                    </td>
                    <td className="px-4 py-2.5 tabular-nums text-[var(--text-secondary)]">
                      {formatLatency(s.latencyMs)}
                    </td>
                    <td className="px-4 py-2.5 text-[var(--text-secondary)]">{s.version ?? "—"}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-[var(--text-secondary)]">{usage(s)}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-[var(--text-muted)]">
                      {formatClock(s.capturedAt)}
                    </td>
                    <td className="max-w-[280px] whitespace-normal px-4 py-2.5 text-[var(--error)]">
                      {s.error ?? ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
