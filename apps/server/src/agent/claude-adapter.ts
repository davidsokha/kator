import fs from 'node:fs';
import path from 'node:path';
import { ServerOperationError } from '../project/project-manager.js';
import {
  PROPOSAL_JSON_SCHEMA,
  assertAuthorizedCliInvocation,
  buildCompactProjectPrompt,
  buildUnavailableOrPartialResult,
  parseStructuredProposalPayload,
  runDetachedNdjsonCli,
  stageCliProposal,
  withProviderConfigTempDir,
} from './cli-runner.js';
import type {
  ProviderAdapter,
  ProviderTurnContext,
  ProviderTurnResult,
} from './provider-adapter.js';

const BLOCKED_CLAUDE_TOOL_NAMES = new Set(['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/**
 * Kator-owned adapter for Claude Code (`claude --print --output-format stream-json --restricted --tools ""`).
 * Disables built-in shell/filesystem tools and rogue MCP configs at launch; edits enter only as staged proposals.
 */
export class ClaudeCliAdapter implements ProviderAdapter {
  readonly kind = 'claude' as const;

  async runTurn(ctx: ProviderTurnContext): Promise<ProviderTurnResult> {
    const startMs = Date.now();
    const { executable } = assertAuthorizedCliInvocation('claude', ctx);

    const summary = await ctx.callTool('get_project_summary', {});
    const shots = await ctx.callTool('find_shots', {});
    const prompt = buildCompactProjectPrompt({
      userPrompt: ctx.prompt,
      summary,
      shots,
    });

    return withProviderConfigTempDir(async (cfgDir) => {
      const mcpConfigPath = path.join(cfgDir, 'strict-empty-mcp.json');
      fs.writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: {} }, null, 2), 'utf8');

      const args = [
        '--print',
        '--output-format',
        'stream-json',
        '--verbose',
        '--restricted',
        '--tools',
        '',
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
        ...(ctx.model ? ['--model', ctx.model] : []),
      ];

      let threadId = ctx.threadId;
      let structuredOutputRaw: string | null = null;
      let lastText = '';
      let inputTokens: number | null = null;
      let outputTokens: number | null = null;
      let costUsd: number | null = null;

      const cliRes = await runDetachedNdjsonCli({
        provider: 'claude',
        executable,
        args,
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
              if (b['type'] === 'tool_use' && typeof b['name'] === 'string') {
                if (BLOCKED_CLAUDE_TOOL_NAMES.has(b['name'])) {
                  throw new ServerOperationError(
                    'PERMISSION_DENIED',
                    `Claude attempted disallowed built-in tool "${b['name']}"`,
                    403,
                  );
                }
              } else if (b['type'] === 'text' && typeof b['text'] === 'string') {
                lastText = b['text'];
                ctx.emitEvent('assistant.delta', { text: b['text'].slice(0, 240) });
              }
            }
            return;
          }
          if (evType === 'result') {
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
    });
  }
}
