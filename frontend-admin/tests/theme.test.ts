import assert from "node:assert/strict";
import test from "node:test";
import {
  APPEARANCE_STORAGE_KEY,
  LIGHT_THEME_STORAGE_KEY,
  normalizeAppearanceMode,
  normalizeLightTheme,
  readStoredAppearance,
  readStoredLightTheme,
  resolveAppearance,
} from "../src/lib/theme.ts";

test("normalizeLightTheme 仅允许 classic 与 cool，非法值回落 classic", () => {
  assert.equal(normalizeLightTheme("cool"), "cool");
  assert.equal(normalizeLightTheme("classic"), "classic");
  assert.equal(normalizeLightTheme("muse"), "classic");
  assert.equal(normalizeLightTheme(null), "classic");
});

test("normalizeAppearanceMode 仅允许 system/light/dark，非法值回落 system", () => {
  assert.equal(normalizeAppearanceMode("light"), "light");
  assert.equal(normalizeAppearanceMode("dark"), "dark");
  assert.equal(normalizeAppearanceMode("system"), "system");
  assert.equal(normalizeAppearanceMode("auto"), "system");
  assert.equal(normalizeAppearanceMode(undefined), "system");
});

test("resolveAppearance 正确结合系统偏好解析最终浅/深外观", () => {
  assert.equal(resolveAppearance("system", true), "dark");
  assert.equal(resolveAppearance("system", false), "light");
  assert.equal(resolveAppearance("light", true), "light");
  assert.equal(resolveAppearance("dark", false), "dark");
});

test("storage 读取在合法、缺失与异常场景下均安全回落", () => {
  const map = new Map<string, string>([
    [LIGHT_THEME_STORAGE_KEY, "cool"],
    [APPEARANCE_STORAGE_KEY, "dark"],
  ]);
  const storage = { getItem: (k: string) => map.get(k) ?? null };
  assert.equal(readStoredLightTheme(storage), "cool");
  assert.equal(readStoredAppearance(storage), "dark");

  const broken = { getItem: () => { throw new Error("SecurityError"); } };
  assert.equal(readStoredLightTheme(broken), "classic");
  assert.equal(readStoredAppearance(broken), "system");
});
