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
    bg: "#fafafa",
    surface: "#ffffff",
    surfaceMuted: "#f2f2f2",
    border: "#d4d4d4",
    borderStrong: "#111111",
    text: "#0a0a0a",
    textSecondary: "#5c5c5c",
    textMuted: "#8a8a8a",
    accent: "#78716c",
    success: "#00a86b",
    warning: "#d97706",
    error: "#dc2626",
    us: "#0070f3",
    de: "#d97706",
    su: "#dc2626",
    neutral: "#5c5c5c",
    neutralSoft: "#8a8a8a",
    grid: "#e5e5e5",
    tooltipBg: "#ffffff",
    tooltipBorder: "#111111",
  },
  dark: {
    bg: "#0a0a0a",
    surface: "#111111",
    surfaceMuted: "#1a1a1a",
    border: "#2e2e2e",
    borderStrong: "#fafafa",
    text: "#fafafa",
    textSecondary: "#a3a3a3",
    textMuted: "#737373",
    accent: "#a8a29e",
    success: "#2bd576",
    warning: "#f5a623",
    error: "#ff4d4d",
    us: "#3291ff",
    de: "#f5a623",
    su: "#ff4d4d",
    neutral: "#a3a3a3",
    neutralSoft: "#737373",
    grid: "#2e2e2e",
    tooltipBg: "#111111",
    tooltipBorder: "#fafafa",
  },
};
