import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  APPEARANCE_STORAGE_KEY,
  DEFAULT_PAGE_EFFECT,
  PAGE_EFFECT_STORAGE_KEY,
  applyAppearanceToElement,
  applyPageEffectToElement,
  cleanupLegacyThemeStorage,
  readStoredAppearance,
  readStoredPageEffect,
  type AppearanceMode,
  type PageEffect,
  type ResolvedAppearance,
} from "@/lib/theme";

/** 当前阶段固定浅色（保留深色样式与外观代码） */
const FORCE_LIGHT_MODE = true;

interface ThemeContextValue {
  appearance: AppearanceMode;
  resolvedAppearance: ResolvedAppearance;
  setAppearance: (next: AppearanceMode) => void;
  pageEffect: PageEffect;
  setPageEffect: (next: PageEffect) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [appearance, setAppearanceState] = useState<AppearanceMode>(() => {
    if (typeof window === "undefined") return "light";
    cleanupLegacyThemeStorage(window.localStorage);
    return FORCE_LIGHT_MODE ? "light" : readStoredAppearance(window.localStorage);
  });
  const [pageEffect, setPageEffectState] = useState<PageEffect>(() => {
    if (typeof window === "undefined") return DEFAULT_PAGE_EFFECT;
    return readStoredPageEffect(window.localStorage);
  });

  const resolvedAppearance: ResolvedAppearance = FORCE_LIGHT_MODE
    ? "light"
    : appearance === "dark"
      ? "dark"
      : "light";

  useEffect(() => {
    if (typeof document === "undefined") return;
    applyAppearanceToElement(document.documentElement, resolvedAppearance);
  }, [resolvedAppearance]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    applyPageEffectToElement(document.documentElement, pageEffect);
  }, [pageEffect]);

  const setAppearance = useCallback((next: AppearanceMode) => {
    if (FORCE_LIGHT_MODE) return;
    setAppearanceState(next);
    try {
      window.localStorage.setItem(APPEARANCE_STORAGE_KEY, next);
    } catch {
      // 隐私模式下忽略存储异常
    }
  }, []);

  const setPageEffect = useCallback((next: PageEffect) => {
    setPageEffectState(next);
    try {
      window.localStorage.setItem(PAGE_EFFECT_STORAGE_KEY, next);
    } catch {
      // 隐私模式下忽略存储异常
    }
  }, []);

  const value = useMemo(
    () => ({
      appearance,
      resolvedAppearance,
      setAppearance,
      pageEffect,
      setPageEffect,
    }),
    [appearance, resolvedAppearance, setAppearance, pageEffect, setPageEffect],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used within ThemeProvider");
  }
  return ctx;
}
