import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EditCommand, ProposalRecord, ProviderKind } from '@kator/contracts';
import { CoreValidationError, validateEditCommand } from '@kator/core';
import { ServerOperationError } from '../project/project-manager.js';
import {
  terminateProcessGroup,
  type ProviderTurnContext,
  type ProviderTurnResult,
} from './provider-adapter.js';
import type { PreparedProviderSandbox, SandboxLaunchSpec } from './sandbox.js';

const RATIONAL_TIME_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ticks', 'rateNumerator', 'rateDenominator'],
  properties: {
    ticks: { type: 'string', pattern: '^-?\\d{1,40}$' },
    rateNumerator: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    rateDenominator: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  },
} as const;

export const PROPOSAL_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'commands'],
  properties: {
    summary: { type: 'string', minLength: 1, maxLength: 400 },
    commands: {
      type: 'array',
      minItems: 1,
      maxItems: 100,
      items: {
        anyOf: [
          {
            type: 'object',
            additionalProperties: false,
            required: ['kind', 'clipId', 'sourceIn', 'sourceOut'],
            properties: {
              kind: { type: 'string', enum: ['trim'] },
              clipId: { type: 'string' },
              sourceIn: RATIONAL_TIME_JSON_SCHEMA,
              sourceOut: RATIONAL_TIME_JSON_SCHEMA,
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['kind', 'clipId', 'at', 'newClipId'],
            properties: {
              kind: { type: 'string', enum: ['split'] },
              clipId: { type: 'string' },
              at: RATIONAL_TIME_JSON_SCHEMA,
              newClipId: { type: 'string' },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['kind', 'clipId', 'trackId', 'at'],
            properties: {
              kind: { type: 'string', enum: ['move'] },
              clipId: { type: 'string' },
              trackId: { type: 'string' },
              at: RATIONAL_TIME_JSON_SCHEMA,
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: [
              'kind',
              'clipId',
              'trackId',
              'at',
              'duration',
              'templateId',
              'version',
              'props',
            ],
            properties: {
              kind: { type: 'string', enum: ['applyTemplate'] },
              clipId: { type: 'string' },
              trackId: { type: 'string' },
              at: RATIONAL_TIME_JSON_SCHEMA,
              duration: RATIONAL_TIME_JSON_SCHEMA,
              templateId: { type: 'string', enum: ['editorial_title', 'lower_third', 'callout'] },
              version: { type: 'integer', enum: [1] },
              props: {
                type: 'object',
                required: ['text'],
                properties: {
                  text: { type: 'string', minLength: 1, maxLength: 512 },
                  subtitle: { type: 'string', maxLength: 512 },
                },
                additionalProperties: { type: ['string', 'number', 'boolean'] },
              },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['kind', 'clipId', 'elementId', 'property', 'value'],
            properties: {
              kind: { type: 'string', enum: ['setOverride'] },
              clipId: { type: 'string' },
              elementId: { type: 'string' },
              property: { type: 'string' },
              value: { type: ['string', 'number', 'boolean'] },
            },
          },
        ],
      },
    },
  },
} as const;

const FORBIDDEN_CLI_FLAGS = new Set([
  '--dangerously-bypass-approvals-and-sandbox',
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions',
  '--approve-for-me',
  '--add-dir',
  '--trust',
  '--worktree',
  'workspace-write',
  'danger-full-access',
]);

export const DEFAULT_SUBPROCESS_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_STDOUT_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_STDERR_BYTES = 64 * 1024;
export const DEFAULT_MAX_LINE_BYTES = 512 * 1024;

function boundedPositiveInteger(
  raw: number | undefined,
  fallback: number,
  maximum: number,
  label: string,
): number {
  const value = raw ?? fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      `${label} must be an integer between 1 and ${String(maximum)}`,
      400,
    );
  }
  return value;
}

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
  if (
    ctx.policy.dockerRuntime &&
    (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(ctx.model) ||
      !(provider === 'codex' ? ctx.policy.codexReasoningEffort : ctx.policy.claudeReasoningEffort))
  ) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'Docker provider requires explicit model and effort',
      400,
    );
  }
  const overridePath =
    provider === 'codex' ? ctx.policy.codexExecutablePath : ctx.policy.claudeExecutablePath;
  const authorizedHermeticOverride = Boolean(
    overridePath && ctx.policy.allowHermeticTestExecutables,
  );
  if (!ctx.policy.allowLiveExecution && !authorizedHermeticOverride) {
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

/** Preflight verification blocking prohibited flags or canonical project exposure before spawn. */
export function assertSafeAdapterInvocation(input: {
  readonly provider: Exclude<ProviderKind, 'mock'>;
  readonly rawArgs: readonly string[];
  readonly sandbox: PreparedProviderSandbox;
  readonly canonicalProjectDir: string;
  readonly launchSpec: SandboxLaunchSpec;
}): void {
  const hostHome = process.env['HOME'];
  if (hostHome && path.resolve(input.launchSpec.isolatedHomeDir) === path.resolve(hostHome)) {
    throw new ServerOperationError(
      'PERMISSION_DENIED',
      'Refusing provider execution with unrestricted host HOME inheritance',
      403,
    );
  }

  const canonicalAbs = path.resolve(input.canonicalProjectDir);
  const resolvedCwd = path.resolve(input.launchSpec.cwd);
  if (resolvedCwd === canonicalAbs || resolvedCwd.startsWith(canonicalAbs + path.sep)) {
    throw new ServerOperationError(
      'PERMISSION_DENIED',
      'Refusing provider execution with canonical project directory as working directory',
      403,
    );
  }

  for (const arg of input.rawArgs) {
    if (FORBIDDEN_CLI_FLAGS.has(arg)) {
      throw new ServerOperationError(
        'PERMISSION_DENIED',
        `Prohibited unsafe CLI argument "${arg}" blocked before execution`,
        403,
      );
    }
    if (arg === canonicalAbs || arg.includes(canonicalAbs + path.sep)) {
      throw new ServerOperationError(
        'PERMISSION_DENIED',
        'Canonical project directory path blocked from provider CLI arguments',
        403,
      );
    }
  }

  if (input.provider === 'codex') {
    const sandboxIdx = input.rawArgs.indexOf('--sandbox');
    const cdIdx = input.rawArgs.indexOf('--cd');
    const hasDisable = (feat: string): boolean => {
      for (let i = 0; i < input.rawArgs.length - 1; i += 1) {
        if (input.rawArgs[i] === '--disable' && input.rawArgs[i + 1] === feat) return true;
      }
      return false;
    };
    if (
      sandboxIdx === -1 ||
      input.rawArgs[sandboxIdx + 1] !== 'read-only' ||
      !input.rawArgs.includes('--ignore-user-config') ||
      !input.rawArgs.includes('--ignore-rules') ||
      !hasDisable('shell_tool') ||
      !hasDisable('unified_exec') ||
      cdIdx === -1 ||
      input.rawArgs[cdIdx + 1] !== input.sandbox.containerWorkspaceDir
    ) {
      throw new ServerOperationError(
        'PERMISSION_DENIED',
        'Codex invocation failed preflight read-only and shell-disable containment assertions',
        403,
      );
    }
  } else {
    const toolsIdx = input.rawArgs.indexOf('--tools');
    const permModeIdx = input.rawArgs.indexOf('--permission-mode');
    const permPromptsIdx = input.rawArgs.indexOf('--permission-prompts');
    if (
      !input.rawArgs.includes('--restricted') ||
      !input.rawArgs.includes('--strict-mcp-config') ||
      !input.rawArgs.includes('--no-session-persistence') ||
      !input.rawArgs.includes('--disallowedTools') ||
      toolsIdx === -1 ||
      input.rawArgs[toolsIdx + 1] !== '' ||
      permModeIdx === -1 ||
      input.rawArgs[permModeIdx + 1] !== 'manual' ||
      permPromptsIdx === -1 ||
      input.rawArgs[permPromptsIdx + 1] !== 'none'
    ) {
      throw new ServerOperationError(
        'PERMISSION_DENIED',
        'Claude invocation failed preflight restricted/no-tools containment assertions',
        403,
      );
    }
  }
}

export function buildCompactProjectPrompt(input: {
  readonly userPrompt: string;
  readonly summary: unknown;
  readonly shots: unknown;
}): string {
  return [
    'You are preparing a Kator editing proposal.',
    'Do not attempt direct shell commands, file reads/writes, or external tools; output ONLY structured JSON matching { "summary": string, "commands": EditCommand[] }.',
    `Project summary JSON: ${JSON.stringify(input.summary)}`,
    `Available media metadata JSON: ${JSON.stringify(input.shots)}`,
    `User request: ${input.userPrompt}`,
  ].join('\n');
}

/** Parses structured provider output and validates every discriminated EditCommand at runtime. */
export function parseStructuredProposalPayload(rawText: string): {
  summary: string;
  commands: EditCommand[];
} {
  let candidate: unknown;
  if (rawText.length > 1024 * 1024) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'Proposal JSON exceeded 1 MiB limit',
      400,
    );
  }
  try {
    candidate = JSON.parse(rawText);
  } catch {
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
  const rawCommands = Array.isArray(record['commands']) ? record['commands'] : null;
  if (
    !summary ||
    summary.length > 400 ||
    !rawCommands ||
    rawCommands.length === 0 ||
    rawCommands.length > 100
  ) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'Proposal JSON must include bounded non-empty summary and >=1 EditCommand',
      400,
    );
  }

  const commands: EditCommand[] = [];
  try {
    for (const item of rawCommands) {
      commands.push(validateEditCommand(item));
    }
  } catch (err) {
    if (err instanceof CoreValidationError) {
      throw new ServerOperationError(err.code, err.message, 400);
    }
    throw err;
  }

  return { summary, commands };
}

/**
 * Runs a contained NDJSON subprocess with:
 * - OS sandbox launch spec & scrubbed non-host HOME env
 * - hard execution timeout & bounded stdout/stderr/line buffers
 * - race-safe detached process group cancellation & EPIPE guards
 */
export async function runContainedNdjsonCli(input: {
  readonly provider: Exclude<ProviderKind, 'mock'>;
  readonly launchSpec: SandboxLaunchSpec;
  readonly stdinPrompt: string;
  readonly ctx: ProviderTurnContext;
  readonly onNdjsonEvent: (event: Record<string, unknown>) => void;
}): Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stderr: string }> {
  const timeoutMs = boundedPositiveInteger(
    input.ctx.policy.executionTimeoutMs,
    DEFAULT_SUBPROCESS_TIMEOUT_MS,
    30 * 60 * 1000,
    'executionTimeoutMs',
  );
  const maxStdoutBytes = boundedPositiveInteger(
    input.ctx.policy.maxStdoutBytes,
    DEFAULT_MAX_STDOUT_BYTES,
    64 * 1024 * 1024,
    'maxStdoutBytes',
  );
  const maxStderrBytes = boundedPositiveInteger(
    input.ctx.policy.maxStderrBytes,
    DEFAULT_MAX_STDERR_BYTES,
    1024 * 1024,
    'maxStderrBytes',
  );
  const maxLineBytes = boundedPositiveInteger(
    input.ctx.policy.maxLineBytes,
    DEFAULT_MAX_LINE_BYTES,
    maxStdoutBytes,
    'maxLineBytes',
  );

  if (input.ctx.signal.aborted) {
    throw new ServerOperationError('SESSION_CANCELLED', 'Session cancelled before spawn', 499);
  }

  const child = spawn(input.launchSpec.command, [...input.launchSpec.args], {
    cwd: input.launchSpec.cwd,
    env: input.launchSpec.env,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const pid = child.pid;
  if (typeof pid === 'number' && pid > 0) {
    input.ctx.registerProcessGroup?.(pid);
  }

  let stdoutBuffer = Buffer.alloc(0);
  let totalStdoutBytes = 0;
  let stderrTail = Buffer.alloc(0);
  let cancelled = false;
  let callbackError: unknown = null;
  let terminalError: ServerOperationError | null = null;
  let terminating = false;

  const stopProcessGroupNow = (): void => {
    if (terminating) return;
    terminating = true;
    if (typeof pid === 'number' && pid > 0) {
      void terminateProcessGroup(pid).then(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        child.stdin.destroy();
      });
    } else {
      child.stdout.destroy();
      child.stderr.destroy();
      child.stdin.destroy();
    }
  };

  const failBounded = (err: ServerOperationError): void => {
    if (!terminalError) {
      terminalError = err;
    }
    stopProcessGroupNow();
  };

  const dispatchLine = (rawLine: string): void => {
    if (!rawLine || callbackError || terminalError) return;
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
      stopProcessGroupNow();
    }
  };

  const onAbort = () => {
    cancelled = true;
    stopProcessGroupNow();
  };
  input.ctx.signal.addEventListener('abort', onAbort, { once: true });
  if (input.ctx.signal.aborted) onAbort();

  const timeoutTimer = setTimeout(() => {
    failBounded(
      new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        `"${input.provider}" subprocess timed out after ${String(timeoutMs)}ms`,
        504,
      ),
    );
  }, timeoutMs);
  timeoutTimer.unref?.();

  child.stdin.on('error', () => {
    // Ignore EPIPE races when a child terminates before draining stdin.
  });

  child.stdout.on('data', (chunk: Buffer) => {
    if (terminalError || callbackError) return;
    totalStdoutBytes += chunk.length;
    if (totalStdoutBytes > maxStdoutBytes) {
      failBounded(
        new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          `"${input.provider}" stdout exceeded ${String(maxStdoutBytes)} byte limit`,
          502,
        ),
      );
      return;
    }

    stdoutBuffer = Buffer.concat([stdoutBuffer, chunk]);
    let nlIdx: number;
    while ((nlIdx = stdoutBuffer.indexOf(0x0a)) !== -1) {
      const lineBytes = stdoutBuffer.subarray(0, nlIdx);
      stdoutBuffer = stdoutBuffer.subarray(nlIdx + 1);
      if (lineBytes.length > maxLineBytes) {
        failBounded(
          new ServerOperationError(
            'PROVIDER_UNAVAILABLE',
            `"${input.provider}" NDJSON line exceeded ${String(maxLineBytes)} byte limit`,
            502,
          ),
        );
        return;
      }
      dispatchLine(lineBytes.toString('utf8').trim());
      if (callbackError || terminalError) return;
    }

    if (stdoutBuffer.length > maxLineBytes) {
      failBounded(
        new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          `"${input.provider}" incomplete stdout line exceeded ${String(maxLineBytes)} byte limit`,
          502,
        ),
      );
    }
  });

  child.stderr.on('data', (chunk: Buffer) => {
    const next = Buffer.concat([stderrTail, chunk]);
    stderrTail = next.length > maxStderrBytes ? next.subarray(next.length - maxStderrBytes) : next;
  });

  try {
    child.stdin.write(input.stdinPrompt);
    child.stdin.end();
  } catch {
    // Synchronous write race handled cleanly via close/error listeners.
  }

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
          if (!terminalError && !callbackError && stdoutBuffer.toString('utf8').trim()) {
            dispatchLine(stdoutBuffer.toString('utf8').trim());
          }
          resolve({ exitCode: code, signal: sig });
        });
      },
    );

    if (cancelled || input.ctx.signal.aborted) {
      throw new ServerOperationError(
        'SESSION_CANCELLED',
        `Cancelled "${input.provider}" subprocess cleanly`,
        499,
      );
    }
    if (callbackError) {
      throw callbackError;
    }
    if (terminalError) {
      throw terminalError;
    }

    return {
      exitCode: exitInfo.exitCode,
      signal: exitInfo.signal,
      stderr: stderrTail.toString('utf8').trim().slice(-600),
    };
  } finally {
    clearTimeout(timeoutTimer);
    input.ctx.signal.removeEventListener('abort', onAbort);
    if (typeof pid === 'number' && pid > 0) {
      await terminateProcessGroup(pid, 150);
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
    providerResumable: false,
    providerSessionRef: null,
    usage: {
      available: hasUsage,
      inputTokens: typeof usage?.inputTokens === 'number' ? usage.inputTokens : null,
      outputTokens: typeof usage?.outputTokens === 'number' ? usage.outputTokens : null,
      estimatedCostUsd: typeof usage?.costUsd === 'number' ? usage.costUsd : null,
      latencyMs,
    },
  };
}
