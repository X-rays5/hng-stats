import { Moon, RefreshCw, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useNow } from "@/hooks/useNow";
import type { Theme } from "@/lib/colors";
import { formatRelative } from "@/lib/format";

export type View = "overview" | "war" | "advisor" | "activity" | "currency" | "servers";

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
  return (
    <header className="sticky top-0 z-40 border-b-[3px] border-[var(--border-hard)] bg-[var(--surface)]">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] p-1 shadow-[2px_2px_0_var(--shadow-hard)]">
            <img
              src="/icons/logo-128.png"
              alt="HNG logo"
              width={28}
              height={28}
              className="h-full w-full object-contain"
            />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-sans text-[15px] font-black uppercase tracking-[-0.02em]">HNG</span>
              <span className="brut-tag">// STATS</span>
            </div>
            <div className="mt-1 truncate font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)]">
              {warName ? `WAR: ${warName}` : "HEROES & GENERALS TELEMETRY"}
            </div>
          </div>
        </div>

        <div className="order-3 w-full overflow-x-auto pb-1 sm:order-2 sm:ml-auto sm:w-auto sm:pb-0">
          <ToggleGroup
            type="single"
            value={view}
            className="w-max"
            onValueChange={(value) => {
              if (
                value === "overview" ||
                value === "war" ||
                value === "advisor" ||
                value === "activity" ||
                value === "currency" ||
                value === "servers"
              ) {
                onViewChange(value);
              }
            }}
            aria-label="View"
          >
            <ToggleGroupItem value="overview">Overview</ToggleGroupItem>
            <ToggleGroupItem value="war">War</ToggleGroupItem>
            <ToggleGroupItem value="advisor">Advisor</ToggleGroupItem>
            <ToggleGroupItem value="activity">Activity</ToggleGroupItem>
            <ToggleGroupItem value="currency">Currency</ToggleGroupItem>
            <ToggleGroupItem value="servers">Servers</ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div className="order-2 flex items-center gap-2 sm:order-3">
          <div className="hidden border-r-2 border-[var(--border)] pr-3 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)] lg:block">
            {lastUpdated ? `SYNC ${formatRelative(lastUpdated, now)}` : "NO DATA"}
          </div>
          <Button size="icon" variant="outline" onClick={onRefresh} aria-label="Refresh data" title="Refresh data">
            <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />
          </Button>
          <Button size="icon" variant="outline" onClick={onToggleTheme} aria-label="Toggle theme" title="Toggle theme">
            {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
        </div>
      </div>
    </header>
  );
}
