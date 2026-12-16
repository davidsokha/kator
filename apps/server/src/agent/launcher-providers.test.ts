import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertProviderDockerRuntime } from './docker-provider.js';
import { launcherProviderOptions } from './launcher-providers.js';
import { detectBubblewrapSupport } from './sandbox.js';

vi.mock('./docker-provider.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./docker-provider.js')>()),
  assertProviderDockerRuntime: vi.fn(),
}));
vi.mock('./sandbox.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sandbox.js')>()),
  detectBubblewrapSupport: vi.fn(() => true),
}));

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A fake signed-in home with installed CLI stubs, so no real provider is touched. */
function localHome(): { home: string; env: NodeJS.ProcessEnv } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-local-provider-'));
  tempDirs.push(home);
  const bin = path.join(home, 'bin');
  const appData = path.join(home, '.claude');
  const codexHome = path.join(home, '.codex');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(path.join(appData, '.credentials.json'), '{}\n');
  fs.writeFileSync(path.join(home, '.claude.json'), '{}\n');
  fs.writeFileSync(path.join(codexHome, 'auth.json'), '{}\n');
  for (const name of ['claude', 'codex']) {
    const file = path.join(bin, name);
    fs.writeFileSync(file, '#!/bin/sh\nexit 0\n');
    fs.chmodSync(file, 0o755);
  }
  return {
    home,
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` },
  };
}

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

beforeEach(() => {
  vi.mocked(assertProviderDockerRuntime).mockReset();
  vi.mocked(detectBubblewrapSupport).mockReturnValue(true);
});

describe('provider settings used by pnpm kator', () => {
  const linuxOnly = process.platform === 'linux';
  it('keeps the default launcher offline even with provider settings present', () => {
    expect(launcherProviderOptions({ ...configured, KATOR_LIVE_PROVIDER_CONSENT: '0' })).toEqual({
      adapters: [],
      policy: { allowLiveExecution: false },
    });
    expect(assertProviderDockerRuntime).not.toHaveBeenCalled();
  });

  it.skipIf(!linuxOnly)(
    'registers local signed-in CLIs without Docker or consent environment variables',
    () => {
      const { home, env } = localHome();
      const options = launcherProviderOptions({
        ...env,
        KATOR_LIVE_PROVIDER_CONSENT: undefined,
        OPENAI_API_KEY: 'unused',
        ANTHROPIC_API_KEY: 'unused',
      });
      expect(options.adapters.map((adapter) => adapter.kind)).toEqual(['codex', 'claude']);
      expect(options.policy).toMatchObject({
        allowLiveExecution: true,
        osSandboxMode: 'required',
        passProviderAuthEnv: false,
        localProfiles: {
          codex: { kind: 'codex', configDir: fs.realpathSync(path.join(home, '.codex')) },
          claude: {
            kind: 'claude',
            configDir: fs.realpathSync(path.join(home, '.claude')),
            configFile: fs.realpathSync(path.join(home, '.claude.json')),
          },
        },
      });
      expect(options.policy.dockerRuntime).toBeUndefined();
      expect(options.policy.codexExecutablePath).toBe(path.join(home, 'bin', 'codex'));
      expect(options.policy.claudeExecutablePath).toBe(path.join(home, 'bin', 'claude'));
      expect(JSON.stringify(options.policy)).not.toContain('unused');
      expect(detectBubblewrapSupport).toHaveBeenCalled();
    },
  );

  it.skipIf(!linuxOnly)('registers only providers that are installed and signed in', () => {
    const { home, env } = localHome();
    fs.rmSync(path.join(home, '.codex', 'auth.json'));
    fs.rmSync(path.join(home, 'bin', 'claude'));
    const claudeOnly = launcherProviderOptions(env);
    expect(claudeOnly.adapters).toEqual([]);
    expect(claudeOnly.policy.allowLiveExecution).toBe(false);

    const { home: otherHome, env: otherEnv } = localHome();
    fs.rmSync(path.join(otherHome, '.claude', '.credentials.json'));
    const codexOnly = launcherProviderOptions(otherEnv);
    expect(codexOnly.adapters.map((adapter) => adapter.kind)).toEqual(['codex']);
    expect(codexOnly.policy.localProfiles?.claude).toBeUndefined();
  });

  it.skipIf(!linuxOnly)(
    'stays offline when bubblewrap is unavailable or local providers are turned off',
    () => {
      const { env } = localHome();
      vi.mocked(detectBubblewrapSupport).mockReturnValueOnce(false);
      expect(launcherProviderOptions(env)).toEqual({
        adapters: [],
        policy: { allowLiveExecution: false },
      });
      expect(launcherProviderOptions({ ...env, KATOR_LOCAL_PROVIDERS: '0' })).toEqual({
        adapters: [],
        policy: { allowLiveExecution: false },
      });
    },
  );

  it.skipIf(!linuxOnly)(
    'refuses gateway settings without explicit consent instead of using local profiles',
    () => {
      const { env } = localHome();
      expect(() =>
        launcherProviderOptions({ ...env, KATOR_PROVIDER_NETWORK_ID: 'a'.repeat(64) }),
      ).toThrow(/KATOR_LIVE_PROVIDER_CONSENT=1/);
    },
  );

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
