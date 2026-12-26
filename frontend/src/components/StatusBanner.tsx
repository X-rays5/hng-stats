import { AlertTriangle, RadioTower, WifiOff } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { useNow } from "@/hooks/useNow";
import type { Snapshot } from "@/lib/api";
import { formatRelative } from "@/lib/format";

interface StatusBannerProps {
  latest: Snapshot | null | undefined;
  latestError?: string | null;
}

/**
 * Inline data-health banner. Keeps stale/error state next to the data instead of
 * hiding it in a transient toast; global toasts remain for background failures.
 */
export function StatusBanner({ latest, latestError }: StatusBannerProps) {
  const now = useNow(15_000);
  const stale = Boolean(latest && now - latest.capturedAt > 15 * 60 * 1000);

  if (!latest && !latestError) return null;

  if (latestError) {
    return (
      <Alert variant="error" className="items-center">
        <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          <span className="font-black">API ERROR</span>
          <span className="ml-2 font-medium normal-case tracking-normal">{latestError}</span>
        </span>
      </Alert>
    );
  }

  if (latest && !latest.ok) {
    return (
      <Alert variant="error" className="items-center">
        <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          <span className="font-black">LAST POLL FAILED</span>
          <span className="ml-2 font-medium normal-case tracking-normal">
            {latest.error ?? "Unknown collection error"}
          </span>
        </span>
      </Alert>
    );
  }

  if (latest?.irc.error) {
    return (
      <Alert variant="warning" className="items-center">
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          <span className="font-black">CHAT DEGRADED</span>
          <span className="ml-2 font-medium normal-case tracking-normal">{latest.irc.error}</span>
        </span>
      </Alert>
    );
  }

  if (latest && stale) {
    return (
      <Alert variant="warning" className="items-center">
        <RadioTower className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          <span className="font-black">STALE TELEMETRY</span>
          <span className="ml-2 font-medium normal-case tracking-normal">
            Last snapshot was {formatRelative(latest.capturedAt, Date.now())}. Collection may be paused.
          </span>
        </span>
      </Alert>
    );
  }

  return null;
}
