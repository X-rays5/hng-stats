import { lazy, Suspense, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Header, type View } from "@/components/Header";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { useNotifications } from "@/components/NotificationCenter";
import { BattleAlertsProvider } from "@/hooks/useBattleAlerts";
import { useHistory, useLatest, useLiveEvents, useStatusLatest } from "@/hooks/useStats";
import type { TimeRange } from "@/lib/api";
import { PALETTES, type Theme } from "@/lib/colors";
import { cn } from "@/lib/utils";

const Dashboard = lazy(() => import("@/components/Dashboard").then((module) => ({ default: module.Dashboard })));
const WarView = lazy(() => import("@/components/WarView").then((module) => ({ default: module.WarView })));
const AdvisorView = lazy(() => import("@/components/AdvisorView").then((module) => ({ default: module.AdvisorView })));
const ActivityView = lazy(() => import("@/components/ActivityView").then((module) => ({ default: module.ActivityView })));
const CurrencyView = lazy(() => import("@/components/CurrencyView").then((module) => ({ default: module.CurrencyView })));
const StatusView = lazy(() => import("@/components/StatusView").then((module) => ({ default: module.StatusView })));

function errText(err: unknown): string | null {
  if (!err) return null;
  return err instanceof Error ? err.message : String(err);
}

const VIEWS: View[] = ["overview", "war", "advisor", "activity", "currency", "servers"];

function viewFromPath(pathname: string): View | null {
  const segment = pathname.replace(/^\/+|\/+$/g, "").split("/")[0]?.toLowerCase();
  return VIEWS.find((view) => view === segment) ?? null;
}

function readStoredView(): View | null {
  if (typeof window === "undefined") return null;
  try {
    const value = localStorage.getItem("hng-stats-view");
    return VIEWS.find((view) => view === value) ?? null;
  } catch {
    return null;
  }
}

function initialView(): View {
  if (typeof window === "undefined") return "overview";
  return viewFromPath(window.location.pathname) ?? readStoredView() ?? "overview";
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
  const [view, setView] = useState<View>(initialView);
  const [range, setRange] = useState<TimeRange>({ hours: 24 });

  useEffect(() => {
    const canonical = `/${view}`;
    const currentPath = window.location.pathname.replace(/\/+$/, "") || "/";
    const matchesView = currentPath === canonical || currentPath.startsWith(`${canonical}/`);
    if (!matchesView) {
      window.history.replaceState(null, "", canonical + window.location.search + window.location.hash);
    }
    try {
      localStorage.setItem("hng-stats-view", view);
    } catch {
      // ignore
    }
    const onPopState = () => {
      const next = viewFromPath(window.location.pathname) ?? "overview";
      setView(next);
      try {
        localStorage.setItem("hng-stats-view", next);
      } catch {
        // ignore
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
    // Initial URL/localStorage resolution only; later tab changes are handled by changeView.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeView = (next: View) => {
    if (next === view) return;
    setView(next);
    try {
      localStorage.setItem("hng-stats-view", next);
    } catch {
      // ignore
    }
    const target = `/${next}`;
    if (window.location.pathname !== target) {
      window.history.pushState(null, "", target + window.location.search + window.location.hash);
    }
  };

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
  const queryClient = useQueryClient();
  const liveConnected = useLiveEvents(queryClient);
  const pollInterval = liveConnected ? 300_000 : 60_000;
  const latestQuery = useLatest(pollInterval);
  const activeWarId = latestQuery.data?.wars?.[0]?.id ?? null;
  const historyQuery = useHistory(range, pollInterval, {
    warId: view === "war" ? activeWarId : null,
    enabled: view !== "war" || Boolean(activeWarId),
  });
  const statusQuery = useStatusLatest(pollInterval);
  const { notify, dismiss } = useNotifications();

  const isFetching = latestQuery.isFetching || historyQuery.isFetching || statusQuery.isFetching;
  const lastUpdated = latestQuery.dataUpdatedAt || statusQuery.dataUpdatedAt || null;
  const warName = latestQuery.data?.wars?.[0]?.name ?? null;

  const historyError = errText(historyQuery.error);

  useEffect(() => {
    if (historyError) {
      notify({ key: "history-error", title: "HISTORY ERROR", message: historyError, variant: "error" });
    } else {
      dismiss("history-error");
    }
  }, [dismiss, historyError, notify]);

  return (
    <BattleAlertsProvider latest={latestQuery.data}>
    <div className="flex min-h-screen flex-col bg-[var(--bg)] text-[var(--text)]">
      <div className="pointer-events-none fixed inset-x-0 top-0 z-50 h-[3px] overflow-hidden" aria-hidden="true">
        <div
          className={cn(
            "hng-progress-bar h-full w-1/3 bg-[var(--accent)] transition-opacity duration-200",
            isFetching ? "opacity-100" : "opacity-0",
          )}
        />
      </div>
      <Header
        view={view}
        onViewChange={changeView}
        theme={theme}
        onToggleTheme={toggleTheme}
        lastUpdated={lastUpdated}
        isFetching={isFetching}
        onRefresh={() => {
          void queryClient.invalidateQueries();
        }}
        warName={warName}
      />
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 sm:px-6 sm:py-8">
        <ErrorBoundary>
          <Suspense
            fallback={
              <div className="flex items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] px-4 py-14 shadow-[4px_4px_0_var(--shadow-hard)]">
                <LoadingSpinner label="LOADING VIEW" size="md" />
              </div>
            }
          >
            <div key={view} className="hng-view-enter">
            {view === "overview" ? (
              <Dashboard
                latest={latestQuery.data}
                latestError={errText(latestQuery.error)}
                latestLoading={latestQuery.isLoading}
                history={historyQuery.data}
                historyLoading={historyQuery.isLoading}
                range={range}
                onRangeChange={setRange}
                palette={palette}
              />
            ) : view === "war" ? (
              <WarView
                latest={latestQuery.data}
                latestError={errText(latestQuery.error)}
                latestLoading={latestQuery.isLoading}
                history={historyQuery.data}
                historyLoading={
                  historyQuery.isLoading || (!activeWarId && latestQuery.isLoading)
                }
                range={range}
                onRangeChange={setRange}
                palette={palette}
              />
            ) : view === "advisor" ? (
              <AdvisorView
                latest={latestQuery.data}
                latestError={errText(latestQuery.error)}
                latestLoading={latestQuery.isLoading}
                palette={palette}
              />
            ) : view === "activity" ? (
              <ActivityView
                latest={latestQuery.data}
                latestError={errText(latestQuery.error)}
                latestLoading={latestQuery.isLoading}
                history={historyQuery.data}
                historyLoading={historyQuery.isLoading}
                range={range}
                onRangeChange={setRange}
                palette={palette}
              />
            ) : view === "currency" ? (
              <CurrencyView
                latest={latestQuery.data}
                latestError={errText(latestQuery.error)}
                latestLoading={latestQuery.isLoading}
                history={historyQuery.data}
                historyLoading={historyQuery.isLoading}
                range={range}
                onRangeChange={setRange}
                palette={palette}
              />
            ) : (
              <StatusView
                status={statusQuery.data}
                isLoading={statusQuery.isLoading}
                error={errText(statusQuery.error)}
                range={range}
                onRangeChange={setRange}
                palette={palette}
                refetchInterval={pollInterval}
              />
            )}
            </div>
          </Suspense>
        </ErrorBoundary>
      </main>
      <footer className="border-t-[3px] border-[var(--border-hard)] bg-[var(--surface)]">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 py-4 font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--text-secondary)] sm:px-6">
          <span>LIVE PUSH // GAME TELEMETRY</span>
          <a
            href="https://github.com/X-rays5/hng-stats"
            target="_blank"
            rel="noreferrer"
            className="text-[var(--text-secondary)] underline-offset-2 hover:text-[var(--text)] hover:underline"
          >
            GITHUB // X-RAYS5/HNG-STATS
          </a>
          <span className="text-[var(--text-muted)]">NO INDIVIDUAL/IDENTIFYING PLAYER DATA STORED</span>
        </div>
      </footer>
    </div>
    </BattleAlertsProvider>
  );
}

