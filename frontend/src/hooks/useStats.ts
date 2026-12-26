import { useQuery, type QueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  eventsUrl,
  fetchConfig,
  fetchHistory,
  fetchLatest,
  fetchStatusLatest,
  fetchStatusTrends,
  fetchWarHistory,
  fetchWarMapHistory,
  fetchWars,
  type TimeRange,
} from "@/lib/api";

const DEFAULT_REFETCH_MS = 60_000;

export function useConfig() {
  return useQuery({
    queryKey: ["runtime-config"],
    queryFn: fetchConfig,
    staleTime: 300_000,
    refetchInterval: 300_000,
    refetchOnWindowFocus: false,
  });
}

export function useLatest(refetchInterval = DEFAULT_REFETCH_MS) {
  return useQuery({
    queryKey: ["latest"],
    queryFn: fetchLatest,
    refetchInterval,
    refetchOnWindowFocus: false,
  });
}

export function useHistory(
  range: TimeRange,
  refetchInterval = DEFAULT_REFETCH_MS,
  options?: { warId?: string | null; enabled?: boolean },
) {
  const key =
    range.from !== undefined && range.to !== undefined
      ? `${range.from}:${range.to}`
      : `h:${range.hours ?? 24}`;
  const warId = options?.warId ?? null;
  return useQuery({
    queryKey: ["history", key, warId ?? "all"],
    queryFn: () => fetchHistory(range, warId),
    enabled: options?.enabled ?? true,
    refetchInterval,
    refetchOnWindowFocus: false,
    placeholderData: warId ? undefined : (previous) => previous,
  });
}

export function useWars(refetchInterval = DEFAULT_REFETCH_MS) {
  return useQuery({
    queryKey: ["wars"],
    queryFn: fetchWars,
    refetchInterval,
    refetchOnWindowFocus: false,
  });
}

export function useWarHistory(warId: string | null, refetchInterval = DEFAULT_REFETCH_MS) {
  return useQuery({
    queryKey: ["war-history", warId],
    queryFn: () => fetchWarHistory(warId as string),
    enabled: Boolean(warId),
    refetchInterval,
    refetchOnWindowFocus: false,
  });
}

export function useWarMapHistory(warId: string | null, refetchInterval = DEFAULT_REFETCH_MS) {
  return useQuery({
    queryKey: ["war-map-history", warId],
    queryFn: () => fetchWarMapHistory(warId as string),
    enabled: Boolean(warId),
    refetchInterval,
    refetchOnWindowFocus: false,
  });
}

export function useStatusLatest(refetchInterval = DEFAULT_REFETCH_MS) {
  return useQuery({
    queryKey: ["status-latest"],
    queryFn: fetchStatusLatest,
    refetchInterval,
    refetchOnWindowFocus: false,
  });
}

export function useStatusTrends(range: TimeRange, refetchInterval = DEFAULT_REFETCH_MS) {
  const key =
    range.from !== undefined && range.to !== undefined
      ? `${range.from}:${range.to}`
      : `h:${range.hours ?? 24}`;
  return useQuery({
    queryKey: ["status-trends", key],
    queryFn: () => fetchStatusTrends(range),
    refetchInterval,
    refetchOnWindowFocus: false,
    placeholderData: (previous) => previous,
  });
}

function invalidateForStatsEvent(queryClient: QueryClient, kind: string) {
  void queryClient.invalidateQueries({ queryKey: ["latest"] });
  if (kind !== "snapshot") return;
  void queryClient.invalidateQueries({ queryKey: ["status-latest"] });
  void queryClient.invalidateQueries({ queryKey: ["status-trends"] });
  void queryClient.invalidateQueries({ queryKey: ["history"] });
  void queryClient.invalidateQueries({ queryKey: ["wars"] });
  void queryClient.invalidateQueries({ queryKey: ["war-history"] });
  void queryClient.invalidateQueries({ queryKey: ["war-map-history"] });
  void queryClient.invalidateQueries({ queryKey: ["runtime-config"] });
}

export function useLiveEvents(queryClient: QueryClient): boolean {
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    let source: EventSource | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      source = new EventSource(eventsUrl());
      source.onopen = () => {
        setConnected(true);
        void queryClient.invalidateQueries();
      };
      source.addEventListener("stats-updated", (event) => {
        let kind = "live";
        try {
          const payload = JSON.parse((event as MessageEvent).data) as { kind?: unknown };
          if (typeof payload.kind === "string") kind = payload.kind;
        } catch {
          // Keep the live default for malformed/legacy payloads.
        }
        invalidateForStatsEvent(queryClient, kind);
      });
      source.onerror = () => {
        setConnected(false);
      };
    };

    connect();
    return () => {
      disposed = true;
      source?.close();
      setConnected(false);
    };
  }, [queryClient]);

  return connected;
}
