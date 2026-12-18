import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { api } from "@/services/api";
import {
  APPEARANCE_STORAGE_KEY,
  DEFAULT_PAGE_EFFECT,
  PAGE_EFFECT_STORAGE_KEY,
  applyAppearanceToElement,
  applyPageEffectToElement,
  cleanupLegacyThemeStorage,
  readStoredAppearance,
  readStoredPageEffect,
  PAGE_EFFECT_OPTIONS,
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
  /** 登录后从账号同步页面风格（2026-12-18 徐需求：主题跟随账号跨设备，不再只存 localStorage） */
  syncPageEffectFromAccount: () => Promise<void>;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const isLoginRoute = /(?:^|\/)login\/?$/.test(location.pathname || "");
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

  // 登录页固定原版 baseline 外观，不随用户所选页面风格变色；进入工作台后立即恢复已选风格
  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    applyPageEffectToElement(
      document.documentElement,
      isLoginRoute ? DEFAULT_PAGE_EFFECT : pageEffect,
    );
  }, [pageEffect, isLoginRoute]);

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
    // 同步到账号（已登录时），跨设备生效；失败静默不阻塞本地切换（下次登录再同步）
    void api.put("/users/me", { pageEffect: next }).catch(() => {});
  }, []);

  const syncingRef = useRef(false);
  const syncPageEffectFromAccount = useCallback(async () => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    try {
      const data: any = await api.get("/users/me");
      const remote = data?.user?.pageEffect as PageEffect | null | undefined;
      if (remote && PAGE_EFFECT_OPTIONS.some((option) => option.key === remote)) {
        // 账号有偏好：账号为准覆盖本机（跨设备一致，最后设置的设备生效）
        setPageEffectState(remote);
        try {
          window.localStorage.setItem(PAGE_EFFECT_STORAGE_KEY, remote);
        } catch {
          // 忽略存储异常
        }
      } else {
        // 账号无偏好：本机已有非默认设置则上传一次（老用户 localStorage 设置迁移上账号）
        const local = readStoredPageEffect(window.localStorage);
        if (local && local !== DEFAULT_PAGE_EFFECT) {
          await api.put("/users/me", { pageEffect: local }).catch(() => {});
        }
      }
    } catch {
      // 未登录/网络失败：保持本机 localStorage 行为
    } finally {
      syncingRef.current = false;
    }
  }, []);

  const value = useMemo(
    () => ({
      appearance,
      resolvedAppearance,
      setAppearance,
      pageEffect,
      setPageEffect,
      syncPageEffectFromAccount,
    }),
    [appearance, resolvedAppearance, setAppearance, pageEffect, setPageEffect, syncPageEffectFromAccount],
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
