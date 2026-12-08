import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EditCommand, ProposalRecord, ProviderKind } from '@kator/contracts';
import { ServerOperationError } from '../project/project-manager.js';
import {
  buildScrubbedProviderEnv,
  terminateProcessGroup,
  type ProviderTurnContext,
  type ProviderTurnResult,
} from './provider-adapter.js';

export const PROPOSAL_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'commands'],
  properties: {
    summary: { type: 'string', minLength: 1 },
    commands: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['kind', 'clipId'],
      },
    },
  },
} as const;

export function assertAuthorizedCliInvocation(
  provider: Exclude<ProviderKind, 'mock'>,
  ctx: ProviderTurnContext,
): { executable: string; usesOverride: boolean } {
  if (!ctx.consentGranted) {
    throw new ServerOperationError(
      'PROVIDER_CONSENT_REQUIRED',
      `User consent is required before running "${provider}"`,
      403,
    );
  }
  const overridePath =
    provider === 'codex' ? ctx.policy.codexExecutablePath : ctx.policy.claudeExecutablePath;
  if (!overridePath && !ctx.policy.allowLiveExecution) {
    throw new ServerOperationError(
      'PROVIDER_CONSENT_REQUIRED',
      `Live "${provider}" CLI execution requires explicit authorization (allowLiveExecution)`,
      403,
    );
  }
  const executable = overridePath ?? provider;
  if (overridePath && !fs.existsSync(overridePath)) {
    throw new ServerOperationError(
      'PROVIDER_UNAVAILABLE',
      `Configured "${provider}" executable does not exist`,
      400,
    );
  }
  return { executable, usesOverride: Boolean(overridePath) };
}

export function buildCompactProjectPrompt(input: {
  readonly userPrompt: string;
  readonly summary: unknown;
  readonly shots: unknown;
}): string {
  return [
    'You are preparing a Kator editing proposal.',
    'Do not attempt direct shell commands or filesystem writes; output ONLY structured JSON matching { "summary": string, "commands": EditCommand[] }.',
    `Project summary JSON: ${JSON.stringify(input.summary)}`,
    `Available media metadata JSON: ${JSON.stringify(input.shots)}`,
    `User request: ${input.userPrompt}`,
  ].join('\n');
}

export function parseStructuredProposalPayload(rawText: string): {
  summary: string;
  commands: EditCommand[];
} {
  let candidate: unknown;
  try {
    candidate = JSON.parse(rawText);
  } catch {
    // Attempt fenced JSON extraction if wrapped cleanly.
    const match = /\{[\s\S]*\}/.exec(rawText);
    if (!match) {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'Provider did not emit valid structured JSON proposal output',
        400,
      );
    }
    try {
      candidate = JSON.parse(match[0]);
    } catch {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'Provider emitted malformed JSON proposal output',
        400,
      );
    }
  }

  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'Proposal payload must be a JSON object',
      400,
    );
  }
  const record = candidate as Record<string, unknown>;
  const summary = typeof record['summary'] === 'string' ? record['summary'].trim() : '';
  const commands = Array.isArray(record['commands']) ? (record['commands'] as EditCommand[]) : null;
  if (!summary || !commands || commands.length === 0) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'Proposal JSON must include non-empty summary and >=1 EditCommand',
      400,
    );
  }
  return { summary, commands };
}

/** Runs a detached NDJSON subprocess enforcing scrubbed env and full process-group cancellation. */
export async function runDetachedNdjsonCli(input: {
  readonly provider: Exclude<ProviderKind, 'mock'>;
  readonly executable: string;
  readonly args: readonly string[];
  readonly stdinPrompt: string;
  readonly ctx: ProviderTurnContext;
  readonly onNdjsonEvent: (event: Record<string, unknown>) => void;
}): Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stderr: string }> {
  const env = buildScrubbedProviderEnv(
    input.provider,
    Boolean(input.ctx.policy.passProviderAuthEnv),
  );

  if (input.ctx.signal.aborted) {
    throw new ServerOperationError('SESSION_CANCELLED', 'Session cancelled before spawn', 499);
  }

  const child = spawn(input.executable, [...input.args], {
    cwd: input.ctx.sandboxReadDir,
    env,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const pid = child.pid;
  if (typeof pid === 'number' && pid > 0) {
    input.ctx.registerProcessGroup?.(pid);
  }

  let stdoutBuffer = '';
  const stderrChunks: string[] = [];
  let cancelled = false;
  let callbackError: unknown = null;

  const dispatchLine = (rawLine: string): void => {
    if (!rawLine || callbackError) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    try {
      input.onNdjsonEvent(parsed as Record<string, unknown>);
    } catch (err) {
      callbackError = err;
      if (typeof pid === 'number' && pid > 0) {
        void terminateProcessGroup(pid);
      }
    }
  };

  const onAbort = () => {
    cancelled = true;
    if (typeof pid === 'number' && pid > 0) {
      void terminateProcessGroup(pid);
    }
  };
  input.ctx.signal.addEventListener('abort', onAbort, { once: true });

  child.stdout.on('data', (chunk: Buffer) => {
    stdoutBuffer += chunk.toString('utf8');
    let nlIdx: number;
    while ((nlIdx = stdoutBuffer.indexOf('\n')) !== -1) {
      const line = stdoutBuffer.slice(0, nlIdx).trim();
      stdoutBuffer = stdoutBuffer.slice(nlIdx + 1);
      dispatchLine(line);
    }
  });

  child.stderr.on('data', (chunk: Buffer) => {
    stderrChunks.push(chunk.toString('utf8'));
  });

  // Pass compact prompt on stdin so secrets/prompts do not sit in process argv.
  child.stdin.write(input.stdinPrompt);
  child.stdin.end();

  try {
    const exitInfo = await new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>(
      (resolve, reject) => {
        child.once('error', (err) => {
          reject(
            new ServerOperationError(
              'PROVIDER_UNAVAILABLE',
              `Failed to spawn "${input.provider}": ${err.message}`,
              500,
            ),
          );
        });
        child.once('close', (code, sig) => {
          if (stdoutBuffer.trim()) {
            dispatchLine(stdoutBuffer.trim());
          }
          resolve({ exitCode: code, signal: sig });
        });
      },
    );

    if (callbackError) {
      throw callbackError;
    }
    if (cancelled || input.ctx.signal.aborted) {
      throw new ServerOperationError(
        'SESSION_CANCELLED',
        `Cancelled "${input.provider}" subprocess cleanly`,
        499,
      );
    }

    return {
      exitCode: exitInfo.exitCode,
      signal: exitInfo.signal,
      stderr: stderrChunks.join('').trim().slice(-600),
    };
  } finally {
    input.ctx.signal.removeEventListener('abort', onAbort);
    if (typeof pid === 'number' && pid > 0) {
      input.ctx.unregisterProcessGroup?.(pid);
    }
  }
}

/** Stages a validated CLI proposal through Kator's permission prompt and ScopedProjectToolRouter. */
export async function stageCliProposal(
  ctx: ProviderTurnContext,
  proposalPayload: { summary: string; commands: EditCommand[] },
): Promise<ProposalRecord> {
  const approved = await ctx.requestPermission(
    'propose_revision',
    `${ctx.provider}: ${proposalPayload.summary}`,
    'propose',
  );
  if (!approved) {
    throw new ServerOperationError(
      'PERMISSION_DENIED',
      `Permission denied to stage ${ctx.provider} proposal`,
      403,
    );
  }
  return (await ctx.callTool('propose_revision', {
    baseRevision: ctx.baseRevision,
    summary: proposalPayload.summary,
    requestId: `${ctx.provider}-${ctx.sessionId}`,
    commands: proposalPayload.commands,
  })) as ProposalRecord;
}

/** Creates an isolated per-turn temp workspace containing runtime schema/config JSON and cleans it automatically. */
export async function withProviderConfigTempDir<T>(
  fn: (tempDir: string) => Promise<T>,
): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-cli-cfg-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function buildUnavailableOrPartialResult(
  threadId: string,
  proposal: ProposalRecord,
  exitCode: number | null,
  latencyMs: number,
  usage?: { inputTokens?: number | null; outputTokens?: number | null; costUsd?: number | null },
): ProviderTurnResult {
  const hasUsage =
    typeof usage?.inputTokens === 'number' || typeof usage?.outputTokens === 'number';
  return {
    threadId,
    message: `Staged proposal ${proposal.proposalId} (${proposal.status})`,
    stagedProposal: proposal,
    exitCode,
    usage: {
      available: hasUsage,
      inputTokens: typeof usage?.inputTokens === 'number' ? usage.inputTokens : null,
      outputTokens: typeof usage?.outputTokens === 'number' ? usage.outputTokens : null,
      estimatedCostUsd: typeof usage?.costUsd === 'number' ? usage.costUsd : null,
      latencyMs,
    },
  };
}
