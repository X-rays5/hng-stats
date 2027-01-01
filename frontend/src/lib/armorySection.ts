export const ARMORY_SECTIONS = [
  { value: "weapons", label: "Weapons", path: "/weapons" },
  { value: "vehicles", label: "Vehicles", path: "/vehicles" },
  { value: "assault-teams", label: "Assault Teams", path: "/assault-teams" },
] as const;

export type ArmorySection = (typeof ARMORY_SECTIONS)[number]["value"];

export const ARMORY_SECTION_STORAGE_KEY = "hng-stats-armory-section";

export function isArmorySection(value: string): value is ArmorySection {
  return ARMORY_SECTIONS.some((section) => section.value === value);
}

export function armoryPathForSection(section: ArmorySection): string {
  return ARMORY_SECTIONS.find((entry) => entry.value === section)?.path ?? "/weapons";
}

export function armorySectionFromLocation(): ArmorySection | null {
  if (typeof window === "undefined") return null;
  const segments = window.location.pathname.replace(/^\/+|\/+$/g, "").split("/");
  const first = segments[0]?.toLowerCase() ?? "";
  if (isArmorySection(first)) return first;
  if (first === "armory" && segments[1]) {
    const nested = segments[1].toLowerCase();
    if (isArmorySection(nested)) return nested;
  }
  return null;
}

export function isArmoryPath(pathname: string): boolean {
  const first =
    pathname
      .replace(/^\/+|\/+$/g, "")
      .split("/")[0]
      ?.toLowerCase() ?? "";
  return first === "armory" || isArmorySection(first);
}

export function readStoredArmorySection(): ArmorySection | null {
  if (typeof window === "undefined") return null;
  try {
    const value = localStorage.getItem(ARMORY_SECTION_STORAGE_KEY);
    return value && isArmorySection(value) ? value : null;
  } catch {
    return null;
  }
}
