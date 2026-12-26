// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { createI18nValue } from './context.js';
import {
  applyResolvedLocale,
  DEFAULT_LOCALE_PREFERENCE,
  EN_MESSAGES,
  formatLocalizedBytes,
  formatLocalizedDuration,
  formatLocalizedNumber,
  getSystemLocale,
  intlLocaleTag,
  KM_MESSAGES,
  LOCALE_STORAGE_KEY,
  parseLocalePreference,
  readLocalePreference,
  resolveLocale,
  selectPlural,
  translate,
  translatePlural,
  truncateGraphemes,
  writeLocalePreference,
} from './index.js';

function placeholdersOf(template: string): string[] {
  return [...template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]!).sort();
}

describe('i18n message catalog parity', () => {
  it('defines matching non-empty Khmer translations and identical placeholders for every English key', () => {
    const enKeys = Object.keys(EN_MESSAGES) as (keyof typeof EN_MESSAGES)[];
    const kmKeys = Object.keys(KM_MESSAGES) as (keyof typeof KM_MESSAGES)[];
    expect(kmKeys.sort()).toEqual([...enKeys].sort());

    for (const key of enKeys) {
      const enVal = EN_MESSAGES[key];
      const kmVal = KM_MESSAGES[key];
      expect(enVal.trim().length, `Empty EN string for ${key}`).toBeGreaterThan(0);
      expect(kmVal.trim().length, `Empty KM string for ${key}`).toBeGreaterThan(0);
      expect(placeholdersOf(kmVal), `Placeholder mismatch for ${key}`).toEqual(
        placeholdersOf(enVal),
      );
    }
  });
});

describe('locale preference and Western numerals', () => {
  it('parses, persists, resolves system Khmer/English, and sets documentElement.lang', () => {
    window.localStorage.clear();
    expect(readLocalePreference()).toBe(DEFAULT_LOCALE_PREFERENCE);
    expect(parseLocalePreference('fr')).toBe('en');
    expect(parseLocalePreference('km')).toBe('km');
    expect(parseLocalePreference('system')).toBe('system');

    expect(writeLocalePreference('km')).toBe(true);
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('km');
    expect(readLocalePreference()).toBe('km');

    expect(getSystemLocale({ language: 'km-KH', languages: ['km-KH', 'en-US'] })).toBe('km');
    expect(getSystemLocale({ language: 'fr-FR', languages: ['fr-FR'] })).toBe('en');
    expect(resolveLocale('system', 'km')).toBe('km');
    expect(resolveLocale('en', 'km')).toBe('en');

    applyResolvedLocale('km');
    expect(document.documentElement.lang).toBe('km');
    applyResolvedLocale('en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('keeps Western tabular digits (0-9) when formatting numbers, bytes, and durations in Khmer', () => {
    expect(intlLocaleTag('km')).toBe('km-KH-u-nu-latn');
    const formatted = formatLocalizedNumber('km', 1920);
    expect(formatted).toMatch(/[0-9]/);
    expect(formatted).not.toMatch(/[\u17e0-\u17e9]/);

    expect(formatLocalizedBytes('km', 2_621_440)).toBe('2.5 MB');
    expect(formatLocalizedDuration('km', 65_000)).toBe('1 នាទី 05 វិនាទី');
    expect(formatLocalizedDuration('en', 65_000)).toBe('1m 05s');
  });

  it('handles CLDR plural categories cleanly for English and Khmer', () => {
    expect(selectPlural('en', 1)).toBe('one');
    expect(selectPlural('en', 2)).toBe('other');
    expect(selectPlural('km', 1)).toBe('other');
    expect(selectPlural('km', 5)).toBe('other');

    expect(translatePlural('en', 'timeline.clipCount', 1)).toBe('1 clip');
    expect(translatePlural('en', 'timeline.clipCount', 3)).toBe('3 clips');
    expect(translatePlural('km', 'timeline.clipCount', 1)).toBe('1 ឈុត');
    expect(translatePlural('km', 'timeline.clipCount', 3)).toBe('3 ឈុត');
    expect(translate('km', 'header.exportingPercent', { pct: 42 })).toBe('កំពុងនាំចេញ 42%');
  });

  it('truncates Khmer text on grapheme cluster boundaries without splitting coeng/vowels', () => {
    // Each Khmer syllable like "ខ្ញុំ" or "សួស្ដី" consists of multiple Unicode code points.
    const khmerText = 'ខ្ញុំសូមស្វាគមន៍មកកាន់កម្មវិធីកាត់តវីដេអូ';
    const truncated = truncateGraphemes(khmerText, 6);
    expect(truncated).toBe('ខ្ញុំសូមស្វាគ…');
    // Must not leave a trailing standalone virama/coeng sign (U+17D2).
    expect(truncated.slice(0, -1).endsWith('\u17D2')).toBe(false);
  });

  it('says how long ago a day was in both languages, then gives the date', () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 25, 0, 30), toFake: ['Date'] });
    try {
      const day = (locale: 'en' | 'km', ...at: [number, number, number]) =>
        createI18nValue(locale).formatDay(new Date(2026, ...at));
      expect(day('en', 11, 25, 0)).toBe('Today');
      expect(day('en', 11, 24, 23)).toBe('Yesterday');
      expect(day('en', 11, 19, 12)).toBe('6 days ago');
      expect(day('en', 11, 18, 12)).toBe('Dec 18, 2026');
      expect(day('km', 11, 25, 0)).toBe('ថ្ងៃនេះ');
      expect(day('km', 11, 22, 12)).toBe('3 ថ្ងៃមុន');
      expect(createI18nValue('en').formatDay('not a date')).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });
});
