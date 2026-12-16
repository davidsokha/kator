import { selectPlural } from './format.js';
import type { SupportedLocale } from './locale.js';
import { EN_MESSAGES, type MessageKey } from './messages/en.js';
import { KM_MESSAGES } from './messages/km.js';

export type MessageCatalog = Record<MessageKey, string>;

export const MESSAGE_CATALOGS: Record<SupportedLocale, MessageCatalog> = {
  en: EN_MESSAGES,
  km: KM_MESSAGES,
};

export type TranslationParams = Readonly<Record<string, string | number>>;

type PluralKey<K extends MessageKey> = K extends `${infer Prefix}.other`
  ? `${Prefix}.one` extends MessageKey
    ? Prefix
    : never
  : never;

export type PluralMessagePrefix = PluralKey<MessageKey>;

const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;

export function interpolateMessage(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(PLACEHOLDER_RE, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

export function translate(
  locale: SupportedLocale,
  key: MessageKey,
  params?: TranslationParams,
): string {
  const catalog = MESSAGE_CATALOGS[locale] ?? EN_MESSAGES;
  const template = catalog[key] ?? EN_MESSAGES[key];
  return interpolateMessage(template, params);
}

export function translatePlural(
  locale: SupportedLocale,
  prefix: PluralMessagePrefix,
  count: number,
  params?: TranslationParams,
): string {
  const category = selectPlural(locale, count);
  const candidate = `${prefix}.${category}` as MessageKey;
  const catalog = MESSAGE_CATALOGS[locale] ?? EN_MESSAGES;
  const fallback = `${prefix}.other` as MessageKey;
  const template = catalog[candidate] ?? catalog[fallback] ?? EN_MESSAGES[fallback];
  return interpolateMessage(template, { count, ...params });
}
