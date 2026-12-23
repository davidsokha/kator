import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ServerOperationError } from '../project/project-manager.js';
import { KATOR_MCP_RELAY_SOURCE, startKatorMcpSocket } from './claude-mcp-socket.js';
import {
  KATOR_NATIVE_INSTRUCTIONS,
  TRANSLATION_INSTRUCTIONS,
  KATOR_NATIVE_TOOLS,
  assertAuthorizedCliInvocation,
  assertSafeAdapterInvocation,
  buildNativeTurnResult,
  callNativeKatorTool,
  nativeStatePlan,
  runContainedNdjsonCli,
  type NativeTurnState,
} from './cli-runner.js';
import type {
  ProviderAdapter,
  ProviderTurnContext,
  ProviderTurnResult,
} from './provider-adapter.js';
import { prepareProviderSandbox } from './sandbox.js';

const RELAY_TARGET = '/opt/kator-mcp-relay.mjs';
const SOCKET_DIR_TARGET = '/run/kator-mcp';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_DELTA_EVENTS = 400;
const ALLOWED_TOOLS = KATOR_NATIVE_TOOLS.map((tool) => `mcp__kator__${tool.name}`);

/**
 * Kator-owned adapter for the unmodified Claude Code CLI in stream-json mode. The CLI has no
 * built-in tools; Kator's tools arrive over the documented `--mcp-config` stdio route through a
 * relay to Kator's 0600 socket. Kator assigns the native session id and resumes it with
 * `--resume`. Claude Code keeps its own sign-in; Kator never forwards credentials.
 */
export class ClaudeCliAdapter implements ProviderAdapter {
  readonly kind = 'claude' as const;
  readonly supportsNativeResume = true;

  runTurn(ctx: ProviderTurnContext): Promise<ProviderTurnResult> {
    const sessionRef = randomUUID();
    return this.turn(ctx, sessionRef, ['--session-id', sessionRef]);
  }

  resumeTurn(ctx: ProviderTurnContext, providerSessionRef: string): Promise<ProviderTurnResult> {
    if (!UUID_RE.test(providerSessionRef)) {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'Invalid Claude session reference',
        400,
      );
    }
    return this.turn(ctx, providerSessionRef, ['--resume', providerSessionRef]);
  }

  private async turn(
    ctx: ProviderTurnContext,
    sessionRef: string,
    sessionArgs: readonly string[],
  ): Promise<ProviderTurnResult> {
    const startMs = Date.now();
    const { executable, usesOverride } = assertAuthorizedCliInvocation('claude', ctx);
    const effort = ctx.reasoningEffort ?? ctx.policy.claudeReasoningEffort;
    if (effort !== undefined && !['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'Unsupported claude reasoning effort',
        400,
      );
    }

    const statePlan = nativeStatePlan(ctx);
    const isWindows = process.platform === 'win32';
    // Short host path: Unix socket paths are limited to about 108 bytes. Windows uses named pipes.
    const bridgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-mcp-'));
    const socketDir = path.join(bridgeDir, 'socket');
    const relayPath = path.join(bridgeDir, 'kator-mcp-relay.mjs');
    let sandbox: ReturnType<typeof prepareProviderSandbox> | undefined;
    let mcp: Awaited<ReturnType<typeof startKatorMcpSocket>> | undefined;
    try {
      if (!isWindows) {
        fs.mkdirSync(socketDir, { mode: 0o700 });
        fs.writeFileSync(relayPath, KATOR_MCP_RELAY_SOURCE, { mode: 0o444 });
      }
      sandbox = prepareProviderSandbox({
        runtimeDir: ctx.sandboxRuntimeDir,
        projectDir: ctx.canonicalProjectDir,
        sessionId: ctx.sessionId,
        provider: 'claude',
        projectSummary: {},
        shotsSummary: {},
        passProviderAuthEnv: Boolean(ctx.policy.passProviderAuthEnv),
        osSandboxMode:
          ctx.policy.osSandboxMode ??
          (ctx.policy.allowLiveExecution || !usesOverride ? 'required' : 'auto'),
        allowLiveExecution: ctx.policy.allowLiveExecution,
        dockerRuntime: ctx.policy.dockerRuntime,
        localProfile: ctx.policy.localProfiles?.claude,
        acceptProviderBillingRisk: ctx.policy.acceptProviderBillingRisk,
        stateDir: statePlan.stateDir,
        windowsSandboxExecutable: ctx.policy.windowsSandboxExecutable,
        mounts: isWindows
          ? []
          : [
              { source: relayPath, target: RELAY_TARGET },
              { source: socketDir, target: SOCKET_DIR_TARGET, writable: true },
            ],
      });

      const state: NativeTurnState = { toolCalls: 0 };
      const relayForProvider = isWindows
        ? sandbox.writeReadOnlyFile('kator-mcp-relay.mjs', KATOR_MCP_RELAY_SOURCE)
        : sandbox.pathFor(RELAY_TARGET);
      const mcpBridge = isWindows
        ? (() => {
            const id = randomUUID();
            const hostPipe = `\\\\.\\pipe\\kator-mcp-host-${id}`;
            // Only the sandbox helper opens the container's pipe; without it, connect directly.
            const containerPipe = sandbox.useOsSandbox
              ? `\\\\.\\pipe\\kator-mcp-ac-${id}`
              : hostPipe;
            return { hostPipe, containerPipe };
          })()
        : undefined;
      mcp = await startKatorMcpSocket(
        mcpBridge ? mcpBridge.hostPipe : path.join(socketDir, 'kator-mcp.sock'),
        ctx.translationOnly ? [] : KATOR_NATIVE_TOOLS,
        (name, args) => callNativeKatorTool(ctx, state, name, args),
      );

      const args = [
        '-p',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--verbose',
        '--include-partial-messages',
        ...(ctx.model ? ['--model', ctx.model] : []),
        ...(effort ? ['--effort', effort] : []),
        '--tools',
        '',
        '--mcp-config',
        JSON.stringify({
          mcpServers: {
            kator: {
              type: 'stdio',
              command: 'node',
              args: [
                // Node resolves its entry script through the drive root, which an AppContainer cannot read.
                ...(isWindows ? ['--preserve-symlinks-main'] : []),
                relayForProvider,
                mcpBridge
                  ? mcpBridge.containerPipe
                  : path.posix.join(sandbox.pathFor(SOCKET_DIR_TARGET), 'kator-mcp.sock'),
              ],
            },
          },
        }),
        '--strict-mcp-config',
        ...(ctx.translationOnly ? [] : ['--allowedTools', ALLOWED_TOOLS.join(',')]),
        '--permission-mode',
        'dontAsk',
        ...sessionArgs,
      ];
      const launchSpec = sandbox.buildLaunchSpec(executable, args, {
        ...(mcpBridge
          ? {
              windowsPipeBridge: {
                hostPipe: mcpBridge.hostPipe,
                containerPipe: mcpBridge.containerPipe,
              },
            }
          : {}),
      });
      assertSafeAdapterInvocation({
        provider: 'claude',
        rawArgs: args,
        sandbox,
        canonicalProjectDir: ctx.canonicalProjectDir,
        launchSpec,
      });

      let result: Record<string, unknown> | null = null;
      let deltas = 0;
      const cliRes = await runContainedNdjsonCli({
        provider: 'claude',
        launchSpec,
        stdinLines: [
          {
            type: 'user',
            message: {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: `${ctx.translationOnly ? TRANSLATION_INSTRUCTIONS : KATOR_NATIVE_INSTRUCTIONS}\n\n${ctx.prompt}`,
                },
              ],
            },
            parent_tool_use_id: null,
            session_id: sessionRef,
          },
        ],
        ctx,
        onNdjsonEvent: (ev, io) => {
          const type = ev['type'];
          if (type === 'stream_event') {
            const inner = ev['event'] as Record<string, unknown> | undefined;
            const delta = inner?.['delta'] as Record<string, unknown> | undefined;
            if (
              delta?.['type'] === 'text_delta' &&
              typeof delta['text'] === 'string' &&
              (ctx.translationOnly || deltas++ < MAX_DELTA_EVENTS)
            ) {
              ctx.emitEvent('assistant.delta', {
                text: ctx.translationOnly ? delta['text'] : delta['text'].slice(0, 240),
              });
            }
            return;
          }
          if (type === 'assistant') {
            const message = ev['message'] as Record<string, unknown> | undefined;
            const content = Array.isArray(message?.['content']) ? message['content'] : [];
            for (const block of content as Record<string, unknown>[]) {
              if (
                block?.['type'] === 'tool_use' &&
                !ALLOWED_TOOLS.includes(String(block['name']))
              ) {
                throw new ServerOperationError(
                  'PERMISSION_DENIED',
                  'Claude attempted a tool outside the Kator tool set',
                  403,
                );
              }
            }
            return;
          }
          if (type === 'result') {
            result = ev;
            // One turn per process: ending stdin lets the CLI exit after this result.
            io.end();
          }
        },
      });

      const final = result as Record<string, unknown> | null;
      if (cliRes.exitCode !== 0 || !final) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          `Claude exited with status ${String(cliRes.exitCode)} before a result`,
          502,
        );
      }
      if (final['session_id'] !== sessionRef) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'Claude reported a different session than Kator assigned',
          502,
        );
      }
      if (final['is_error'] === true || final['subtype'] !== 'success') {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          `Claude reported a failed turn (${String(final['subtype']).slice(0, 60)})`,
          502,
        );
      }
      const usage = (final['usage'] ?? {}) as Record<string, unknown>;
      const number = (value: unknown) => (typeof value === 'number' ? value : null);
      return buildNativeTurnResult({
        translationOnly: ctx.translationOnly,
        providerSessionRef: sessionRef,
        message: typeof final['result'] === 'string' ? final['result'] : '',
        state,
        exitCode: cliRes.exitCode,
        latencyMs: Date.now() - startMs,
        resumable: statePlan.resumable,
        // Claude reports cached prompt tokens separately; count all of them as input.
        inputTokens:
          number(usage['input_tokens']) === null
            ? null
            : (number(usage['input_tokens']) ?? 0) +
              (number(usage['cache_creation_input_tokens']) ?? 0) +
              (number(usage['cache_read_input_tokens']) ?? 0),
        cachedInputTokens:
          number(usage['input_tokens']) === null ? null : number(usage['cache_read_input_tokens']),
        outputTokens: number(usage['output_tokens']),
        // The CLI's own estimate; a subscription sign-in is not billed per request.
        costUsd: number(final['total_cost_usd']),
      });
    } finally {
      await mcp?.close();
      sandbox?.cleanup();
      fs.rmSync(bridgeDir, { recursive: true, force: true });
    }
  }
}
