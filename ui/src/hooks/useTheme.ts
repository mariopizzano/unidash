import { useCallback, useEffect, useState } from 'react';
import {
  STORAGE_KEY,
  applyTheme,
  initTheme,
  readStoredTheme,
  storeTheme,
  type Theme,
} from '../lib/theme';

function currentTheme(): Theme {
  const applied = document.documentElement.dataset.uiTheme;
  if (applied === 'light' || applied === 'dark') return applied;
  return initTheme();
}

export function useTheme(): { theme: Theme; toggleTheme: () => void } {
  const [theme, setTheme] = useState<Theme>(currentTheme);

  // Keep multiple tabs in sync when another tab toggles the theme.
  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== null && event.key !== STORAGE_KEY) return;
      const stored = readStoredTheme();
      if (stored) setTheme(applyTheme(stored));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const toggleTheme = useCallback((): void => {
    setTheme((prev) => {
      const next: Theme = prev === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      storeTheme(next);
      return next;
    });
  }, []);

  return { theme, toggleTheme };
}
