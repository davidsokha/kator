import type { ProviderKind } from '@kator/contracts';

/**
 * What leaves the computer once a provider is selected. The person selects a provider and model
 * in the chat or Settings instead of clicking a separate approval step, so both places describe
 * the same destination from here.
 */
export const PROVIDER_SUMMARY_TEXT: Record<ProviderKind, string> = {
  mock: 'Runs on this computer and sends nothing out.',
  codex: 'Uses your own OpenAI account through Codex CLI.',
  claude: 'Uses your own Anthropic account through Claude Code CLI.',
};
