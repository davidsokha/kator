import { ServerOperationError } from '../project/project-manager.js';
import {
  PROPOSAL_JSON_SCHEMA,
  assertAuthorizedCliInvocation,
  assertSafeAdapterInvocation,
  buildCompactProjectPrompt,
  buildUnavailableOrPartialResult,
  parseStructuredProposalPayload,
  runContainedNdjsonCli,
  stageCliProposal,
} from './cli-runner.js';
import type {
  ProviderAdapter,
  ProviderTurnContext,
  ProviderTurnResult,
} from './provider-adapter.js';
import { prepareProviderSandbox } from './sandbox.js';

const BLOCKED_CODEX_ITEM_TYPES = new Set([
  'command_execution',
  'file_change',
  'mcp_tool_call',
  'web_search',
]);

/**
 * Kator-owned adapter for Codex CLI (`codex exec --json --sandbox read-only --ephemeral ...`).
 * Codex runs strictly inside an isolated OS sandbox with shell/exec disabled, user config/rules
 * ignored, no host HOME inheritance, and zero exposure of canonical projectDir.
 */
export class CodexCliAdapter implements ProviderAdapter {
  readonly kind = 'codex' as const;
  readonly supportsNativeResume = false;

  async runTurn(ctx: ProviderTurnContext): Promise<ProviderTurnResult> {
    const startMs = Date.now();
    const { executable, usesOverride } = assertAuthorizedCliInvocation('codex', ctx);

    const effort = ctx.policy.codexReasoningEffort;
    if (effort !== undefined && !['low', 'medium', 'high', 'xhigh'].includes(effort)) {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'Unsupported codex reasoning effort',
        400,
      );
    }

    const summary = await ctx.callTool('get_project_summary', {});
    const shots = await ctx.callTool('find_shots', {});
    const prompt = buildCompactProjectPrompt({
      userPrompt: ctx.prompt,
      summary,
      shots,
    });

    const sandbox = prepareProviderSandbox({
      runtimeDir: ctx.sandboxRuntimeDir,
      projectDir: ctx.canonicalProjectDir,
      sessionId: ctx.sessionId,
      provider: 'codex',
      projectSummary: summary,
      shotsSummary: shots,
      passProviderAuthEnv: Boolean(ctx.policy.passProviderAuthEnv),
      osSandboxMode:
        ctx.policy.osSandboxMode ??
        (ctx.policy.allowLiveExecution || !usesOverride ? 'required' : 'auto'),
      allowLiveExecution: ctx.policy.allowLiveExecution,
      dockerRuntime: ctx.policy.dockerRuntime,
      acceptProviderBillingRisk: ctx.policy.acceptProviderBillingRisk,
    });

    try {
      const schemaPath = sandbox.writeReadOnlyFile(
        'proposal-schema.json',
        `${JSON.stringify(PROPOSAL_JSON_SCHEMA, null, 2)}\n`,
      );

      const args = [
        'exec',
        '--json',
        ...(ctx.policy.dockerRuntime
          ? [
              '-c',
              'model_provider="kator-api"',
              '-c',
              'model_providers.kator-api.name="Kator API"',
              '-c',
              `model_providers.kator-api.base_url=${JSON.stringify(
                ctx.policy.dockerRuntime.offlineFixture
                  ? `http://${ctx.policy.dockerRuntime.gatewayIpv4}:3128/v1`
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
        '--sandbox',
        'read-only',
        '--ephemeral',
        '--ignore-user-config',
        '--ignore-rules',
        '--disable',
        'shell_tool',
        '--disable',
        'unified_exec',
        '--disable',
        'apps',
        '--skip-git-repo-check',
        '--cd',
        sandbox.containerWorkspaceDir,
        '--output-schema',
        schemaPath,
        ...(effort ? ['-c', `model_reasoning_effort=${JSON.stringify(effort)}`] : []),
        ...(ctx.model ? ['-m', ctx.model] : []),
        '-',
      ];

      const launchSpec = sandbox.buildLaunchSpec(executable, args);
      assertSafeAdapterInvocation({
        provider: 'codex',
        rawArgs: args,
        sandbox,
        canonicalProjectDir: ctx.canonicalProjectDir,
        launchSpec,
      });

      let threadId = ctx.threadId;
      let finalMessageText = '';
      let inputTokens: number | null = null;
      let outputTokens: number | null = null;

      const cliRes = await runContainedNdjsonCli({
        provider: 'codex',
        launchSpec,
        stdinPrompt: prompt,
        ctx,
        onNdjsonEvent: (ev) => {
          const evType = typeof ev['type'] === 'string' ? ev['type'] : '';
          if (evType === 'thread.started' && typeof ev['thread_id'] === 'string') {
            threadId = ev['thread_id'];
            return;
          }
          if (
            (evType === 'item.started' || evType === 'item.completed') &&
            ev['item'] &&
            typeof ev['item'] === 'object'
          ) {
            const item = ev['item'] as Record<string, unknown>;
            const itemType = typeof item['type'] === 'string' ? item['type'] : '';
            if (BLOCKED_CODEX_ITEM_TYPES.has(itemType)) {
              throw new ServerOperationError(
                'PERMISSION_DENIED',
                `Codex attempted disallowed item type "${itemType}" despite pre-execution containment`,
                403,
              );
            }
            if (
              evType === 'item.completed' &&
              itemType === 'agent_message' &&
              typeof item['text'] === 'string'
            ) {
              finalMessageText = item['text'];
              ctx.emitEvent('assistant.delta', { text: item['text'].slice(0, 240) });
            }
            return;
          }
          if (evType === 'turn.completed' && ev['usage'] && typeof ev['usage'] === 'object') {
            const u = ev['usage'] as Record<string, unknown>;
            if (typeof u['input_tokens'] === 'number') inputTokens = u['input_tokens'];
            if (typeof u['output_tokens'] === 'number') outputTokens = u['output_tokens'];
          }
        },
      });

      if (cliRes.exitCode !== 0) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          `Codex exited with status ${String(cliRes.exitCode)}: ${cliRes.stderr || 'no details'}`,
          502,
        );
      }

      const parsedProposal = parseStructuredProposalPayload(finalMessageText);
      const staged = await stageCliProposal(ctx, parsedProposal);
      return buildUnavailableOrPartialResult(
        threadId,
        staged,
        cliRes.exitCode,
        Date.now() - startMs,
        { inputTokens, outputTokens },
      );
    } finally {
      sandbox.cleanup();
    }
  }
}
