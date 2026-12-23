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

export const PALETTES: Record<Theme, Palette> = {
  light: {
    bg: "#ffffff",
    surface: "#ffffff",
    surfaceMuted: "#f5f5f5",
    border: "#e5e5e5",
    borderStrong: "#18181b",
    text: "#09090b",
    textSecondary: "#52525b",
    textMuted: "#71717a",
    accent: "#18181b",
    success: "#00a86b",
    warning: "#b45309",
    error: "#dc2626",
    us: "#009444",
    de: "#6b56d6",
    su: "#b20800",
    neutral: "#52525b",
    neutralSoft: "#71717a",
    grid: "#ededed",
    tooltipBg: "#ffffff",
    tooltipBorder: "#18181b",
  },
  dark: {
    bg: "#000000",
    surface: "#111111",
    surfaceMuted: "#1a1a1a",
    border: "#27272a",
    borderStrong: "#52525b",
    text: "#f5f5f5",
    textSecondary: "#a1a1aa",
    textMuted: "#71717a",
    accent: "#a1a1aa",
    success: "#2bd576",
    warning: "#f5a623",
    error: "#ff4d4d",
    us: "#009444",
    de: "#6b56d6",
    su: "#b20800",
    neutral: "#a1a1aa",
    neutralSoft: "#71717a",
    grid: "#242424",
    tooltipBg: "#111111",
    tooltipBorder: "#52525b",
  },
};
