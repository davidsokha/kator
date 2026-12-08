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

const DISALLOWED_CLAUDE_TOOLS_LIST = [
  'Bash',
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
  'Read',
  'Glob',
  'Grep',
  'WebFetch',
  'WebSearch',
  'Agent',
  'Task',
].join(',');

/**
 * Kator-owned adapter for Claude Code (`claude --print --output-format stream-json --restricted --tools ""`).
 * Disables built-in shell/filesystem/web/MCP tools pre-execution and isolates HOME/projectDir in OS sandbox.
 */
export class ClaudeCliAdapter implements ProviderAdapter {
  readonly kind = 'claude' as const;
  readonly supportsNativeResume = false;

  async runTurn(ctx: ProviderTurnContext): Promise<ProviderTurnResult> {
    const startMs = Date.now();
    const { executable, usesOverride } = assertAuthorizedCliInvocation('claude', ctx);

    const effort = ctx.policy.claudeReasoningEffort;
    if (effort !== undefined && !['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        'Unsupported claude reasoning effort',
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
      provider: 'claude',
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
      const mcpConfigPath = sandbox.writeReadOnlyFile(
        'strict-empty-mcp.json',
        `${JSON.stringify({ mcpServers: {} }, null, 2)}\n`,
      );

      const args = [
        ...(ctx.policy.dockerRuntime ? ['--bare', '--max-turns', '1'] : []),
        '--print',
        '--output-format',
        'stream-json',
        '--verbose',
        '--restricted',
        '--tools',
        '',
        '--disallowedTools',
        DISALLOWED_CLAUDE_TOOLS_LIST,
        '--permission-mode',
        'manual',
        '--permission-prompts',
        'none',
        '--strict-mcp-config',
        '--mcp-config',
        mcpConfigPath,
        '--disable-slash-commands',
        '--no-session-persistence',
        '--json-schema',
        JSON.stringify(PROPOSAL_JSON_SCHEMA),
        ...(effort ? ['--effort', effort] : []),
        ...(ctx.model ? ['--model', ctx.model] : []),
      ];

      const launchSpec = sandbox.buildLaunchSpec(executable, args);
      assertSafeAdapterInvocation({
        provider: 'claude',
        rawArgs: args,
        sandbox,
        canonicalProjectDir: ctx.canonicalProjectDir,
        launchSpec,
      });

      let threadId = ctx.threadId;
      let structuredOutputRaw: string | null = null;
      let lastText = '';
      let inputTokens: number | null = null;
      let outputTokens: number | null = null;
      let costUsd: number | null = null;

      const cliRes = await runContainedNdjsonCli({
        provider: 'claude',
        launchSpec,
        stdinPrompt: prompt,
        ctx,
        onNdjsonEvent: (ev) => {
          const evType = typeof ev['type'] === 'string' ? ev['type'] : '';
          if (typeof ev['session_id'] === 'string' && ev['session_id']) {
            threadId = ev['session_id'];
          }
          if (evType === 'assistant' && ev['message'] && typeof ev['message'] === 'object') {
            const msg = ev['message'] as Record<string, unknown>;
            const content = Array.isArray(msg['content']) ? msg['content'] : [];
            for (const block of content) {
              if (!block || typeof block !== 'object') continue;
              const b = block as Record<string, unknown>;
              if (b['type'] === 'tool_use' && b['name'] !== 'StructuredOutput') {
                throw new ServerOperationError(
                  'PERMISSION_DENIED',
                  `Claude attempted disallowed tool "${String(b['name'] ?? 'unknown')}" despite restricted empty toolset`,
                  403,
                );
              }
              if (b['type'] === 'text' && typeof b['text'] === 'string') {
                lastText = b['text'];
                ctx.emitEvent('assistant.delta', { text: b['text'].slice(0, 240) });
              }
            }
            return;
          }
          if (evType === 'result') {
            if (ev['is_error'] === true) {
              throw new ServerOperationError(
                'PROVIDER_UNAVAILABLE',
                'Claude reported a failed turn',
                502,
              );
            }
            if (ev['structured_output'] && typeof ev['structured_output'] === 'object') {
              structuredOutputRaw = JSON.stringify(ev['structured_output']);
            } else if (typeof ev['result'] === 'string') {
              lastText = ev['result'];
            }
            if (ev['usage'] && typeof ev['usage'] === 'object') {
              const u = ev['usage'] as Record<string, unknown>;
              if (typeof u['input_tokens'] === 'number') inputTokens = u['input_tokens'];
              if (typeof u['output_tokens'] === 'number') outputTokens = u['output_tokens'];
            }
            if (typeof ev['total_cost_usd'] === 'number') {
              costUsd = ev['total_cost_usd'];
            }
          }
        },
      });

      if (cliRes.exitCode !== 0) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          `Claude exited with status ${String(cliRes.exitCode)}: ${cliRes.stderr || 'no details'}`,
          502,
        );
      }

      // Structured output is validated before staging.
      const rawOutput = structuredOutputRaw ?? lastText;
      const parsedProposal = parseStructuredProposalPayload(rawOutput);
      const staged = await stageCliProposal(ctx, parsedProposal);
      return buildUnavailableOrPartialResult(
        threadId,
        staged,
        cliRes.exitCode,
        Date.now() - startMs,
        { inputTokens, outputTokens, costUsd },
      );
    } finally {
      sandbox.cleanup();
    }
  }
}
