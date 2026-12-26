import { AnimatedValue } from "@/components/ui/animated-value";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { MonitorSnapshot } from "@/lib/api";
import type { Palette } from "@/lib/colors";
import { formatAverage, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

interface ActivitySnapshotProps {
  monitor: MonitorSnapshot | null;
  palette: Palette;
  className?: string;
}

function SplitBar({
  segments,
  className,
}: {
  segments: Array<{ label: string; value: number; color: string }>;
  className?: string;
}) {
  const total = segments.reduce((sum, segment) => sum + segment.value, 0);
  return (
    <div
      className={cn("flex h-2.5 w-full overflow-hidden border border-[var(--border-hard)] bg-[var(--surface-muted)]", className)}
      role="img"
      aria-label={segments.map((s) => `${s.label}: ${s.value}`).join(", ")}
    >
      {total > 0 ? (
        segments.map((segment, index) => {
          const width = (segment.value / total) * 100;
          if (width <= 0) return null;
          return (
            <div
              key={segment.label}
              className="hng-bar-grow h-full"
              style={{
                width: `${width}%`,
                backgroundColor: segment.color,
                animationDelay: `${120 + index * 90}ms`,
              }}
            />
          );
        })
      ) : (
        <div className="h-full w-full bg-[var(--border)]" />
      )}
    </div>
  );
}

/** Live snapshot beside the Activity trend explorer: sessions, queue wait, server capacity. */
export function ActivitySnapshot({ monitor, palette, className }: ActivitySnapshotProps) {
  const sessions = monitor?.sessions ?? 0;
  const inMatch = monitor?.actionSessions ?? 0;
  const inLauncher = monitor?.lobbySessions ?? 0;
  const free = monitor?.hosting.free ?? 0;
  const busy = monitor?.hosting.busy ?? 0;
  const reserved = monitor?.hosting.reserved ?? 0;
  const running = monitor?.hosting.runningServers ?? 0;
  const avgWait = monitor?.waiting.avgWait ?? null;
  const peakWait = monitor?.waiting.peakWait ?? null;

  return (
    <Card className={cn("flex min-w-0 flex-col", className)}>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle>Live Matchmaking</CardTitle>
        <span className={monitor ? "brut-tag" : "brut-tag-muted"}>{monitor ? "Now" : "No data"}</span>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-5 p-4 sm:p-5">
        {monitor ? (
          <>
            <div>
              <div className="flex items-end justify-between gap-3">
                <div>
                  <div className="font-mono text-[10px] font-bold tracking-[0.08em] text-[var(--text-muted)] uppercase">
                    Sessions
                  </div>
                  <div className="mt-1 font-sans text-[34px] leading-none font-black tracking-[-0.04em] text-[var(--text)] tabular-nums">
                    <AnimatedValue value={formatNumber(sessions)} />
                  </div>
                </div>
                <div className="text-right font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                  <div>{formatNumber(inMatch)} in match</div>
                  <div className="mt-0.5">{formatNumber(inLauncher)} in launcher</div>
                </div>
              </div>
              <SplitBar
                className="mt-3"
                segments={[
                  { label: "In match", value: inMatch, color: palette.success },
                  { label: "In launcher", value: inLauncher, color: palette.neutral },
                ]}
              />
            </div>

            <div className="grid grid-cols-2 gap-px border border-[var(--border)] bg-[var(--border)]">
              <div className="bg-[var(--surface)] px-3 py-3">
                <div className="font-mono text-[10px] font-bold tracking-[0.06em] text-[var(--text-muted)] uppercase">
                  Avg wait
                </div>
                <div className="mt-1 font-sans text-[22px] leading-none font-black tracking-[-0.03em] text-[var(--text)] tabular-nums">
                  {avgWait !== null ? <AnimatedValue value={`${formatAverage(avgWait)}s`} /> : "—"}
                </div>
              </div>
              <div className="bg-[var(--surface)] px-3 py-3">
                <div className="font-mono text-[10px] font-bold tracking-[0.06em] text-[var(--text-muted)] uppercase">
                  Peak wait
                </div>
                <div className="mt-1 font-sans text-[22px] leading-none font-black tracking-[-0.03em] text-[var(--text)] tabular-nums">
                  {peakWait !== null ? <AnimatedValue value={`${formatAverage(peakWait)}s`} /> : "—"}
                </div>
              </div>
            </div>

            <div className="border-t border-[var(--border)] pt-4">
              <div className="flex items-end justify-between gap-3">
                <div>
                  <div className="font-mono text-[10px] font-bold tracking-[0.08em] text-[var(--text-muted)] uppercase">
                    Waiting players
                  </div>
                  <div className="mt-1 font-sans text-[30px] leading-none font-black tracking-[-0.04em] text-[var(--text)] tabular-nums">
                    <AnimatedValue value={formatNumber(monitor.waiting.count)} />
                  </div>
                </div>
                <div className="text-right font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                  <div>{formatNumber(monitor.hosting.centers)} hosting centers</div>
                  <div className="mt-0.5">{formatNumber(monitor.waiting.entries)} queue entries</div>
                </div>
              </div>
            </div>

            <div className="mt-auto">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-[10px] font-bold tracking-[0.08em] text-[var(--text-muted)] uppercase">
                  Action capacity
                </span>
                <span className="font-mono text-[11px] font-bold text-[var(--text-secondary)] tabular-nums">
                  {formatNumber(running)} running
                </span>
              </div>
              <SplitBar
                className="mt-2.5"
                segments={[
                  { label: "Free", value: free, color: palette.success },
                  { label: "Busy", value: busy, color: palette.accent },
                  { label: "Reserved", value: reserved, color: palette.warning },
                ]}
              />
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] font-bold tracking-[0.03em] text-[var(--text-secondary)] uppercase">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 border border-[var(--border-hard)]" style={{ backgroundColor: palette.success }} />
                  {formatNumber(free)} free
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 border border-[var(--border-hard)]" style={{ backgroundColor: palette.accent }} />
                  {formatNumber(busy)} busy
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 border border-[var(--border-hard)]" style={{ backgroundColor: palette.warning }} />
                  {formatNumber(reserved)} reserved
                </span>
              </div>
            </div>
          </>
        ) : (
          <div className="flex min-h-[220px] flex-1 items-center justify-center text-center font-mono text-[11px] font-bold tracking-[0.05em] text-[var(--text-muted)] uppercase">
            Waiting for monitor snapshot
          </div>
        )}
      </CardContent>
    </Card>
  );
}
