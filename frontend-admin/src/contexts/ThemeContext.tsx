import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  APPEARANCE_STORAGE_KEY,
  BG_EFFECT_STORAGE_KEY,
  applyAppearanceToElement,
  applyBgEffectToElement,
  cleanupLegacyThemeStorage,
  readStoredAppearance,
  readStoredBgEffect,
  resolveAppearance,
  type AppearanceMode,
  type BgEffect,
  type ResolvedAppearance,
} from "@/lib/theme";

interface ThemeContextValue {
  appearance: AppearanceMode;
  resolvedAppearance: ResolvedAppearance;
  setAppearance: (next: AppearanceMode) => void;
  bgEffect: BgEffect;
  setBgEffect: (next: BgEffect) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function detectSystemDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [appearance, setAppearanceState] = useState<AppearanceMode>(() => {
    if (typeof window === "undefined") return "system";
    cleanupLegacyThemeStorage(window.localStorage);
    return readStoredAppearance(window.localStorage);
  });
  const [bgEffect, setBgEffectState] = useState<BgEffect>(() => {
    if (typeof window === "undefined") return "none";
    return readStoredBgEffect(window.localStorage);
  });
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
    applyAppearanceToElement(document.documentElement, resolvedAppearance);
  }, [resolvedAppearance]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    applyBgEffectToElement(document.documentElement, bgEffect);
  }, [bgEffect]);

  const setAppearance = useCallback((next: AppearanceMode) => {
    setAppearanceState(next);
    try {
      window.localStorage.setItem(APPEARANCE_STORAGE_KEY, next);
    } catch {
      // 隐私模式下忽略存储异常
    }
  }, []);

  const setBgEffect = useCallback((next: BgEffect) => {
    setBgEffectState(next);
    try {
      window.localStorage.setItem(BG_EFFECT_STORAGE_KEY, next);
    } catch {
      // 隐私模式下忽略存储异常
    }
  }, []);

  const value = useMemo(
    () => ({ appearance, resolvedAppearance, setAppearance, bgEffect, setBgEffect }),
    [appearance, resolvedAppearance, setAppearance, bgEffect, setBgEffect],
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
