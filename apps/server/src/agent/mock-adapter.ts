import type { EditCommand, ProposalRecord, UiAgentToolName } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { ServerOperationError } from '../project/project-manager.js';
import type {
  ProviderAdapter,
  ProviderTurnContext,
  ProviderTurnResult,
} from './provider-adapter.js';

export interface MockScenario {
  readonly mode?:
    | 'propose_trim'
    | 'slow_cancellable'
    | 'attempt_unsafe_write'
    | 'attempt_traversal'
    | 'propose_stale_or_invalid'
    | 'ui_navigate';
  readonly commands?: readonly EditCommand[];
  readonly exportAfterStage?: boolean;
  readonly delayMs?: number;
  readonly resumable?: boolean;
  /** UI tool calls made before any proposal; with `ui_navigate`, the turn stops after them. */
  readonly uiCalls?: readonly {
    readonly tool: UiAgentToolName;
    readonly args: Record<string, unknown>;
  }[];
}

/**
 * Deterministic mock provider used in routine CI and hermetic failure/cancellation tests.
 * Executes through the exact same ScopedProjectToolRouter and permission flow as real CLIs.
 */
export class MockProviderAdapter implements ProviderAdapter {
  readonly kind = 'mock' as const;
  readonly supportsNativeResume = true;
  private readonly scenarioResolver: ((ctx: ProviderTurnContext) => MockScenario) | undefined;

  constructor(scenarioResolver?: (ctx: ProviderTurnContext) => MockScenario) {
    this.scenarioResolver = scenarioResolver;
  }

  async runTurn(ctx: ProviderTurnContext): Promise<ProviderTurnResult> {
    const startMs = Date.now();
    const scenario: MockScenario = this.scenarioResolver
      ? this.scenarioResolver(ctx)
      : { mode: 'propose_trim' };

    const checkAborted = (): void => {
      if (ctx.signal.aborted) {
        throw new ServerOperationError('SESSION_CANCELLED', 'Session cancelled by request', 499);
      }
    };

    checkAborted();
    await ctx.callTool('get_project_summary', {});
    ctx.emitEvent('assistant.delta', { text: 'Inspected project summary and revision state.' });

    const uiResults: unknown[] = [];
    for (const call of scenario.uiCalls ?? []) {
      checkAborted();
      uiResults.push(await ctx.callTool(call.tool, call.args));
    }
    if (scenario.mode === 'ui_navigate') {
      return {
        threadId: ctx.threadId,
        message: `UI results: ${JSON.stringify(uiResults)}`,
        providerResumable: Boolean(scenario.resumable),
        providerSessionRef: scenario.resumable ? `mock-ref-${ctx.threadId}` : null,
        usage: {
          available: false,
          inputTokens: null,
          outputTokens: null,
          estimatedCostUsd: null,
          latencyMs: Date.now() - startMs,
        },
        exitCode: 0,
      };
    }

    if (scenario.mode === 'attempt_unsafe_write') {
      await ctx.callTool('bash', { command: 'rm -rf originals' });
    }

    if (scenario.mode === 'attempt_traversal') {
      await ctx.callTool('find_shots', { path: '../../etc/passwd' });
    }

    if (scenario.mode === 'slow_cancellable') {
      const waitMs = scenario.delayMs ?? 2000;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, waitMs);
        const onAbort = () => {
          clearTimeout(timer);
          reject(
            new ServerOperationError('SESSION_CANCELLED', 'Mock turn aborted in-progress', 499),
          );
        };
        if (ctx.signal.aborted) {
          onAbort();
          return;
        }
        ctx.signal.addEventListener('abort', onAbort, { once: true });
      });
    }

    checkAborted();
    await ctx.callTool('find_shots', {});

    const allowed = await ctx.requestPermission(
      'propose_revision',
      'Stage proposed timeline edit against current base revision',
      'propose',
    );
    if (!allowed) {
      throw new ServerOperationError(
        'PERMISSION_DENIED',
        'User denied permission to stage proposal',
        403,
      );
    }

    const commands: readonly EditCommand[] = scenario.commands ?? [
      {
        kind: 'trim',
        clipId: 'clip-01',
        sourceIn: createRationalTime('0', 30000, 1001),
        sourceOut: createRationalTime('24', 30000, 1001),
      },
    ];
    const baseRevision =
      scenario.mode === 'propose_stale_or_invalid' ? 'rev-0000-stale' : ctx.baseRevision;

    const proposal = (await ctx.callTool('propose_revision', {
      baseRevision,
      summary: `Mock proposal (${scenario.mode ?? 'propose_trim'})`,
      requestId: `mock-${ctx.sessionId}-seq-${Date.now().toString(36)}`,
      commands,
    })) as ProposalRecord;

    let exportRequestedForProposalId: string | undefined;
    if (scenario.exportAfterStage) {
      const exportAllowed = await ctx.requestPermission(
        'export_sequence',
        'mock: export the video',
        'propose',
      );
      if (exportAllowed) {
        exportRequestedForProposalId = proposal.proposalId;
      }
    }

    return {
      threadId: ctx.threadId,
      message: exportRequestedForProposalId
        ? `Staged proposal ${proposal.proposalId} (${proposal.status}) and queued export`
        : `Staged proposal ${proposal.proposalId} (${proposal.status})`,
      stagedProposal: proposal,
      ...(exportRequestedForProposalId ? { exportRequestedForProposalId } : {}),
      providerResumable: Boolean(scenario.resumable),
      providerSessionRef: scenario.resumable ? `mock-ref-${ctx.threadId}` : null,
      usage: {
        available: true,
        inputTokens: 120,
        outputTokens: 64,
        estimatedCostUsd: null,
        latencyMs: Date.now() - startMs,
      },
      exitCode: 0,
    };
  }
}
