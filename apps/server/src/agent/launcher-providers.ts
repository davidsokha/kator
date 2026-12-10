import path from 'node:path';
import { ClaudeCliAdapter } from './claude-adapter.js';
import { CodexCliAdapter } from './codex-adapter.js';
import { assertProviderDockerRuntime, type ProviderDockerRuntime } from './docker-provider.js';
import type { ProviderAdapter, ProviderRuntimePolicy } from './provider-adapter.js';

export const NATIVE_ACCEPTANCE_TIMEOUT_MS = 25_000;
export const NATIVE_ACCEPTANCE_MAX_TURNS = 2;

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`Live providers require ${name}`);
  return value;
}

/** Reads trusted launcher settings. HTTP requests cannot choose a binary, gateway or profile. */
export function launcherProviderOptions(env: NodeJS.ProcessEnv = process.env): {
  adapters: ProviderAdapter[];
  policy: ProviderRuntimePolicy;
} {
  if (env['KATOR_LIVE_PROVIDER_CONSENT'] !== '1') {
    return { adapters: [], policy: { allowLiveExecution: false } };
  }

  let rawProfiles: unknown;
  try {
    rawProfiles = JSON.parse(required(env, 'KATOR_PROVIDER_PROFILE_VOLUMES'));
  } catch {
    throw new Error('KATOR_PROVIDER_PROFILE_VOLUMES must name at least one native sign-in volume');
  }
  if (typeof rawProfiles !== 'object' || !rawProfiles || Array.isArray(rawProfiles)) {
    throw new Error('Invalid native sign-in profiles');
  }
  const profileVolumes: { codex?: string; claude?: string } = {};
  for (const [provider, volume] of Object.entries(rawProfiles)) {
    if (
      (provider !== 'codex' && provider !== 'claude') ||
      typeof volume !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(volume)
    ) {
      throw new Error('Invalid native sign-in profile');
    }
    profileVolumes[provider] = volume;
  }
  if (!profileVolumes.codex && !profileVolumes.claude) {
    throw new Error('At least one native sign-in profile is required');
  }
  if (profileVolumes.codex && profileVolumes.codex === profileVolumes.claude) {
    throw new Error('Codex and Claude require separate profile volumes');
  }

  const dockerRuntime: ProviderDockerRuntime = {
    networkId: required(env, 'KATOR_PROVIDER_NETWORK_ID'),
    gatewayIpv4: required(env, 'KATOR_PROVIDER_GATEWAY_IPV4'),
    imageId: required(env, 'KATOR_PROVIDER_IMAGE_ID'),
    profileVolumes,
  };
  const adapters: ProviderAdapter[] = [];
  const policy: ProviderRuntimePolicy = {
    allowLiveExecution: true,
    osSandboxMode: 'required',
    dockerRuntime,
    passProviderAuthEnv: false,
    executionTimeoutMs: NATIVE_ACCEPTANCE_TIMEOUT_MS,
    maxTurnsPerProvider: NATIVE_ACCEPTANCE_MAX_TURNS,
    ...(profileVolumes.codex
      ? {
          codexExecutablePath: readBinary(env, 'KATOR_CODEX_BINARY'),
          codexReasoningEffort: readEffort(env, 'KATOR_CODEX_EFFORT'),
        }
      : {}),
    ...(profileVolumes.claude
      ? {
          claudeExecutablePath: readBinary(env, 'KATOR_CLAUDE_BINARY'),
          claudeReasoningEffort:
            env['KATOR_CLAUDE_EFFORT'] === 'max' ? 'max' : readEffort(env, 'KATOR_CLAUDE_EFFORT'),
        }
      : {}),
  };
  if (profileVolumes.codex) adapters.push(new CodexCliAdapter());
  if (profileVolumes.claude) adapters.push(new ClaudeCliAdapter());

  // Also checked for each turn. No local-provider fallback if the verified boundary disappears.
  try {
    assertProviderDockerRuntime(dockerRuntime);
  } catch {
    throw new Error('Cannot verify the restricted native provider gateway or profile volumes');
  }
  return { adapters, policy };
}

function readBinary(env: NodeJS.ProcessEnv, name: string): string {
  const binary = required(env, name);
  if (!path.isAbsolute(binary))
    throw new Error(`${name} must be an absolute native executable path`);
  return binary;
}

function readEffort(env: NodeJS.ProcessEnv, name: string): 'low' | 'medium' | 'high' | 'xhigh' {
  const effort = required(env, name);
  if (effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'xhigh')
    return effort;
  throw new Error(`Unsupported reasoning effort in ${name}`);
}
