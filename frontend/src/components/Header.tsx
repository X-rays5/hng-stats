import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import {
  Activity,
  Coins,
  Crosshair,
  LayoutDashboard,
  Moon,
  RefreshCw,
  Server,
  Shield,
  Sun,
  Swords,
  Truck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useNow } from "@/hooks/useNow";
import type { Theme } from "@/lib/colors";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";

export type View =
  | "overview"
  | "war"
  | "advisor"
  | "assault-teams"
  | "weapons"
  | "vehicles"
  | "activity"
  | "currency"
  | "servers";

interface HeaderProps {
  view: View;
  onViewChange: (view: View) => void;
  theme: Theme;
  onToggleTheme: () => void;
  lastUpdated: number | null;
  isFetching: boolean;
  onRefresh: () => void;
  warName?: string | null;
}

const NAV_ITEMS: Array<{ value: View; label: string; icon: typeof LayoutDashboard }> = [
  { value: "overview", label: "Overview", icon: LayoutDashboard },
  { value: "war", label: "War", icon: Swords },
  { value: "advisor", label: "Advisor", icon: Crosshair },
  { value: "assault-teams", label: "Assault Teams", icon: Shield },
  { value: "weapons", label: "Weapons", icon: Crosshair },
  { value: "vehicles", label: "Vehicles", icon: Truck },
  { value: "activity", label: "Activity", icon: Activity },
  { value: "currency", label: "Currency", icon: Coins },
  { value: "servers", label: "Servers", icon: Server },
];

export function Header({
  view,
  onViewChange,
  theme,
  onToggleTheme,
  lastUpdated,
  isFetching,
  onRefresh,
  warName,
}: HeaderProps) {
  const now = useNow(1000);
  const stale = Boolean(lastUpdated && now - lastUpdated > 5 * 60 * 1000);
  const navGroupRef = useRef<HTMLDivElement>(null);
  const navItemRefs = useRef(new Map<View, HTMLAnchorElement>());
  const [navIndicator, setNavIndicator] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  const updateNavIndicator = useCallback(() => {
    const group = navGroupRef.current;
    const active = navItemRefs.current.get(view);
    if (!group || !active) return;
    const groupRect = group.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const next = {
      left: activeRect.left - groupRect.left,
      top: activeRect.top - groupRect.top,
      width: activeRect.width,
      height: activeRect.height,
    };
    setNavIndicator((previous) =>
      previous &&
      Math.abs(previous.left - next.left) < 0.5 &&
      Math.abs(previous.top - next.top) < 0.5 &&
      Math.abs(previous.width - next.width) < 0.5 &&
      Math.abs(previous.height - next.height) < 0.5
        ? previous
        : next,
    );
  }, [view]);

  useLayoutEffect(() => {
    updateNavIndicator();
  }, [updateNavIndicator]);

  useEffect(() => {
    const group = navGroupRef.current;
    const active = navItemRefs.current.get(view);
    const observer = new ResizeObserver(updateNavIndicator);
    if (group) observer.observe(group);
    if (active) observer.observe(active);
    window.addEventListener("resize", updateNavIndicator);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateNavIndicator);
    };
  }, [updateNavIndicator, view]);

  const handleNav = (event: MouseEvent<HTMLAnchorElement>, next: View) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    onViewChange(next);
  };

  return (
    <header
      className="sticky top-0 z-40 border-b-2 border-[var(--border-hard)] backdrop-blur-md"
      style={{ backgroundColor: "color-mix(in srgb, var(--surface) 92%, transparent)" }}
    >
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-4 gap-y-2.5 px-4 py-2.5 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] p-1 shadow-[2px_2px_0_var(--shadow-hard)]">
            <img
              src="/icons/logo-128.png"
              alt=""
              width={28}
              height={28}
              className="h-full w-full object-contain"
            />
          </div>
          <div className="min-w-0">
            <div className="flex items-baseline gap-1.5">
              <span className="font-sans text-[16px] leading-none font-black tracking-[-0.03em] uppercase">
                HNG
              </span>
              <span className="font-mono text-[10px] font-black tracking-[0.06em] text-[var(--accent)] uppercase">
                // STATS
              </span>
            </div>
            <div className="mt-1 max-w-[220px] truncate font-mono text-[10px] font-bold tracking-[0.08em] text-[var(--text-muted)] uppercase sm:max-w-[280px]">
              {warName ? `WAR: ${warName}` : "HEROES & GENERALS TELEMETRY"}
            </div>
          </div>
        </div>

        <nav
          aria-label="Primary"
          className="order-3 -mx-1 w-[calc(100%+0.5rem)] max-w-full overflow-x-auto px-1 pb-0.5 lg:order-2 lg:mx-0 lg:ml-2 lg:w-auto lg:overflow-visible lg:px-0 lg:pb-0"
        >
          <div
            ref={navGroupRef}
            className="relative inline-flex w-max items-center gap-0.5 border-2 border-[var(--border-hard)] bg-[var(--surface-muted)] p-0.5"
          >
            {navIndicator ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute z-0 bg-[var(--accent)] shadow-[2px_2px_0_var(--shadow-hard)] transition-[transform,width,height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform motion-reduce:transition-none"
                style={{
                  left: 0,
                  top: 0,
                  width: navIndicator.width,
                  height: navIndicator.height,
                  transform: `translate(${navIndicator.left}px, ${navIndicator.top}px)`,
                }}
              />
            ) : null}
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = view === item.value;
              return (
                <a
                  key={item.value}
                  ref={(node) => {
                    if (node) navItemRefs.current.set(item.value, node);
                    else navItemRefs.current.delete(item.value);
                  }}
                  href={`/${item.value}`}
                  aria-current={active ? "page" : undefined}
                  onClick={(event) => handleNav(event, item.value)}
                  className={cn(
                    "group relative z-10 inline-flex h-9 items-center gap-1.5 px-3 font-mono text-[11px] font-bold tracking-[0.04em] whitespace-nowrap uppercase transition-[background-color,color,transform] duration-150 ease-out hover:-translate-y-px active:scale-[0.97]",
                    active
                      ? "text-[var(--accent-fg)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text)]",
                  )}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0 transition-transform duration-150 group-hover:scale-105" aria-hidden="true" />
                  {item.label}
                </a>
              );
            })}
          </div>
        </nav>

        <div className="order-2 ml-auto flex items-center gap-2 lg:order-3">
          <div
            className="inline-flex h-10 items-center gap-2 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-2.5 font-mono text-[10px] font-bold tracking-[0.06em] text-[var(--text-secondary)] uppercase"
            title={lastUpdated ? `Last refreshed ${new Date(lastUpdated).toLocaleTimeString()}` : "Waiting for data"}
          >
            <span
              aria-hidden="true"
              className={cn(
                "inline-block h-2 w-2 shrink-0",
                isFetching
                  ? "animate-pulse bg-[var(--warning)]"
                  : lastUpdated && !stale
                    ? "bg-[var(--success)]"
                    : lastUpdated
                      ? "bg-[var(--warning)]"
                      : "bg-[var(--text-muted)]",
              )}
            />
            <span className="hidden sm:inline">
              {lastUpdated ? `SYNC ${formatRelative(lastUpdated, now)}` : "NO DATA"}
            </span>
            <span className="sm:hidden">
              {lastUpdated ? formatRelative(lastUpdated, now) : "—"}
            </span>
          </div>
          <Button
            size="icon"
            variant="outline"
            onClick={onRefresh}
            disabled={isFetching}
            aria-label="Refresh data"
            title="Refresh data"
          >
            <RefreshCw className={cn("h-4 w-4", isFetching && "animate-spin")} />
          </Button>
          <Button
            size="icon"
            variant="outline"
            onClick={onToggleTheme}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          >
            {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
        </div>
      </div>
    </header>
  );
}
