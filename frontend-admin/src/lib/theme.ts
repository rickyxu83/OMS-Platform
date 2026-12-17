/**
 * 主题与外观偏好管理（纯逻辑 + DOM 应用，可单测）
 *
 * 约定：
 * - 浅色配色（lightTheme）："classic"（现状白，默认）| "cool"（Kimi 冷灰）
 * - 外观模式（appearance）："system"（跟随系统，默认）| "light"（浅色）| "dark"（AGY 曜紫冷石深色）
 * - 持久化：localStorage（后端暂无通用界面偏好字段，与 LanguageContext 保持一致）
 */

export type LightTheme = "classic" | "cool";
export type AppearanceMode = "system" | "light" | "dark";
export type ResolvedAppearance = "light" | "dark";

export const LIGHT_THEME_STORAGE_KEY = "oms-platform-admin-light-theme";
export const APPEARANCE_STORAGE_KEY = "oms-platform-admin-appearance";

export function normalizeLightTheme(value: unknown): LightTheme {
  return value === "cool" ? "cool" : "classic";
}

export function normalizeAppearanceMode(value: unknown): AppearanceMode {
  if (value === "light" || value === "dark" || value === "system") return value;
  return "system";
}

export function resolveAppearance(mode: AppearanceMode, systemPrefersDark: boolean): ResolvedAppearance {
  if (mode === "dark") return "dark";
  if (mode === "light") return "light";
  return systemPrefersDark ? "dark" : "light";
}

export function readStoredLightTheme(storage?: Pick<Storage, "getItem"> | null): LightTheme {
  try {
    return normalizeLightTheme(storage?.getItem(LIGHT_THEME_STORAGE_KEY));
  } catch {
    return "classic";
  }
}

export function readStoredAppearance(storage?: Pick<Storage, "getItem"> | null): AppearanceMode {
  try {
    return normalizeAppearanceMode(storage?.getItem(APPEARANCE_STORAGE_KEY));
  } catch {
    return "system";
  }
}

export function applyThemeToElement(
  root: HTMLElement,
  lightTheme: LightTheme,
  resolvedAppearance: ResolvedAppearance,
) {
  const isDark = resolvedAppearance === "dark";
  root.classList.toggle("dark", isDark);
  root.style.colorScheme = isDark ? "dark" : "light";
  if (lightTheme === "cool") {
    root.setAttribute("data-theme", "cool");
  } else {
    root.removeAttribute("data-theme");
  }
}
