import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentEventType, AgentUsageMetrics } from '@kator/contracts';
import { ServerOperationError } from '../project/project-manager.js';
import { definedFields, evaluateAcpPermissionRequest } from './acp-permissions.js';
import { KATOR_MCP_RELAY_SOURCE, startKatorMcpSocket } from './claude-mcp-socket.js';
import {
  KATOR_CHAT_INSTRUCTIONS,
  nativeTools,
  DEFAULT_MAX_LINE_BYTES,
  DEFAULT_MAX_STDOUT_BYTES,
  DEFAULT_TURN_TIMEOUT_MS,
  TRANSLATION_INSTRUCTIONS,
  callNativeKatorTool,
  turnTimeoutMessage,
} from './cli-runner.js';
import {
  ProviderSessionLostError,
  terminateProcessGroup,
  type ProviderAdapter,
  type ProviderTurnContext,
  type ProviderTurnResult,
} from './provider-adapter.js';
import { getLiveProviderDescriptor } from './provider-descriptors.js';

export const DEFAULT_ACP_MAX_STDERR_BYTES = 64 * 1024;
export const DEFAULT_ACP_CANCEL_GRACE_MS = 1_000;

/** Asks once more after a turn that ended without a word, which some models do. */
const EMPTY_TURN_PROMPT =
  'Your last turn ended without a reply. Continue with my last request now: use the Kator tools if it needs them, then tell me in a short message what you did or what you need from me.';

export interface AcpMcpServerConfig {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

export interface AcpTurnOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /** Isolated sandbox directory passed as both spawn cwd and ACP session/new.cwd. */
  readonly sandboxCwd: string;
  /** Canonical .kator project directory; ACP cwd must never be equal to or inside this path. */
  readonly canonicalProjectDir: string;
  readonly prompt: string;
  /** Sent once in the same conversation when the turn ends without a reply. */
  readonly emptyTurnPrompt?: string | undefined;
  /** Whether the turn produced something to show other than text, such as a staged edit. */
  readonly hasResult?: (() => boolean) | undefined;
  readonly model?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly providerKind?: 'opencode' | 'antigravity';
  readonly sessionId?: string | null;
  readonly mcpServers: readonly AcpMcpServerConfig[];
  /** Fail rather than answer with another model, which could send the text to another service. */
  readonly requireModel?: boolean | undefined;
  /** Kator tools, by their own names, that the agent may use. Every other request is refused. */
  readonly katorTools: ReadonlySet<string>;
  readonly signal: AbortSignal;
  readonly emitEvent: (type: AgentEventType, payload: Record<string, unknown>) => void;
  readonly timeoutMs?: number;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  readonly maxLineBytes?: number;
  readonly cancelGraceMs?: number;
}

export interface AcpTurnResult {
  readonly acpSessionId: string;
  readonly message: string;
  readonly usage: AgentUsageMetrics;
  readonly exitCode: number | null;
}

interface JsonRpcRequest {
  readonly jsonrpc: '2.0';
  readonly id: number | string;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: number | string;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string; readonly data?: unknown };
}

const ACP_ALLOWED_ENV_KEYS = [
  'PATH',
  'Path',
  'PATHEXT',
  'SystemRoot',
  'windir',
  'SystemDrive',
  'ComSpec',
  'USERPROFILE',
  'HOME',
  'APPDATA',
  'LOCALAPPDATA',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'LANG',
  'LC_ALL',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
] as const;

/**
 * Builds a minimal, allowlisted user-context environment for local ACP CLIs (`opencode` / `agy`).
 * Preserves the user's normal profile/PATH so native OS keyring and sign-in work,
 * while preventing parent-harness variables or stray secrets from leaking into the CLI.
 */
export function buildCleanAcpEnv(
  hostEnv: NodeJS.ProcessEnv = process.env,
  tempDir?: string,
): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const key of ACP_ALLOWED_ENV_KEYS) {
    const value = hostEnv[key];
    if (typeof value === 'string' && value.length > 0) {
      clean[key] = value;
    }
  }
  if (!clean['HOME'] && clean['USERPROFILE']) {
    clean['HOME'] = clean['USERPROFILE'];
  }
  if (tempDir) {
    clean['TEMP'] = tempDir;
    clean['TMP'] = tempDir;
    clean['TMPDIR'] = tempDir;
  }
  return clean;
}

/** Ensures ACP cwd is strictly outside the canonical project directory. */
export function assertSafeAcpCwd(sandboxCwd: string, canonicalProjectDir: string): void {
  const canonicalAbs = path.resolve(canonicalProjectDir);
  const resolvedCwd = path.resolve(sandboxCwd);
  const prefix = canonicalAbs.endsWith(path.sep) ? canonicalAbs : `${canonicalAbs}${path.sep}`;
  if (resolvedCwd === canonicalAbs || resolvedCwd.startsWith(prefix)) {
    throw new ServerOperationError(
      'PERMISSION_DENIED',
      'Refusing ACP session with cwd equal to or inside the canonical project directory',
      403,
    );
  }
}

/** False when the agent refused the model or reports that it kept another one. */
function acceptedModel(result: unknown, model: string): boolean {
  if (!result || typeof result !== 'object') return false;
  const options = (result as Record<string, unknown>)['configOptions'];
  if (!Array.isArray(options)) return true;
  const current = options.find(
    (option: unknown) =>
      typeof option === 'object' &&
      option !== null &&
      (option as Record<string, unknown>)['id'] === 'model',
  ) as Record<string, unknown> | undefined;
  return current?.['currentValue'] === undefined || current['currentValue'] === model;
}

export interface AcpTokens {
  /** All prompt tokens, cached ones included. */
  readonly input: number;
  readonly cached: number | null;
  readonly output: number;
}

/**
 * The optional `usage` of a `session/prompt` response. OpenCode counts cached and thinking tokens
 * apart from input and output; an agent whose input and output make up the total includes them.
 */
export function readAcpTokens(value: unknown): AcpTokens | null {
  if (!value || typeof value !== 'object') return null;
  const count = (key: string): number | null => {
    const n = (value as Record<string, unknown>)[key];
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
  };
  const input = count('inputTokens');
  const output = count('outputTokens');
  if (input === null || output === null) return null;
  const cached = count('cachedReadTokens');
  const total = count('totalTokens');
  if (total === null || total === input + output) return { input, cached, output };
  return {
    input: input + (cached ?? 0) + (count('cachedWriteTokens') ?? 0),
    cached,
    output: output + (count('thoughtTokens') ?? 0),
  };
}

function addAcpTokens(a: AcpTokens | null, b: AcpTokens | null): AcpTokens | null {
  if (!a || !b) return a ?? b;
  return {
    input: a.input + b.input,
    cached: a.cached === null && b.cached === null ? null : (a.cached ?? 0) + (b.cached ?? 0),
    output: a.output + b.output,
  };
}

/**
 * Executes a single turn over ACP (stdio JSON-RPC 2.0):
 * initialize (no fs/terminal capabilities) -> session/new or session/resume -> session/prompt -> exit.
 */
export async function runAcpTurn(options: AcpTurnOptions): Promise<AcpTurnResult> {
  assertSafeAcpCwd(options.sandboxCwd, options.canonicalProjectDir);

  if (options.signal.aborted) {
    throw new ServerOperationError('PROVIDER_UNAVAILABLE', 'ACP turn aborted before start', 499);
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
  const maxStdoutBytes = options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES;
  const maxStderrBytes = options.maxStderrBytes ?? DEFAULT_ACP_MAX_STDERR_BYTES;
  const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  const cancelGraceMs = options.cancelGraceMs ?? DEFAULT_ACP_CANCEL_GRACE_MS;

  const child: ChildProcessWithoutNullStreams = spawn(options.command, [...options.args], {
    cwd: options.sandboxCwd,
    env: { ...options.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
  });

  let nextId = 1;
  let stdoutBytes = 0;
  let stderrTail = '';
  let lineBuffer = '';
  let acpSessionId = options.sessionId ?? '';
  let settled = false;
  let exitCode: number | null = null;
  const textChunks: string[] = [];
  /** What the agent has said about each tool call; a permission request may carry only its ID. */
  const toolCalls = new Map<unknown, Record<string, unknown>>();
  let refusedTool: string | null = null;
  let tokens = null as AcpTokens | null;
  let sessionCostUsd = null as number | null;
  const startedAt = Date.now();

  const pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (err: Error) => void;
    }
  >();

  const sendMessage = (payload: Record<string, unknown>): void => {
    if (!child.stdin.destroyed && child.stdin.writable) {
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    }
  };

  const sendRequest = (method: string, params: Record<string, unknown>): Promise<unknown> => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      const req: JsonRpcRequest = { jsonrpc: '2.0', id, method, params };
      sendMessage(req as unknown as Record<string, unknown>);
    });
  };

  const failAllPending = (err: Error): void => {
    for (const entry of pending.values()) {
      entry.reject(err);
    }
    pending.clear();
  };

  const shutdownChild = async (sendCancel: boolean): Promise<void> => {
    if (sendCancel && acpSessionId) {
      sendMessage({
        jsonrpc: '2.0',
        method: 'session/cancel',
        params: { sessionId: acpSessionId },
      });
    }
    try {
      child.stdin.end();
    } catch {
      // Ignore already-closed stdin.
    }
    if (child.exitCode !== null || child.killed) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (child.pid) {
          void terminateProcessGroup(child.pid, 0);
        }
        resolve();
      }, cancelGraceMs);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  };

  const handleIncomingLine = (line: string): void => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Non-object JSON-RPC frame');
      }
      msg = parsed as Record<string, unknown>;
    } catch {
      const err = new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'Malformed JSON-RPC frame received from ACP agent',
        502,
      );
      failAllPending(err);
      void shutdownChild(false);
      return;
    }

    // Response to one of our requests
    if ('id' in msg && !('method' in msg)) {
      const resp = msg as unknown as JsonRpcResponse;
      const numericId = typeof resp.id === 'number' ? resp.id : Number.NaN;
      const waiter = pending.get(numericId);
      if (!waiter) {
        // Ignore duplicate or unknown response IDs safely.
        return;
      }
      pending.delete(numericId);
      if (resp.error) {
        waiter.reject(
          new ServerOperationError(
            'PROVIDER_UNAVAILABLE',
            `ACP error (${resp.error.code}): ${resp.error.message}`,
            502,
          ),
        );
      } else {
        waiter.resolve(resp.result);
      }
      return;
    }

    // Agent-initiated request (requires a response)
    if ('id' in msg && typeof msg['method'] === 'string') {
      const id = msg['id'] as number | string;
      const method = msg['method'];
      const params =
        msg['params'] && typeof msg['params'] === 'object'
          ? (msg['params'] as Record<string, unknown>)
          : undefined;

      if (method === 'session/request_permission') {
        const toolCallId = (params?.['toolCall'] as { toolCallId?: unknown } | null | undefined)
          ?.toolCallId;
        const decision = evaluateAcpPermissionRequest(
          params,
          options.katorTools,
          toolCalls.get(toolCallId),
        );
        if (!decision.approved) refusedTool = decision.toolName ?? 'a built-in tool';
        sendMessage({ jsonrpc: '2.0', id, result: decision.result });
        return;
      }

      // Refuse fs/*, terminal/*, or any unadvertised client method.
      sendMessage({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not supported by Kator ACP client: ${method}` },
      });
      return;
    }

    // Notification
    if (typeof msg['method'] === 'string' && msg['method'] === 'session/update') {
      const params =
        msg['params'] && typeof msg['params'] === 'object'
          ? (msg['params'] as Record<string, unknown>)
          : null;
      const update =
        params?.['update'] && typeof params['update'] === 'object'
          ? (params['update'] as Record<string, unknown>)
          : null;
      if (
        update?.['sessionUpdate'] === 'tool_call' ||
        update?.['sessionUpdate'] === 'tool_call_update'
      ) {
        const { name, title, kind, rawInput } = definedFields(update);
        const id = update['toolCallId'];
        toolCalls.set(id, {
          ...toolCalls.get(id),
          ...definedFields({ name, title, kind, rawInput }),
        });
      }
      if (update?.['sessionUpdate'] === 'usage_update') {
        const cost = update['cost'] as Record<string, unknown> | null | undefined;
        const amount = cost?.['currency'] === 'USD' ? cost['amount'] : null;
        // Zero also means a subscription or an unknown price, so it is no cost to show.
        if (typeof amount === 'number' && Number.isFinite(amount) && amount > 0)
          sessionCostUsd = amount;
      }
      if (update?.['sessionUpdate'] === 'agent_message_chunk') {
        const content =
          update['content'] && typeof update['content'] === 'object'
            ? (update['content'] as Record<string, unknown>)
            : null;
        if (content?.['type'] === 'text' && typeof content['text'] === 'string') {
          textChunks.push(content['text']);
          options.emitEvent('assistant.delta', { text: content['text'] });
        }
      }
    }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdoutBytes += Buffer.byteLength(chunk, 'utf8');
    if (stdoutBytes > maxStdoutBytes) {
      const err = new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'ACP agent exceeded maximum stdout byte bound',
        502,
      );
      failAllPending(err);
      void shutdownChild(false);
      return;
    }
    lineBuffer += chunk;
    let newlineIdx = lineBuffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = lineBuffer.slice(0, newlineIdx);
      lineBuffer = lineBuffer.slice(newlineIdx + 1);
      if (Buffer.byteLength(line, 'utf8') > maxLineBytes) {
        const err = new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'ACP agent exceeded maximum JSON-RPC line length',
          502,
        );
        failAllPending(err);
        void shutdownChild(false);
        return;
      }
      handleIncomingLine(line);
      newlineIdx = lineBuffer.indexOf('\n');
    }
    if (Buffer.byteLength(lineBuffer, 'utf8') > maxLineBytes) {
      const err = new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'ACP agent exceeded maximum incomplete JSON-RPC line length',
        502,
      );
      failAllPending(err);
      void shutdownChild(false);
    }
  });

  // Bounded in-memory stderr tail; never written to persistent logs.
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderrTail += chunk;
    if (stderrTail.length > maxStderrBytes) {
      stderrTail = stderrTail.slice(stderrTail.length - maxStderrBytes);
    }
  });

  child.on('error', (err) => {
    failAllPending(
      new ServerOperationError('PROVIDER_UNAVAILABLE', `ACP spawn failed: ${err.message}`, 502),
    );
  });

  child.on('exit', (code) => {
    exitCode = code;
    if (!settled) {
      failAllPending(
        new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          `ACP agent exited unexpectedly (code ${String(code)})`,
          502,
        ),
      );
    }
  });

  const onAbort = (): void => {
    failAllPending(new ServerOperationError('PROVIDER_UNAVAILABLE', 'ACP turn cancelled', 499));
    void shutdownChild(true);
  };
  options.signal.addEventListener('abort', onAbort, { once: true });

  const timeoutHandle = setTimeout(() => {
    failAllPending(
      new ServerOperationError('PROVIDER_UNAVAILABLE', turnTimeoutMessage(timeoutMs), 504),
    );
    void shutdownChild(true);
  }, timeoutMs);

  try {
    // 1. Initialize — advertise NO fs or terminal capabilities.
    await sendRequest('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'kator', version: '0.1.0' },
    });

    // 2. Session setup — isolated sandbox cwd + Kator MCP servers only.
    const mcpServersPayload = options.mcpServers.map((server) => ({
      name: server.name,
      command: server.command,
      args: [...server.args],
      env: server.env ? Object.entries(server.env).map(([name, value]) => ({ name, value })) : [],
    }));

    if (options.sessionId) {
      const resumed = (await sendRequest('session/resume', {
        sessionId: options.sessionId,
        cwd: options.sandboxCwd,
        mcpServers: mcpServersPayload,
      }).catch((err: unknown) => {
        // An answered refusal, unlike a cancelled turn or a crash, would only repeat.
        if (err instanceof Error && err.message.startsWith('ACP error')) {
          throw new ProviderSessionLostError(
            `The agent could not continue this conversation (${err.message}). Send your message again to start a new one.`,
          );
        }
        throw err;
      })) as Record<string, unknown> | undefined;
      acpSessionId =
        typeof resumed?.['sessionId'] === 'string' ? resumed['sessionId'] : options.sessionId;
    } else {
      const created = (await sendRequest('session/new', {
        cwd: options.sandboxCwd,
        mcpServers: mcpServersPayload,
      })) as Record<string, unknown> | undefined;
      if (typeof created?.['sessionId'] !== 'string' || !created['sessionId']) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'ACP session/new did not return a valid sessionId',
          502,
        );
      }
      acpSessionId = created['sessionId'];
    }

    // 2b. Apply selected model (and reasoning effort for Antigravity) if specified.
    if (options.model) {
      if (options.providerKind === 'antigravity') {
        const effortSuffix =
          options.reasoningEffort && !options.model.endsWith(`-${options.reasoningEffort}`)
            ? `-${options.reasoningEffort}`
            : '';
        await sendRequest('session/set_model', {
          sessionId: acpSessionId,
          modelId: `${options.model}${effortSuffix}`,
        }).catch(() => {});
      } else if (options.providerKind === 'opencode') {
        const configured = await sendRequest('session/set_config_option', {
          sessionId: acpSessionId,
          configId: 'model',
          value: options.model,
        }).catch(() => null);
        if (options.requireModel && !acceptedModel(configured, options.model)) {
          throw new ServerOperationError(
            'PROVIDER_UNAVAILABLE',
            'OpenCode could not use the chosen model',
            503,
          );
        }
        if (options.reasoningEffort) {
          await sendRequest('session/set_config_option', {
            sessionId: acpSessionId,
            configId: 'effort',
            value: options.reasoningEffort,
          }).catch(() => {});
        }
      }
    }

    // 3. Prompt turn.
    const promptTurn = async (text: string): Promise<unknown> => {
      const response = (await sendRequest('session/prompt', {
        sessionId: acpSessionId,
        prompt: [{ type: 'text', text }],
      })) as Record<string, unknown> | null | undefined;
      tokens = addAcpTokens(tokens, readAcpTokens(response?.['usage']));
      return response?.['stopReason'];
    };
    const isEmpty = () => !textChunks.join('').trim() && !options.hasResult?.();
    let stopReason = await promptTurn(options.prompt);
    const endedNormally = () => stopReason === 'end_turn' || stopReason === undefined;
    if (isEmpty() && endedNormally() && options.emptyTurnPrompt) {
      stopReason = await promptTurn(options.emptyTurnPrompt);
    }
    // A turn with nothing to show is a failure, or it would look finished.
    if (isEmpty()) {
      const refused = refusedTool
        ? ` It asked to use ${refusedTool}, but Kator only allows its own editing tools.`
        : '';
      if (endedNormally()) {
        throw new ProviderSessionLostError(
          `The agent ended its turn without a reply, and nothing was changed.${refused} Send your message again to start a new conversation, or choose another model.`,
        );
      }
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        stopReason === 'refusal'
          ? 'The model declined this request. Nothing was changed.'
          : stopReason === 'max_tokens' || stopReason === 'max_turn_requests'
            ? 'The model reached its limit before it could answer. Nothing was changed. Try a smaller request.'
            : `The agent stopped before it could answer. Nothing was changed.${refused}`,
        502,
      );
    }

    settled = true;
    await shutdownChild(false);

    return {
      acpSessionId,
      message: textChunks.join(''),
      usage: {
        available: tokens !== null,
        inputTokens: tokens?.input ?? null,
        cachedInputTokens: tokens?.cached ?? null,
        outputTokens: tokens?.output ?? null,
        // The agent reports the cost of the whole conversation, so only the first turn's is its own.
        estimatedCostUsd: options.sessionId ? null : sessionCostUsd,
        latencyMs: Date.now() - startedAt,
      },
      exitCode,
    };
  } finally {
    settled = true;
    clearTimeout(timeoutHandle);
    options.signal.removeEventListener('abort', onAbort);
    if (child.exitCode === null && !child.killed) {
      await shutdownChild(false);
    }
  }
}

export type AcpProviderKind = 'opencode' | 'antigravity';

/** OpenCode puts it before the names of the tools. */
const MCP_SERVER_NAME = 'kator';

/**
 * ProviderAdapter implementation for user-installed ACP CLIs (`opencode` and `antigravity`).
 * Uses direct supervised local-CLI execution (no outer Windows AppContainer) with isolated
 * scratch `cwd`, empty ACP clientCapabilities, and approval of Kator's own tools only. OpenCode also
 * gets a deny-all tool config; Antigravity has no such option.
 */
export class AcpCliAdapter implements ProviderAdapter {
  readonly kind: AcpProviderKind;
  readonly supportsNativeResume = true;

  constructor(kind: AcpProviderKind) {
    this.kind = kind;
  }

  async runTurn(ctx: ProviderTurnContext): Promise<ProviderTurnResult> {
    return this.executeTurn(ctx, null);
  }

  async resumeTurn(
    ctx: ProviderTurnContext,
    providerSessionRef: string,
  ): Promise<ProviderTurnResult> {
    return this.executeTurn(ctx, providerSessionRef);
  }

  private async executeTurn(
    ctx: ProviderTurnContext,
    sessionId: string | null,
  ): Promise<ProviderTurnResult> {
    if (!ctx.consentGranted) {
      throw new ServerOperationError(
        'PROVIDER_CONSENT_REQUIRED',
        `User consent is required before running "${this.kind}"`,
        403,
      );
    }
    const descriptor = getLiveProviderDescriptor(this.kind);
    const executable = descriptor.getPolicyExecutablePath(ctx.policy);
    if (!executable) {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        `No executable configured for "${this.kind}"`,
        400,
      );
    }

    fs.mkdirSync(ctx.sandboxRuntimeDir, { recursive: true });
    const turnDir = fs.mkdtempSync(path.join(ctx.sandboxRuntimeDir, `acp-${this.kind}-`));
    // OpenCode continues a conversation only from the folder it began in. The folder stays empty.
    const workDir = ctx.translationOnly
      ? path.join(turnDir, 'work')
      : path.join(
          ctx.sandboxRuntimeDir,
          'provider-state',
          `${this.kind}-${ctx.sessionId.replace(/[^A-Za-z0-9_-]/g, '')}`,
        );
    fs.mkdirSync(workDir, { recursive: true });

    const env = buildCleanAcpEnv(process.env, turnDir);

    const args =
      this.kind === 'antigravity'
        ? ['acp', '--disable-telemetry', '--include-default-customizations=false']
        : ['acp'];

    // A translation only turns text into text, so it gets no tools and may approve none.
    const tools = ctx.translationOnly ? [] : nativeTools();
    if (this.kind === 'opencode') {
      const cfgPath = path.join(turnDir, 'opencode.json');
      fs.writeFileSync(
        cfgPath,
        JSON.stringify({
          // OpenCode hides a denied tool from the model, so Kator's own are asked for by name.
          permission: {
            '*': 'deny',
            ...Object.fromEntries(tools.map((tool) => [`${MCP_SERVER_NAME}_${tool.name}`, 'ask'])),
          },
          autoupdate: false,
          share: 'disabled',
        }),
        'utf8',
      );
      env['OPENCODE_CONFIG'] = cfgPath;
    }

    const state: Parameters<typeof callNativeKatorTool>[1] = { toolCalls: 0 };
    const bridgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-acp-mcp-'));
    const relayPath = path.join(bridgeDir, 'kator-mcp-relay.mjs');
    fs.writeFileSync(relayPath, KATOR_MCP_RELAY_SOURCE, { mode: 0o444 });
    const socketPath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\kator-acp-mcp-${randomUUID()}`
        : path.join(bridgeDir, 'kator-mcp.sock');
    const mcp = ctx.translationOnly
      ? null
      : await startKatorMcpSocket(socketPath, tools, (name, toolArgs) =>
          callNativeKatorTool(ctx, state, name, toolArgs),
        );

    try {
      const result = await runAcpTurn({
        command: executable,
        args,
        env,
        sandboxCwd: workDir,
        canonicalProjectDir: ctx.canonicalProjectDir,
        prompt: `${ctx.translationOnly ? TRANSLATION_INSTRUCTIONS : KATOR_CHAT_INSTRUCTIONS}\n\n${ctx.prompt}`,
        emptyTurnPrompt: ctx.translationOnly ? undefined : EMPTY_TURN_PROMPT,
        hasResult: () => state.stagedProposal !== undefined,
        requireModel: ctx.translationOnly,
        model: ctx.model || undefined,
        reasoningEffort: ctx.reasoningEffort,
        providerKind: this.kind,
        sessionId,
        mcpServers: mcp
          ? [{ name: MCP_SERVER_NAME, command: process.execPath, args: [relayPath, socketPath] }]
          : [],
        katorTools: new Set(tools.map((tool) => tool.name)),
        signal: ctx.signal,
        emitEvent: ctx.emitEvent,
        ...(ctx.policy.executionTimeoutMs !== undefined
          ? { timeoutMs: ctx.policy.executionTimeoutMs }
          : {}),
        ...(ctx.policy.maxStdoutBytes !== undefined
          ? { maxStdoutBytes: ctx.policy.maxStdoutBytes }
          : {}),
        ...(ctx.policy.maxStderrBytes !== undefined
          ? { maxStderrBytes: ctx.policy.maxStderrBytes }
          : {}),
        ...(ctx.policy.maxLineBytes !== undefined ? { maxLineBytes: ctx.policy.maxLineBytes } : {}),
      });

      return {
        threadId: ctx.threadId,
        message: result.message,
        ...(state.exportRequestedForProposalId
          ? { exportRequestedForProposalId: state.exportRequestedForProposalId }
          : {}),
        ...(state.stagedProposal ? { stagedProposal: state.stagedProposal } : {}),
        usage: result.usage,
        exitCode: result.exitCode,
        providerResumable: Boolean(result.acpSessionId),
        providerSessionRef: result.acpSessionId || null,
      };
    } finally {
      await mcp?.close().catch(() => {});
      try {
        fs.rmSync(bridgeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // Best-effort bridge cleanup.
      }
      try {
        fs.rmSync(turnDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // Best-effort cleanup; Windows Bun addons may release handles slightly after exit.
      }
    }
  }
}
