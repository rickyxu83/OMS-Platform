import assert from "node:assert/strict";
import test from "node:test";
import {
  APPEARANCE_STORAGE_KEY,
  DEFAULT_PAGE_EFFECT,
  FIXED_SIDEBAR_THEME,
  LEGACY_BG_EFFECT_STORAGE_KEY,
  LEGACY_LIGHT_THEME_STORAGE_KEY,
  LEGACY_SIDEBAR_THEME_STORAGE_KEY,
  PAGE_EFFECT_OPTIONS,
  PAGE_EFFECT_STORAGE_KEY,
  cleanupLegacyThemeStorage,
  normalizeAppearanceMode,
  normalizePageEffect,
  readStoredAppearance,
  readStoredPageEffect,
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

test("固定左侧悬浮岛屿 + 默认原版基线 + 5 套零功耗配色规范化", () => {
  assert.equal(FIXED_SIDEBAR_THEME, "floating");
  assert.equal(DEFAULT_PAGE_EFFECT, "baseline");
  assert.deepEqual(
    PAGE_EFFECT_OPTIONS.map((item) => item.key),
    ["baseline", "frosted-glass", "warm-pearl", "nordic-slate", "sage-tea", "royal-obsidian"],
  );
  for (const key of ["baseline", "frosted-glass", "warm-pearl", "nordic-slate", "sage-tea", "royal-obsidian"]) {
    assert.equal(normalizePageEffect(key), key);
  }
  assert.equal(normalizePageEffect("aurora-top"), DEFAULT_PAGE_EFFECT);
  assert.equal(normalizePageEffect("unknown"), DEFAULT_PAGE_EFFECT);
  assert.equal(normalizePageEffect(undefined), DEFAULT_PAGE_EFFECT);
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
    [LEGACY_SIDEBAR_THEME_STORAGE_KEY, "dark-rail"],
    [APPEARANCE_STORAGE_KEY, "light"],
    [PAGE_EFFECT_STORAGE_KEY, "warm-pearl"],
  ]);
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    removeItem: (k: string) => { map.delete(k); },
  };
  cleanupLegacyThemeStorage(storage);
  assert.equal(map.has(LEGACY_LIGHT_THEME_STORAGE_KEY), false);
  assert.equal(map.has(LEGACY_BG_EFFECT_STORAGE_KEY), false);
  assert.equal(map.has(LEGACY_SIDEBAR_THEME_STORAGE_KEY), false);
  assert.equal(readStoredAppearance(storage), "light");
  assert.equal(readStoredPageEffect(storage), "warm-pearl");

  const broken = {
    getItem: () => { throw new Error("SecurityError"); },
    removeItem: () => { throw new Error("SecurityError"); },
  };
  assert.doesNotThrow(() => cleanupLegacyThemeStorage(broken));
  assert.equal(readStoredAppearance(broken), "system");
  assert.equal(readStoredPageEffect(broken), DEFAULT_PAGE_EFFECT);
});
