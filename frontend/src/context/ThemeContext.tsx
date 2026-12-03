import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { StatusBar, Style } from '@capacitor/status-bar';

export type Theme = 'light' | 'dark';
type ThemePreference = Theme | 'system';

interface ThemeContextValue {
  theme: Theme;
  preference: ThemePreference;
  toggleTheme: () => void;
  setTheme: (theme: Theme) => void;
  setPreference: (preference: ThemePreference) => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

const STORAGE_KEY = 'vistaar-theme';
const DARK_QUERY = '(prefers-color-scheme: dark)';

function getSystemTheme(): Theme {
  return typeof window !== 'undefined' && window.matchMedia?.(DARK_QUERY)?.matches ? 'dark' : 'light';
}

export const ThemeProvider = ({ children }: { children: ReactNode }) => {
  const [preference, setPreference] = useState<ThemePreference>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // Storage can be unavailable in private browsing.
    }
    return 'system';
  });
  const [systemTheme, setSystemTheme] = useState<Theme>(getSystemTheme);
  const theme = preference === 'system' ? systemTheme : preference;

  useEffect(() => {
    const media = window.matchMedia?.(DARK_QUERY);
    function onChange(event: MediaQueryListEvent) {
      setSystemTheme(event.matches ? 'dark' : 'light');
    }
    media?.addEventListener?.('change', onChange);
    return () => media?.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.crmTheme = theme;
    if (theme === 'dark') {
      root.classList.add('dark');
      root.setAttribute('data-theme', 'dark');
      root.style.colorScheme = 'dark';
      StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
      StatusBar.setBackgroundColor({ color: '#0b0f19' }).catch(() => {});
    } else {
      root.classList.remove('dark');
      root.setAttribute('data-theme', 'light');
      root.style.colorScheme = 'light';
      StatusBar.setStyle({ style: Style.Light }).catch(() => {});
      StatusBar.setBackgroundColor({ color: '#ffffff' }).catch(() => {});
    }

  }, [theme]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, preference); } catch { /* Storage is optional. */ }
  }, [preference]);

  return (
    <ThemeContext.Provider value={{ theme, preference, setPreference, setTheme: setPreference,
      toggleTheme: () => setPreference(theme === 'light' ? 'dark' : 'light') }}>
      {children}
    </ThemeContext.Provider>
  );
};

// The context and its consumer hook form one public interface.
// eslint-disable-next-line react-refresh/only-export-components
export const useTheme = (): ThemeContextValue => {
  const context = useContext(ThemeContext);
  if (!context) {
    return {
      theme: 'light',
      preference: 'system',
      toggleTheme: () => {},
      setTheme: () => {},
      setPreference: () => {},
    };
  }
  return context;
};

