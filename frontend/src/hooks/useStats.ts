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
  fetchWars,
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

export function useHistory(hours: number, refetchInterval = DEFAULT_REFETCH_MS) {
  return useQuery({
    queryKey: ["history", hours],
    queryFn: () => fetchHistory(hours),
    refetchInterval,
    refetchOnWindowFocus: false,
    placeholderData: (previous) => previous,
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

export function useStatusLatest(refetchInterval = DEFAULT_REFETCH_MS) {
  return useQuery({
    queryKey: ["status-latest"],
    queryFn: fetchStatusLatest,
    refetchInterval,
    refetchOnWindowFocus: false,
  });
}

export function useStatusTrends(hours: number, refetchInterval = DEFAULT_REFETCH_MS) {
  return useQuery({
    queryKey: ["status-trends", hours],
    queryFn: () => fetchStatusTrends(hours),
    refetchInterval,
    refetchOnWindowFocus: false,
    placeholderData: (previous) => previous,
  });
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
      source.addEventListener("stats-updated", () => {
        void queryClient.invalidateQueries();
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
