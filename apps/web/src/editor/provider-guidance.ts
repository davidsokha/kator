import type { ProviderKind } from '@kator/contracts';
import type { MessageKey } from '../i18n/index.js';

/**
 * What leaves the computer once a provider is selected. The person selects a provider and model
 * in the chat or Settings instead of clicking a separate approval step, so both places describe
 * the same destination from here.
 */
export const PROVIDER_SUMMARY_KEYS: Record<ProviderKind, MessageKey> = {
  mock: 'provider.summary.mock',
  codex: 'provider.summary.codex',
  claude: 'provider.summary.claude',
  opencode: 'provider.summary.opencode',
  antigravity: 'provider.summary.antigravity',
};
