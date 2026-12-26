import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { MetricTile } from "@/components/ui/metric-tile";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface WarArmyTotalsData {
  playerCount?: number | null;
  infantryCount?: number | null;
  vehicleCount?: number | null;
  tankCount?: number | null;
  planeCount?: number | null;
}

interface WarArmyTotalsProps {
  totals: WarArmyTotalsData;
  meta?: string;
  className?: string;
}

/** War catalogue counters shared by the active War overview and War History detail. */
export function WarArmyTotals({
  totals,
  meta = "All factions // current",
  className,
}: WarArmyTotalsProps) {
  const rows = [
    { label: "Players signed up", value: totals.playerCount },
    { label: "Infantry deployed", value: totals.infantryCount },
    { label: "Vehicles deployed", value: totals.vehicleCount },
    { label: "Tanks deployed", value: totals.tankCount },
    { label: "Planes deployed", value: totals.planeCount },
  ];

  return (
    <Card className={cn("min-w-0", className)}>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>War Army Totals</CardTitle>
        <span className="brut-tag-muted">{meta}</span>
      </CardHeader>
      <CardContent className="p-0">
        <div className="grid grid-cols-2 gap-px bg-[var(--border)] sm:grid-cols-3 xl:grid-cols-5">
          {rows.map((row) => (
            <MetricTile
              key={row.label}
              label={row.label}
              value={formatNumber(row.value)}
            />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
