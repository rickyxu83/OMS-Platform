/**
 * 页面效果与外观偏好管理（纯逻辑 + DOM 应用，可单测）
 *
 * 约定：
 * - 页面效果（pageEffect）：严格对照 ~/briefs/gemini-page-effects.html 的 5 套 + baseline：
 *   "aurora-top"（1. 顶部漫射微光，默认）| "arch-grid"（2. 工程细网格）|
 *   "frosted-glass"（3. 莫兰迪磨砂层叠）| "warm-pearl"（4. 暖珍珠）|
 *   "flow-craft"（5. 流动工艺）| "baseline"（基线·原版纯白）
 * - 深浅色代码保留，但当前阶段固定浅色并隐藏深浅色入口，先把 5 套浅色页面效果做好
 * - 持久化：localStorage，旧键（冷灰/动态背景预览）静默清理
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
export const PAGE_EFFECT_STORAGE_KEY = "oms-platform-admin-page-effect";
export const LEGACY_LIGHT_THEME_STORAGE_KEY = "oms-platform-admin-light-theme";
export const LEGACY_BG_EFFECT_STORAGE_KEY = "oms-platform-admin-bg-effect";

export const DEFAULT_PAGE_EFFECT: PageEffect = "aurora-top";

export const PAGE_EFFECT_OPTIONS: ReadonlyArray<{
  key: PageEffect;
  label: string;
  shortLabel: string;
  hint: string;
}> = [
  { key: "aurora-top", label: "1. 顶部漫射微光", shortLabel: "微光", hint: "极淡冷玉灰 + 顶部慢呼吸紫蓝微光" },
  { key: "arch-grid", label: "2. 工程细网格", shortLabel: "网格", hint: "右上边缘渐隐工程网格 + 顶边高光" },
  { key: "frosted-glass", label: "3. 莫兰迪磨砂层叠", shortLabel: "磨砂", hint: "低饱和柔焦漂浮色块 + 毛玻璃卡片" },
  { key: "warm-pearl", label: "4. 暖珍珠", shortLabel: "暖珠", hint: "温润珍珠暖灰 + 极细哑光纸感微粒" },
  { key: "flow-craft", label: "5. 流动工艺", shortLabel: "流光", hint: "纯净底色 + 强化卡片指针紫色聚光" },
  { key: "baseline", label: "基线（原版纯白）", shortLabel: "基线", hint: "关闭高级材质与微交互，原版对照" },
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

/** 清理早期测试版残留的冷灰/动态背景键，保证平滑升级且不报错 */
export function cleanupLegacyThemeStorage(storage?: Pick<Storage, "removeItem"> | null) {
  try {
    storage?.removeItem(LEGACY_LIGHT_THEME_STORAGE_KEY);
    storage?.removeItem(LEGACY_BG_EFFECT_STORAGE_KEY);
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

export function applyPageEffectToElement(
  root: HTMLElement,
  effect: PageEffect,
) {
  root.setAttribute("data-page-effect", effect);
  root.removeAttribute("data-bg-effect");
}
