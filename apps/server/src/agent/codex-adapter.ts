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

/**
 * Kator-owned adapter for Codex CLI (`codex exec --json --sandbox read-only --ephemeral ...`).
 * Codex runs strictly read-only with user config/rules ignored; edits enter only as staged proposals.
 */
export class CodexCliAdapter implements ProviderAdapter {
  readonly kind = 'codex' as const;

  async runTurn(ctx: ProviderTurnContext): Promise<ProviderTurnResult> {
    const startMs = Date.now();
    const { executable } = assertAuthorizedCliInvocation('codex', ctx);

    const summary = await ctx.callTool('get_project_summary', {});
    const shots = await ctx.callTool('find_shots', {});
    const prompt = buildCompactProjectPrompt({
      userPrompt: ctx.prompt,
      summary,
      shots,
    });

    return withProviderConfigTempDir(async (cfgDir) => {
      const schemaPath = path.join(cfgDir, 'proposal-schema.json');
      fs.writeFileSync(schemaPath, `${JSON.stringify(PROPOSAL_JSON_SCHEMA, null, 2)}\n`, 'utf8');

      const args = [
        'exec',
        '--json',
        '--sandbox',
        'read-only',
        '--ephemeral',
        '--ignore-user-config',
        '--ignore-rules',
        '--skip-git-repo-check',
        '--cd',
        ctx.sandboxReadDir,
        '--output-schema',
        schemaPath,
        ...(ctx.model ? ['-m', ctx.model] : []),
        '-',
      ];

      let threadId = ctx.threadId;
      let finalMessageText = '';
      let inputTokens: number | null = null;
      let outputTokens: number | null = null;

      const cliRes = await runDetachedNdjsonCli({
        provider: 'codex',
        executable,
        args,
        stdinPrompt: prompt,
        ctx,
        onNdjsonEvent: (ev) => {
          const evType = typeof ev['type'] === 'string' ? ev['type'] : '';
          if (evType === 'thread.started' && typeof ev['thread_id'] === 'string') {
            threadId = ev['thread_id'];
            return;
          }
          if (evType === 'item.completed' && ev['item'] && typeof ev['item'] === 'object') {
            const item = ev['item'] as Record<string, unknown>;
            if (item['type'] === 'agent_message' && typeof item['text'] === 'string') {
              finalMessageText = item['text'];
              ctx.emitEvent('assistant.delta', { text: item['text'].slice(0, 240) });
            } else if (item['type'] === 'command_execution') {
              throw new ServerOperationError(
                'PERMISSION_DENIED',
                'Codex reported unexpected shell execution despite read-only confinement',
                403,
              );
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
    });
  }
}
