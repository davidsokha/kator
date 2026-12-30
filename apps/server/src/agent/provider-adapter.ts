import { execFile } from 'node:child_process';
import type { ProviderDockerRuntime } from './docker-provider.js';
import path from 'node:path';
import type {
  AgentEventType,
  AgentUsageMetrics,
  KatorErrorCode,
  PermissionRequestRecord,
  ProposalRecord,
  ProviderKind,
} from '@kator/contracts';
import { ServerOperationError } from '../project/project-manager.js';
import { getLiveProviderDescriptor } from './provider-descriptors.js';

/** The provider's saved conversation no longer works, so the next message must start a new one. */
export class ProviderSessionLostError extends ServerOperationError {
  constructor(message: string) {
    super('PROVIDER_UNAVAILABLE', message, 502);
    this.name = 'ProviderSessionLostError';
  }
}

export type OsSandboxMode = 'required' | 'auto' | 'disabled';

/** The host user's own signed-in CLI profile, mounted into the OS sandbox for local runs. */
export interface LocalProviderProfile {
  readonly kind: Exclude<ProviderKind, 'mock'>;
  readonly configDir: string;
  /** Claude Code keeps its main config beside the config directory. */
  readonly configFile?: string;
}

export interface ProviderRuntimePolicy {
  /** Must be explicitly enabled via config/env for live non-mock CLI network execution. */
  readonly allowLiveExecution: boolean;
  readonly dockerRuntime?: ProviderDockerRuntime;
  /**
   * Local signed-in profiles, when the launcher runs a provider on this computer instead of in
   * the restricted acceptance gateway. The CLI keeps its own sign-in; no API key is forwarded.
   */
  readonly localProfiles?: Partial<Record<Exclude<ProviderKind, 'mock'>, LocalProviderProfile>>;
  /** Windows AppContainer launcher used for locally signed-in providers. */
  readonly windowsSandboxExecutable?: string;
  readonly acceptProviderBillingRisk?: boolean;
  /** Optional override binary path used by hermetic subprocess adapter tests or custom installs. */
  readonly codexExecutablePath?: string;
  readonly codexReasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh';
  readonly claudeReasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  readonly claudeExecutablePath?: string;
  readonly opencodeExecutablePath?: string;
  readonly antigravityExecutablePath?: string;
  /** Test-only bypass for fake local CLI binaries; never enable in application runtime config. */
  readonly allowHermeticTestExecutables?: boolean;
  /** Optional opt-in permission for the selected provider API key in the isolated subprocess environment. */
  readonly passProviderAuthEnv?: boolean;
  /** OS namespace/filesystem containment mode (required for live execution). */
  readonly osSandboxMode?: OsSandboxMode;
  /** Subprocess execution timeout bound in milliseconds. */
  readonly executionTimeoutMs?: number;
  /** Optional launch-wide limit per provider, including first turns and resumes. */
  readonly maxTurnsPerProvider?: number;
  /** Upper bound on total buffered/streamed stdout bytes from a provider subprocess. */
  readonly maxStdoutBytes?: number;
  /** Upper bound on retained stderr bytes from a provider subprocess. */
  readonly maxStderrBytes?: number;
  /** Upper bound on single incomplete NDJSON line length in bytes. */
  readonly maxLineBytes?: number;
}

export interface ProviderTurnContext {
  readonly translationOnly?: boolean;
  readonly sessionId: string;
  readonly projectId: string;
  readonly provider: ProviderKind;
  readonly model: string;
  /** Chosen reasoning level for this turn; absent lets the provider use its default. */
  readonly reasoningEffort?: string | undefined;
  readonly threadId: string;
  readonly baseRevision: string;
  readonly prompt: string;
  /** The model can hear, so it is offered `listen_to_edit`. */
  readonly hearsAudio?: boolean;
  /** The host allows export requests subject to editor policy. */
  readonly canExport?: boolean;
  readonly consentGranted: boolean;
  readonly policy: ProviderRuntimePolicy;
  readonly sandboxRuntimeDir: string;
  readonly canonicalProjectDir: string;
  readonly signal: AbortSignal;
  readonly emitEvent: (type: AgentEventType, payload: Record<string, unknown>) => void;
  readonly callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  /** Internal router call without tool-metric recording, used by callNativeKatorTool so final native outcome is recorded once. */
  readonly callToolRaw?: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  readonly requestPermission: (
    toolName: string,
    summary: string,
    scope: PermissionRequestRecord['scope'],
  ) => Promise<boolean>;
  readonly registerProcessGroup?: (pid: number) => void;
  readonly unregisterProcessGroup?: (pid: number) => void;
  /** Optional diagnostic hook for native tool refusals that occur before ctx.callTool(). */
  readonly recordToolAttempt?: (entry: {
    readonly toolName?: string;
    readonly ok: boolean;
    readonly errorCode?: KatorErrorCode;
    readonly durationMs: number;
  }) => void;
}

export interface ProviderTurnResult {
  readonly threadId: string;
  readonly message: string;
  readonly stagedProposal?: ProposalRecord;
  readonly exportRequestedForProposalId?: string;
  readonly usage: AgentUsageMetrics;
  readonly exitCode?: number | null;
  readonly providerResumable?: boolean;
  readonly providerSessionRef?: string | null;
}

export interface ProviderAdapter {
  readonly kind: ProviderKind;
  readonly supportsNativeResume?: boolean;
  runTurn(ctx: ProviderTurnContext): Promise<ProviderTurnResult>;
  resumeTurn?(ctx: ProviderTurnContext, providerSessionRef: string): Promise<ProviderTurnResult>;
}

const ALWAYS_STRIPPED_ENV_RE =
  /(?:TOKEN|KEY|SECRET|PASS|CREDENTIAL|GITHUB|GH_|AWS_|AZURE_|GCP_|SSH_|T3_|ANTHROPIC_|OPENAI_|CLAUDE|CODEX)/i;

/**
 * Builds a minimal child-process environment stripped of host GitHub, cloud, SSH, and unrelated
 * provider tokens. Never inherits unrestricted host HOME or TMPDIR.
 */
export function buildScrubbedProviderEnv(
  provider: Exclude<ProviderKind, 'mock'>,
  passProviderAuthEnv: boolean,
  hostEnv: NodeJS.ProcessEnv = process.env,
  sandboxDirs?: {
    readonly homeDir: string;
    readonly tmpDir: string;
    readonly configDir?: string;
    readonly pathOverride?: string | undefined;
  },
): Record<string, string> {
  const isolatedHome = sandboxDirs?.homeDir ?? '/nonexistent-kator-sandbox-home';
  const isolatedTmp = sandboxDirs?.tmpDir ?? '/nonexistent-kator-sandbox-tmp';
  const scrubbed: Record<string, string> = {
    PATH: sandboxDirs?.pathOverride ?? hostEnv['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
    LANG: hostEnv['LANG'] ?? 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    HOME: isolatedHome,
    TMPDIR: isolatedTmp,
  };
  if (process.platform === 'win32') {
    const systemRoot = hostEnv['SystemRoot']?.trim() || hostEnv['windir']?.trim() || 'C:\\Windows';
    const systemDrive = hostEnv['SystemDrive']?.trim() || `${systemRoot.slice(0, 2)}`;
    Object.assign(scrubbed, {
      SystemRoot: systemRoot,
      windir: hostEnv['windir']?.trim() || systemRoot,
      SystemDrive: systemDrive,
      ComSpec: hostEnv['ComSpec']?.trim() || path.win32.join(systemRoot, 'System32', 'cmd.exe'),
      PATHEXT: hostEnv['PATHEXT']?.trim() || '.COM;.EXE;.BAT;.CMD',
      USERPROFILE: isolatedHome,
      APPDATA: path.join(isolatedHome, 'AppData', 'Roaming'),
      LOCALAPPDATA: path.join(isolatedHome, 'AppData', 'Local'),
      TEMP: isolatedTmp,
      TMP: isolatedTmp,
    });
  }

  const descriptor = getLiveProviderDescriptor(provider);
  if (sandboxDirs?.configDir) {
    scrubbed[descriptor.configDirEnvVar] = sandboxDirs.configDir;
  }
  Object.assign(scrubbed, descriptor.staticEnv);

  if (!passProviderAuthEnv) {
    return scrubbed;
  }

  if (hostEnv[descriptor.apiKeyEnvVar]) {
    scrubbed[descriptor.apiKeyEnvVar] = hostEnv[descriptor.apiKeyEnvVar]!;
  }
  if (!sandboxDirs?.configDir && hostEnv[descriptor.configDirEnvVar]) {
    scrubbed[descriptor.configDirEnvVar] = hostEnv[descriptor.configDirEnvVar]!;
  }

  // Defense in depth: ensure no stray secret outside the explicit provider keys survives.
  for (const key of Object.keys(scrubbed)) {
    if (ALWAYS_STRIPPED_ENV_RE.test(key) && !descriptor.allowedScrubbedEnvKeys.includes(key)) {
      delete scrubbed[key];
    }
  }

  return scrubbed;
}

function killWindowsProcessTree(pid: number): Promise<void> {
  const systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows';
  return new Promise<void>((resolve) => {
    execFile(
      path.join(systemRoot, 'System32', 'taskkill.exe'),
      ['/PID', String(pid), '/T', '/F'],
      { timeout: 5000, windowsHide: true },
      () => resolve(),
    );
  }).catch(() => undefined);
}

/** Terminates an entire detached process group cleanly on cancellation, verifying orphan cleanup. */
export async function terminateProcessGroup(
  pid: number,
  graceMs = 400,
): Promise<{
  terminated: boolean;
  signalUsed: 'SIGTERM' | 'SIGKILL' | 'ALREADY_EXITED';
  orphanRemaining: boolean;
}> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { terminated: false, signalUsed: 'ALREADY_EXITED', orphanRemaining: false };
  }

  if (process.platform === 'win32') {
    const isAlive = (): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
      }
    };
    if (!isAlive()) {
      return { terminated: true, signalUsed: 'ALREADY_EXITED', orphanRemaining: false };
    }
    // Ending one process leaves its children running on Windows, so end the whole tree first.
    await killWindowsProcessTree(pid);
    if (!isAlive()) {
      return { terminated: true, signalUsed: 'SIGKILL', orphanRemaining: false };
    }
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      return { terminated: true, signalUsed: 'ALREADY_EXITED', orphanRemaining: false };
    }
    const deadline = Date.now() + graceMs;
    while (Date.now() < deadline) {
      if (!isAlive()) {
        return { terminated: true, signalUsed: 'SIGTERM', orphanRemaining: false };
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Exited just before termination.
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
    const orphanRemaining = isAlive();
    return { terminated: !orphanRemaining, signalUsed: 'SIGKILL', orphanRemaining };
  }

  const isGroupAlive = (): boolean => {
    try {
      process.kill(-pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  if (!isGroupAlive()) {
    return { terminated: true, signalUsed: 'ALREADY_EXITED', orphanRemaining: false };
  }

  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    return { terminated: true, signalUsed: 'ALREADY_EXITED', orphanRemaining: false };
  }

  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (!isGroupAlive()) {
      return { terminated: true, signalUsed: 'SIGTERM', orphanRemaining: false };
    }
    await new Promise((r) => setTimeout(r, 25));
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Group exited just before SIGKILL.
  }
  await new Promise((r) => setTimeout(r, 40));

  const orphanRemaining = isGroupAlive();
  return { terminated: !orphanRemaining, signalUsed: 'SIGKILL', orphanRemaining };
}
