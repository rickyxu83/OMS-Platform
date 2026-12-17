import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  APPEARANCE_STORAGE_KEY,
  DEFAULT_SIDEBAR_THEME,
  SIDEBAR_THEME_STORAGE_KEY,
  applyAppearanceToElement,
  applySidebarThemeToElement,
  cleanupLegacyThemeStorage,
  readStoredAppearance,
  readStoredSidebarTheme,
  type AppearanceMode,
  type ResolvedAppearance,
  type SidebarTheme,
} from "@/lib/theme";

/** 当前阶段右侧工作区固定浅色清爽（保留深色样式与外观代码） */
const FORCE_LIGHT_MODE = true;

interface ThemeContextValue {
  appearance: AppearanceMode;
  resolvedAppearance: ResolvedAppearance;
  setAppearance: (next: AppearanceMode) => void;
  sidebarTheme: SidebarTheme;
  setSidebarTheme: (next: SidebarTheme) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [appearance, setAppearanceState] = useState<AppearanceMode>(() => {
    if (typeof window === "undefined") return "light";
    cleanupLegacyThemeStorage(window.localStorage);
    return FORCE_LIGHT_MODE ? "light" : readStoredAppearance(window.localStorage);
  });
  const [sidebarTheme, setSidebarThemeState] = useState<SidebarTheme>(() => {
    if (typeof window === "undefined") return DEFAULT_SIDEBAR_THEME;
    return readStoredSidebarTheme(window.localStorage);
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
    applySidebarThemeToElement(document.documentElement, sidebarTheme);
  }, [sidebarTheme]);

  const setAppearance = useCallback((next: AppearanceMode) => {
    if (FORCE_LIGHT_MODE) return;
    setAppearanceState(next);
    try {
      window.localStorage.setItem(APPEARANCE_STORAGE_KEY, next);
    } catch {
      // 隐私模式下忽略存储异常
    }
  }, []);

  const setSidebarTheme = useCallback((next: SidebarTheme) => {
    setSidebarThemeState(next);
    try {
      window.localStorage.setItem(SIDEBAR_THEME_STORAGE_KEY, next);
    } catch {
      // 隐私模式下忽略存储异常
    }
  }, []);

  const value = useMemo(
    () => ({
      appearance,
      resolvedAppearance,
      setAppearance,
      sidebarTheme,
      setSidebarTheme,
    }),
    [appearance, resolvedAppearance, setAppearance, sidebarTheme, setSidebarTheme],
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
