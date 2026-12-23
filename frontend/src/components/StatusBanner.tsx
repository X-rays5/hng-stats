import { Alert } from "@/components/ui/alert";
import type { Snapshot } from "@/lib/api";
import { formatRelative } from "@/lib/format";

interface StatusBannerProps {
  latest: Snapshot | null | undefined;
  latestError?: string | null;
  now?: number;
}

export function StatusBanner({ latest, latestError, now = Date.now() }: StatusBannerProps) {
  if (latestError) {
    return (
      <Alert variant="error">
        <span>API ERROR</span>
        <span className="normal-case">{latestError}</span>
      </Alert>
    );
  }
  if (!latest) return null;
  if (!latest.ok) {
    return (
      <Alert variant="error">
        <span>LAST POLL FAILED</span>
        <span className="normal-case">{latest.error ?? "Unknown collection error"}</span>
      </Alert>
    );
  }
  if (latest.irc.error) {
    return (
      <Alert variant="warning">
        <span>CHAT DEGRADED</span>
        <span className="normal-case">{latest.irc.error}</span>
      </Alert>
    );
  }
  if (now - latest.capturedAt > 15 * 60 * 1000) {
    return (
      <Alert variant="warning">
        <span>STALE DATA</span>
        <span className="normal-case">
          Last snapshot was {formatRelative(latest.capturedAt, now)}. Cron may not be running.
        </span>
      </Alert>
    );
  }
  return null;
}

