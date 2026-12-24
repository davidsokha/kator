import type { ProviderKind } from './gate3.js';

/**
 * Providers that may translate subtitle text, in the order Kator picks one by default. Antigravity
 * is left out on purpose: Google's terms do not allow using it as a plain language model.
 */
export const TRANSLATION_PROVIDERS = ['codex', 'claude', 'opencode'] as const;

export type TranslationProviderKind = (typeof TRANSLATION_PROVIDERS)[number];

export function isTranslationProvider(
  provider: ProviderKind | string | null | undefined,
): provider is TranslationProviderKind {
  return TRANSLATION_PROVIDERS.some((entry) => entry === provider);
}

/**
 * Who receives the text. OpenCode passes it to the service its model belongs to, which is the first
 * part of the model ID, so that service is named too.
 */
export function translationDestination(provider: TranslationProviderKind, model: string): string {
  if (provider === 'codex') return 'Codex';
  if (provider === 'claude') return 'Claude';
  const service = model.includes('/') ? model.slice(0, model.indexOf('/')) : '';
  if (service === 'opencode-go') return 'OpenCode Go';
  return service && service !== 'opencode' ? `OpenCode (${service})` : 'OpenCode';
}
