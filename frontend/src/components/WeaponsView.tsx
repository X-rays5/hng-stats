import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Table, TBody, TD, TH, THead, TR, TableWrap } from "@/components/ui/table";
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
  fireIntervalMs,
  formatArmoryNumber,
  formatArmoryPrice,
  formatArmoryStat,
  formatDropDistance,
  formatMaintenanceDuration,
  loadArmory,
  MODIFIER_SLOTS,
  modifiersForSlot,
  weaponFalloffCurve,
  type ArmoryAmmo,
  type ArmoryModifier,
  type ArmoryPayload,
  type ArmoryWeapon,
  type BadgeSettings,
  type ModifierSelection,
  type ModifierSlotKey,
  type WeaponMetrics,
} from "@/lib/armory";
import type { Palette } from "@/lib/colors";
import { FACTIONS, factionColor } from "@/lib/stats";
import { cn } from "@/lib/utils";

interface WeaponsViewProps {
  palette: Palette;
  embedded?: boolean;
}

type SortMode = "catalogue" | "name" | "damage" | "dps" | "rpm" | "range" | "cost";

function colorForFaction(palette: Palette, factionTemplateId: number): string {
  const faction = FACTIONS.find((entry) => entry.templateId === factionTemplateId);
  return faction ? factionColor(palette, faction.key) : palette.neutral;
}

function defaultMetrics(
  weapon: ArmoryWeapon,
  index: ReturnType<typeof buildArmoryIndex>,
): WeaponMetrics {
  const ammo = weapon.defaultAmmoId ? (index.ammoById.get(weapon.defaultAmmoId) ?? null) : null;
  return computeWeaponMetrics(weapon, ammo, {}, index);
}

function modifierEffectSummary(modifier: ArmoryModifier): string {
  const pieces: string[] = [];
  const addMultiplier = (label: string, value: number) => {
    if (Number.isFinite(value) && value > 0 && Math.abs(value - 1) > 0.0001) {
      pieces.push(`${label} x${formatArmoryNumber(value, 3)}`);
    }
  };
  addMultiplier("Dmg", modifier.damage);
  addMultiplier("Dmg far", modifier.damageFar);
  addMultiplier("Range", modifier.rangeNear);
  addMultiplier("Range far", modifier.rangeFar);
  addMultiplier("Recoil up", modifier.cameraRecoilUp);
  addMultiplier("Recoil right", modifier.cameraRecoilRight);
  addMultiplier("Recoil time", modifier.recoilTime);
  addMultiplier("Chamber", modifier.chamberTime);
  addMultiplier("Cone", modifier.coneStandMode);
  if (modifier.sightMagnification > 1.01) {
    pieces.push(`Scope x${formatArmoryNumber(modifier.sightMagnification, 1)}`);
  }
  return pieces.length > 0 ? pieces.join(" · ") : "No stat multiplier change";
}

function MetricCell({ label, value, hint }: { label: string; value: string; hint?: string }) {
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

function formatStatValue(value: string | number | boolean): string {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return formatArmoryNumber(value, 6);
  return value;
}

function isWeaponMatch(weapon: ArmoryWeapon, query: string): boolean {
  if (!query) return true;
  return [
    weapon.displayName,
    weapon.name,
    weapon.shortName,
    weapon.description,
    weapon.category,
    weapon.slot,
    weapon.factionName,
    weapon.factionTag,
  ]
    .join(" ")
    .toLowerCase()
    .includes(query);
}

function WeaponsContent({
  payload,
  palette,
  embedded = false,
}: {
  payload: ArmoryPayload;
  palette: Palette;
  embedded?: boolean;
}) {
  const catalogue = payload.weapons;
  const index = useMemo(() => buildArmoryIndex(payload), [payload]);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [factionFilter, setFactionFilter] = useState("all");
  const [sortMode, setSortMode] = useState<SortMode>("catalogue");
  const initialWeapon = catalogue.weapons.find((weapon) => weapon.id === 5) ?? catalogue.weapons[0];
  const [selectedWeaponId, setSelectedWeaponId] = useState<number>(initialWeapon?.id ?? 0);
  const selectedWeapon =
    catalogue.weapons.find((weapon) => weapon.id === selectedWeaponId) ?? initialWeapon ?? null;
  const [ammoId, setAmmoId] = useState<number | null>(
    selectedWeapon?.defaultAmmoId ?? selectedWeapon?.ammoIds[0] ?? null,
  );
  const [modifierSelection, setModifierSelection] = useState<ModifierSelection>({});
  const [badgeSettings, setBadgeSettings] = useState<BadgeSettings>(DEFAULT_BADGE_SETTINGS);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!selectedWeapon) return;
    setAmmoId(selectedWeapon.defaultAmmoId ?? selectedWeapon.ammoIds[0] ?? null);
    setModifierSelection({});
  }, [selectedWeapon]);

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
  }, [selectedWeaponId]);

  const categoryOrder = useMemo(
    () => new Map(catalogue.categories.map((category, position) => [category.id, position])),
    [catalogue.categories],
  );
  const defaultMetricsByWeapon = useMemo(
    () =>
      new Map(
        catalogue.weapons.map((weapon) => [weapon.id, defaultMetrics(weapon, index)] as const),
      ),
    [catalogue.weapons, index],
  );

  const filteredWeapons = useMemo(() => {
    const query = search.trim().toLowerCase();
    const filtered = catalogue.weapons.filter((weapon) => {
      if (categoryFilter !== "all" && weapon.categoryId !== Number(categoryFilter)) return false;
      if (factionFilter !== "all" && weapon.factionTemplateId !== Number(factionFilter)) {
        return false;
      }
      return isWeaponMatch(weapon, query);
    });
    const sorted = [...filtered];
    const metric = (weapon: ArmoryWeapon) => defaultMetricsByWeapon.get(weapon.id);
    sorted.sort((left, right) => {
      if (sortMode === "name") return left.displayName.localeCompare(right.displayName);
      if (sortMode === "damage") {
        return (metric(right)?.damage ?? 0) - (metric(left)?.damage ?? 0);
      }
      if (sortMode === "dps") {
        return (metric(right)?.dps ?? 0) - (metric(left)?.dps ?? 0);
      }
      if (sortMode === "rpm") {
        return (metric(right)?.rpm ?? 0) - (metric(left)?.rpm ?? 0);
      }
      if (sortMode === "range") {
        return (metric(right)?.rangeMax ?? 0) - (metric(left)?.rangeMax ?? 0);
      }
      if (sortMode === "cost") {
        return (left.buyPrice?.credits ?? 0) - (right.buyPrice?.credits ?? 0);
      }
      return (
        (categoryOrder.get(left.categoryId) ?? 99) - (categoryOrder.get(right.categoryId) ?? 99) ||
        left.displayName.localeCompare(right.displayName)
      );
    });
    return sorted;
  }, [
    catalogue.weapons,
    categoryFilter,
    categoryOrder,
    defaultMetricsByWeapon,
    factionFilter,
    search,
    sortMode,
  ]);

  const ammo = ammoId ? (index.ammoById.get(ammoId) ?? null) : null;
  const metrics = useMemo(
    () =>
      selectedWeapon
        ? computeWeaponMetrics(selectedWeapon, ammo, modifierSelection, index, badgeSettings)
        : null,
    [ammo, badgeSettings, index, modifierSelection, selectedWeapon],
  );
  const falloff = useMemo(() => (metrics ? weaponFalloffCurve(metrics) : []), [metrics]);
  const ammoOptions = useMemo(
    () =>
      (selectedWeapon?.ammoIds ?? [])
        .map((id) => index.ammoById.get(id))
        .filter((entry): entry is ArmoryAmmo => Boolean(entry)),
    [index, selectedWeapon],
  );
  const modifierOptionsBySlot = useMemo(() => {
    if (!selectedWeapon) {
      return MODIFIER_SLOTS.map((slot) => ({ ...slot, options: [] as ArmoryModifier[] }));
    }
    return MODIFIER_SLOTS.map((slot) => ({
      ...slot,
      options: modifiersForSlot(selectedWeapon, index, slot.slot),
    }));
  }, [index, selectedWeapon]);

  const selectWeapon = (weaponId: number) => {
    setSelectedWeaponId(weaponId);
  };

  if (!selectedWeapon || !metrics) {
    return (
      <div className={cn("space-y-4 sm:space-y-5", !embedded && "hng-page")}>
        {!embedded ? (
          <PageHeader
            eyebrow="Game files // Armory catalogue"
            title="Weapons & Equipment"
            description="Infantry weapons, ammunition, and modifications parsed from the game's WarDatabase and Pricing tables."
          />
        ) : null}
        <EmptyState
          title="No weapons available"
          description="The armory dataset did not contain any infantry weapons."
        />
      </div>
    );
  }

  const rawStatsEntries = Object.entries(selectedWeapon.stats);
  const selectedFactionColor = colorForFaction(palette, selectedWeapon.factionTemplateId);
  const passiveGear = selectedWeapon.categoryId === 4 || selectedWeapon.categoryId === 10;
  const showAmmoSelect = ammoOptions.length > 1;
  const showModifiers = selectedWeapon.modifierIds.length > 0;
  const activeModifierSlots = modifierOptionsBySlot.filter((slot) => slot.options.length > 0);

  return (
    <div className={cn("space-y-4 sm:space-y-5", !embedded && "hng-page")}>
      {!embedded ? (
        <PageHeader
          eyebrow="Game files // Armory catalogue"
          title="Weapons & Equipment"
          description="Infantry weapons, ammunition, and modifications parsed from the game's WarDatabase, Pricing, and localization files. Every number is computed from raw game parameters, including loadout modifiers, damage falloff, time-to-kill, and wear costs."
        />
      ) : null}

      <Alert>
        <span className="font-black">GAME FILES // ARMORY</span>
        <span className="ml-2 font-medium normal-case tracking-normal">
          Weapon statistics, ammunition, modifications, badge values, and Gold/Credit prices are
          downloaded dynamically from the game's WarDatabase and Pricing tables. The calculator
          applies the selected hit location, badge, ammo, and modifier multipliers locally; TTK
          assumes a 100 HP target using the chosen hit location and Enemy Heavy Set.
        </span>
      </Alert>

      <StatGrid className="grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Weapons & equipment"
          value={String(catalogue.weapons.length)}
          sublabel="Infantry, sidearm, and gear templates"
          markColor={palette.accent}
        />
        <StatCard
          label="Ammunition types"
          value={String(catalogue.ammo.length)}
          sublabel="Compatible rounds referenced by weapons"
          markColor={palette.success}
        />
        <StatCard
          label="Modifications"
          value={String(catalogue.modifiers.length)}
          sublabel="Barrel, internal, sight, and trigger mods"
          markColor={palette.warning}
        />
        <StatCard
          label="Categories"
          value={String(catalogue.categories.length)}
          sublabel="Rifle, SMG, LMG, AT, gear, and more"
          markColor={palette.neutral}
        />
      </StatGrid>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        <Card className="min-w-0 self-start">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>Weapon catalogue</CardTitle>
              <span className="brut-tag-muted">
                {filteredWeapons.length} / {catalogue.weapons.length}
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
                placeholder="Search weapons..."
                aria-label="Search weapons"
                className="pl-8"
              />
            </div>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-1">
              <Select
                value={categoryFilter}
                onChange={(event) => setCategoryFilter(event.target.value)}
                aria-label="Filter by category"
              >
                <option value="all">Category: All ({catalogue.weapons.length})</option>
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
                aria-label="Sort weapons"
              >
                <option value="catalogue">Sort: Catalogue</option>
                <option value="name">Sort: Name</option>
                <option value="damage">Sort: Damage</option>
                <option value="dps">Sort: DPS</option>
                <option value="rpm">Sort: Rate of fire</option>
                <option value="range">Sort: Max range</option>
                <option value="cost">Sort: Purchase cost</option>
              </Select>
            </div>
            {filteredWeapons.length > 0 ? (
              <div
                ref={listRef}
                className="max-h-[560px] space-y-1 overflow-y-auto border-2 border-[var(--border)] bg-[var(--surface)] p-1 xl:max-h-[720px]"
              >
                {filteredWeapons.map((weapon) => {
                  const weaponMetrics = defaultMetricsByWeapon.get(weapon.id);
                  const active = weapon.id === selectedWeapon.id;
                  const accent = colorForFaction(palette, weapon.factionTemplateId);
                  const passive = weapon.categoryId === 4 || weapon.categoryId === 10;
                  return (
                    <button
                      key={weapon.id}
                      type="button"
                      onClick={() => selectWeapon(weapon.id)}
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
                          {weapon.displayName}
                        </span>
                        <span className="mt-0.5 block truncate font-mono text-[9px] tracking-[0.04em] text-[var(--text-muted)] uppercase">
                          {weapon.category} // {weapon.factionTag || "ALL"}
                        </span>
                      </span>
                      <span className="shrink-0 text-right font-mono text-[9px] leading-tight text-[var(--text-secondary)] tabular-nums">
                        <span className="block font-black text-[var(--text)]">
                          {weaponMetrics?.damage ?? "-"} dmg
                        </span>
                        {!passive ? (
                          <span className="block">
                            {formatArmoryStat(weaponMetrics?.rpm ?? 0, 0)} rpm
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <EmptyState
                title="No weapons match"
                description="Try a different category, faction, or search term."
              />
            )}
          </CardContent>
        </Card>

        <div className="min-w-0 space-y-4">
          <Card className="min-w-0 overflow-hidden">
            <div
              className="h-1.5 w-full"
              style={{ backgroundColor: selectedFactionColor }}
              aria-hidden="true"
            />
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <CardTitle className="text-[16px] sm:text-[19px]">
                    {selectedWeapon.displayName}
                  </CardTitle>
                  <div className="mt-1 font-mono text-[10px] tracking-[0.04em] text-[var(--text-muted)]">
                    {selectedWeapon.name} // #{selectedWeapon.id}
                    {selectedWeapon.shortName !== selectedWeapon.displayName
                      ? ` // ${selectedWeapon.shortName}`
                      : ""}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="brut-tag-muted">{selectedWeapon.category}</span>
                  <span className="brut-tag-muted">{selectedWeapon.slot}</span>
                  <span className="brut-tag-muted">{selectedWeapon.factionTag || "Neutral"}</span>
                </div>
              </div>
              <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                {selectedWeapon.description || "No localized description in the game text files."}
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-px border-2 border-[var(--border-hard)] bg-[var(--border-hard)] sm:grid-cols-4">
                <MetricCell
                  label="Buy (Credits)"
                  value={formatArmoryPrice(selectedWeapon.buyPrice, "credits")}
                  hint="Pricing table: weapontemplate"
                />
                <MetricCell
                  label="Buy (Gold)"
                  value={formatArmoryPrice(selectedWeapon.buyPrice, "gold")}
                  hint="Pricing table: weapontemplate"
                />
                <MetricCell
                  label="Full repair (Credits)"
                  value={formatArmoryPrice(selectedWeapon.repairPrice, "credits")}
                  hint="Pricing table: WeaponMaxConditionRepair"
                />
                <MetricCell
                  label="Full repair (Gold)"
                  value={formatArmoryPrice(selectedWeapon.repairPrice, "gold")}
                  hint="Pricing table: WeaponMaxConditionRepair"
                />
              </div>

              {!passiveGear ? (
                <>
                  <div className="space-y-3 border-2 border-[var(--border)] bg-[var(--surface-muted)] p-3">
                    <div className="font-mono text-[10px] font-black tracking-[0.06em] text-[var(--text-secondary)] uppercase">
                      Loadout // ammunition and modifications
                    </div>
                    {showAmmoSelect ? (
                      <label className="block max-w-sm min-w-0">
                        <span className="mb-1 block font-mono text-[9px] font-bold tracking-[0.06em] text-[var(--text-muted)] uppercase">
                          Ammunition
                        </span>
                        <Select
                          value={ammoId ?? ""}
                          onChange={(event) => {
                            const next = Number(event.target.value);
                            setAmmoId(Number.isFinite(next) && next > 0 ? next : null);
                          }}
                          aria-label="Select ammunition"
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
                    ) : null}
                    {ammo ? (
                      <div
                        className={cn(
                          "grid gap-2 font-mono text-[10px] text-[var(--text-secondary)] sm:grid-cols-2 lg:grid-cols-4",
                          showAmmoSelect && "border-t-2 border-[var(--border)] pt-3",
                        )}
                      >
                        <div>
                          <span className="font-black text-[var(--text-muted)]">AMMO:</span>{" "}
                          {ammo.displayName}
                        </div>
                        <div>
                          <span className="font-black text-[var(--text-muted)]">RAW DMG:</span>{" "}
                          {formatArmoryNumber(ammo.damage, 2)} /{" "}
                          {formatArmoryNumber(ammo.damageFar, 2)}
                        </div>
                        <div>
                          <span className="font-black text-[var(--text-muted)]">SPEED:</span>{" "}
                          {formatArmoryStat(ammo.speed, 1)} m/s
                        </div>
                        <div>
                          <span className="font-black text-[var(--text-muted)]">BUY:</span>{" "}
                          {formatArmoryPrice(ammo.buyPrice, "credits")} //{" "}
                          {formatArmoryPrice(ammo.buyPrice, "gold")}
                        </div>
                      </div>
                    ) : null}
                    {showModifiers ? (
                      <div className="space-y-2 border-t-2 border-[var(--border)] pt-3">
                        <div className="font-mono text-[9px] font-bold tracking-[0.06em] text-[var(--text-muted)] uppercase">
                          Modifications
                        </div>
                        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                          {activeModifierSlots.map((slot) => {
                            const key = slot.key as ModifierSlotKey;
                            const selectedId = modifierSelection[key] ?? null;
                            return (
                              <div
                                key={slot.key}
                                className="min-w-0 border-2 border-[var(--border)] bg-[var(--surface)]"
                              >
                                <div className="border-b-2 border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 font-mono text-[10px] font-black tracking-[0.06em] text-[var(--text-secondary)] uppercase">
                                  {slot.label}
                                </div>
                                <div className="space-y-1 p-2">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setModifierSelection((current) => ({
                                        ...current,
                                        [key]: null,
                                      }))
                                    }
                                    aria-pressed={selectedId === null}
                                    className={cn(
                                      "block w-full cursor-pointer border-2 px-2 py-1.5 text-left font-mono text-[10px] font-bold transition-colors",
                                      selectedId === null
                                        ? "border-[var(--border-hard)] bg-[var(--surface-muted)] text-[var(--text)]"
                                        : "border-transparent text-[var(--text-secondary)] hover:border-[var(--border)]",
                                    )}
                                  >
                                    Stock
                                  </button>
                                  {slot.options.map((modifier) => {
                                    const active = selectedId === modifier.id;
                                    return (
                                      <button
                                        key={modifier.id}
                                        type="button"
                                        onClick={() =>
                                          setModifierSelection((current) => ({
                                            ...current,
                                            [key]: active ? null : modifier.id,
                                          }))
                                        }
                                        aria-pressed={active}
                                        className={cn(
                                          "block w-full cursor-pointer border-2 px-2 py-1.5 text-left transition-colors",
                                          active
                                            ? "border-[var(--border-hard)] bg-[var(--surface-muted)] shadow-[2px_2px_0_var(--shadow-hard)]"
                                            : "border-transparent hover:border-[var(--border)] hover:bg-[var(--surface-muted)]",
                                        )}
                                      >
                                        <span className="block font-mono text-[10px] font-black text-[var(--text)]">
                                          {modifier.displayName}
                                        </span>
                                        <span className="mt-0.5 block font-mono text-[9px] leading-snug text-[var(--text-muted)]">
                                          {modifierEffectSummary(modifier)}
                                        </span>
                                        <span className="mt-0.5 block font-mono text-[9px] text-[var(--text-secondary)]">
                                          {formatArmoryPrice(modifier.buyPrice, "credits")} //{" "}
                                          {formatArmoryPrice(modifier.buyPrice, "gold")}
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}
                  </div>

                  <ArmoryBadgeControls
                    mode="weapon"
                    settings={badgeSettings}
                    badgeValues={index.badgeValues}
                    onChange={setBadgeSettings}
                  />

                  <div className="grid grid-cols-2 gap-px border-2 border-[var(--border-hard)] bg-[var(--border-hard)] sm:grid-cols-4">
                    <MetricCell
                      label="Damage (near)"
                      value={formatArmoryStat(metrics.damage, 0)}
                      hint={`Raw ${formatArmoryNumber(metrics.rawDamage, 3)}`}
                    />
                    <MetricCell
                      label="Damage (far)"
                      value={formatArmoryStat(metrics.damageFar, 0)}
                      hint={`Raw ${formatArmoryNumber(metrics.rawDamageFar, 3)}`}
                    />
                    <MetricCell
                      label="Damage / magazine"
                      value={formatArmoryStat(metrics.damagePerMagazine, 0)}
                    />
                    <MetricCell
                      label="Damage / magazine (far)"
                      value={formatArmoryStat(metrics.damagePerMagazineFar, 0)}
                    />
                    <MetricCell label="DPS (near)" value={formatArmoryStat(metrics.dps, 1)} />
                    <MetricCell label="DPS (far)" value={formatArmoryStat(metrics.dpsFar, 1)} />
                    <MetricCell
                      label="Rate of fire"
                      value={`${formatArmoryStat(metrics.rpm, 1)} RPM`}
                    />
                    <MetricCell
                      label="Shot interval"
                      value={`${formatArmoryStat(fireIntervalMs(metrics), 0)} ms`}
                    />
                    <MetricCell
                      label="Hits to kill"
                      value={String(metrics.hitsToKill || "-")}
                      hint="100 HP target // selected hit location + Heavy Set"
                    />
                    <MetricCell
                      label="Hits to kill (far)"
                      value={String(metrics.hitsToKillFar || "-")}
                      hint="100 HP target // selected hit location + Heavy Set"
                    />
                    <MetricCell
                      label="Time to kill"
                      value={metrics.ttkMs > 0 ? `${formatArmoryStat(metrics.ttkMs, 0)} ms` : "-"}
                    />
                    <MetricCell
                      label="Time to kill (far)"
                      value={
                        metrics.ttkFarMs > 0 ? `${formatArmoryStat(metrics.ttkFarMs, 0)} ms` : "-"
                      }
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
                      label="Equip / swap"
                      value={`${formatArmoryStat(metrics.equipTime, 2)} s`}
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
                      hint="Half-cone radius using effective cone of fire"
                    />
                    <MetricCell
                      label="Cone bloom / shot"
                      value={formatArmoryNumber(metrics.coneBloom, 2)}
                    />
                    <MetricCell
                      label="Turn penalty"
                      value={formatArmoryNumber(metrics.turnPenalty, 2)}
                    />
                    <MetricCell
                      label="Sway stand / crouch / prone"
                      value={`${formatArmoryNumber(metrics.swayStand, 2)} / ${formatArmoryNumber(metrics.swayCrouch, 2)} / ${formatArmoryNumber(metrics.swayProne, 2)}`}
                    />
                    <MetricCell
                      label="Sway speed / fatigue"
                      value={`${formatArmoryNumber(metrics.swaySpeed, 2)} / ${formatArmoryNumber(metrics.swayFatigue, 2)}`}
                      hint={`Cone recovery ${formatArmoryNumber(metrics.coneRecovery, 2)}`}
                    />
                    <MetricCell
                      label="Recoil up / right"
                      value={`${formatArmoryNumber(metrics.recoilUp, 3)} / ${formatArmoryNumber(metrics.recoilRight, 3)}`}
                      hint={`Signed right ${formatArmoryNumber(metrics.recoilRightSigned, 3)}`}
                    />
                    <MetricCell
                      label="Recoil variance"
                      value={formatArmoryNumber(metrics.recoilVariance, 3)}
                    />
                    <MetricCell label="Fire modes" value={metrics.fireModes} />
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
                      label="Cost / shot"
                      value={`${formatArmoryNumber(metrics.costPerShotCredits, 3)} Cr / ${formatArmoryNumber(metrics.costPerShotGold, 4)} G`}
                      hint="Weapon + ammo + selected mod wear"
                    />
                    <MetricCell
                      label="Cost / magazine"
                      value={`${formatArmoryNumber(metrics.costPerMagazineCredits, 2)} Cr / ${formatArmoryNumber(metrics.costPerMagazineGold, 4)} G`}
                    />
                    <MetricCell
                      label="Cost to buy loadout"
                      value={`${formatArmoryStat(metrics.totalBuyCredits, 0)} Cr / ${formatArmoryStat(metrics.totalBuyGold, 0)} G`}
                      hint="Weapon + non-default ammo + selected mods"
                    />
                    <MetricCell
                      label="Field maintenance"
                      value={formatMaintenanceDuration(metrics.fieldMaintenanceSeconds)}
                      hint="Deploy pool cost / 4 per death; mods and ammo included"
                    />
                    <MetricCell
                      label="Equipment points"
                      value={String(selectedWeapon.stats.equipmentPointsCost)}
                    />
                    {metrics.explosionDamage > 0 ? (
                      <MetricCell
                        label="Explosion"
                        value={`${formatArmoryStat(metrics.explosionDamage, 1)} dmg / ${formatArmoryStat(metrics.explosionRadius, 2)} m${metrics.explosionKillRadius > 0 ? ` / kill ${formatArmoryStat(metrics.explosionKillRadius, 2)} m` : ""}`}
                      />
                    ) : null}
                  </div>

                  <WeaponFalloffCharts points={falloff} palette={palette} />

                  <div className="grid gap-3 lg:grid-cols-2">
                    <RecoilPatternChart
                      weapon={selectedWeapon}
                      metrics={metrics}
                      palette={palette}
                    />
                    <BulletDropChart
                      velocity={metrics.velocity}
                      rangeFar={metrics.rangeFar}
                      rangeMax={metrics.rangeMax}
                      palette={palette}
                    />
                  </div>
                </>
              ) : (
                <div className="grid grid-cols-2 gap-px border-2 border-[var(--border-hard)] bg-[var(--border-hard)] sm:grid-cols-4">
                  <MetricCell
                    label="Damage (near)"
                    value={formatArmoryStat(metrics.damage, 0)}
                    hint={`Raw ${formatArmoryNumber(metrics.rawDamage, 3)}`}
                  />
                  <MetricCell
                    label="Damage (far)"
                    value={formatArmoryStat(metrics.damageFar, 0)}
                    hint={`Raw ${formatArmoryNumber(metrics.rawDamageFar, 3)}`}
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
                    label="Equip / swap"
                    value={`${formatArmoryStat(metrics.equipTime, 2)} s`}
                  />
                  <MetricCell
                    label="Equipment points"
                    value={String(selectedWeapon.stats.equipmentPointsCost)}
                  />
                  <MetricCell
                    label="Deploy pool cost"
                    value={formatArmoryStat(selectedWeapon.stats.deployPoolCost, 0)}
                  />
                  <MetricCell
                    label="Max condition"
                    value={formatArmoryNumber(selectedWeapon.stats.maxCondition, 2)}
                  />
                </div>
              )}
            </CardContent>
          </Card>

          {!passiveGear && ammoOptions.length > 1 ? (
            <Card className="min-w-0">
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle>Compatible ammunition</CardTitle>
                  <span className="brut-tag-muted">{ammoOptions.length} rounds</span>
                </div>
              </CardHeader>
              <CardContent className="p-0">
                <TableWrap>
                  <Table>
                    <THead>
                      <TR>
                        <TH>Ammo</TH>
                        <TH>Damage</TH>
                        <TH>Damage far</TH>
                        <TH>Velocity</TH>
                        <TH>Range near / far / max</TH>
                        <TH>Armor dmg near</TH>
                        <TH>Armor dmg far</TH>
                        <TH>Buy</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {ammoOptions.map((option) => {
                        const active = option.id === ammo?.id;
                        return (
                          <TR
                            key={option.id}
                            className={cn(active ? "bg-[var(--surface-muted)]" : undefined)}
                          >
                            <TD>
                              <button
                                type="button"
                                onClick={() => setAmmoId(option.id)}
                                className={cn(
                                  "cursor-pointer text-left font-mono text-[10px] font-black uppercase underline-offset-2 hover:underline",
                                  active ? "text-[var(--accent)]" : "text-[var(--text)]",
                                )}
                              >
                                {option.displayName}
                              </button>
                              {option.id === selectedWeapon.defaultAmmoId ? (
                                <span className="ml-1 font-mono text-[9px] text-[var(--text-muted)]">
                                  default
                                </span>
                              ) : null}
                            </TD>
                            <TD className="font-mono tabular-nums">
                              {formatArmoryNumber(option.damage, 1)}
                            </TD>
                            <TD className="font-mono tabular-nums">
                              {formatArmoryNumber(option.damageFar, 1)}
                            </TD>
                            <TD className="font-mono tabular-nums">
                              {formatArmoryStat(option.speed, 1)} m/s
                            </TD>
                            <TD className="font-mono tabular-nums">
                              {formatArmoryStat(option.rangeNear, 1)} /{" "}
                              {formatArmoryStat(option.rangeFar, 1)} /{" "}
                              {formatArmoryStat(option.rangeMax, 0)} m
                            </TD>
                            <TD className="font-mono tabular-nums">
                              {formatArmoryNumber(option.armorMinDamage, 1)} -{" "}
                              {formatArmoryNumber(option.armorMaxDamage, 1)}
                            </TD>
                            <TD className="font-mono tabular-nums">
                              {formatArmoryNumber(
                                option.armorMinDamage * option.armorDamageFarPercent,
                                1,
                              )}{" "}
                              -{" "}
                              {formatArmoryNumber(
                                option.armorMaxDamage * option.armorDamageFarPercent,
                                1,
                              )}
                            </TD>
                            <TD className="font-mono text-[10px] tabular-nums">
                              {formatArmoryPrice(option.buyPrice, "credits")}
                              <br />
                              {formatArmoryPrice(option.buyPrice, "gold")}
                            </TD>
                          </TR>
                        );
                      })}
                    </TBody>
                  </Table>
                </TableWrap>
              </CardContent>
            </Card>
          ) : null}

          <details className="border-2 border-[var(--border)] bg-[var(--surface-muted)]">
            <summary className="cursor-pointer px-3 py-2 font-mono text-[10px] font-bold tracking-[0.05em] text-[var(--text-secondary)] uppercase">
              WarDatabase weapontemplate stats // {rawStatsEntries.length} fields
            </summary>
            <div className="grid gap-1.5 border-t-2 border-[var(--border)] p-3 sm:grid-cols-2 lg:grid-cols-3">
              {rawStatsEntries.map(([key, value]) => (
                <div
                  key={key}
                  className="flex items-baseline justify-between gap-2 border border-[var(--border)] bg-[var(--surface)] px-2 py-1 font-mono text-[10px]"
                >
                  <span className="font-bold text-[var(--text-muted)]">{key}</span>
                  <span className="break-all text-right text-[var(--text-secondary)]">
                    {formatStatValue(value)}
                  </span>
                </div>
              ))}
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}

export function WeaponsView({ palette, embedded = false }: WeaponsViewProps) {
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
  return <WeaponsContent payload={query.data} palette={palette} embedded={embedded} />;
}
