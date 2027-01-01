import { lazy, Suspense, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Header, type View } from "@/components/Header";
import { LoadingPanel } from "@/components/LoadingPanel";
import { useNotifications } from "@/components/NotificationCenter";
import { BattleAlertsProvider } from "@/hooks/useBattleAlerts";
import { useHistory, useLatest, useLiveEvents, useStatusLatest } from "@/hooks/useStats";
import type { TimeRange } from "@/lib/api";
import { PALETTES, type Theme } from "@/lib/colors";
import {
  armoryPathForSection,
  armorySectionFromLocation,
  isArmorySection,
  readStoredArmorySection,
  type ArmorySection,
} from "@/lib/armorySection";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { warSectionFromLocation, type WarSection } from "@/lib/warSection";

const Dashboard = lazy(() =>
  import("@/components/Dashboard").then((module) => ({ default: module.Dashboard })),
);
const WarView = lazy(() =>
  import("@/components/WarView").then((module) => ({ default: module.WarView })),
);
const AdvisorView = lazy(() =>
  import("@/components/AdvisorView").then((module) => ({ default: module.AdvisorView })),
);
const ArmoryView = lazy(() =>
  import("@/components/ArmoryView").then((module) => ({ default: module.ArmoryView })),
);
const ActivityView = lazy(() =>
  import("@/components/ActivityView").then((module) => ({ default: module.ActivityView })),
);
const CurrencyView = lazy(() =>
  import("@/components/CurrencyView").then((module) => ({ default: module.CurrencyView })),
);
const StatusView = lazy(() =>
  import("@/components/StatusView").then((module) => ({ default: module.StatusView })),
);

const VIEWS: View[] = ["overview", "war", "advisor", "armory", "activity", "currency", "servers"];

type MetaKey = View | ArmorySection;

const VIEW_META: Record<MetaKey, { title: string; description: string }> = {
  overview: {
    title: "HNG // Stats — Heroes & Generals War Telemetry",
    description:
      "Live Heroes & Generals war telemetry, interactive war map, assault team catalogue, and deployment advisor.",
  },
  war: {
    title: "War Map, Standings & History — HNG // Stats",
    description:
      "Live Heroes & Generals war map, faction standings, victory points, army resources, casualties, and war history.",
  },
  advisor: {
    title: "Deployment Advisor — HNG // Stats",
    description:
      "Rank live Heroes & Generals battles and supply-line skirmishes by expected Warfund return and build assault-team distribution plans.",
  },
  armory: {
    title: "Armory — Assault Teams, Weapons & Vehicles — HNG // Stats",
    description:
      "Heroes & Generals reference database: assault teams, weapons, equipment, vehicles, ammunition, modifications, and server prices.",
  },
  "assault-teams": {
    title: "Assault Teams Catalogue — HNG // Stats",
    description:
      "Heroes & Generals assault team catalogue: level, speed, vision, command points, composition, and server Gold/Warfund buy and resupply prices.",
  },
  weapons: {
    title: "Weapons & Equipment Stats — HNG // Stats",
    description:
      "Heroes & Generals weapon stats, damage falloff, DPS, TTK, recoil, ammunition, modifications, and server Gold/Credit prices.",
  },
  vehicles: {
    title: "Vehicles & Mounted Weapons Stats — HNG // Stats",
    description:
      "Heroes & Generals vehicle stats, armour HP, speed, mounted weapons, upgrades, and server Gold/Credit buy and repair prices.",
  },
  activity: {
    title: "Battle Activity — HNG // Stats",
    description:
      "Live Heroes & Generals battle activity, matchmaking queues, players online, and engagement trends.",
  },
  currency: {
    title: "Online Player Currency — HNG // Stats",
    description:
      "Average and median Gold, Credits, and Warfund balances held by online Heroes & Generals players.",
  },
  servers: {
    title: "Server Status — HNG // Stats",
    description:
      "Heroes & Generals game gateways, action servers, chat services, and file mirror status.",
  },
};

function canonicalPathForView(view: View, armorySection: ArmorySection): string {
  if (view === "overview") return "/";
  if (view === "armory") return armoryPathForSection(armorySection);
  const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
  const first = pathname.replace(/^\/+/, "").split("/")[0]?.toLowerCase();
  return first === view ? pathname : `/${view}`;
}

function setMetaContent(id: string, value: string) {
  const element = document.getElementById(id);
  if (element) element.setAttribute("content", value);
}

function viewFromPath(pathname: string): View | null {
  const segment = pathname
    .replace(/^\/+|\/+$/g, "")
    .split("/")[0]
    ?.toLowerCase();
  if (segment === "armory" || (segment && isArmorySection(segment))) return "armory";
  return VIEWS.find((view) => view === segment) ?? null;
}

function readStoredView(): View | null {
  if (typeof window === "undefined") return null;
  try {
    const value = localStorage.getItem("hng-stats-view");
    if (value === "armory" || (value && isArmorySection(value))) return "armory";
    return VIEWS.find((view) => view === value) ?? null;
  } catch {
    return null;
  }
}

function initialArmorySection(): ArmorySection {
  if (typeof window === "undefined") return "weapons";
  const fromPath = armorySectionFromLocation();
  if (fromPath) return fromPath;
  const stored = readStoredArmorySection();
  if (stored) return stored;
  try {
    const legacy = localStorage.getItem("hng-stats-view");
    if (legacy && isArmorySection(legacy)) return legacy;
  } catch {
    // ignore
  }
  return "weapons";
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
  const [warSection, setWarSection] = useState<WarSection>(warSectionFromLocation);
  const [armorySection, setArmorySection] = useState<ArmorySection>(initialArmorySection);
  const [range, setRange] = useState<TimeRange>({ hours: 24 });

  useEffect(() => {
    const canonical = view === "armory" ? armoryPathForSection(armorySection) : `/${view}`;
    const currentPath = window.location.pathname.replace(/\/+$/, "") || "/";
    const matchesView =
      view === "armory"
        ? currentPath === canonical || currentPath.startsWith(`${canonical}/`)
        : currentPath === canonical || currentPath.startsWith(`${canonical}/`);
    if (!matchesView) {
      window.history.replaceState(
        null,
        "",
        canonical + window.location.search + window.location.hash,
      );
    }
    try {
      localStorage.setItem("hng-stats-view", view);
    } catch {
      // ignore
    }
    const onPopState = () => {
      const next = viewFromPath(window.location.pathname) ?? "overview";
      setView(next);
      if (next === "war") setWarSection(warSectionFromLocation());
      if (next === "armory") {
        const nextSection = armorySectionFromLocation();
        if (nextSection) setArmorySection(nextSection);
      }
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
    if (next === "war") {
      setWarSection("overview");
    }
    try {
      localStorage.setItem("hng-stats-view", next);
    } catch {
      // ignore
    }
    const target = next === "armory" ? armoryPathForSection(armorySection) : `/${next}`;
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

  useEffect(() => {
    const metaKey: MetaKey = view === "armory" ? armorySection : view;
    const meta = VIEW_META[metaKey];
    const path = canonicalPathForView(view, armorySection);
    const origin = window.location.origin;
    const url = `${origin}${path === "/" ? "/" : path}`;
    document.title = meta.title;
    setMetaContent("meta-description", meta.description);
    setMetaContent("og-title", meta.title);
    setMetaContent("og-description", meta.description);
    setMetaContent("og-url", url);
    setMetaContent("og-image", `${origin}/icons/icon-512.png`);
    setMetaContent("twitter-title", meta.title);
    setMetaContent("twitter-description", meta.description);
    setMetaContent("twitter-image", `${origin}/icons/icon-512.png`);
    const canonical = document.getElementById("canonical-link");
    if (canonical) canonical.setAttribute("href", url);
    if (view === "armory") {
      try {
        localStorage.setItem("hng-stats-armory-section", armorySection);
      } catch {
        // ignore
      }
    }
  }, [view, warSection, armorySection]);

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
  const historyEnabled =
    view === "overview" ||
    view === "activity" ||
    view === "currency" ||
    (view === "war" && warSection === "trends");
  const historyQuery = useHistory(range, pollInterval, {
    warId: view === "war" ? activeWarId : null,
    enabled: historyEnabled && (view !== "war" || Boolean(activeWarId)),
  });
  const statusQuery = useStatusLatest(pollInterval, { enabled: view === "servers" });
  const { notify, dismiss } = useNotifications();

  const isFetching = latestQuery.isFetching || historyQuery.isFetching || statusQuery.isFetching;
  const lastUpdated = latestQuery.dataUpdatedAt || statusQuery.dataUpdatedAt || null;
  const warName = latestQuery.data?.wars?.[0]?.name ?? null;

  const historyError = historyEnabled ? errorMessage(historyQuery.error) : null;
  const refreshAll = () => {
    void queryClient.invalidateQueries(undefined, { cancelRefetch: false });
  };

  useEffect(() => {
    if (historyError) {
      notify({
        key: "history-error",
        title: "HISTORY ERROR",
        message: historyError,
        variant: "error",
      });
    } else {
      dismiss("history-error");
    }
  }, [dismiss, historyError, notify]);

  return (
    <BattleAlertsProvider latest={latestQuery.data}>
      <div className="flex min-h-screen flex-col bg-transparent text-[var(--text)]">
        <a
          href="#main-content"
          className="sr-only z-[200] border-2 border-[var(--border-hard)] bg-[var(--accent)] px-4 py-2 font-mono text-[12px] font-bold text-[var(--accent-fg)] uppercase focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
        >
          Skip to content
        </a>
        <div
          className="pointer-events-none fixed inset-x-0 top-0 z-50 h-[3px] overflow-hidden"
          aria-hidden="true"
        >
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
          onRefresh={refreshAll}
          warName={warName}
        />
        <main
          id="main-content"
          className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-5 sm:px-6 sm:py-7"
        >
          <ErrorBoundary key={view}>
            <Suspense fallback={<LoadingPanel label="LOADING VIEW" className="py-14" />}>
              <div key={view} className="hng-view-enter">
                {view === "overview" ? (
                  <Dashboard
                    latest={latestQuery.data}
                    latestError={errorMessage(latestQuery.error)}
                    latestLoading={latestQuery.isPending}
                    history={historyQuery.data}
                    historyLoading={historyQuery.isPending}
                    historyError={historyError}
                    range={range}
                    onRangeChange={setRange}
                    palette={palette}
                    onRetry={refreshAll}
                  />
                ) : view === "war" ? (
                  <WarView
                    latest={latestQuery.data}
                    latestError={errorMessage(latestQuery.error)}
                    latestLoading={latestQuery.isPending}
                    history={historyQuery.data}
                    historyLoading={
                      historyQuery.isPending || (!activeWarId && latestQuery.isPending)
                    }
                    historyError={historyError}
                    range={range}
                    onRangeChange={setRange}
                    palette={palette}
                    onRetry={refreshAll}
                    onSectionChange={setWarSection}
                  />
                ) : view === "advisor" ? (
                  <AdvisorView
                    latest={latestQuery.data}
                    latestError={errorMessage(latestQuery.error)}
                    latestLoading={latestQuery.isPending}
                    palette={palette}
                  />
                ) : view === "armory" ? (
                  <ArmoryView
                    palette={palette}
                    section={armorySection}
                    onSectionChange={setArmorySection}
                  />
                ) : view === "activity" ? (
                  <ActivityView
                    latest={latestQuery.data}
                    latestError={errorMessage(latestQuery.error)}
                    latestLoading={latestQuery.isPending}
                    history={historyQuery.data}
                    historyLoading={historyQuery.isPending}
                    historyError={historyError}
                    range={range}
                    onRangeChange={setRange}
                    palette={palette}
                    onRetry={refreshAll}
                  />
                ) : view === "currency" ? (
                  <CurrencyView
                    latest={latestQuery.data}
                    latestError={errorMessage(latestQuery.error)}
                    latestLoading={latestQuery.isPending}
                    history={historyQuery.data}
                    historyLoading={historyQuery.isPending}
                    historyError={historyError}
                    range={range}
                    onRangeChange={setRange}
                    palette={palette}
                    onRetry={refreshAll}
                  />
                ) : (
                  <StatusView
                    status={statusQuery.data}
                    isLoading={statusQuery.isPending}
                    error={errorMessage(statusQuery.error)}
                    range={range}
                    onRangeChange={setRange}
                    palette={palette}
                    refetchInterval={pollInterval}
                    onRetry={refreshAll}
                  />
                )}
              </div>
            </Suspense>
          </ErrorBoundary>
        </main>
        <footer className="mt-2 border-t-2 border-[var(--border-hard)] bg-[var(--surface)]">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-4 font-mono text-[10px] font-bold tracking-[0.09em] text-[var(--text-secondary)] uppercase sm:px-6">
            <span className="inline-flex items-center gap-2">
              <span className="inline-block h-2 w-2 bg-[var(--accent)]" aria-hidden="true" />
              LIVE TELEMETRY // HEROES &amp; GENERALS
            </span>
            <span className="text-[var(--text-muted)]">NO IDENTIFYING PLAYER DATA STORED</span>
            <a
              href="https://github.com/X-rays5/hng-stats"
              target="_blank"
              rel="noreferrer"
              className="text-[var(--text-secondary)] underline-offset-2 hover:text-[var(--accent)] hover:underline"
            >
              GITHUB // X-RAYS5/HNG-STATS
            </a>
          </div>
        </footer>
      </div>
    </BattleAlertsProvider>
  );
}
