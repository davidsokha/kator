import { createContext, useContext, useMemo, type ReactNode } from 'react';
import {
  calendarDaysAgo,
  formatLocalizedBytes,
  formatLocalizedDateTime,
  formatLocalizedDuration,
  formatLocalizedNumber,
  truncateGraphemes,
} from './format.js';
import {
  DEFAULT_LOCALE_PREFERENCE,
  type LocalePreference,
  type SupportedLocale,
} from './locale.js';
import type { MessageKey } from './messages/en.js';
import {
  translate,
  translatePlural,
  type PluralMessagePrefix,
  type TranslationParams,
} from './translator.js';

export interface I18nContextValue {
  readonly locale: SupportedLocale;
  readonly preference: LocalePreference;
  readonly setPreference: (next: LocalePreference) => void;
  readonly t: (key: MessageKey, params?: TranslationParams) => string;
  readonly tPlural: (
    prefix: PluralMessagePrefix,
    count: number,
    params?: TranslationParams,
  ) => string;
  readonly formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string;
  readonly formatDateTime: (
    value: Date | number | string,
    options?: Intl.DateTimeFormatOptions,
  ) => string;
  /** Today, Yesterday or `n days ago` within a week, then the date. */
  readonly formatDay: (value: Date | number | string) => string;
  readonly formatBytes: (bytes: number) => string;
  readonly formatDuration: (durationMs: number | undefined) => string | null;
  readonly truncate: (text: string, maxGraphemes: number) => string;
}

export function createI18nValue(
  locale: SupportedLocale,
  preference: LocalePreference = locale,
  setPreference: (next: LocalePreference) => void = () => {},
): I18nContextValue {
  return {
    locale,
    preference,
    setPreference,
    t: (key, params) => translate(locale, key, params),
    tPlural: (prefix, count, params) => translatePlural(locale, prefix, count, params),
    formatNumber: (value, options) => formatLocalizedNumber(locale, value, options),
    formatDateTime: (value, options) => formatLocalizedDateTime(locale, value, options),
    // Not Intl.RelativeTimeFormat: Chromium has no Khmer words for it and answers in English.
    formatDay: (value) => {
      const ago = calendarDaysAgo(value);
      if (ago === 0) return translate(locale, 'date.today');
      if (ago === 1) return translate(locale, 'date.yesterday');
      return ago !== null && ago > 1 && ago < 7
        ? translate(locale, 'date.daysAgo', { count: ago })
        : formatLocalizedDateTime(locale, value, { dateStyle: 'medium' });
    },
    formatBytes: (bytes) => formatLocalizedBytes(locale, bytes),
    formatDuration: (durationMs) => formatLocalizedDuration(locale, durationMs),
    truncate: (text, maxGraphemes) => truncateGraphemes(text, maxGraphemes),
  };
}

const DEFAULT_I18N_VALUE = createI18nValue('en', DEFAULT_LOCALE_PREFERENCE);

const I18nContext = createContext<I18nContextValue>(DEFAULT_I18N_VALUE);

export function I18nProvider({
  locale,
  preference = locale,
  setPreference = () => {},
  children,
}: {
  readonly locale: SupportedLocale;
  readonly preference?: LocalePreference | undefined;
  readonly setPreference?: ((next: LocalePreference) => void) | undefined;
  readonly children: ReactNode;
}) {
  const value = useMemo(
    () => createI18nValue(locale, preference, setPreference),
    [locale, preference, setPreference],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
