import React, { createContext, useState, useEffect } from 'react';
import type { ReactNode } from 'react';

type Theme = 'light' | 'dark';
export type ThemePreference = Theme | 'system';

export interface ThemeContextType {
  theme: Theme;
  /** 'system' when no explicit choice is stored and the OS preference is followed. */
  preference: ThemePreference;
  setTheme: (theme: Theme) => void;
  setPreference: (preference: ThemePreference) => void;
  toggleTheme: () => void;
}

const getSystemTheme = (): Theme =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

// Exported for the useTheme hook (hooks/useTheme.ts), like ToastContext.
export { ThemeContext };

export const ThemeProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  // Single localStorage read shared between both state initializers
  const storedTheme = (() => {
    if (typeof window === 'undefined') return null;
    try {
      const stored = localStorage.getItem('theme');
      return stored === 'light' || stored === 'dark' ? stored : null;
    } catch {
      return null;
    }
  })();

  const [hasUserPreference, setHasUserPreference] = useState<boolean>(
    () => storedTheme !== null,
  );

  const [theme, setTheme] = useState<Theme>(() => {
    return storedTheme ?? getSystemTheme();
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const root = document.documentElement;
    if (theme === 'dark') {
      root.setAttribute('data-theme', 'dark');
    } else {
      root.removeAttribute('data-theme');
    }

    try {
      if (hasUserPreference) {
        localStorage.setItem('theme', theme);
      } else {
        localStorage.removeItem('theme');
      }
    } catch {
      // ignore storage errors (e.g., private mode)
    }
  }, [theme, hasUserPreference]);

  useEffect(() => {
    if (typeof window === 'undefined' || hasUserPreference || !window.matchMedia) return;

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (event: MediaQueryListEvent) => {
      setTheme(event.matches ? 'dark' : 'light');
    };

    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, [hasUserPreference]);

  const toggleTheme = () => {
    setHasUserPreference(true);
    setTheme((currentTheme) => (currentTheme === 'dark' ? 'light' : 'dark'));
  };

  const setThemePreference = (nextTheme: Theme) => {
    setHasUserPreference(true);
    setTheme(nextTheme);
  };

  // 'system' clears the stored choice (the effect above removes the localStorage key)
  // and re-enables OS-level tracking via the media-query listener.
  const setPreference = (next: ThemePreference) => {
    if (next === 'system') {
      setHasUserPreference(false);
      setTheme(getSystemTheme());
    } else {
      setThemePreference(next);
    }
  };

  const preference: ThemePreference = hasUserPreference ? theme : 'system';

  return (
    <ThemeContext.Provider
      value={{ theme, preference, setTheme: setThemePreference, setPreference, toggleTheme }}
    >
      {children}
    </ThemeContext.Provider>
  );
};
