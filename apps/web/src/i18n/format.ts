import { intlLocaleTag, type SupportedLocale } from './locale.js';

const pluralRulesCache = new Map<SupportedLocale, Intl.PluralRules>();

function getPluralRules(locale: SupportedLocale): Intl.PluralRules {
  let cached = pluralRulesCache.get(locale);
  if (!cached) {
    cached = new Intl.PluralRules(locale);
    pluralRulesCache.set(locale, cached);
  }
  return cached;
}

/** Resolves the CLDR plural category ('one', 'other', etc.) for a given locale and count. */
export function selectPlural(locale: SupportedLocale, count: number): Intl.LDMLPluralRule {
  return getPluralRules(locale).select(count);
}

/** Formats a number using Western tabular digits (`0-9`) for both English and Khmer. */
export function formatLocalizedNumber(
  locale: SupportedLocale,
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(intlLocaleTag(locale), options).format(value);
}

/** Formats a timestamp or Date for UI display with Western numerals (`0-9`). */
export function formatLocalizedDateTime(
  locale: SupportedLocale,
  value: Date | number | string,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' },
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(intlLocaleTag(locale), options).format(date);
}

/** Formats a byte count into localized human-readable units using Western numerals. */
export function formatLocalizedBytes(locale: SupportedLocale, bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) {
    return `${formatLocalizedNumber(locale, Math.round(bytes))} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    const digits = kb >= 100 ? 0 : 1;
    return `${formatLocalizedNumber(locale, kb, { maximumFractionDigits: digits })} KB`;
  }
  const mb = kb / 1024;
  if (mb < 1024) {
    const digits = mb >= 100 ? 0 : 1;
    return `${formatLocalizedNumber(locale, mb, { maximumFractionDigits: digits })} MB`;
  }
  const gb = mb / 1024;
  return `${formatLocalizedNumber(locale, gb, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })} GB`;
}

/** Formats a duration in milliseconds as `41s` / `3m 06s` (or Khmer units `41 វិនាទី` / `3 នាទី 06 វិនាទី`). */
export function formatLocalizedDuration(
  locale: SupportedLocale,
  durationMs: number | undefined,
): string | null {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) {
    return null;
  }
  const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (locale === 'km') {
    if (minutes === 0) return `${totalSeconds} វិនាទី`;
    return `${minutes} នាទី ${String(seconds).padStart(2, '0')} វិនាទី`;
  }
  if (minutes === 0) return `${totalSeconds}s`;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

/**
 * Truncates text at grapheme cluster boundaries (`Intl.Segmenter`) so Khmer subscripts and
 * combining vowels are never sliced in half.
 */
export function truncateGraphemes(
  text: string,
  maxGraphemes: number,
  locale: SupportedLocale = 'en',
): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (maxGraphemes <= 0) return '';
  const SegmenterCtor = (
    Intl as unknown as {
      Segmenter?: new (
        loc: string,
        opts: { granularity: 'grapheme' },
      ) => { segment(s: string): Iterable<{ segment: string }> };
    }
  ).Segmenter;
  const graphemes = SegmenterCtor
    ? Array.from(
        new SegmenterCtor(locale, { granularity: 'grapheme' }).segment(flat),
        (s) => s.segment,
      )
    : Array.from(flat);
  if (graphemes.length <= maxGraphemes) return flat;
  const keep = Math.max(0, maxGraphemes - 1);
  return `${graphemes.slice(0, keep).join('')}…`;
}
