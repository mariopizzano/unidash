export type Theme = 'light' | 'dark';

export const STORAGE_KEY = 'unidash.theme';

/** Dark is the product default; a stored preference always wins. */
export const DEFAULT_THEME: Theme = 'dark';

function isTheme(value: unknown): value is Theme {
  return value === 'light' || value === 'dark';
}

/** Read the persisted theme preference. Returns null when unset, invalid or storage is unavailable. */
export function readStoredTheme(): Theme | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return isTheme(value) ? value : null;
  } catch {
    return null;
  }
}

/** Resolve the operating system colour-scheme preference (informational helper). */
export function systemTheme(): Theme {
  try {
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: light)').matches) {
      return 'light';
    }
  } catch {
    /* matchMedia unavailable */
  }
  return DEFAULT_THEME;
}

/** Apply a theme to the document root and return it. */
export function applyTheme(theme: Theme): Theme {
  document.documentElement.dataset.uiTheme = theme;
  return theme;
}

/** Resolve stored preference or the dark default, apply it to the document and return it. */
export function initTheme(): Theme {
  const stored = readStoredTheme();
  return applyTheme(stored ?? DEFAULT_THEME);
}

/** Persist a theme preference. Storage failures are ignored. */
export function storeTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    /* storage blocked or full: preference stays in memory for this session */
  }
}
