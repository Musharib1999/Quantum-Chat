"use client";

import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "./AuthContext";

export type ThemeMode = "light" | "dark";

interface ThemeContextType {
  theme: ThemeMode;
  isDark: boolean;
  setTheme: (next: ThemeMode) => void;
  toggleTheme: () => void;
}

const ADMIN_STORAGE_KEY = "qg_theme_admin";
const GUEST_STORAGE_KEY = "qg_theme_guest";
const USER_STORAGE_PREFIX = "qg_theme_user:";

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

function applyThemeToDom(mode: ThemeMode) {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-theme", mode);
  document.documentElement.classList.toggle("dark", mode === "dark");
  document.documentElement.style.colorScheme = mode;
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { user } = useAuth();

  // Isolate theme storage strictly per identity:
  // - /admin* uses its own admin-only key (never affects regular/demo users)
  // - Authenticated users each get their own email-scoped key
  // - Unauthenticated/public pages use a separate guest key
  const storageKey = useMemo(() => {
    if (pathname?.startsWith("/admin")) {
      return ADMIN_STORAGE_KEY;
    }
    const email = user?.email?.trim().toLowerCase();
    if (email) {
      return `${USER_STORAGE_PREFIX}${email}`;
    }
    return GUEST_STORAGE_KEY;
  }, [pathname, user?.email]);

  const [theme, setThemeState] = useState<ThemeMode>("dark");

  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      const next: ThemeMode = saved === "light" || saved === "dark" ? saved : "dark";
      setThemeState(next);
      applyThemeToDom(next);
    } catch {
      setThemeState("dark");
      applyThemeToDom("dark");
    }

    const onStorage = (e: StorageEvent) => {
      if (e.key === storageKey && (e.newValue === "light" || e.newValue === "dark")) {
        setThemeState(e.newValue);
        applyThemeToDom(e.newValue);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [storageKey]);

  const setTheme = useCallback(
    (next: ThemeMode) => {
      setThemeState(next);
      applyThemeToDom(next);
      try {
        localStorage.setItem(storageKey, next);
      } catch {
        // ignore storage quota errors
      }
    },
    [storageKey]
  );

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const next: ThemeMode = prev === "dark" ? "light" : "dark";
      applyThemeToDom(next);
      try {
        localStorage.setItem(storageKey, next);
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, [storageKey]);

  return (
    <ThemeContext.Provider value={{ theme, isDark: theme === "dark", setTheme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextType {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    // Safe fallback if used outside provider during SSR/tests
    return {
      theme: "dark",
      isDark: true,
      setTheme: () => {},
      toggleTheme: () => {},
    };
  }
  return ctx;
}
