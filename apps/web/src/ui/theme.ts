import { useCallback, useEffect, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'kator.settings.theme';
export const DEFAULT_THEME_PREFERENCE: ThemePreference = 'dark';

const LIGHT_MEDIA_QUERY = '(prefers-color-scheme: light)';

export function parseThemePreference(raw: unknown): ThemePreference {
  if (raw === 'system' || raw === 'light' || raw === 'dark') {
    return raw;
  }
  return DEFAULT_THEME_PREFERENCE;
}

export function readThemePreference(
  storage: Pick<Storage, 'getItem'> | null = typeof window !== 'undefined'
    ? safeLocalStorage()
    : null,
): ThemePreference {
  if (!storage) return DEFAULT_THEME_PREFERENCE;
  try {
    return parseThemePreference(storage.getItem(THEME_STORAGE_KEY));
  } catch {
    return DEFAULT_THEME_PREFERENCE;
  }
}

export function writeThemePreference(
  preference: ThemePreference,
  storage: Pick<Storage, 'setItem'> | null = typeof window !== 'undefined'
    ? safeLocalStorage()
    : null,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(THEME_STORAGE_KEY, preference);
    return true;
  } catch {
    return false;
  }
}

export function getSystemPrefersLight(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia(LIGHT_MEDIA_QUERY).matches;
  } catch {
    return false;
  }
}

export function resolveTheme(
  preference: ThemePreference,
  systemPrefersLight: boolean,
): ResolvedTheme {
  if (preference === 'light') return 'light';
  if (preference === 'dark') return 'dark';
  return systemPrefersLight ? 'light' : 'dark';
}

export function applyResolvedTheme(
  resolved: ResolvedTheme,
  root: HTMLElement | null = typeof document !== 'undefined' ? document.documentElement : null,
): void {
  if (!root) return;
  root.dataset['theme'] = resolved;
  root.style.colorScheme = resolved;
}

function safeLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Persists the user's theme preference ('system' | 'light' | 'dark') in localStorage,
 * resolves it against OS preference when set to 'system', and keeps DOM + other tabs in sync.
 */
export function useThemePreference() {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => readThemePreference());
  const [systemPrefersLight, setSystemPrefersLight] = useState<boolean>(() =>
    getSystemPrefersLight(),
  );

  const resolvedTheme = resolveTheme(preference, systemPrefersLight);

  useEffect(() => {
    applyResolvedTheme(resolvedTheme);
  }, [resolvedTheme]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    let media: MediaQueryList;
    try {
      media = window.matchMedia(LIGHT_MEDIA_QUERY);
    } catch {
      return undefined;
    }
    setSystemPrefersLight(media.matches);
    const onChange = (event: MediaQueryListEvent) => {
      setSystemPrefersLight(event.matches);
    };
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', onChange);
      return () => media.removeEventListener('change', onChange);
    }
    media.addListener(onChange);
    return () => media.removeListener(onChange);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onStorage = (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY) {
        setPreferenceState(parseThemePreference(event.newValue));
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next);
    writeThemePreference(next);
  }, []);

  return { preference, resolvedTheme, setPreference } as const;
}
