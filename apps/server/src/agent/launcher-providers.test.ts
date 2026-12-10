import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assertProviderDockerRuntime } from './docker-provider.js';
import { launcherProviderOptions } from './launcher-providers.js';

vi.mock('./docker-provider.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./docker-provider.js')>()),
  assertProviderDockerRuntime: vi.fn(),
}));

const configured = {
  KATOR_LIVE_PROVIDER_CONSENT: '1',
  KATOR_PROVIDER_PROFILE_VOLUMES: '{"codex":"codex-profile","claude":"claude-profile"}',
  KATOR_PROVIDER_NETWORK_ID: 'a'.repeat(64),
  KATOR_PROVIDER_GATEWAY_IPV4: '172.18.0.2',
  KATOR_PROVIDER_IMAGE_ID: `sha256:${'b'.repeat(64)}`,
  KATOR_CODEX_BINARY: '/opt/provider/codex',
  KATOR_CLAUDE_BINARY: '/opt/provider/claude',
  KATOR_CODEX_EFFORT: 'low',
  KATOR_CLAUDE_EFFORT: 'medium',
};

beforeEach(() => vi.mocked(assertProviderDockerRuntime).mockReset());

describe('provider settings used by pnpm kator', () => {
  it('keeps the default launcher offline even with provider settings present', () => {
    expect(launcherProviderOptions({ ...configured, KATOR_LIVE_PROVIDER_CONSENT: '0' })).toEqual({
      adapters: [],
      policy: { allowLiveExecution: false },
    });
    expect(assertProviderDockerRuntime).not.toHaveBeenCalled();
  });

  it('registers exactly the two profiles behind the verified gateway without an API-key fallback', () => {
    const options = launcherProviderOptions({
      ...configured,
      OPENAI_API_KEY: 'unused',
      ANTHROPIC_API_KEY: 'unused',
    });
    expect(options.adapters.map((adapter) => adapter.kind)).toEqual(['codex', 'claude']);
    expect(options.policy).toMatchObject({
      allowLiveExecution: true,
      osSandboxMode: 'required',
      passProviderAuthEnv: false,
      executionTimeoutMs: 25_000,
      maxTurnsPerProvider: 2,
      codexReasoningEffort: 'low',
      claudeReasoningEffort: 'medium',
    });
    expect(assertProviderDockerRuntime).toHaveBeenCalledWith(options.policy.dockerRuntime);
    expect(JSON.stringify(options.policy)).not.toContain('unused');
    const single = launcherProviderOptions({
      ...configured,
      KATOR_PROVIDER_PROFILE_VOLUMES: '{"claude":"claude-profile"}',
    });
    expect(single.adapters.map((adapter) => adapter.kind)).toEqual(['claude']);
    expect(single.policy.codexExecutablePath).toBeUndefined();
  });

  it.each([
    '{}',
    'null',
    '{"other":"profile"}',
    '{"codex":"../profile"}',
    '{"codex":"p","claude":"p"}',
  ])('rejects unusable profiles (%s) before gateway inspection', (profileVolumes) => {
    expect(() =>
      launcherProviderOptions({
        ...configured,
        KATOR_PROVIDER_PROFILE_VOLUMES: profileVolumes,
      }),
    ).toThrow(/profile/i);
    expect(assertProviderDockerRuntime).not.toHaveBeenCalled();
  });

  it('refuses a gateway verification failure without forwarding raw Docker output', () => {
    vi.mocked(assertProviderDockerRuntime).mockImplementationOnce(() => {
      throw new Error('private diagnostics');
    });
    expect(() => launcherProviderOptions(configured)).toThrow(
      'Cannot verify the restricted native provider gateway or profile volumes',
    );
  });
});
