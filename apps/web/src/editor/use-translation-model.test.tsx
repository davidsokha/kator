// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  translationDestination,
  type ProviderCatalogEntry,
  type ProviderKind,
} from '@kator/contracts';
import { useTranslationModel } from './use-translation-model.js';

const entry = (provider: ProviderKind, ...ids: string[]): ProviderCatalogEntry => ({
  provider,
  models: ids.map((id, index) => ({
    id,
    label: id,
    isDefault: index === 1,
    reasoningEfforts: [],
  })),
});

describe('useTranslationModel', () => {
  beforeEach(() => localStorage.clear());

  it('offers OpenCode and says where its models send the text, but never Antigravity', () => {
    const catalog = [
      entry('codex', 'gpt'),
      entry('opencode', 'opencode/big-pickle', 'opencode-go/glm', 'anthropic/claude'),
      entry('antigravity', 'gemini'),
    ];
    const { result } = renderHook(() => useTranslationModel(catalog));
    expect(result.current?.providerOptions.map((option) => option.value)).toEqual([
      'codex',
      'opencode',
    ]);
    expect(result.current?.destination).toBe('Codex');

    act(() => result.current?.onProviderChange('opencode'));
    // The CLI's own default, not the free model it lists first.
    expect(result.current).toMatchObject({
      model: 'opencode-go/glm',
      destination: 'OpenCode Go',
      mayTrain: false,
    });
    act(() => result.current?.onModelChange('opencode/big-pickle'));
    expect(result.current).toMatchObject({ destination: 'OpenCode', mayTrain: true });
    expect(translationDestination('opencode', 'anthropic/claude')).toBe('OpenCode (anthropic)');
  });
});
