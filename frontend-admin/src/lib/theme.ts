/**
 * 页面效果与外观偏好管理（纯逻辑 + DOM 应用，可单测）
 *
 * 约定：
 * - 零 GPU 功耗架构：所有光影层次由静态渐变、精细边框与静态阴影实现（无 backdrop-filter / blur 动效）
 * - 左侧菜单栏固定为「悬浮岛屿」（data-oms-theme="floating"）
 * - 右侧工作区支持 5 套页面效果 + baseline 基线对比（data-page-effect，持久化至 localStorage["oms-platform-admin-page-effect"]）
 */

export type AppearanceMode = "system" | "light" | "dark";
export type ResolvedAppearance = "light" | "dark";
export type PageEffect =
  | "frosted-glass"
  | "warm-pearl"
  | "nordic-slate"
  | "sage-tea"
  | "royal-obsidian"
  | "baseline";

export const APPEARANCE_STORAGE_KEY = "oms-platform-admin-appearance";
export const SIDEBAR_COLLAPSED_STORAGE_KEY = "oms_sidebar_collapsed";
export const PAGE_EFFECT_STORAGE_KEY = "oms-platform-admin-page-effect";
export const LEGACY_LIGHT_THEME_STORAGE_KEY = "oms-platform-admin-light-theme";
export const LEGACY_BG_EFFECT_STORAGE_KEY = "oms-platform-admin-bg-effect";
export const LEGACY_SIDEBAR_THEME_STORAGE_KEY = "oms_ui_theme";

export const FIXED_SIDEBAR_THEME = "floating" as const;
export const DEFAULT_PAGE_EFFECT: PageEffect = "baseline";

export const PAGE_EFFECT_OPTIONS: ReadonlyArray<{
  key: PageEffect;
  label: string;
  shortLabel: string;
  hint: string;
}> = [
  { key: "baseline", label: "原版纯白（默认）", shortLabel: "默认", hint: "纯白底色与浅灰表头，经典清爽风格" },
  { key: "frosted-glass", label: "1. 莫兰迪雾紫", shortLabel: "莫兰迪", hint: "柔彩淡紫画布 + 瓷紫卡片浮层 + 雾紫表头" },
  { key: "warm-pearl", label: "2. 暖珍珠", shortLabel: "暖珠", hint: "温润亚麻暖灰 + 象牙纸感卡片 + 暖琥珀棕点缀" },
  { key: "nordic-slate", label: "3. 北欧雾蓝", shortLabel: "雾蓝", hint: "冷静冰蓝细网格 + 瓷蓝卡片浮层 + 深海钴蓝主色" },
  { key: "sage-tea", label: "4. 禅意青瓷", shortLabel: "青瓷", hint: "护眼低疲劳青瓷绿 + 玉白卡片浮层 + 墨玉青主色" },
  { key: "royal-obsidian", label: "5. 曜紫撞色", shortLabel: "曜紫", hint: "深邃曜紫悬浮岛屿 + 浅丁香工作区 + 紫晶表头" },
];

export function normalizeAppearanceMode(value: unknown): AppearanceMode {
  if (value === "light" || value === "dark" || value === "system") return value;
  return "system";
}

export function normalizePageEffect(value: unknown): PageEffect {
  if (
    value === "frosted-glass"
    || value === "warm-pearl"
    || value === "nordic-slate"
    || value === "sage-tea"
    || value === "royal-obsidian"
    || value === "baseline"
  ) {
    return value;
  }
  return DEFAULT_PAGE_EFFECT;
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

export function readStoredPageEffect(storage?: Pick<Storage, "getItem"> | null): PageEffect {
  try {
    return normalizePageEffect(storage?.getItem(PAGE_EFFECT_STORAGE_KEY));
  } catch {
    return DEFAULT_PAGE_EFFECT;
  }
}

/** 清理早期测试版残留键，保证平滑升级且不报错 */
export function cleanupLegacyThemeStorage(storage?: Pick<Storage, "removeItem"> | null) {
  try {
    storage?.removeItem(LEGACY_LIGHT_THEME_STORAGE_KEY);
    storage?.removeItem(LEGACY_BG_EFFECT_STORAGE_KEY);
    storage?.removeItem(LEGACY_SIDEBAR_THEME_STORAGE_KEY);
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
  root.setAttribute("data-oms-theme", FIXED_SIDEBAR_THEME);
  root.removeAttribute("data-theme");
  root.removeAttribute("data-bg-effect");
}

export function applyPageEffectToElement(
  root: HTMLElement,
  effect: PageEffect,
) {
  root.setAttribute("data-page-effect", effect);
}
