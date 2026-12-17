import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  APPEARANCE_STORAGE_KEY,
  LIGHT_THEME_STORAGE_KEY,
  applyThemeToElement,
  readStoredAppearance,
  readStoredLightTheme,
  resolveAppearance,
  type AppearanceMode,
  type LightTheme,
  type ResolvedAppearance,
} from "@/lib/theme";

interface ThemeContextValue {
  lightTheme: LightTheme;
  appearance: AppearanceMode;
  resolvedAppearance: ResolvedAppearance;
  setLightTheme: (next: LightTheme) => void;
  setAppearance: (next: AppearanceMode) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function detectSystemDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [lightTheme, setLightThemeState] = useState<LightTheme>(() =>
    typeof window !== "undefined" ? readStoredLightTheme(window.localStorage) : "classic",
  );
  const [appearance, setAppearanceState] = useState<AppearanceMode>(() =>
    typeof window !== "undefined" ? readStoredAppearance(window.localStorage) : "system",
  );
  const [systemDark, setSystemDark] = useState<boolean>(detectSystemDark);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    setSystemDark(media.matches);
    media.addEventListener?.("change", onChange);
    return () => media.removeEventListener?.("change", onChange);
  }, []);

  const resolvedAppearance = useMemo(
    () => resolveAppearance(appearance, systemDark),
    [appearance, systemDark],
  );

  useEffect(() => {
    if (typeof document === "undefined") return;
    applyThemeToElement(document.documentElement, lightTheme, resolvedAppearance);
  }, [lightTheme, resolvedAppearance]);

  const setLightTheme = useCallback((next: LightTheme) => {
    setLightThemeState(next);
    try {
      window.localStorage.setItem(LIGHT_THEME_STORAGE_KEY, next);
    } catch {
      // 隐私模式下忽略存储异常
    }
  }, []);

  const setAppearance = useCallback((next: AppearanceMode) => {
    setAppearanceState(next);
    try {
      window.localStorage.setItem(APPEARANCE_STORAGE_KEY, next);
    } catch {
      // 隐私模式下忽略存储异常
    }
  }, []);

  const value = useMemo(
    () => ({ lightTheme, appearance, resolvedAppearance, setLightTheme, setAppearance }),
    [lightTheme, appearance, resolvedAppearance, setLightTheme, setAppearance],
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
