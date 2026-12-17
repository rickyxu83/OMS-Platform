/**
 * 外观模式与动态背景偏好管理（纯逻辑 + DOM 应用，可单测）
 *
 * 约定：
 * - 仅保留浅色（现状白）+ 深色（AGY 曜紫冷石）两套视觉
 * - 外观模式（appearance）："system"（跟随系统，默认）| "light"（浅色）| "dark"（深色）
 * - 动态背景（bgEffect）："none"（无，默认）| "flow" | "orbs" | "dots" | "conic" | "waves"
 * - 持久化：localStorage（与 LanguageContext 保持一致），旧版冷灰键静默清理回落现状白
 */

export type AppearanceMode = "system" | "light" | "dark";
export type ResolvedAppearance = "light" | "dark";
export type BgEffect = "none" | "flow" | "orbs" | "dots" | "conic" | "waves";

export const APPEARANCE_STORAGE_KEY = "oms-platform-admin-appearance";
export const BG_EFFECT_STORAGE_KEY = "oms-platform-admin-bg-effect";
export const LEGACY_LIGHT_THEME_STORAGE_KEY = "oms-platform-admin-light-theme";

export const BG_EFFECT_OPTIONS: ReadonlyArray<{ key: BgEffect; label: string }> = [
  { key: "none", label: "无" },
  { key: "flow", label: "流光渐变" },
  { key: "orbs", label: "漂移色球" },
  { key: "dots", label: "流动点阵" },
  { key: "conic", label: "旋转光晕" },
  { key: "waves", label: "底部波浪" },
];

export function normalizeAppearanceMode(value: unknown): AppearanceMode {
  if (value === "light" || value === "dark" || value === "system") return value;
  return "system";
}

export function normalizeBgEffect(value: unknown): BgEffect {
  if (
    value === "none"
    || value === "flow"
    || value === "orbs"
    || value === "dots"
    || value === "conic"
    || value === "waves"
  ) {
    return value;
  }
  return "none";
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

export function readStoredBgEffect(storage?: Pick<Storage, "getItem"> | null): BgEffect {
  try {
    return normalizeBgEffect(storage?.getItem(BG_EFFECT_STORAGE_KEY));
  } catch {
    return "none";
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

export function applyBgEffectToElement(
  root: HTMLElement,
  effect: BgEffect,
) {
  if (effect === "none") {
    root.removeAttribute("data-bg-effect");
  } else {
    root.setAttribute("data-bg-effect", effect);
  }
}
