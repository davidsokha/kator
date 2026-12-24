// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  EDIT_MODE_KEY,
  readEditMode,
  saveEditMode,
  defaultAgentPreferences,
  readAgentPreferences,
  readDisabledProviders,
  saveAgentPreferences,
  saveDisabledProviders,
} from './agent-preferences.js';

describe('agent preferences', () => {
  it('round-trips the selected provider, model and reasoning per provider', () => {
    window.localStorage.clear();
    saveAgentPreferences({
      provider: 'claude',
      models: { mock: 'mock-v1', claude: 'claude-opus-5-5', codex: 'gpt-6-luna' },
      reasoning: { claude: 'high', codex: 'medium' },
    });
    expect(readAgentPreferences()).toEqual({
      provider: 'claude',
      models: { mock: 'mock-v1', claude: 'claude-opus-5-5', codex: 'gpt-6-luna' },
      reasoning: { claude: 'high', codex: 'medium' },
    });
  });

  it('remembers disabled providers and ignores malformed ones', () => {
    window.localStorage.clear();
    expect(readDisabledProviders()).toEqual([]);
    saveDisabledProviders(['codex']);
    expect(readDisabledProviders()).toEqual(['codex']);
    window.localStorage.setItem('kator.agent.disabledProviders', '["claude","other",1]');
    expect(readDisabledProviders()).toEqual(['claude']);
    window.localStorage.setItem('kator.agent.disabledProviders', 'not json');
    expect(readDisabledProviders()).toEqual([]);
  });

  it('ignores malformed or unknown stored values', () => {
    window.localStorage.setItem(
      'kator.agent.preferences',
      JSON.stringify({
        provider: 'other',
        models: { claude: 'claude-opus-5-5', codex: 42, unknown: 'x' },
        reasoning: { claude: 'High!', codex: 'low' },
      }),
    );
    expect(readAgentPreferences()).toEqual({
      provider: null,
      models: { mock: 'mock-v1', claude: 'claude-opus-5-5' },
      reasoning: { codex: 'low' },
    });

    window.localStorage.setItem('kator.agent.preferences', 'not json');
    expect(readAgentPreferences()).toEqual(defaultAgentPreferences());
  });
});

it('uses one global edit mode and falls back to proposals for absent or invalid settings', () => {
  const storage = window.localStorage;
  storage.clear();
  expect(readEditMode()).toBe('propose');
  for (const mode of ['auto', 'full', 'propose'] as const) {
    expect(saveEditMode(mode)).toBe(true);
    expect(readEditMode()).toBe(mode);
  }
  storage.setItem(EDIT_MODE_KEY, 'invalid');
  expect(readEditMode()).toBe('propose');
  expect(saveEditMode('full', null)).toBe(false);
  expect(readEditMode(null)).toBe('propose');
  storage.clear();
});
