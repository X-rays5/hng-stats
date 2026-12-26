export type Theme = "light" | "dark";

export interface Palette {
  bg: string;
  surface: string;
  surfaceMuted: string;
  border: string;
  borderStrong: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  success: string;
  warning: string;
  error: string;
  us: string;
  de: string;
  su: string;
  neutral: string;
  neutralSoft: string;
  grid: string;
  tooltipBg: string;
  tooltipBorder: string;
}

/**
 * Chart colours mirror the CSS tokens in index.css. Faction colours (US/DE/SU)
 * are fixed game colours and intentionally identical in both themes. Dark-mode
 * chart series use muted tones so multi-line charts do not glow against black.
 */
export const PALETTES: Record<Theme, Palette> = {
  light: {
    bg: "#f4f4f5",
    surface: "#ffffff",
    surfaceMuted: "#f4f4f5",
    border: "#d4d4d8",
    borderStrong: "#09090b",
    text: "#09090b",
    textSecondary: "#3f3f46",
    textMuted: "#52525b",
    accent: "#09090b",
    success: "#047857",
    warning: "#b45309",
    error: "#b91c1c",
    us: "#009444",
    de: "#6b56d6",
    su: "#b20800",
    neutral: "#334155",
    neutralSoft: "#526175",
    grid: "#e4e4e7",
    tooltipBg: "#ffffff",
    tooltipBorder: "#09090b",
  },
  dark: {
    bg: "#09090b",
    surface: "#111113",
    surfaceMuted: "#18181b",
    border: "#2a2a2f",
    borderStrong: "#6b6b76",
    text: "#fafafa",
    textSecondary: "#b4b4be",
    textMuted: "#8b8b96",
    accent: "#b4b4be",
    success: "#4da688",
    warning: "#c99a4e",
    error: "#cf7a7a",
    us: "#009444",
    de: "#6b56d6",
    su: "#b20800",
    neutral: "#8b8b96",
    neutralSoft: "#71717a",
    grid: "#232327",
    tooltipBg: "#111113",
    tooltipBorder: "#6b6b76",
  },
};
