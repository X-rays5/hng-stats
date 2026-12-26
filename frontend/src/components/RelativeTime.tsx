import { useNow } from "@/hooks/useNow";
import { formatRelative } from "@/lib/format";

interface RelativeTimeProps {
  ts: number | null | undefined;
  intervalMs?: number;
}

/** Isolated ticking relative timestamp so parent views/charts do not re-render. */
export function RelativeTime({ ts, intervalMs = 15_000 }: RelativeTimeProps) {
  const now = useNow(intervalMs);
  return <>{formatRelative(ts, now)}</>;
}
