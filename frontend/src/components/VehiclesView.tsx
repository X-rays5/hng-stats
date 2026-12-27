import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ArmoryBadgeControls } from "@/components/ArmoryBadgeControls";
import { WeaponFalloffCharts } from "@/components/ArmoryCharts";
import { BulletDropChart } from "@/components/BulletDropChart";
import { RecoilPatternChart } from "@/components/RecoilPatternChart";
import { DataErrorState } from "@/components/DataErrorState";
import { LoadingPanel } from "@/components/LoadingPanel";
import { PageHeader } from "@/components/PageHeader";
import { StatCard } from "@/components/StatCard";
import { StatGrid } from "@/components/StatGrid";
import {
  DEFAULT_BADGE_SETTINGS,
  bulletDropAt,
  buildArmoryIndex,
  computeWeaponMetrics,
  coneSpreadRadius,
  formatArmoryNumber,
  formatArmoryPrice,
  formatArmoryStat,
  formatDropDistance,
  loadArmory,
  weaponFalloffCurve,
  type ArmoryAmmo,
  type ArmoryPayload,
  type ArmoryVehicle,
  type ArmoryWeapon,
  type BadgeSettings,
} from "@/lib/armory";
import type { Palette } from "@/lib/colors";
import { FACTIONS, factionColor } from "@/lib/stats";
import { cn } from "@/lib/utils";

interface VehiclesViewProps {
  palette: Palette;
  embedded?: boolean;
}

type SortMode = "catalogue" | "name" | "hp" | "speed" | "mass" | "cost";

function colorForFaction(palette: Palette, factionTemplateId: number): string {
  const faction = FACTIONS.find((entry) => entry.templateId === factionTemplateId);
  return faction ? factionColor(palette, faction.key) : palette.neutral;
}

function MetricCell({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="min-w-0 bg-[var(--surface-muted)] px-3 py-2.5" title={hint}>
      <div className="font-mono text-[9px] leading-tight font-bold tracking-[0.06em] text-[var(--text-muted)] uppercase">
        {label}
      </div>
      <div className="mt-1 font-mono text-[12px] font-black tabular-nums text-[var(--text)]">
        {value}
      </div>
    </div>
  );
}

function isVehicleMatch(vehicle: ArmoryVehicle, query: string): boolean {
  if (!query) return true;
  return [
    vehicle.displayName,
    vehicle.name,
    vehicle.description,
    vehicle.category,
    vehicle.factionName,
    vehicle.factionTag,
  ]
    .join(" ")
    .toLowerCase()
    .includes(query);
}

interface VehicleWeaponEntry {
  id: number;
  weapon: ArmoryWeapon;
  roles: string[];
}

function VehiclesContent({ payload, palette, embedded = false }: { payload: ArmoryPayload; palette: Palette; embedded?: boolean }) {
  const catalogue = payload.vehicles;
  const index = useMemo(() => buildArmoryIndex(payload), [payload]);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [factionFilter, setFactionFilter] = useState("all");
  const [sortMode, setSortMode] = useState<SortMode>("catalogue");
  const [badgeSettings, setBadgeSettings] = useState<BadgeSettings>(DEFAULT_BADGE_SETTINGS);
  const initialVehicle =
    catalogue.vehicles.find((vehicle) => vehicle.id === 10) ?? catalogue.vehicles[0];
  const [selectedVehicleId, setSelectedVehicleId] = useState<number>(initialVehicle?.id ?? 0);
  const selectedVehicle =
    catalogue.vehicles.find((vehicle) => vehicle.id === selectedVehicleId) ??
    initialVehicle ??
    null;

  const weaponEntries = useMemo<VehicleWeaponEntry[]>(() => {
    if (!selectedVehicle) return [];
    const entries: VehicleWeaponEntry[] = [];
    const addWeapon = (weaponId: number, role: string) => {
      const weapon =
        index.mountedWeaponsById.get(weaponId) ?? index.weaponsById.get(weaponId) ?? null;
      if (!weapon) return;
      const existing = entries.find((entry) => entry.id === weaponId);
      if (existing) {
        if (!existing.roles.includes(role)) existing.roles.push(role);
      } else {
        entries.push({ id: weaponId, weapon, roles: [role] });
      }
    };
    if (selectedVehicle.mainWeaponId) addWeapon(selectedVehicle.mainWeaponId, "Main");
    selectedVehicle.auxWeaponIds.forEach((weaponId, position) => {
      addWeapon(weaponId, `Aux ${position + 1}`);
    });
    return entries;
  }, [index, selectedVehicle]);

  const [selectedWeaponId, setSelectedWeaponId] = useState<number | null>(
    weaponEntries[0]?.id ?? null,
  );
  const selectedEntry =
    weaponEntries.find((entry) => entry.id === selectedWeaponId) ?? weaponEntries[0] ?? null;
  const selectedWeapon = selectedEntry?.weapon ?? null;
  const [ammoId, setAmmoId] = useState<number | null>(
    selectedWeapon?.defaultAmmoId ?? selectedWeapon?.ammoIds[0] ?? null,
  );
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSelectedWeaponId(weaponEntries[0]?.id ?? null);
  }, [selectedVehicle?.id, weaponEntries]);

  useEffect(() => {
    const container = listRef.current;
    if (!container) return;
    const active = container.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!active) return;
    const containerRect = container.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    if (activeRect.top < containerRect.top) {
      container.scrollTop -= containerRect.top - activeRect.top + 4;
    } else if (activeRect.bottom > containerRect.bottom) {
      container.scrollTop += activeRect.bottom - containerRect.bottom + 4;
    }
  }, [selectedVehicleId]);

  useEffect(() => {
    if (!selectedWeapon) {
      setAmmoId(null);
      return;
    }
    setAmmoId(selectedWeapon.defaultAmmoId ?? selectedWeapon.ammoIds[0] ?? null);
  }, [selectedWeapon]);

  const categoryOrder = useMemo(
    () => new Map(catalogue.categories.map((category, position) => [category.id, position])),
    [catalogue.categories],
  );

  const filteredVehicles = useMemo(() => {
    const query = search.trim().toLowerCase();
    const filtered = catalogue.vehicles.filter((vehicle) => {
      if (categoryFilter !== "all" && vehicle.categoryId !== Number(categoryFilter)) return false;
      if (factionFilter !== "all" && vehicle.factionTemplateId !== Number(factionFilter)) {
        return false;
      }
      return isVehicleMatch(vehicle, query);
    });
    const sorted = [...filtered];
    sorted.sort((left, right) => {
      if (sortMode === "name") return left.displayName.localeCompare(right.displayName);
      if (sortMode === "hp") return right.hitPoints - left.hitPoints;
      if (sortMode === "speed") return right.speed - left.speed;
      if (sortMode === "mass") return right.mass - left.mass;
      if (sortMode === "cost") {
        return (left.buyPrice?.credits ?? 0) - (right.buyPrice?.credits ?? 0);
      }
      return (
        (categoryOrder.get(left.categoryId) ?? 99) -
          (categoryOrder.get(right.categoryId) ?? 99) ||
        left.displayName.localeCompare(right.displayName)
      );
    });
    return sorted;
  }, [
    catalogue.vehicles,
    categoryFilter,
    categoryOrder,
    factionFilter,
    search,
    sortMode,
  ]);

  const ammo = ammoId ? index.ammoById.get(ammoId) ?? null : null;
  const ammoOptions = useMemo(
    () =>
      (selectedWeapon?.ammoIds ?? [])
        .map((id) => index.ammoById.get(id))
        .filter((entry): entry is ArmoryAmmo => Boolean(entry)),
    [index, selectedWeapon],
  );
  const metrics = useMemo(
    () =>
      selectedWeapon
        ? computeWeaponMetrics(selectedWeapon, ammo, {}, index, badgeSettings)
        : null,
    [ammo, badgeSettings, index, selectedWeapon],
  );
  const falloff = useMemo(() => (metrics ? weaponFalloffCurve(metrics) : []), [metrics]);

  if (!selectedVehicle) {
    return (
      <div className={cn("space-y-4 sm:space-y-5", !embedded && "hng-page")}>
        {!embedded ? (
          <PageHeader
            eyebrow="Game files // Armory catalogue"
            title="Vehicles"
            description="Tanks, planes, recon vehicles, and mounted weapons parsed from the game's WarDatabase and Pricing tables."
          />
        ) : null}
        <EmptyState
          title="No vehicles available"
          description="The armory dataset did not contain any vehicle templates."
        />
      </div>
    );
  }

  const selectedFactionColor = colorForFaction(palette, selectedVehicle.factionTemplateId);
  const upgrades = selectedVehicle.upgradeIds
    .map((id) => index.upgradesById.get(id))
    .filter((upgrade) => Boolean(upgrade));

  return (
    <div className={cn("space-y-4 sm:space-y-5", !embedded && "hng-page")}>
      {!embedded ? (
        <PageHeader
          eyebrow="Game files // Armory catalogue"
          title="Vehicles"
          description="Vehicles and their mounted weapons parsed from the game's WarDatabase, Pricing, and localization files. Compare durability, mobility, purchase and repair costs, weapon loadouts, and upgrades."
        />
      ) : null}

      <Alert>
        <span className="font-black">GAME FILES // ARMORY</span>
        <span className="ml-2 font-medium normal-case tracking-normal">
          Vehicle stats, mounted weapons, ammunition, upgrades, and Gold/Credit prices are
          downloaded dynamically from the game's WarDatabase and Pricing tables. Vehicle armour
          thickness values are not present in the WarDatabase; armour HP multiplier is included.
        </span>
      </Alert>

      <StatGrid className="grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Vehicles"
          value={String(catalogue.vehicles.length)}
          sublabel="Tanks, planes, recon, transports, and civilian"
          markColor={palette.accent}
        />
        <StatCard
          label="Categories"
          value={String(catalogue.categories.length)}
          sublabel="Armour, air, anti-air, and support classes"
          markColor={palette.warning}
        />
        <StatCard
          label="Mounted weapons"
          value={String(catalogue.mountedWeapons.length)}
          sublabel="Main guns, coaxial, mounted, and bombs"
          markColor={palette.success}
        />
        <StatCard
          label="Upgrades"
          value={String(catalogue.upgrades.length)}
          sublabel="Supply crates, camo netting, and mounted guns"
          markColor={palette.neutral}
        />
      </StatGrid>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        <Card className="min-w-0 self-start">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>Vehicle catalogue</CardTitle>
              <span className="brut-tag-muted">
                {filteredVehicles.length} / {catalogue.vehicles.length}
              </span>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="relative min-w-0">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]"
                aria-hidden="true"
              />
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search vehicles..."
                aria-label="Search vehicles"
                className="pl-8"
              />
            </div>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-1">
              <Select
                value={categoryFilter}
                onChange={(event) => setCategoryFilter(event.target.value)}
                aria-label="Filter by category"
              >
                <option value="all">Category: All ({catalogue.vehicles.length})</option>
                {catalogue.categories.map((category) => (
                  <option key={category.id} value={String(category.id)}>
                    {category.name} ({category.count})
                  </option>
                ))}
              </Select>
              <Select
                value={factionFilter}
                onChange={(event) => setFactionFilter(event.target.value)}
                aria-label="Filter by faction"
              >
                <option value="all">Faction: All</option>
                {FACTIONS.map((faction) => (
                  <option key={faction.templateId} value={String(faction.templateId)}>
                    {faction.label}
                  </option>
                ))}
              </Select>
              <Select
                value={sortMode}
                onChange={(event) => setSortMode(event.target.value as SortMode)}
                aria-label="Sort vehicles"
              >
                <option value="catalogue">Sort: Catalogue</option>
                <option value="name">Sort: Name</option>
                <option value="hp">Sort: Hit points</option>
                <option value="speed">Sort: Road speed</option>
                <option value="mass">Sort: Mass</option>
                <option value="cost">Sort: Purchase cost</option>
              </Select>
            </div>
            {filteredVehicles.length > 0 ? (
              <div
                ref={listRef}
                className="max-h-[560px] space-y-1 overflow-y-auto border-2 border-[var(--border)] bg-[var(--surface)] p-1 xl:max-h-[780px]"
              >
                {filteredVehicles.map((vehicle) => {
                  const active = vehicle.id === selectedVehicle.id;
                  const accent = colorForFaction(palette, vehicle.factionTemplateId);
                  return (
                    <button
                      key={vehicle.id}
                      type="button"
                      onClick={() => setSelectedVehicleId(vehicle.id)}
                      aria-pressed={active}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2 border-2 px-2.5 py-2 text-left transition-colors",
                        active
                          ? "border-[var(--border-hard)] bg-[var(--surface-muted)] shadow-[2px_2px_0_var(--shadow-hard)]"
                          : "border-transparent hover:border-[var(--border)] hover:bg-[var(--surface-muted)]",
                      )}
                    >
                      <span
                        className="h-8 w-1.5 shrink-0"
                        style={{ backgroundColor: accent }}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-[11px] font-black text-[var(--text)]">
                          {vehicle.displayName}
                        </span>
                        <span className="mt-0.5 block truncate font-mono text-[9px] tracking-[0.04em] text-[var(--text-muted)] uppercase">
                          {vehicle.category} // {vehicle.factionTag || "ALL"}
                        </span>
                      </span>
                      <span className="shrink-0 text-right font-mono text-[9px] leading-tight text-[var(--text-secondary)] tabular-nums">
                        <span className="block font-black text-[var(--text)]">
                          {formatArmoryStat(vehicle.hitPoints, 0)} HP
                        </span>
                        <span className="block">{formatArmoryStat(vehicle.speed, 0)} km/h</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <EmptyState
                title="No vehicles match"
                description="Try a different category, faction, or search term."
              />
            )}
          </CardContent>
        </Card>

        <div className="min-w-0 space-y-4">
          <Card className="min-w-0 overflow-hidden">
            <div className="h-1.5 w-full" style={{ backgroundColor: selectedFactionColor }} aria-hidden="true" />
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <CardTitle className="text-[16px] sm:text-[19px]">
                    {selectedVehicle.displayName}
                  </CardTitle>
                  <div className="mt-1 font-mono text-[10px] tracking-[0.04em] text-[var(--text-muted)]">
                    {selectedVehicle.name} // #{selectedVehicle.id}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="brut-tag-muted">{selectedVehicle.category}</span>
                  <span className="brut-tag-muted">
                    {selectedVehicle.factionTag || "Neutral"}
                  </span>
                </div>
              </div>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                {selectedVehicle.description ||
                  "No localized description in the game text files."}
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-px border-2 border-[var(--border-hard)] bg-[var(--border-hard)] sm:grid-cols-4">
                <MetricCell
                  label="Buy (Credits)"
                  value={formatArmoryPrice(selectedVehicle.buyPrice, "credits")}
                  hint="Pricing table: vehicletemplate"
                />
                <MetricCell
                  label="Buy (Gold)"
                  value={formatArmoryPrice(selectedVehicle.buyPrice, "gold")}
                  hint="Pricing table: vehicletemplate"
                />
                <MetricCell
                  label="Full repair (Credits)"
                  value={formatArmoryPrice(selectedVehicle.repairPrice, "credits")}
                  hint="Pricing table: VehicleMaxConditionRepair"
                />
                <MetricCell
                  label="Full repair (Gold)"
                  value={formatArmoryPrice(selectedVehicle.repairPrice, "gold")}
                  hint="Pricing table: VehicleMaxConditionRepair"
                />
              </div>

              <div className="grid grid-cols-2 gap-px border-2 border-[var(--border-hard)] bg-[var(--border-hard)] sm:grid-cols-4">
                <MetricCell
                  label="Hit points"
                  value={formatArmoryStat(selectedVehicle.hitPoints, 0)}
                />
                <MetricCell
                  label="Armor HP multiplier"
                  value={formatArmoryNumber(selectedVehicle.armorHpMultiplier, 2)}
                />
                <MetricCell
                  label="Mass"
                  value={`${formatArmoryStat(selectedVehicle.mass, 0)} kg`}
                />
                <MetricCell
                  label="Road speed"
                  value={`${formatArmoryStat(selectedVehicle.speed, 1)} km/h`}
                />
                <MetricCell
                  label="Off-road speed"
                  value={`${formatArmoryStat(selectedVehicle.speedOffRoad, 1)} km/h`}
                />
                <MetricCell
                  label="Reverse speed"
                  value={`${formatArmoryStat(selectedVehicle.reverseSpeed, 1)} km/h`}
                />
                <MetricCell
                  label="Max condition"
                  value={formatArmoryStat(selectedVehicle.maxCondition, 0)}
                />
                <MetricCell
                  label="Deploy pool cost"
                  value={formatArmoryStat(selectedVehicle.deployPoolCost, 0)}
                />
              </div>
            </CardContent>
          </Card>

          <Card className="min-w-0">
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle>Mounted weapons</CardTitle>
                <span className="brut-tag-muted">{weaponEntries.length} weapon slots</span>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {weaponEntries.length > 0 ? (
                <>
                  <div className="flex flex-wrap gap-1.5">
                    {weaponEntries.map((entry) => {
                      const active = entry.id === selectedEntry?.id;
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => setSelectedWeaponId(entry.id)}
                          aria-pressed={active}
                          className={cn(
                            "cursor-pointer border-2 px-2.5 py-1.5 text-left font-mono text-[10px] font-bold transition-colors",
                            active
                              ? "border-[var(--border-hard)] bg-[var(--surface-muted)] text-[var(--text)] shadow-[2px_2px_0_var(--shadow-hard)]"
                              : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)] hover:border-[var(--border-hard)] hover:text-[var(--text)]",
                          )}
                        >
                          <span className="block font-black">
                            {entry.weapon.displayName}
                          </span>
                          <span className="mt-0.5 block text-[9px] text-[var(--text-muted)] uppercase">
                            {entry.roles.join(" / ")}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {selectedWeapon && metrics ? (
                    <>
                      <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                        <label className="block min-w-0">
                          <span className="mb-1 block font-mono text-[9px] font-bold tracking-[0.06em] text-[var(--text-muted)] uppercase">
                            Ammunition
                          </span>
                          <Select
                            value={ammoId ?? ""}
                            onChange={(event) => {
                              const next = Number(event.target.value);
                              setAmmoId(Number.isFinite(next) && next > 0 ? next : null);
                            }}
                            aria-label="Select vehicle weapon ammunition"
                          >
                            {ammoOptions.length === 0 ? <option value="">None</option> : null}
                            {ammoOptions.map((option) => (
                              <option key={option.id} value={option.id}>
                                {option.displayName}
                                {option.id === selectedWeapon.defaultAmmoId ? " (default)" : ""}
                              </option>
                            ))}
                          </Select>
                        </label>
                        <div className="sm:col-span-2 xl:col-span-2">
                          <div className="font-mono text-[9px] font-bold tracking-[0.06em] text-[var(--text-muted)] uppercase">
                            Weapon template
                          </div>
                          <div className="mt-1 font-mono text-[11px] font-black text-[var(--text)]">
                            {selectedWeapon.name} // #{selectedWeapon.id}
                          </div>
                          <div className="mt-0.5 font-mono text-[9px] text-[var(--text-muted)]">
                            {selectedWeapon.category} // {selectedWeapon.slot}
                            {ammo ? ` // ${ammo.displayName}` : ""}
                          </div>
                        </div>
                      </div>

                      <ArmoryBadgeControls
                        mode="vehicle"
                        settings={badgeSettings}
                        badgeValues={index.badgeValues}
                        onChange={setBadgeSettings}
                      />

                      <div className="grid grid-cols-2 gap-px border-2 border-[var(--border-hard)] bg-[var(--border-hard)] sm:grid-cols-4">
                        <MetricCell
                          label="Damage (near)"
                          value={formatArmoryStat(metrics.damage, 0)}
                        />
                        <MetricCell
                          label="Damage (far)"
                          value={formatArmoryStat(metrics.damageFar, 0)}
                        />
                        <MetricCell
                          label="Damage / magazine"
                          value={formatArmoryStat(metrics.damagePerMagazine, 0)}
                        />
                        <MetricCell
                          label="Damage / magazine (far)"
                          value={formatArmoryStat(metrics.damagePerMagazineFar, 0)}
                        />
                        <MetricCell
                          label="DPS (near)"
                          value={formatArmoryStat(metrics.dps, 1)}
                        />
                        <MetricCell label="DPS (far)" value={formatArmoryStat(metrics.dpsFar, 1)} />
                        <MetricCell
                          label="Rate of fire"
                          value={`${formatArmoryStat(metrics.rpm, 1)} RPM`}
                        />
                        <MetricCell
                          label="Projectile velocity"
                          value={`${formatArmoryStat(metrics.velocity, 1)} m/s`}
                        />
                        <MetricCell
                          label="Bullet drop @ 100 m"
                          value={formatDropDistance(bulletDropAt(metrics.velocity, 100).dropMeters)}
                          hint="Horizontal aim, 13 m/s² gravity, no drag"
                        />
                        <MetricCell
                          label="Cone of fire"
                          value={
                            badgeSettings.coneOfFireEnabled
                              ? `${formatArmoryStat(metrics.coneFire, 3)} deg`
                              : `0 deg (${formatArmoryStat(metrics.coneFireNominal, 3)} deg raw)`
                          }
                          hint={
                            badgeSettings.coneOfFireEnabled
                              ? "Cone of fire enabled in calculations"
                              : "Cone of fire disabled in-game; toggle in Target & badges"
                          }
                        />
                        <MetricCell
                          label="Spread @ 100 m"
                          value={`±${formatArmoryStat(coneSpreadRadius(metrics.coneFire, 100), 2)} m`}
                        />
                        <MetricCell
                          label="Range near"
                          value={`${formatArmoryStat(metrics.rangeNear, 1)} m`}
                        />
                        <MetricCell
                          label="Range far"
                          value={`${formatArmoryStat(metrics.rangeFar, 1)} m`}
                        />
                        <MetricCell
                          label="Range max"
                          value={`${formatArmoryStat(metrics.rangeMax, 0)} m`}
                        />
                        <MetricCell label="Magazine" value={formatArmoryStat(metrics.magSize, 0)} />
                        <MetricCell
                          label="Reload"
                          value={`${formatArmoryStat(metrics.reloadTime, 2)} s`}
                        />
                        <MetricCell
                          label="Recoil up / right"
                          value={`${formatArmoryNumber(metrics.recoilUp, 3)} / ${formatArmoryNumber(metrics.recoilRight, 3)}`}
                          hint={`Variance ${formatArmoryNumber(metrics.recoilVariance, 3)}`}
                        />
                        <MetricCell
                          label="Armor damage (near)"
                          value={`${formatArmoryStat(metrics.armorDamageMin, 1)} - ${formatArmoryStat(metrics.armorDamageMax, 1)}`}
                        />
                        <MetricCell
                          label="Armor damage (far)"
                          value={`${formatArmoryStat(metrics.armorDamageMinFar, 1)} - ${formatArmoryStat(metrics.armorDamageMaxFar, 1)}`}
                        />
                        <MetricCell
                          label="Armor DPS"
                          value={formatArmoryStat(metrics.armorDps, 1)}
                          hint="Average armor damage per second including reload"
                        />
                        <MetricCell
                          label="Armor penetration (near)"
                          value={`${formatArmoryNumber(metrics.penNearMin, 2)} - ${formatArmoryNumber(metrics.penNearMax, 2)} mm`}
                        />
                        <MetricCell
                          label="Armor penetration (far)"
                          value={`${formatArmoryNumber(metrics.penFarMin, 2)} - ${formatArmoryNumber(metrics.penFarMax, 2)} mm`}
                        />
                        <MetricCell
                          label="Penetration range"
                          value={`${formatArmoryStat(metrics.penNearRange, 0)} - ${formatArmoryStat(metrics.penFarRange, 0)} m`}
                        />
                        <MetricCell
                          label="Pen / ricochet angle"
                          value={`${formatArmoryStat(metrics.penAngle, 0)}° / ${formatArmoryStat(metrics.ricochetAngle, 0)}°`}
                        />
                        <MetricCell
                          label="Explosion"
                          value={
                            metrics.explosionDamage > 0
                              ? `${formatArmoryStat(metrics.explosionDamage, 1)} dmg / ${formatArmoryStat(metrics.explosionRadius, 2)} m${metrics.explosionKillRadius > 0 ? ` / kill ${formatArmoryStat(metrics.explosionKillRadius, 2)} m` : ""}`
                              : "-"
                          }
                        />
                      </div>

                      <WeaponFalloffCharts points={falloff} palette={palette} showTtk={false} />

                      <div className="grid gap-3 lg:grid-cols-2">
                        <RecoilPatternChart weapon={selectedWeapon} metrics={metrics} palette={palette} />
                        <BulletDropChart
                          velocity={metrics.velocity}
                          rangeFar={metrics.rangeFar}
                          rangeMax={metrics.rangeMax}
                          palette={palette}
                        />
                      </div>
                    </>
                  ) : null}
                </>
              ) : (
                <div className="font-mono text-[10px] tracking-[0.04em] text-[var(--text-muted)] uppercase">
                  This vehicle has no mounted weapons in the WarDatabase.
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="min-w-0">
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle>Upgrades</CardTitle>
                <span className="brut-tag-muted">{upgrades.length} available</span>
              </div>
            </CardHeader>
            <CardContent>
              {upgrades.length > 0 ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  {upgrades.map((upgrade) => {
                    if (!upgrade) return null;
                    return (
                      <div
                        key={upgrade.id}
                        className="border-2 border-[var(--border)] bg-[var(--surface-muted)] p-3"
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <div className="font-mono text-[11px] font-black text-[var(--text)]">
                            {upgrade.displayName}
                          </div>
                          <div className="font-mono text-[9px] text-[var(--text-muted)]">
                            #{upgrade.id}
                          </div>
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                          {upgrade.description || "No localized description."}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[9px] text-[var(--text-muted)] uppercase">
                          <span>
                            Buy:{" "}
                            <span className="font-black text-[var(--text-secondary)]">
                              {formatArmoryPrice(upgrade.buyPrice, "credits")}
                            </span>
                          </span>
                          <span>
                            Gold:{" "}
                            <span className="font-black text-[var(--text-secondary)]">
                              {formatArmoryPrice(upgrade.buyPrice, "gold")}
                            </span>
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="font-mono text-[10px] tracking-[0.04em] text-[var(--text-muted)] uppercase">
                  No upgrades are listed for this vehicle.
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

export function VehiclesView({ palette, embedded = false }: VehiclesViewProps) {
  const query = useQuery({
    queryKey: ["armory"],
    queryFn: ({ signal }) => loadArmory(signal),
    staleTime: Infinity,
    retry: 1,
  });

  if (query.isPending) {
    return <LoadingPanel label="LOADING ARMORY" className="py-14" />;
  }
  if (query.isError || !query.data) {
    return (
      <DataErrorState
        title="Armory unavailable"
        message={
          query.error instanceof Error
            ? query.error.message
            : "Unable to load the armory dataset from the backend."
        }
        onRetry={() => void query.refetch()}
      />
    );
  }
  return <VehiclesContent payload={query.data} palette={palette} embedded={embedded} />;
}
