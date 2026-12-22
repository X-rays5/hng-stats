import { useQuery } from "@tanstack/react-query";
import { fetchHistory, fetchLatest, fetchStatusLatest } from "@/lib/api";

export function useLatest() {
  return useQuery({
    queryKey: ["latest"],
    queryFn: fetchLatest,
    refetchInterval: 60_000,
    refetchOnWindowFocus: false,
  });
}

export function useHistory(hours: number) {
  return useQuery({
    queryKey: ["history", hours],
    queryFn: () => fetchHistory(hours),
    refetchInterval: 60_000,
    refetchOnWindowFocus: false,
    placeholderData: (previous) => previous,
  });
}

export function useStatusLatest() {
  return useQuery({
    queryKey: ["status-latest"],
    queryFn: fetchStatusLatest,
    refetchInterval: 60_000,
    refetchOnWindowFocus: false,
  });
}
