import { SectionTabs } from "@/components/SectionTabs";
import { Select } from "@/components/ui/select";
import {
  BADGE_TIERS,
  HIT_LOCATIONS,
  badgeTierValue,
  formatArmoryNumber,
  type BadgeKey,
  type BadgeSettings,
  type BadgeTier,
  type BadgeValues,
  type HitLocationKey,
} from "@/lib/armory";

interface ArmoryBadgeControlsProps {
  mode: "weapon" | "vehicle";
  settings: BadgeSettings;
  badgeValues: BadgeValues;
  onChange: (next: BadgeSettings) => void;
}

function tierOptionLabel(
  tier: BadgeTier,
  label: string,
  values: number[],
  suffix: string,
): string {
  if (tier === "none") return label;
  return `${label} (x${formatArmoryNumber(badgeTierValue(values, tier), 2)} ${suffix})`;
}

function BadgeSelect({
  label,
  value,
  values,
  suffix,
  onChange,
}: {
  label: string;
  value: BadgeTier;
  values: number[];
  suffix: string;
  onChange: (value: BadgeTier) => void;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block font-mono text-[9px] font-bold tracking-[0.06em] text-[var(--text-muted)] uppercase">
        {label}
      </span>
      <Select
        value={value}
        onChange={(event) => onChange(event.target.value as BadgeTier)}
        aria-label={label}
      >
        {BADGE_TIERS.map((tier) => (
          <option key={tier.value} value={tier.value}>
            {tierOptionLabel(tier.value, tier.label, values, suffix)}
          </option>
        ))}
      </Select>
    </label>
  );
}

export function ArmoryBadgeControls({
  mode,
  settings,
  badgeValues,
  onChange,
}: ArmoryBadgeControlsProps) {
  const updateBadge = (key: BadgeKey, value: BadgeTier) => {
    onChange({ ...settings, [key]: value });
  };
  const hitLocationOptions = HIT_LOCATIONS.map((location) => ({
    value: location.key,
    label: `${location.label} (x${formatArmoryNumber(location.multiplier, 2)})`,
  }));

  return (
    <div className="space-y-3 border-2 border-[var(--border)] bg-[var(--surface-muted)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-mono text-[10px] font-black tracking-[0.06em] text-[var(--text-secondary)] uppercase">
          Target & badges
        </div>
        <div className="font-mono text-[9px] tracking-[0.04em] text-[var(--text-muted)] uppercase">
          Hitboxes: head x3.58 / torso x1 / arms x0.5 / legs x0.8
        </div>
      </div>
      <div>
        <div className="mb-1 block font-mono text-[9px] font-bold tracking-[0.06em] text-[var(--text-muted)] uppercase">
          Enemy hit location
        </div>
        <SectionTabs
          value={settings.hitLocation}
          options={hitLocationOptions}
          onChange={(value) =>
            onChange({ ...settings, hitLocation: value as HitLocationKey })
          }
          ariaLabel="Enemy hit location"
        />
      </div>
      <label className="flex cursor-pointer items-center gap-2 font-mono text-[10px] font-bold tracking-[0.04em] text-[var(--text-secondary)] uppercase">
        <input
          type="checkbox"
          checked={settings.coneOfFireEnabled}
          onChange={(event) =>
            onChange({ ...settings, coneOfFireEnabled: event.target.checked })
          }
          className="h-3.5 w-3.5 cursor-pointer accent-[var(--accent)]"
        />
        Enable cone of fire in calculations
        <span className="font-medium text-[var(--text-muted)] normal-case">
          (disabled in-game for now, off by default)
        </span>
      </label>
      <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
        <BadgeSelect
          label="Enemy Heavy Set"
          value={settings.heavySet}
          values={badgeValues.heavySet}
          suffix="dmg taken"
          onChange={(value) => updateBadge("heavySet", value)}
        />
        {mode === "vehicle" ? (
          <BadgeSelect
            label="Gunner Badge"
            value={settings.gunner}
            values={badgeValues.gunner}
            suffix="reload"
            onChange={(value) => updateBadge("gunner", value)}
          />
        ) : (
          <BadgeSelect
            label="Fast Reload Badge"
            value={settings.fastReload}
            values={badgeValues.fastReload}
            suffix="reload"
            onChange={(value) => updateBadge("fastReload", value)}
          />
        )}
        <BadgeSelect
          label="Iron Fist / Infantry First"
          value={settings.vehicleDamage}
          values={badgeValues.vehicleDamage}
          suffix="armor dmg"
          onChange={(value) => updateBadge("vehicleDamage", value)}
        />
        <BadgeSelect
          label="Grenadier Badge"
          value={settings.grenadier}
          values={badgeValues.grenadier}
          suffix="explosion"
          onChange={(value) => updateBadge("grenadier", value)}
        />
      </div>
    </div>
  );
}
