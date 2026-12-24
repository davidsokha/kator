import { useState, useEffect } from 'react';
import {
  isTranslationProvider,
  translationDestination,
  type ProviderCatalogEntry,
  type ProviderKind,
} from '@kator/contracts';
import {
  readAgentPreferences,
  saveAgentPreferences,
  TRANSLATION_KEY,
} from './agent-preferences.js';

const TRANSLATION_LABELS = { codex: 'Codex', claude: 'Claude', opencode: 'OpenCode' } as const;

export function useTranslationModel(catalog: readonly ProviderCatalogEntry[] = []) {
  const [prefs, setPrefs] = useState(() => readAgentPreferences(undefined, TRANSLATION_KEY));
  useEffect(() => saveAgentPreferences(prefs, undefined, TRANSLATION_KEY), [prefs]);
  const providers = catalog.flatMap(({ provider, models }) =>
    isTranslationProvider(provider) ? [{ provider, models }] : [],
  );
  const current =
    providers.find((entry) => entry.provider === prefs.provider) ??
    providers.find((entry) => entry.models.length > 0) ??
    providers[0];
  if (!current) return undefined;
  const { provider, models } = current;
  const model =
    prefs.models[provider] || models.find((m) => m.isDefault)?.id || models[0]?.id || '';
  const option = models.find((m) => m.id === model);
  const reasoningEffort =
    option?.reasoningEfforts.find((e) => e.id === prefs.reasoning[provider])?.id ??
    option?.defaultReasoningEffort ??
    option?.reasoningEfforts[0]?.id;
  return {
    provider,
    model,
    /** Who receives the subtitle text, for the notices shown before it is sent. */
    destination: translationDestination(provider, model),
    /** OpenCode says some of its free models may use the text to improve them. */
    mayTrain: provider === 'opencode' && /-free$|\/big-pickle$/.test(model),
    modelOptions: models,
    reasoningEffort,
    providerOptions: providers.map((entry) => ({
      value: entry.provider,
      label: TRANSLATION_LABELS[entry.provider],
    })),
    onProviderChange: (next: ProviderKind) => setPrefs((prev) => ({ ...prev, provider: next })),
    onModelChange: (id: string) =>
      setPrefs((prev) => ({ ...prev, provider, models: { ...prev.models, [provider]: id } })),
    onReasoningChange: (id: string) =>
      setPrefs((prev) => ({ ...prev, provider, reasoning: { ...prev.reasoning, [provider]: id } })),
  };
}
export type TranslationModel = ReturnType<typeof useTranslationModel>;
