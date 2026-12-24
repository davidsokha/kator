import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AcpCliAdapter } from './acp-provider.js';
import { ClaudeCliAdapter } from './claude-adapter.js';
import { CodexCliAdapter } from './codex-adapter.js';
import { assertProviderDockerRuntime, type ProviderDockerRuntime } from './docker-provider.js';
import type {
  LocalProviderProfile,
  ProviderAdapter,
  ProviderRuntimePolicy,
} from './provider-adapter.js';
import { detectBubblewrapSupport, resolveExecutableOnPath } from './sandbox.js';
import { providerInstallDirectories } from './provider-install.js';
import { getLiveProviderDescriptor, type LiveProviderKind } from './provider-descriptors.js';
import { resolveWindowsProviderSandbox } from '../runtime-tools.js';

export const NATIVE_ACCEPTANCE_TIMEOUT_MS = 25_000;
export const NATIVE_ACCEPTANCE_MAX_TURNS = 2;

const GATEWAY_ENV = [
  'KATOR_PROVIDER_PROFILE_VOLUMES',
  'KATOR_PROVIDER_NETWORK_ID',
  'KATOR_PROVIDER_GATEWAY_IPV4',
  'KATOR_PROVIDER_IMAGE_ID',
] as const;

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`Live providers require ${name}`);
  return value;
}

function offline(): { adapters: ProviderAdapter[]; policy: ProviderRuntimePolicy } {
  return { adapters: [], policy: { allowLiveExecution: false } };
}

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

function realPath(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

/**
 * Finds the host user's own signed-in CLI profile. On Linux, Kator mounts the existing profile
 * into the OS sandbox. On Windows, only the sign-in file is copied into a per-session directory
 * (see provider-credential.ts). Kator never forwards the credential anywhere else.
 */
export function detectLocalProviderProfile(
  provider: 'codex' | 'claude',
  env: NodeJS.ProcessEnv = process.env,
): LocalProviderProfile | undefined {
  const home =
    (process.platform === 'win32'
      ? env['USERPROFILE']?.trim() || env['HOME']?.trim()
      : env['HOME']?.trim()) || os.homedir();
  if (provider === 'codex') {
    const configured = env['CODEX_HOME']?.trim();
    const configDir = configured ? path.resolve(configured) : path.join(home, '.codex');
    if (!isDirectory(configDir) || !isFile(path.join(configDir, 'auth.json'))) return undefined;
    return { kind: 'codex', configDir: realPath(configDir) };
  }
  const configured = env['CLAUDE_CONFIG_DIR']?.trim();
  const configDir = configured ? path.resolve(configured) : path.join(home, '.claude');
  const configFile = configured
    ? path.join(configDir, '.claude.json')
    : path.join(home, '.claude.json');
  if (!isDirectory(configDir) || !isFile(path.join(configDir, '.credentials.json'))) {
    return undefined;
  }
  const resolvedDir = realPath(configDir);
  return isFile(configFile)
    ? { kind: 'claude', configDir: resolvedDir, configFile: realPath(configFile) }
    : { kind: 'claude', configDir: resolvedDir };
}

function findExecutableUnder(
  root: string,
  executableName: string,
  maxDepth = 6,
  maxEntries = 4000,
): string | undefined {
  const target = executableName.toLowerCase();
  const queue: Array<{ readonly dir: string; readonly depth: number }> = [{ dir: root, depth: 0 }];
  let visited = 0;
  while (queue.length > 0) {
    const next = queue.shift();
    if (!next) break;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(next.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited += 1;
      if (visited > maxEntries) return undefined;
      const fullPath = path.join(next.dir, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === target) return realPath(fullPath);
      if (entry.isDirectory() && !entry.isSymbolicLink() && next.depth < maxDepth) {
        queue.push({ dir: fullPath, depth: next.depth + 1 });
      }
    }
  }
  return undefined;
}

/** Resolves an npm/global .cmd shim to the native signed-in CLI it launches on Windows. */
export function resolveWindowsNativeProvider(
  provider: LiveProviderKind,
  resolved: string,
): string | undefined {
  if (path.extname(resolved).toLowerCase() === '.exe') return realPath(resolved);
  const shimDir = path.dirname(resolved);
  const executableName = `${provider}.exe`;
  const roots = getLiveProviderDescriptor(provider).windowsShimSearchRoots(shimDir);
  for (const root of roots) {
    if (!isDirectory(root)) continue;
    const found = findExecutableUnder(root, executableName);
    if (found) return found;
  }
  return undefined;
}

/** PATH, then the folders the vendors' installers use, which a running Kator may not have on PATH. */
function searchPath(env: NodeJS.ProcessEnv): string {
  const fallback = process.platform === 'win32' ? '' : '/usr/local/bin:/usr/bin:/bin';
  return [env['PATH'] ?? env['Path'] ?? fallback, ...providerInstallDirectories(env)].join(
    path.delimiter,
  );
}

function resolveLocalBinary(
  provider: LiveProviderKind,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const overrideName = getLiveProviderDescriptor(provider).binaryOverrideEnvVar;
  const override = env[overrideName]?.trim();
  let resolved: string | undefined;
  if (override) {
    if (!path.isAbsolute(override)) throw new Error(`${overrideName} must be an absolute path`);
    resolved = override;
  } else {
    resolved =
      resolveExecutableOnPath(provider, searchPath(env), {
        pathExt: env['PATHEXT'],
      }) ?? undefined;
  }
  if (!resolved) return undefined;
  if (process.platform === 'win32') return resolveWindowsNativeProvider(provider, resolved);
  return resolved;
}

function resolveAcpBinary(
  provider: 'opencode' | 'antigravity',
  env: NodeJS.ProcessEnv,
): string | undefined {
  const overrideName = getLiveProviderDescriptor(provider).binaryOverrideEnvVar;
  const override = env[overrideName]?.trim();
  if (override) {
    if (!path.isAbsolute(override)) throw new Error(`${overrideName} must be an absolute path`);
    return isFile(override) ? override : undefined;
  }
  const commandName = provider === 'antigravity' ? 'agy' : 'opencode';
  const fromPath =
    resolveExecutableOnPath(commandName, searchPath(env), {
      pathExt: env['PATHEXT'],
    }) ?? undefined;
  if (fromPath) return fromPath;
  if (process.platform === 'win32' && provider === 'antigravity') {
    const localAppData =
      env['LOCALAPPDATA']?.trim() ||
      path.join(env['USERPROFILE']?.trim() || os.homedir(), 'AppData', 'Local');
    const defaultAgy = path.join(localAppData, 'agy', 'bin', 'agy.exe');
    if (isFile(defaultAgy)) return defaultAgy;
  }
  return undefined;
}

/** The containment local providers need on this computer, or null when they cannot run. */
function localSandbox(
  env: NodeJS.ProcessEnv,
): { readonly windowsSandboxExecutable?: string | undefined } | null {
  if (env['KATOR_LOCAL_PROVIDERS'] === '0') return null;
  if (process.platform === 'linux') return detectBubblewrapSupport() ? {} : null;
  if (process.platform !== 'win32') return null;
  const windowsSandboxExecutable = resolveWindowsProviderSandbox(env);
  return windowsSandboxExecutable ? { windowsSandboxExecutable } : null;
}

/** Whether this computer can run local providers, so that installing one makes sense. */
export function canUseLocalProviders(env: NodeJS.ProcessEnv = process.env): boolean {
  const consent = env['KATOR_LIVE_PROVIDER_CONSENT'];
  return consent !== '0' && consent !== '1' && localSandbox(env) !== null;
}

/** CLIs installed on this computer that Kator can run once they are signed in. */
export function installedLocalProviders(
  env: NodeJS.ProcessEnv = process.env,
): Partial<Record<LiveProviderKind, string>> {
  if (!canUseLocalProviders(env)) return {};
  const codex = resolveLocalBinary('codex', env);
  const claude = resolveLocalBinary('claude', env);
  const opencode = resolveAcpBinary('opencode', env);
  const antigravity = resolveAcpBinary('antigravity', env);
  return {
    ...(codex ? { codex } : {}),
    ...(claude ? { claude } : {}),
    ...(opencode ? { opencode } : {}),
    ...(antigravity ? { antigravity } : {}),
  };
}

/** Local signed-in CLIs on Linux (bubblewrap) or Windows (AppContainer); no Docker or env setup. */
function localProviderOptions(env: NodeJS.ProcessEnv): {
  adapters: ProviderAdapter[];
  policy: ProviderRuntimePolicy;
} {
  const sandbox = localSandbox(env);
  if (!sandbox) return offline();
  const { windowsSandboxExecutable } = sandbox;

  const adapters: ProviderAdapter[] = [];
  const localProfiles: Partial<Record<'codex' | 'claude', LocalProviderProfile>> = {};
  let codexExecutablePath: string | undefined;
  let claudeExecutablePath: string | undefined;

  const codexProfile = detectLocalProviderProfile('codex', env);
  if (codexProfile) {
    const binary = resolveLocalBinary('codex', env);
    if (binary) {
      adapters.push(new CodexCliAdapter());
      localProfiles.codex = codexProfile;
      codexExecutablePath = binary;
    }
  }
  const claudeProfile = detectLocalProviderProfile('claude', env);
  if (claudeProfile) {
    const binary = resolveLocalBinary('claude', env);
    if (binary) {
      adapters.push(new ClaudeCliAdapter());
      localProfiles.claude = claudeProfile;
      claudeExecutablePath = binary;
    }
  }
  const opencodeExecutablePath = resolveAcpBinary('opencode', env);
  if (opencodeExecutablePath) {
    adapters.push(new AcpCliAdapter('opencode'));
  }
  const antigravityExecutablePath = resolveAcpBinary('antigravity', env);
  if (antigravityExecutablePath) {
    adapters.push(new AcpCliAdapter('antigravity'));
  }
  if (adapters.length === 0) return offline();
  return {
    adapters,
    policy: {
      allowLiveExecution: true,
      osSandboxMode: 'required',
      passProviderAuthEnv: false,
      localProfiles,
      ...(codexExecutablePath ? { codexExecutablePath } : {}),
      ...(claudeExecutablePath ? { claudeExecutablePath } : {}),
      ...(opencodeExecutablePath ? { opencodeExecutablePath } : {}),
      ...(antigravityExecutablePath ? { antigravityExecutablePath } : {}),
      acpAutoApprove: true,
      ...(windowsSandboxExecutable ? { windowsSandboxExecutable } : {}),
    },
  };
}

/** Reads trusted launcher settings. HTTP requests cannot choose a binary, gateway or profile. */
export function launcherProviderOptions(env: NodeJS.ProcessEnv = process.env): {
  adapters: ProviderAdapter[];
  policy: ProviderRuntimePolicy;
} {
  const consent = env['KATOR_LIVE_PROVIDER_CONSENT'];
  if (consent === '0') return offline();
  if (consent !== '1') {
    if (GATEWAY_ENV.some((name) => env[name])) {
      throw new Error('Gateway providers require KATOR_LIVE_PROVIDER_CONSENT=1');
    }
    return localProviderOptions(env);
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
