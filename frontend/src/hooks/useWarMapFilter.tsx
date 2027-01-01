import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { requestPersistentStorage } from "@/lib/persistence";

export type WarMapFactionFilter = "all" | "us" | "de" | "su";

export const WAR_MAP_FACTION_STORAGE_KEY = "hng-stats-war-map-faction";
export const WAR_MAP_FACTION_TEMPLATE_IDS: Record<WarMapFactionFilter, number | null> = {
  all: null,
  us: 1,
  de: 2,
  su: 3,
};
export const WAR_MAP_FACTION_LABELS: Record<WarMapFactionFilter, string> = {
  all: "All",
  us: "US",
  de: "DE",
  su: "SU",
};

interface WarMapFilterContextValue {
  filter: WarMapFactionFilter;
  setFilter: (next: WarMapFactionFilter) => void;
  templateId: number | null;
}

const WarMapFilterContext = createContext<WarMapFilterContextValue | null>(null);

function readStoredFilter(): WarMapFactionFilter {
  if (typeof window === "undefined") return "all";
  try {
    const raw = window.localStorage.getItem(WAR_MAP_FACTION_STORAGE_KEY);
    if (raw === "all" || raw === "us" || raw === "de" || raw === "su") {
      return raw;
    }
  } catch {
    // Storage can be unavailable in privacy modes; default to showing all.
  }
  return "all";
}

export function WarMapFilterProvider({ children }: { children: ReactNode }) {
  const [filter, setFilterState] = useState<WarMapFactionFilter>(readStoredFilter);
  const setFilter = useCallback((next: WarMapFactionFilter) => {
    setFilterState(next);
    void requestPersistentStorage();
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(WAR_MAP_FACTION_STORAGE_KEY, filter);
    } catch {
      // Ignore storage failures.
    }
  }, [filter]);

  const value = useMemo<WarMapFilterContextValue>(
    () => ({
      filter,
      setFilter,
      templateId: WAR_MAP_FACTION_TEMPLATE_IDS[filter],
    }),
    [filter],
  );

  return <WarMapFilterContext.Provider value={value}>{children}</WarMapFilterContext.Provider>;
}

export function useWarMapFilter(): WarMapFilterContextValue {
  const context = useContext(WarMapFilterContext);
  if (!context) {
    throw new Error("useWarMapFilter must be used inside WarMapFilterProvider");
  }
  return context;
}
