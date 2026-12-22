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
    bg: "#f0eee8",
    surface: "#ffffff",
    surfaceMuted: "#e4e0d6",
    border: "#c9c4b8",
    borderStrong: "#111111",
    text: "#111111",
    textSecondary: "#4a4843",
    textMuted: "#77736a",
    accent: "#ff5c00",
    success: "#008f5a",
    warning: "#c26a00",
    error: "#d32020",
    us: "#0070f3",
    de: "#d97706",
    su: "#dc2626",
    neutral: "#4a4843",
    neutralSoft: "#77736a",
    grid: "#d6d0c4",
    tooltipBg: "#ffffff",
    tooltipBorder: "#111111",
  },
  dark: {
    bg: "#0a0a0a",
    surface: "#111111",
    surfaceMuted: "#1b1b1b",
    border: "#2e2e2e",
    borderStrong: "#f5f5f3",
    text: "#f5f5f3",
    textSecondary: "#b8b6af",
    textMuted: "#85827a",
    accent: "#ff5c00",
    success: "#2bd576",
    warning: "#f5a623",
    error: "#ff4d4d",
    us: "#3291ff",
    de: "#f5a623",
    su: "#ff4d4d",
    neutral: "#b8b6af",
    neutralSoft: "#85827a",
    grid: "#2e2e2e",
    tooltipBg: "#111111",
    tooltipBorder: "#f5f5f3",
  },
};
