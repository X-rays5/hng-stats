export const WAR_SECTIONS = [
  { value: "overview", label: "Overview" },
  { value: "map", label: "Map" },
  { value: "trends", label: "Trends" },
  { value: "history", label: "History" },
  { value: "logistics", label: "Army" },
] as const;

export type WarSection = (typeof WAR_SECTIONS)[number]["value"];

export function isWarSection(value: string): value is WarSection {
  return WAR_SECTIONS.some((section) => section.value === value);
}

export function warSectionFromLocation(): WarSection {
  if (typeof window === "undefined") return "overview";
  const segments = window.location.pathname.replace(/^\/+|\/+$/g, "").split("/");
  if (segments[0]?.toLowerCase() === "war" && segments[1]) {
    const candidate = segments[1].toLowerCase();
    if (isWarSection(candidate)) return candidate;
  }
  return "overview";
}
