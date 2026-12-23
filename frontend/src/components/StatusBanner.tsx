import { useEffect } from "react";
import { useNotifications, type NotificationInput } from "@/components/NotificationCenter";
import { useNow } from "@/hooks/useNow";
import type { Snapshot } from "@/lib/api";
import { formatRelative } from "@/lib/format";

interface StatusBannerProps {
  latest: Snapshot | null | undefined;
  latestError?: string | null;
}

export function StatusBanner({ latest, latestError }: StatusBannerProps) {
  const now = useNow(1000);
  const stale = Boolean(latest && now - latest.capturedAt > 15 * 60 * 1000);
  const { notify, dismiss } = useNotifications();

  useEffect(() => {
    let notification: NotificationInput | null = null;
    if (latestError) {
      notification = { key: "latest-status", title: "API ERROR", message: latestError, variant: "error" };
    } else if (latest && !latest.ok) {
      notification = {
        key: "latest-status",
        title: "LAST POLL FAILED",
        message: latest.error ?? "Unknown collection error",
        variant: "error",
      };
    } else if (latest?.irc.error) {
      notification = {
        key: "latest-status",
        title: "CHAT DEGRADED",
        message: latest.irc.error,
        variant: "warning",
      };
    } else if (latest && stale) {
      notification = {
        key: "latest-status",
        title: "STALE DATA",
        message: `Last snapshot was ${formatRelative(latest.capturedAt, Date.now())}. Cron may not be running.`,
        variant: "warning",
      };
    }

    if (notification) {
      notify(notification);
    } else {
      dismiss("latest-status");
    }
  }, [dismiss, latest, latestError, notify, stale]);

  return null;
}

