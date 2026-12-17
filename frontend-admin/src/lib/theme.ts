/**
 * 外观模式偏好管理（纯逻辑 + DOM 应用，可单测）
 *
 * 约定：
 * - 仅保留浅色（现状白）+ 深色（AGY 曜紫冷石）两套视觉
 * - 外观模式（appearance）："system"（跟随系统，默认）| "light"（浅色）| "dark"（深色）
 * - 持久化：localStorage（与 LanguageContext 保持一致），旧版冷灰键静默清理回落现状白
 */

export type AppearanceMode = "system" | "light" | "dark";
export type ResolvedAppearance = "light" | "dark";

export const APPEARANCE_STORAGE_KEY = "oms-platform-admin-appearance";
export const LEGACY_LIGHT_THEME_STORAGE_KEY = "oms-platform-admin-light-theme";

export function normalizeAppearanceMode(value: unknown): AppearanceMode {
  if (value === "light" || value === "dark" || value === "system") return value;
  return "system";
}

export function resolveAppearance(mode: AppearanceMode, systemPrefersDark: boolean): ResolvedAppearance {
  if (mode === "dark") return "dark";
  if (mode === "light") return "light";
  return systemPrefersDark ? "dark" : "light";
}

export function readStoredAppearance(storage?: Pick<Storage, "getItem"> | null): AppearanceMode {
  try {
    return normalizeAppearanceMode(storage?.getItem(APPEARANCE_STORAGE_KEY));
  } catch {
    return "system";
  }
}

/** 清理早期测试版残留的冷灰主题偏好，保证自动回落现状白且不报错 */
export function cleanupLegacyThemeStorage(storage?: Pick<Storage, "removeItem"> | null) {
  try {
    storage?.removeItem(LEGACY_LIGHT_THEME_STORAGE_KEY);
  } catch {
    // 隐私模式忽略
  }
}

export function applyAppearanceToElement(
  root: HTMLElement,
  resolvedAppearance: ResolvedAppearance,
) {
  const isDark = resolvedAppearance === "dark";
  root.classList.toggle("dark", isDark);
  root.style.colorScheme = isDark ? "dark" : "light";
  root.removeAttribute("data-theme");
}
