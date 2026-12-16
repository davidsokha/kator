import { useCallback, useEffect, useState } from 'react';

export type SupportedLocale = 'en' | 'km';
export type LocalePreference = 'system' | SupportedLocale;

export const LOCALE_STORAGE_KEY = 'kator.settings.locale';
export const DEFAULT_LOCALE_PREFERENCE: LocalePreference = 'en';

export function parseLocalePreference(raw: unknown): LocalePreference {
  if (raw === 'system' || raw === 'en' || raw === 'km') {
    return raw;
  }
  return DEFAULT_LOCALE_PREFERENCE;
}

function safeLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readLocalePreference(
  storage: Pick<Storage, 'getItem'> | null = typeof window !== 'undefined'
    ? safeLocalStorage()
    : null,
): LocalePreference {
  if (!storage) return DEFAULT_LOCALE_PREFERENCE;
  try {
    return parseLocalePreference(storage.getItem(LOCALE_STORAGE_KEY));
  } catch {
    return DEFAULT_LOCALE_PREFERENCE;
  }
}

export function writeLocalePreference(
  preference: LocalePreference,
  storage: Pick<Storage, 'setItem'> | null = typeof window !== 'undefined'
    ? safeLocalStorage()
    : null,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(LOCALE_STORAGE_KEY, preference);
    return true;
  } catch {
    return false;
  }
}

/** Matches BCP-47 language tags from navigator.languages / navigator.language. */
export function matchSupportedLocale(tag: string | null | undefined): SupportedLocale | null {
  if (!tag) return null;
  const primary = tag.trim().toLowerCase().split(/[-_]/)[0];
  if (primary === 'km') return 'km';
  if (primary === 'en') return 'en';
  return null;
}

export function getSystemLocale(
  nav: Pick<Navigator, 'language' | 'languages'> | undefined = typeof navigator !== 'undefined'
    ? navigator
    : undefined,
): SupportedLocale {
  if (!nav) return 'en';
  const candidates =
    Array.isArray(nav.languages) && nav.languages.length > 0 ? nav.languages : [nav.language];
  for (const candidate of candidates) {
    const matched = matchSupportedLocale(candidate);
    if (matched) return matched;
  }
  return 'en';
}

export function resolveLocale(
  preference: LocalePreference,
  systemLocale: SupportedLocale,
): SupportedLocale {
  if (preference === 'en' || preference === 'km') {
    return preference;
  }
  return systemLocale;
}

/**
 * Intl BCP-47 tag for formatting numbers, dates, and lists. Khmer uses `-u-nu-latn` so editor
 * numerals, dimensions, and counts always render in Western tabular digits (0-9) per ADR-L10N-01.
 */
export function intlLocaleTag(locale: SupportedLocale): string {
  return locale === 'km' ? 'km-KH-u-nu-latn' : 'en-US';
}

export function applyResolvedLocale(
  resolved: SupportedLocale,
  root: HTMLElement | null = typeof document !== 'undefined' ? document.documentElement : null,
): void {
  if (!root) return;
  root.lang = resolved;
}

/**
 * Persists the user's UI language preference ('system' | 'en' | 'km') in localStorage,
 * resolves 'system' against navigator languages, and keeps DOM `lang` + other tabs in sync.
 */
export function useLocalePreference() {
  const [preference, setPreferenceState] = useState<LocalePreference>(() => readLocalePreference());
  const [systemLocale, setSystemLocale] = useState<SupportedLocale>(() => getSystemLocale());

  const resolvedLocale = resolveLocale(preference, systemLocale);

  useEffect(() => {
    applyResolvedLocale(resolvedLocale);
  }, [resolvedLocale]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onLanguageChange = () => {
      setSystemLocale(getSystemLocale());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === LOCALE_STORAGE_KEY) {
        setPreferenceState(parseLocalePreference(event.newValue));
      }
    };
    window.addEventListener('languagechange', onLanguageChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('languagechange', onLanguageChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setPreference = useCallback((next: LocalePreference) => {
    setPreferenceState(next);
    writeLocalePreference(next);
  }, []);

  return { preference, resolvedLocale, setPreference } as const;
}
