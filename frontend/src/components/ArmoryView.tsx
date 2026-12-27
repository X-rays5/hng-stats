import { AssaultTeamsView } from "@/components/AssaultTeamsView";
import { PageHeader } from "@/components/PageHeader";
import { SectionTabs } from "@/components/SectionTabs";
import { VehiclesView } from "@/components/VehiclesView";
import { WeaponsView } from "@/components/WeaponsView";
import {
  ARMORY_SECTIONS,
  ARMORY_SECTION_STORAGE_KEY,
  armoryPathForSection,
  type ArmorySection,
} from "@/lib/armorySection";
import type { Palette } from "@/lib/colors";

interface ArmoryViewProps {
  palette: Palette;
  section: ArmorySection;
  onSectionChange: (section: ArmorySection) => void;
}

const SECTION_CONTENT: Record<
  ArmorySection,
  { eyebrow: string; title: string; description: string }
> = {
  weapons: {
    eyebrow: "Game files // Armory catalogue",
    title: "Weapons & Equipment",
    description:
      "Infantry weapons, ammunition, and modifications parsed from the game's WarDatabase, Pricing, and localization files. Every number is computed from raw game parameters, including loadout modifiers, damage falloff, time-to-kill, and wear costs.",
  },
  vehicles: {
    eyebrow: "Game files // Armory catalogue",
    title: "Vehicles",
    description:
      "Vehicles and their mounted weapons parsed from the game's WarDatabase, Pricing, and localization files. Compare durability, mobility, purchase and repair costs, weapon loadouts, and upgrades.",
  },
  "assault-teams": {
    eyebrow: "War Database // Assault team catalogue",
    title: "Assault Teams",
    description:
      "Every assault-team type from the game's WarDatabase, grouped across all factions: level, speed, vision, command points, attack/transport radius, server Warfund and Gold buy/resupply costs, victory and participation bonuses, personnel and vehicle counts, composition, upgrade links, and raw template fields.",
  },
};

export function ArmoryView({ palette, section, onSectionChange }: ArmoryViewProps) {
  const content = SECTION_CONTENT[section];
  const selectSection = (next: ArmorySection) => {
    if (next === section) return;
    onSectionChange(next);
    try {
      localStorage.setItem(ARMORY_SECTION_STORAGE_KEY, next);
    } catch {
      // ignore
    }
    const target = armoryPathForSection(next);
    if (window.location.pathname !== target) {
      window.history.pushState(null, "", target + window.location.search + window.location.hash);
    }
  };

  return (
    <div className="hng-page space-y-4 sm:space-y-5">
      <PageHeader
        eyebrow={content.eyebrow}
        title={content.title}
        description={content.description}
      />

      <SectionTabs
        value={section}
        options={ARMORY_SECTIONS.map((entry) => ({
          value: entry.value,
          label: entry.label,
        }))}
        onChange={selectSection}
        ariaLabel="Armory sections"
      />

      <div key={section} className="hng-view-enter">
        {section === "weapons" ? (
          <WeaponsView palette={palette} embedded />
        ) : section === "vehicles" ? (
          <VehiclesView palette={palette} embedded />
        ) : (
          <AssaultTeamsView palette={palette} embedded />
        )}
      </div>
    </div>
  );
}
