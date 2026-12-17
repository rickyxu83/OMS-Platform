import assert from "node:assert/strict";
import test from "node:test";
import {
  APPEARANCE_STORAGE_KEY,
  BG_EFFECT_OPTIONS,
  BG_EFFECT_STORAGE_KEY,
  LEGACY_LIGHT_THEME_STORAGE_KEY,
  cleanupLegacyThemeStorage,
  normalizeAppearanceMode,
  normalizeBgEffect,
  readStoredAppearance,
  readStoredBgEffect,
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

test("normalizeBgEffect 允许无 + 五种预设，非法值回落 none", () => {
  assert.deepEqual(
    BG_EFFECT_OPTIONS.map((item) => item.key),
    ["none", "flow", "orbs", "dots", "conic", "waves"],
  );
  for (const key of ["none", "flow", "orbs", "dots", "conic", "waves"]) {
    assert.equal(normalizeBgEffect(key), key);
  }
  assert.equal(normalizeBgEffect("matrix"), "none");
  assert.equal(normalizeBgEffect(null), "none");
  assert.equal(normalizeBgEffect(undefined), "none");
});

test("resolveAppearance 正确结合系统偏好解析最终浅/深外观", () => {
  assert.equal(resolveAppearance("system", true), "dark");
  assert.equal(resolveAppearance("system", false), "light");
  assert.equal(resolveAppearance("light", true), "light");
  assert.equal(resolveAppearance("dark", false), "dark");
});

test("storage 读取与旧冷灰偏好清理在合法、残留与异常场景下均安全不报错", () => {
  const map = new Map<string, string>([
    [LEGACY_LIGHT_THEME_STORAGE_KEY, "cool"],
    [APPEARANCE_STORAGE_KEY, "light"],
    [BG_EFFECT_STORAGE_KEY, "orbs"],
  ]);
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    removeItem: (k: string) => { map.delete(k); },
  };
  cleanupLegacyThemeStorage(storage);
  assert.equal(map.has(LEGACY_LIGHT_THEME_STORAGE_KEY), false);
  assert.equal(readStoredAppearance(storage), "light");
  assert.equal(readStoredBgEffect(storage), "orbs");

  const broken = {
    getItem: () => { throw new Error("SecurityError"); },
    removeItem: () => { throw new Error("SecurityError"); },
  };
  assert.doesNotThrow(() => cleanupLegacyThemeStorage(broken));
  assert.equal(readStoredAppearance(broken), "system");
  assert.equal(readStoredBgEffect(broken), "none");
});
