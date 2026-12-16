import type { ProviderKind } from '@kator/contracts';

/**
 * What leaves the computer once the person allows a provider. Shown before the first message
 * and kept here so the chat and settings cannot describe the same provider differently.
 */
export const PROVIDER_CONSENT_TEXT: Record<ProviderKind, string> = {
  mock: 'The mock agent runs on this computer and sends nothing out.',
  codex:
    'Your messages, the project details the agent reads and any contact sheets it requests (small still frames sampled from your footage) go to Codex CLI, using your own OpenAI account.',
  claude:
    'Your messages, the project details the agent reads and any contact sheets it requests (small still frames sampled from your footage) go to Claude Code CLI, using your own Anthropic account.',
};

/** A settings-sized version of the same fact. */
export const PROVIDER_SUMMARY_TEXT: Record<ProviderKind, string> = {
  mock: 'Runs on this computer and sends nothing out.',
  codex: 'Uses your own OpenAI account through Codex CLI.',
  claude: 'Uses your own Anthropic account through Claude Code CLI.',
};
