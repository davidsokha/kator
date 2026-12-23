import { describe, expect, it } from 'vitest';
import {
  LIVE_PROVIDER_DESCRIPTORS,
  getLiveProviderDescriptor,
  type LiveProviderKind,
} from './provider-descriptors.js';

describe('provider-descriptors', () => {
  it('defines distinct descriptors for every live provider without fallback sharing', () => {
    const codex = getLiveProviderDescriptor('codex');
    const claude = getLiveProviderDescriptor('claude');

    expect(Object.keys(LIVE_PROVIDER_DESCRIPTORS).sort()).toEqual([
      'antigravity',
      'claude',
      'codex',
      'opencode',
    ]);
    expect(codex.apiKeyEnvVar).toBe('OPENAI_API_KEY');
    expect(claude.apiKeyEnvVar).toBe('ANTHROPIC_API_KEY');
    expect(codex.configDirEnvVar).toBe('CODEX_HOME');
    expect(claude.configDirEnvVar).toBe('CLAUDE_CONFIG_DIR');
    expect(codex.binaryOverrideEnvVar).toBe('KATOR_CODEX_BINARY');
    expect(claude.binaryOverrideEnvVar).toBe('KATOR_CLAUDE_BINARY');
    expect(codex.sandboxProfileTarget).toBe('/sandbox/home/.codex');
    expect(claude.sandboxProfileTarget).toBe('/sandbox/home/.claude');
    expect(claude.sandboxConfigFileTarget).toBe('/sandbox/home/.claude.json');
    expect(codex.sandboxConfigFileTarget).toBeUndefined();
  });

  it('fails closed when an unknown provider is requested at runtime', () => {
    expect(() => getLiveProviderDescriptor('unknown' as LiveProviderKind)).toThrow(
      /Unsupported live provider/,
    );
  });
});
