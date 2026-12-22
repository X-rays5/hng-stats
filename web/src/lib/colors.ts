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
    surface: "#fafafa",
    surfaceMuted: "#f5f5f5",
    border: "#eaeaea",
    borderStrong: "#d4d4d4",
    text: "#0a0a0a",
    textSecondary: "#666666",
    textMuted: "#999999",
    accent: "#0070f3",
    success: "#00a86b",
    warning: "#d97706",
    error: "#dc2626",
    us: "#0070f3",
    de: "#d97706",
    su: "#dc2626",
    neutral: "#666666",
    neutralSoft: "#999999",
    grid: "#eaeaea",
    tooltipBg: "#ffffff",
    tooltipBorder: "#d4d4d4",
  },
  dark: {
    bg: "#0a0a0a",
    surface: "#111111",
    surfaceMuted: "#171717",
    border: "#2a2a2a",
    borderStrong: "#404040",
    text: "#fafafa",
    textSecondary: "#a3a3a3",
    textMuted: "#737373",
    accent: "#3291ff",
    success: "#2bd576",
    warning: "#f5a623",
    error: "#ff4d4d",
    us: "#3291ff",
    de: "#f5a623",
    su: "#ff4d4d",
    neutral: "#a3a3a3",
    neutralSoft: "#737373",
    grid: "#2a2a2a",
    tooltipBg: "#111111",
    tooltipBorder: "#404040",
  },
};
