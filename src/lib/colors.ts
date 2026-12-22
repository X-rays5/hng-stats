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
    borderStrong: "#0a0a0a",
    text: "#0a0a0a",
    textSecondary: "#525252",
    textMuted: "#8a8a8a",
    accent: "#0a0a0a",
    success: "#00a86b",
    warning: "#b45309",
    error: "#dc2626",
    us: "#0070f3",
    de: "#d97706",
    su: "#dc2626",
    neutral: "#525252",
    neutralSoft: "#8a8a8a",
    grid: "#ededed",
    tooltipBg: "#ffffff",
    tooltipBorder: "#0a0a0a",
  },
  dark: {
    bg: "#000000",
    surface: "#111111",
    surfaceMuted: "#1a1a1a",
    border: "#2a2a2a",
    borderStrong: "#fafafa",
    text: "#fafafa",
    textSecondary: "#a3a3a3",
    textMuted: "#737373",
    accent: "#fafafa",
    success: "#2bd576",
    warning: "#f5a623",
    error: "#ff4d4d",
    us: "#3291ff",
    de: "#f5a623",
    su: "#ff4d4d",
    neutral: "#a3a3a3",
    neutralSoft: "#737373",
    grid: "#242424",
    tooltipBg: "#111111",
    tooltipBorder: "#fafafa",
  },
};
