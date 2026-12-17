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
  | "aurora-top"
  | "arch-grid"
  | "frosted-glass"
  | "warm-pearl"
  | "flow-craft"
  | "baseline";

export const APPEARANCE_STORAGE_KEY = "oms-platform-admin-appearance";
export const SIDEBAR_COLLAPSED_STORAGE_KEY = "oms_sidebar_collapsed";
export const PAGE_EFFECT_STORAGE_KEY = "oms-platform-admin-page-effect";
export const LEGACY_LIGHT_THEME_STORAGE_KEY = "oms-platform-admin-light-theme";
export const LEGACY_BG_EFFECT_STORAGE_KEY = "oms-platform-admin-bg-effect";
export const LEGACY_SIDEBAR_THEME_STORAGE_KEY = "oms_ui_theme";

export const FIXED_SIDEBAR_THEME = "floating" as const;
export const DEFAULT_PAGE_EFFECT: PageEffect = "aurora-top";

export const PAGE_EFFECT_OPTIONS: ReadonlyArray<{
  key: PageEffect;
  label: string;
  shortLabel: string;
  hint: string;
}> = [
  { key: "aurora-top", label: "1. 顶部漫射微光", shortLabel: "微光", hint: "浅冷玉灰 + 顶部静态紫蓝微光" },
  { key: "arch-grid", label: "2. 工程细网格", shortLabel: "网格", hint: "右上边缘渐隐 28px 工程细网格" },
  { key: "frosted-glass", label: "3. 莫兰迪磨砂层叠", shortLabel: "磨砂", hint: "莫兰迪柔彩静态层 + 通透浅白卡片" },
  { key: "warm-pearl", label: "4. 暖珍珠", shortLabel: "暖珠", hint: "温润珍珠暖灰 + 极细哑光纸感微粒" },
  { key: "flow-craft", label: "5. 流动工艺", shortLabel: "流光", hint: "纯净冷灰底 + 强化卡片紫光交互" },
  { key: "baseline", label: "基线（原版纯白）", shortLabel: "基线", hint: "右侧纯白对照，关闭纹理与悬浮微动" },
];

export function normalizeAppearanceMode(value: unknown): AppearanceMode {
  if (value === "light" || value === "dark" || value === "system") return value;
  return "system";
}

export function normalizePageEffect(value: unknown): PageEffect {
  if (
    value === "aurora-top"
    || value === "arch-grid"
    || value === "frosted-glass"
    || value === "warm-pearl"
    || value === "flow-craft"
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
