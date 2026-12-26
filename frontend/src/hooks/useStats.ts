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
  type Snapshot,
  type TimeRange,
} from "@/lib/api";

export const DEFAULT_REFETCH_MS = 60_000;
type RefetchInterval = number | false;

export function useConfig() {
  return useQuery({
    queryKey: ["runtime-config"],
    queryFn: ({ signal }) => fetchConfig(signal),
    staleTime: 300_000,
    refetchInterval: 300_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export function useLatest(refetchInterval: RefetchInterval = DEFAULT_REFETCH_MS) {
  return useQuery({
    queryKey: ["latest"],
    queryFn: ({ signal }) => fetchLatest(signal),
    refetchInterval,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export function useHistory(
  range: TimeRange,
  refetchInterval: RefetchInterval = DEFAULT_REFETCH_MS,
  options?: { warId?: string | null; enabled?: boolean },
) {
  const key =
    range.from !== undefined && range.to !== undefined
      ? `${range.from}:${range.to}`
      : `h:${range.hours ?? 24}`;
  const warId = options?.warId ?? null;
  return useQuery({
    queryKey: ["history", key, warId ?? "all"],
    queryFn: ({ signal }) => fetchHistory(range, warId, signal),
    enabled: options?.enabled ?? true,
    refetchInterval,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export function useWars(refetchInterval: RefetchInterval = DEFAULT_REFETCH_MS) {
  return useQuery({
    queryKey: ["wars"],
    queryFn: ({ signal }) => fetchWars(signal),
    refetchInterval,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export function useWarHistory(
  warId: string | null,
  refetchInterval: RefetchInterval = DEFAULT_REFETCH_MS,
) {
  return useQuery({
    queryKey: ["war-history", warId],
    queryFn: ({ signal }) => fetchWarHistory(warId as string, signal),
    enabled: Boolean(warId),
    refetchInterval,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export function useWarMapHistory(
  warId: string | null,
  refetchInterval: RefetchInterval = DEFAULT_REFETCH_MS,
) {
  return useQuery({
    queryKey: ["war-map-history", warId],
    queryFn: ({ signal }) => fetchWarMapHistory(warId as string, signal),
    enabled: Boolean(warId),
    refetchInterval,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export function useStatusLatest(
  refetchInterval: RefetchInterval = DEFAULT_REFETCH_MS,
  options?: { enabled?: boolean },
) {
  return useQuery({
    queryKey: ["status-latest"],
    queryFn: ({ signal }) => fetchStatusLatest(signal),
    enabled: options?.enabled ?? true,
    refetchInterval,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export function useStatusTrends(
  range: TimeRange,
  refetchInterval: RefetchInterval = DEFAULT_REFETCH_MS,
) {
  const key =
    range.from !== undefined && range.to !== undefined
      ? `${range.from}:${range.to}`
      : `h:${range.hours ?? 24}`;
  return useQuery({
    queryKey: ["status-trends", key],
    queryFn: ({ signal }) => fetchStatusTrends(range, signal),
    refetchInterval,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

const INVALIDATE_OPTIONS = { cancelRefetch: false } as const;

function invalidateForStatsEvent(queryClient: QueryClient, kind: string) {
  void queryClient.invalidateQueries({ queryKey: ["latest"] }, INVALIDATE_OPTIONS);
  if (kind !== "snapshot") return;
  void queryClient.invalidateQueries({ queryKey: ["status-latest"] }, INVALIDATE_OPTIONS);
  void queryClient.invalidateQueries({ queryKey: ["status-trends"] }, INVALIDATE_OPTIONS);
  void queryClient.invalidateQueries({ queryKey: ["history"] }, INVALIDATE_OPTIONS);
  void queryClient.invalidateQueries({ queryKey: ["wars"] }, INVALIDATE_OPTIONS);
  const currentWarId =
    queryClient.getQueryData<Snapshot | null>(["latest"])?.wars?.[0]?.id ?? null;
  if (currentWarId) {
    void queryClient.invalidateQueries(
      { queryKey: ["war-history", currentWarId] },
      INVALIDATE_OPTIONS,
    );
    void queryClient.invalidateQueries(
      { queryKey: ["war-map-history", currentWarId] },
      INVALIDATE_OPTIONS,
    );
  } else {
    void queryClient.invalidateQueries({ queryKey: ["war-history"] }, INVALIDATE_OPTIONS);
    void queryClient.invalidateQueries({ queryKey: ["war-map-history"] }, INVALIDATE_OPTIONS);
  }
  void queryClient.invalidateQueries({ queryKey: ["runtime-config"] }, INVALIDATE_OPTIONS);
}

function parseStatsEvent(raw: string): { kind: string; signature: string | null } {
  let kind = "live";
  try {
    const payload: unknown = JSON.parse(raw);
    if (payload && typeof payload === "object") {
      const record = payload as Record<string, unknown>;
      if (typeof record.kind === "string" && record.kind) kind = record.kind;
      if (record.resync === true) return { kind: "snapshot", signature: null };
      if (typeof record.capturedAt === "number" && Number.isFinite(record.capturedAt)) {
        const ok = record.ok === true ? 1 : 0;
        return { kind, signature: `${record.capturedAt}:${ok}:${kind}` };
      }
    }
  } catch {
    // Keep the live default for malformed/legacy payloads.
  }
  return { kind, signature: null };
}

const SSE_RECONNECT_BASE_MS = 1_000;
const SSE_RECONNECT_MAX_MS = 30_000;
const SSE_INVALIDATION_COALESCE_MS = 150;

export function useLiveEvents(queryClient: QueryClient): boolean {
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    let disposed = false;
    let source: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let flushTimer: number | null = null;
    let hasOpened = false;
    let reconnectAttempt = 0;
    let pendingSnapshot = false;
    let pendingLatest = false;
    let lastEventSignature: string | null = null;

    const flushInvalidations = () => {
      flushTimer = null;
      if (disposed) return;
      const snapshot = pendingSnapshot;
      const latest = pendingLatest;
      pendingSnapshot = false;
      pendingLatest = false;
      if (snapshot) invalidateForStatsEvent(queryClient, "snapshot");
      else if (latest) invalidateForStatsEvent(queryClient, "live");
    };

    const scheduleInvalidation = (kind: string) => {
      if (kind === "snapshot") pendingSnapshot = true;
      else pendingLatest = true;
      if (flushTimer === null) {
        flushTimer = window.setTimeout(flushInvalidations, SSE_INVALIDATION_COALESCE_MS);
      }
    };

    const closeSource = () => {
      if (!source) return;
      source.onopen = null;
      source.onerror = null;
      source.close();
      source = null;
    };

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer !== null) return;
      const delay = Math.min(
        SSE_RECONNECT_MAX_MS,
        SSE_RECONNECT_BASE_MS * 2 ** reconnectAttempt,
      );
      reconnectAttempt += 1;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };

    const connect = () => {
      if (disposed) return;
      closeSource();
      const es = new EventSource(eventsUrl());
      source = es;
      es.onopen = () => {
        if (disposed || source !== es) return;
        const wasReconnect = hasOpened;
        hasOpened = true;
        reconnectAttempt = 0;
        setConnected(true);
        // The initial queries already load fresh data on mount. Only resync after
        // a reconnect, when events may have been missed while disconnected.
        if (wasReconnect) scheduleInvalidation("snapshot");
      };
      es.addEventListener("stats-updated", (event) => {
        if (disposed || source !== es) return;
        const raw = (event as MessageEvent).data;
        const { kind, signature } = parseStatsEvent(typeof raw === "string" ? raw : "");
        if (signature !== null) {
          if (signature === lastEventSignature) return;
          lastEventSignature = signature;
        }
        scheduleInvalidation(kind === "snapshot" ? "snapshot" : "live");
      });
      es.onerror = () => {
        if (disposed || source !== es) return;
        setConnected(false);
        if (es.readyState === EventSource.CLOSED) {
          closeSource();
          scheduleReconnect();
        }
      };
    };

    connect();
    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (flushTimer !== null) window.clearTimeout(flushTimer);
      closeSource();
      setConnected(false);
    };
  }, [queryClient]);

  return connected;
}
