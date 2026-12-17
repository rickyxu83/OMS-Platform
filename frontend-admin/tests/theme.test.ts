import assert from "node:assert/strict";
import test from "node:test";
import {
  APPEARANCE_STORAGE_KEY,
  DEFAULT_SIDEBAR_THEME,
  LEGACY_BG_EFFECT_STORAGE_KEY,
  LEGACY_LIGHT_THEME_STORAGE_KEY,
  LEGACY_PAGE_EFFECT_STORAGE_KEY,
  SIDEBAR_THEME_OPTIONS,
  SIDEBAR_THEME_STORAGE_KEY,
  cleanupLegacyThemeStorage,
  nextSidebarTheme,
  normalizeAppearanceMode,
  normalizeSidebarTheme,
  readStoredAppearance,
  readStoredSidebarTheme,
  resolveAppearance,
} from "../src/lib/theme.ts";

test("normalizeAppearanceMode 仅允许 system/light/dark，旧冷灰或非法值回落 system", () => {
  assert.equal(normalizeAppearanceMode("light"), "light");
  assert.equal(normalizeAppearanceMode("dark"), "dark");
  assert.equal(normalizeAppearanceMode("system"), "system");
  assert.equal(normalizeAppearanceMode("cool"), "system");
  assert.equal(normalizeAppearanceMode("auto"), "system");
  assert.equal(normalizeAppearanceMode(undefined), "system");
});

test("normalizeSidebarTheme & nextSidebarTheme 正确覆盖 linear/floating/dark-rail 三套侧栏主题", () => {
  assert.deepEqual(
    SIDEBAR_THEME_OPTIONS.map((item) => item.key),
    ["linear", "floating", "dark-rail"],
  );
  assert.equal(DEFAULT_SIDEBAR_THEME, "floating");
  assert.equal(normalizeSidebarTheme("linear"), "linear");
  assert.equal(normalizeSidebarTheme("floating"), "floating");
  assert.equal(normalizeSidebarTheme("dark-rail"), "dark-rail");
  assert.equal(normalizeSidebarTheme("unknown"), "floating");
  assert.equal(normalizeSidebarTheme(undefined), "floating");

  assert.equal(nextSidebarTheme("linear"), "floating");
  assert.equal(nextSidebarTheme("floating"), "dark-rail");
  assert.equal(nextSidebarTheme("dark-rail"), "linear");
});

test("resolveAppearance 正确结合系统偏好解析最终浅/深外观", () => {
  assert.equal(resolveAppearance("system", true), "dark");
  assert.equal(resolveAppearance("system", false), "light");
  assert.equal(resolveAppearance("light", true), "light");
  assert.equal(resolveAppearance("dark", false), "dark");
});

test("storage 读取与旧键清理在合法、残留与异常场景下均安全不报错", () => {
  const map = new Map<string, string>([
    [LEGACY_LIGHT_THEME_STORAGE_KEY, "cool"],
    [LEGACY_BG_EFFECT_STORAGE_KEY, "orbs"],
    [LEGACY_PAGE_EFFECT_STORAGE_KEY, "frosted-glass"],
    [APPEARANCE_STORAGE_KEY, "light"],
    [SIDEBAR_THEME_STORAGE_KEY, "dark-rail"],
  ]);
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    removeItem: (k: string) => { map.delete(k); },
  };
  cleanupLegacyThemeStorage(storage);
  assert.equal(map.has(LEGACY_LIGHT_THEME_STORAGE_KEY), false);
  assert.equal(map.has(LEGACY_BG_EFFECT_STORAGE_KEY), false);
  assert.equal(map.has(LEGACY_PAGE_EFFECT_STORAGE_KEY), false);
  assert.equal(readStoredAppearance(storage), "light");
  assert.equal(readStoredSidebarTheme(storage), "dark-rail");

  const broken = {
    getItem: () => { throw new Error("SecurityError"); },
    removeItem: () => { throw new Error("SecurityError"); },
  };
  assert.doesNotThrow(() => cleanupLegacyThemeStorage(broken));
  assert.equal(readStoredAppearance(broken), "system");
  assert.equal(readStoredSidebarTheme(broken), DEFAULT_SIDEBAR_THEME);
});
