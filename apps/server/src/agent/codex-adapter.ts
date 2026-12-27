import { ServerOperationError } from '../project/project-manager.js';
import {
  EDIT_COMMAND_REFERENCE,
  chatInstructions,
  TRANSLATION_INSTRUCTIONS,
  assertAuthorizedCliInvocation,
  assertSafeAdapterInvocation,
  buildNativeTurnResult,
  callNativeKatorTool,
  nativeTools,
  nativeStatePlan,
  runContainedNdjsonCli,
  type NativeToolOutcome,
  type NativeTurnState,
} from './cli-runner.js';
import type {
  ProviderAdapter,
  ProviderTurnContext,
  ProviderTurnResult,
} from './provider-adapter.js';
import { prepareProviderSandbox } from './sandbox.js';

/** App Server item types that would mean a built-in tool ran despite the disabled features. */
const BLOCKED_CODEX_ITEM_TYPES = new Set([
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'webSearch',
  'imageGeneration',
]);
const THREAD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const MAX_DELTA_EVENTS = 400;

/**
 * Maps a Kator tool outcome to an App Server dynamic tool reply. Visual context is sent as an
 * `inputImage` data URL, so the model receives the picture itself, not a path to it. Sound is sent
 * the same way as `inputAudio`.
 */
export function codexToolResult(outcome: NativeToolOutcome): Record<string, unknown> {
  if (outcome.isError) return { success: false, errorMessage: outcome.text };
  return {
    success: true,
    contentItems: [
      { type: 'inputText', text: outcome.text },
      ...(outcome.image
        ? [
            {
              type: 'inputImage',
              imageUrl: `data:${outcome.image.mimeType};base64,${outcome.image.base64}`,
            },
          ]
        : []),
      ...(outcome.audio
        ? [
            {
              type: 'inputAudio',
              audioUrl: `data:${outcome.audio.mimeType};base64,${outcome.audio.base64}`,
            },
          ]
        : []),
    ],
  };
}

/**
 * Kator-owned adapter for the Codex App Server (`codex app-server --stdio`, JSON-RPC). Shell,
 * unified exec and apps are disabled; threads are read-only with approvals off; Kator's tools
 * are dynamic tools that Codex dispatches back to Kator with `item/tool/call`. Native threads
 * resume with `thread/resume`. With a profile volume Codex keeps its own ChatGPT sign-in and
 * Kator refuses any other account type, so there is no silent API billing fallback.
 */
export class CodexCliAdapter implements ProviderAdapter {
  readonly kind = 'codex' as const;
  readonly supportsNativeResume = true;

  runTurn(ctx: ProviderTurnContext): Promise<ProviderTurnResult> {
    return this.turn(ctx, null);
  }

  resumeTurn(ctx: ProviderTurnContext, providerSessionRef: string): Promise<ProviderTurnResult> {
    if (!THREAD_ID_RE.test(providerSessionRef)) {
      throw new ServerOperationError('PROVIDER_UNAVAILABLE', 'Invalid Codex thread reference', 400);
    }
    return this.turn(ctx, providerSessionRef);
  }

  private async turn(
    ctx: ProviderTurnContext,
    resumeThreadId: string | null,
  ): Promise<ProviderTurnResult> {
    const startMs = Date.now();
    const { executable, usesOverride } = assertAuthorizedCliInvocation('codex', ctx);
    const effort = ctx.reasoningEffort ?? ctx.policy.codexReasoningEffort;
    if (
      effort !== undefined &&
      !['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'].includes(effort)
    ) {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'Unsupported codex reasoning effort',
        400,
      );
    }
    const docker = ctx.policy.dockerRuntime;
    const nativeProfile = Boolean(docker?.profileVolumes?.codex);
    const statePlan = nativeStatePlan(ctx);

    const sandbox = prepareProviderSandbox({
      runtimeDir: ctx.sandboxRuntimeDir,
      projectDir: ctx.canonicalProjectDir,
      sessionId: ctx.sessionId,
      provider: 'codex',
      projectSummary: {},
      shotsSummary: {},
      passProviderAuthEnv: Boolean(ctx.policy.passProviderAuthEnv),
      osSandboxMode:
        ctx.policy.osSandboxMode ??
        (ctx.policy.allowLiveExecution || !usesOverride ? 'required' : 'auto'),
      allowLiveExecution: ctx.policy.allowLiveExecution,
      dockerRuntime: docker,
      localProfile: ctx.policy.localProfiles?.codex,
      acceptProviderBillingRisk: ctx.policy.acceptProviderBillingRisk,
      stateDir: statePlan.stateDir,
      windowsSandboxExecutable: ctx.policy.windowsSandboxExecutable,
    });

    try {
      const args = [
        '-c',
        'analytics.enabled=false',
        ...(nativeProfile ? ['-c', 'forced_login_method="chatgpt"'] : []),
        // Explicit API-key mode and the offline fixture use Kator's pinned provider entry.
        ...(docker && !nativeProfile
          ? [
              '-c',
              'model_provider="kator-api"',
              '-c',
              'model_providers.kator-api.name="Kator API"',
              '-c',
              `model_providers.kator-api.base_url=${JSON.stringify(
                docker.offlineFixture
                  ? `http://${docker.gatewayIpv4}:3128/v1`
                  : 'https://api.openai.com/v1',
              )}`,
              '-c',
              'model_providers.kator-api.env_key="OPENAI_API_KEY"',
              '-c',
              'model_providers.kator-api.request_max_retries=0',
              '-c',
              'model_providers.kator-api.stream_max_retries=0',
            ]
          : []),
        'app-server',
        '--stdio',
        '--disable',
        'shell_tool',
        '--disable',
        'unified_exec',
        '--disable',
        'apps',
      ];
      const launchSpec = sandbox.buildLaunchSpec(executable, args);
      assertSafeAdapterInvocation({
        provider: 'codex',
        rawArgs: args,
        sandbox,
        canonicalProjectDir: ctx.canonicalProjectDir,
        launchSpec,
      });

      const state: NativeTurnState = { toolCalls: 0 };
      let nextId = 1;
      const pending = new Map<number, (result: Record<string, unknown>) => void>();
      let threadId: string | null = null;
      let turnId: string | null = null;
      let completed = false;
      let message = '';
      let deltas = 0;
      let inputTokens: number | null = null;
      let cachedInputTokens: number | null = null;
      let outputTokens: number | null = null;
      // Thread totals before this turn: a resumed thread's totals include its earlier turns.
      let turnBaseline: { input: number; cached: number; output: number } | null = null;
      const fail = (code: 'PROVIDER_UNAVAILABLE' | 'PERMISSION_DENIED', text: string) =>
        new ServerOperationError(code, text, code === 'PERMISSION_DENIED' ? 403 : 502);
      const request = (
        method: string,
        params: unknown,
        onResult: (result: Record<string, unknown>) => void,
      ) => {
        const id = nextId++;
        pending.set(id, onResult);
        return { id, method, params };
      };

      const startTurn = (io: { write(message: unknown): void }) =>
        io.write(
          request(
            'turn/start',
            {
              threadId,
              ...(ctx.model ? { model: ctx.model } : {}),
              ...(effort ? { effort } : {}),
              ...(ctx.translationOnly
                ? {
                    outputSchema: {
                      type: 'object',
                      additionalProperties: false,
                      required: ['cues'],
                      properties: {
                        cues: {
                          type: 'array',
                          items: {
                            type: 'object',
                            additionalProperties: false,
                            required: ['id', 'captionText', 'spokenText'],
                            properties: {
                              id: { type: 'string' },
                              captionText: { type: 'string' },
                              spokenText: { type: 'string' },
                            },
                          },
                        },
                      },
                    },
                  }
                : {}),
              input: [
                {
                  type: 'text',
                  text:
                    ctx.translationOnly || resumeThreadId
                      ? ctx.prompt
                      : `${chatInstructions(ctx.hearsAudio)}\n\n${ctx.prompt}`,
                  text_elements: [],
                },
              ],
            },
            (result) => {
              const turn = result['turn'] as Record<string, unknown> | undefined;
              if (typeof turn?.['id'] !== 'string')
                throw fail('PROVIDER_UNAVAILABLE', 'Codex did not start a turn');
              turnId = turn['id'];
            },
          ),
        );

      const threadParams = {
        ...(ctx.model ? { model: ctx.model } : {}),
        cwd: sandbox.containerWorkspaceDir,
        sandbox: 'read-only',
        approvalPolicy: 'never',
      };
      const openThread = (io: { write(message: unknown): void }) =>
        io.write(
          resumeThreadId
            ? request('thread/resume', { threadId: resumeThreadId, ...threadParams }, (result) => {
                const thread = result['thread'] as Record<string, unknown> | undefined;
                if (thread?.['id'] !== resumeThreadId) {
                  throw fail('PROVIDER_UNAVAILABLE', 'Codex resumed a different thread');
                }
                threadId = resumeThreadId;
                startTurn(io);
              })
            : request(
                'thread/start',
                {
                  ...threadParams,
                  allowProviderModelFallback: false,
                  developerInstructions: ctx.translationOnly
                    ? TRANSLATION_INSTRUCTIONS
                    : chatInstructions(ctx.hearsAudio),
                  dynamicTools: ctx.translationOnly
                    ? []
                    : nativeTools(ctx.hearsAudio).map((tool) => ({
                        type: 'function',
                        ...tool,
                        ...(tool.name === 'propose_revision'
                          ? { description: `${tool.description} ${EDIT_COMMAND_REFERENCE}` }
                          : {}),
                      })),
                },
                (result) => {
                  const thread = result['thread'] as Record<string, unknown> | undefined;
                  if (typeof thread?.['id'] !== 'string' || !THREAD_ID_RE.test(thread['id'])) {
                    throw fail('PROVIDER_UNAVAILABLE', 'Codex did not start a thread');
                  }
                  threadId = thread['id'];
                  startTurn(io);
                },
              ),
        );

      const cliRes = await runContainedNdjsonCli({
        provider: 'codex',
        launchSpec,
        stdinLines: [
          request(
            'initialize',
            {
              clientInfo: { name: 'kator', version: '0.1.0' },
              capabilities: { experimentalApi: true },
            },
            () => {},
          ),
        ],
        ctx,
        onNdjsonEvent: (ev, io) => {
          const method = typeof ev['method'] === 'string' ? ev['method'] : null;
          const id = ev['id'];
          // Responses to Kator's requests.
          if (!method && typeof id === 'number' && pending.has(id)) {
            const onResult = pending.get(id)!;
            pending.delete(id);
            if (ev['error']) throw fail('PROVIDER_UNAVAILABLE', 'Codex rejected a Kator request');
            const result = (ev['result'] ?? {}) as Record<string, unknown>;
            if (id === 1) {
              io.write({ method: 'initialized' });
              io.write(
                request('account/read', { refreshToken: false }, (account) => {
                  const type = (account['account'] as Record<string, unknown> | null)?.['type'];
                  if (nativeProfile && type !== 'chatgpt') {
                    throw fail(
                      'PROVIDER_UNAVAILABLE',
                      'Codex is not signed in with ChatGPT in the Kator profile; run codex login',
                    );
                  }
                  openThread(io);
                }),
              );
              return;
            }
            onResult(result);
            return;
          }
          if (!method) return;
          const params = (ev['params'] ?? {}) as Record<string, unknown>;
          // Requests from Codex: only Kator's dynamic tools are served.
          if (id !== undefined && (typeof id === 'number' || typeof id === 'string')) {
            if (
              method === 'item/tool/call' &&
              threadId !== null &&
              params['threadId'] === threadId &&
              typeof params['turnId'] === 'string' &&
              (turnId === null || params['turnId'] === turnId)
            ) {
              // A tool request can arrive before the turn/start response.
              turnId = params['turnId'];
              void callNativeKatorTool(ctx, state, String(params['tool']), params['arguments'])
                .then((outcome) => io.write({ id, result: codexToolResult(outcome) }))
                .catch((error: unknown) => io.fail(error));
              return;
            }
            io.write({ id, error: { code: -32601, message: 'Request denied by Kator policy' } });
            return;
          }
          if (method === 'item/started' || method === 'item/completed') {
            const item = params['item'] as Record<string, unknown> | undefined;
            const itemType = String(item?.['type'] ?? '');
            if (BLOCKED_CODEX_ITEM_TYPES.has(itemType)) {
              throw fail('PERMISSION_DENIED', `Codex attempted disallowed item type "${itemType}"`);
            }
            if (
              method === 'item/completed' &&
              itemType === 'agentMessage' &&
              typeof item?.['text'] === 'string'
            ) {
              message = item['text'];
            }
            return;
          }
          if (method === 'item/agentMessage/delta') {
            if (
              typeof params['delta'] === 'string' &&
              (ctx.translationOnly || deltas++ < MAX_DELTA_EVENTS)
            ) {
              ctx.emitEvent('assistant.delta', {
                text: ctx.translationOnly ? params['delta'] : params['delta'].slice(0, 240),
              });
            }
            return;
          }
          if (method === 'thread/tokenUsage/updated') {
            // `total` is the thread's running sum (earlier turns included on a resumed thread);
            // `last` is the request that produced this update. This turn's usage is the total
            // minus what the thread had used before the turn's first request.
            const tokenUsage = params['tokenUsage'] as Record<string, unknown> | undefined;
            const total = (tokenUsage?.['total'] ?? {}) as Record<string, unknown>;
            const last = (tokenUsage?.['last'] ?? {}) as Record<string, unknown>;
            const count = (from: Record<string, unknown>, key: string) =>
              typeof from[key] === 'number' ? from[key] : null;
            const totalInput = count(total, 'inputTokens');
            const totalCached = count(total, 'cachedInputTokens');
            const totalOutput = count(total, 'outputTokens');
            turnBaseline ??= {
              input: (totalInput ?? 0) - (count(last, 'inputTokens') ?? totalInput ?? 0),
              cached: (totalCached ?? 0) - (count(last, 'cachedInputTokens') ?? totalCached ?? 0),
              output: (totalOutput ?? 0) - (count(last, 'outputTokens') ?? totalOutput ?? 0),
            };
            if (totalInput !== null) inputTokens = totalInput - turnBaseline.input;
            if (totalCached !== null) cachedInputTokens = totalCached - turnBaseline.cached;
            if (totalOutput !== null) outputTokens = totalOutput - turnBaseline.output;
            return;
          }
          if (method === 'turn/completed') {
            const turn = params['turn'] as Record<string, unknown> | undefined;
            if (turnId !== null && turn?.['id'] !== turnId) return;
            if (turn?.['status'] !== 'completed') {
              const info = (turn?.['error'] as Record<string, unknown> | null)?.['codexErrorInfo'];
              throw fail(
                'PROVIDER_UNAVAILABLE',
                `Codex turn ${String(turn?.['status']).slice(0, 40)}${
                  typeof info === 'string' ? ` (${info.slice(0, 60)})` : ''
                }`,
              );
            }
            completed = true;
            // One turn per process: closing stdin ends the App Server.
            io.end();
          }
        },
      });

      if (!completed || threadId === null) {
        throw fail(
          'PROVIDER_UNAVAILABLE',
          `Codex exited with status ${String(cliRes.exitCode)} before the turn completed`,
        );
      }
      return buildNativeTurnResult({
        translationOnly: ctx.translationOnly,
        providerSessionRef: threadId,
        message,
        state,
        exitCode: cliRes.exitCode,
        latencyMs: Date.now() - startMs,
        resumable: statePlan.resumable,
        inputTokens,
        cachedInputTokens,
        outputTokens,
      });
    } finally {
      sandbox.cleanup();
    }
  }
}
