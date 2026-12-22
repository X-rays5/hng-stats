import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ActivityView } from "@/components/ActivityView";
import { Dashboard } from "@/components/Dashboard";
import { Header, type View } from "@/components/Header";
import { StatusView } from "@/components/StatusView";
import { WarView } from "@/components/WarView";
import { useHistory, useLatest, useStatusLatest } from "@/hooks/useStats";
import { PALETTES, type Theme } from "@/lib/colors";

function errText(err: unknown): string | null {
  if (!err) return null;
  return err instanceof Error ? err.message : String(err);
}

function readStoredTheme(): Theme | null {
  if (typeof window === "undefined") return null;
  try {
    const value = localStorage.getItem("hng-stats-theme-override");
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

function readSystemTheme(): Theme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export default function App() {
  const [themeOverride, setThemeOverride] = useState<Theme | null>(readStoredTheme);
  const [systemTheme, setSystemTheme] = useState<Theme>(readSystemTheme);
  const theme = themeOverride ?? systemTheme;
  const [view, setView] = useState<View>("overview");
  const [hours, setHours] = useState<number>(24);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => {
      setSystemTheme(event.matches ? "dark" : "light");
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  const toggleTheme = () => {
    const next: Theme = theme === "dark" ? "light" : "dark";
    setThemeOverride(next);
    try {
      localStorage.setItem("hng-stats-theme-override", next);
    } catch {
      // ignore
    }
  };

  const palette = PALETTES[theme];
  const latestQuery = useLatest();
  const historyQuery = useHistory(hours);
  const statusQuery = useStatusLatest();
  const queryClient = useQueryClient();

  const isFetching = latestQuery.isFetching || historyQuery.isFetching || statusQuery.isFetching;
  const lastUpdated = latestQuery.data?.capturedAt ?? statusQuery.data?.capturedAt ?? null;
  const warName = latestQuery.data?.wars?.[0]?.name ?? null;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <Header
        view={view}
        onViewChange={setView}
        theme={theme}
        onToggleTheme={toggleTheme}
        lastUpdated={lastUpdated}
        isFetching={isFetching}
        onRefresh={() => {
          void queryClient.invalidateQueries();
        }}
        warName={warName}
      />
      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 sm:py-8">
        {view === "overview" ? (
          <Dashboard
            latest={latestQuery.data}
            latestError={errText(latestQuery.error)}
            latestLoading={latestQuery.isLoading}
            history={historyQuery.data}
            historyLoading={historyQuery.isLoading}
            hours={hours}
            onHoursChange={setHours}
            palette={palette}
          />
        ) : view === "war" ? (
          <WarView
            latest={latestQuery.data}
            latestError={errText(latestQuery.error)}
            latestLoading={latestQuery.isLoading}
            history={historyQuery.data}
            historyLoading={historyQuery.isLoading}
            hours={hours}
            onHoursChange={setHours}
            palette={palette}
          />
        ) : view === "activity" ? (
          <ActivityView
            latest={latestQuery.data}
            latestError={errText(latestQuery.error)}
            latestLoading={latestQuery.isLoading}
            history={historyQuery.data}
            historyLoading={historyQuery.isLoading}
            hours={hours}
            onHoursChange={setHours}
            palette={palette}
          />
        ) : (
          <StatusView
            status={statusQuery.data}
            isLoading={statusQuery.isLoading}
            error={errText(statusQuery.error)}
            hours={hours}
            onHoursChange={setHours}
            palette={palette}
          />
        )}
      </main>
      <footer className="border-t-[3px] border-[var(--border-hard)] bg-[var(--surface)]">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 py-4 font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-secondary)] sm:px-6">
          <span>POLL 5 MIN // GAME + CHAT TELEMETRY</span>
          <span className="text-[var(--text-muted)]">NO PLAYER DATA STORED</span>
        </div>
      </footer>
    </div>
  );
}

