import type {
  AgentEventType,
  AgentUsageMetrics,
  PermissionRequestRecord,
  ProposalRecord,
  ProviderKind,
} from '@kator/contracts';

export interface ProviderRuntimePolicy {
  /** Must be explicitly enabled via config/env for live non-mock CLI network execution. */
  readonly allowLiveExecution: boolean;
  /** Optional override binary path used by hermetic subprocess adapter tests or custom installs. */
  readonly codexExecutablePath?: string;
  readonly claudeExecutablePath?: string;
  /** Optional explicit opt-in permission for reading local provider credential env/auth dirs. */
  readonly passProviderAuthEnv?: boolean;
}

export interface ProviderTurnContext {
  readonly sessionId: string;
  readonly projectId: string;
  readonly provider: ProviderKind;
  readonly model: string;
  readonly threadId: string;
  readonly baseRevision: string;
  readonly prompt: string;
  readonly consentGranted: boolean;
  readonly policy: ProviderRuntimePolicy;
  readonly sandboxReadDir: string;
  readonly signal: AbortSignal;
  readonly emitEvent: (type: AgentEventType, payload: Record<string, unknown>) => void;
  readonly callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  readonly requestPermission: (
    toolName: string,
    summary: string,
    scope: PermissionRequestRecord['scope'],
  ) => Promise<boolean>;
  readonly registerProcessGroup?: (pid: number) => void;
  readonly unregisterProcessGroup?: (pid: number) => void;
}

export interface ProviderTurnResult {
  readonly threadId: string;
  readonly message: string;
  readonly stagedProposal?: ProposalRecord;
  readonly usage: AgentUsageMetrics;
  readonly exitCode?: number | null;
}

export interface ProviderAdapter {
  readonly kind: ProviderKind;
  runTurn(ctx: ProviderTurnContext): Promise<ProviderTurnResult>;
}

const ALWAYS_STRIPPED_ENV_RE =
  /(?:TOKEN|KEY|SECRET|PASS|CREDENTIAL|GITHUB|GH_|AWS_|AZURE_|GCP_|SSH_|T3_|ANTHROPIC_|OPENAI_|CLAUDE|CODEX)/i;

/**
 * Builds a minimal child-process environment stripped of host GitHub, cloud, SSH, and unrelated
 * provider tokens. Only passes explicit auth variables for the single consented target provider.
 */
export function buildScrubbedProviderEnv(
  provider: Exclude<ProviderKind, 'mock'>,
  passProviderAuthEnv: boolean,
  hostEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const scrubbed: Record<string, string> = {
    PATH: hostEnv['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
    LANG: hostEnv['LANG'] ?? 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    HOME: hostEnv['HOME'] ?? '/tmp',
    TMPDIR: hostEnv['TMPDIR'] ?? '/tmp',
  };

  if (!passProviderAuthEnv) {
    return scrubbed;
  }

  if (provider === 'codex') {
    for (const key of ['OPENAI_API_KEY', 'CODEX_HOME']) {
      const val = hostEnv[key];
      if (val) scrubbed[key] = val;
    }
  } else if (provider === 'claude') {
    for (const key of ['ANTHROPIC_API_KEY', 'CLAUDE_CONFIG_DIR']) {
      const val = hostEnv[key];
      if (val) scrubbed[key] = val;
    }
  }

  // Defense in depth: ensure no stray secret outside the explicit provider keys survives.
  for (const key of Object.keys(scrubbed)) {
    if (
      ALWAYS_STRIPPED_ENV_RE.test(key) &&
      !['OPENAI_API_KEY', 'CODEX_HOME', 'ANTHROPIC_API_KEY', 'CLAUDE_CONFIG_DIR'].includes(key)
    ) {
      delete scrubbed[key];
    }
  }

  return scrubbed;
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
