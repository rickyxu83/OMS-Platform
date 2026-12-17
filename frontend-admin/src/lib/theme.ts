/**
 * 侧边栏外观主题偏好管理（纯逻辑 + DOM 应用，可单测）
 *
 * 约定：
 * - 零 GPU 功耗架构：所有光影层次由静态渐变、精细边框与静态阴影实现（无 backdrop-filter / blur 动效）
 * - 侧边栏外观主题（sidebarTheme）：
 *   "linear"（浅灰胶囊）| "floating"（悬浮岛屿，默认）| "dark-rail"（深邃暮紫）
 *   通过 document.documentElement[data-oms-theme] 控制，持久化至 localStorage["oms_ui_theme"]
 * - 深浅色代码保留，当前阶段右侧工作区固定浅色清爽（#f5f6fa）
 */

export type AppearanceMode = "system" | "light" | "dark";
export type ResolvedAppearance = "light" | "dark";
export type SidebarTheme = "linear" | "floating" | "dark-rail";

export const APPEARANCE_STORAGE_KEY = "oms-platform-admin-appearance";
export const SIDEBAR_THEME_STORAGE_KEY = "oms_ui_theme";
export const SIDEBAR_COLLAPSED_STORAGE_KEY = "oms_sidebar_collapsed";
export const LEGACY_LIGHT_THEME_STORAGE_KEY = "oms-platform-admin-light-theme";
export const LEGACY_BG_EFFECT_STORAGE_KEY = "oms-platform-admin-bg-effect";
export const LEGACY_PAGE_EFFECT_STORAGE_KEY = "oms-platform-admin-page-effect";

export const DEFAULT_SIDEBAR_THEME: SidebarTheme = "floating";

export const SIDEBAR_THEME_OPTIONS: ReadonlyArray<{
  key: SidebarTheme;
  label: string;
  shortLabel: string;
  hint: string;
}> = [
  { key: "linear", label: "浅灰胶囊", shortLabel: "浅灰", hint: "全高静态浅冷灰 + 纯白悬浮胶囊" },
  { key: "floating", label: "悬浮岛屿", shortLabel: "岛屿", hint: "圆角悬浮岛屿 × 纯白胶囊（推荐）" },
  { key: "dark-rail", label: "深邃暮紫", shortLabel: "暮紫", hint: "静态深邃暮紫侧栏 + 浅色工作区" },
];

export function normalizeAppearanceMode(value: unknown): AppearanceMode {
  if (value === "light" || value === "dark" || value === "system") return value;
  return "system";
}

export function normalizeSidebarTheme(value: unknown): SidebarTheme {
  if (value === "linear" || value === "floating" || value === "dark-rail") {
    return value;
  }
  return DEFAULT_SIDEBAR_THEME;
}

export function nextSidebarTheme(current: SidebarTheme): SidebarTheme {
  const idx = SIDEBAR_THEME_OPTIONS.findIndex((item) => item.key === current);
  const next = SIDEBAR_THEME_OPTIONS[(idx + 1) % SIDEBAR_THEME_OPTIONS.length];
  return next ? next.key : DEFAULT_SIDEBAR_THEME;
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

export function readStoredSidebarTheme(storage?: Pick<Storage, "getItem"> | null): SidebarTheme {
  try {
    return normalizeSidebarTheme(storage?.getItem(SIDEBAR_THEME_STORAGE_KEY));
  } catch {
    return DEFAULT_SIDEBAR_THEME;
  }
}

/** 清理早期测试版残留的冷灰/动态背景键，保证平滑升级且不报错 */
export function cleanupLegacyThemeStorage(storage?: Pick<Storage, "removeItem"> | null) {
  try {
    storage?.removeItem(LEGACY_LIGHT_THEME_STORAGE_KEY);
    storage?.removeItem(LEGACY_BG_EFFECT_STORAGE_KEY);
    storage?.removeItem(LEGACY_PAGE_EFFECT_STORAGE_KEY);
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
  root.removeAttribute("data-bg-effect");
  root.removeAttribute("data-page-effect");
}

export function applySidebarThemeToElement(
  root: HTMLElement,
  theme: SidebarTheme,
) {
  root.setAttribute("data-oms-theme", theme);
}
