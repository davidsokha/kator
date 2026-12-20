import { useState, useEffect } from 'react';
import type { ProviderCatalogEntry, ProviderKind } from '@kator/contracts';
import {
  readAgentPreferences,
  saveAgentPreferences,
  TRANSLATION_KEY,
} from './agent-preferences.js';

export function useTranslationModel(catalog: readonly ProviderCatalogEntry[] = []) {
  const [prefs, setPrefs] = useState(() => readAgentPreferences(undefined, TRANSLATION_KEY));
  useEffect(() => saveAgentPreferences(prefs, undefined, TRANSLATION_KEY), [prefs]);
  const providers = catalog.filter(
    (entry) => entry.provider === 'codex' || entry.provider === 'claude',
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
    modelOptions: models,
    reasoningEffort,
    providerOptions: providers.map((entry) => ({
      value: entry.provider,
      label: entry.provider === 'codex' ? 'Codex' : 'Claude',
    })),
    onProviderChange: (next: ProviderKind) => setPrefs((prev) => ({ ...prev, provider: next })),
    onModelChange: (id: string) =>
      setPrefs((prev) => ({ ...prev, provider, models: { ...prev.models, [provider]: id } })),
    onReasoningChange: (id: string) =>
      setPrefs((prev) => ({ ...prev, provider, reasoning: { ...prev.reasoning, [provider]: id } })),
  };
}
export type TranslationModel = ReturnType<typeof useTranslationModel>;
