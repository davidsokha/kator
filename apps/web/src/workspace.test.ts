import { describe, expect, it } from 'vitest';
import { PHASE_0_PROJECT_SCHEMA_VERSION, type ProposalRecord } from '@kator/contracts';
import { canApproveProposal, formatSessionUsageLabel } from './agent-client.js';
import { createEmptyWorkspaceSummary } from './workspace.js';

describe('@kator/web initial workspace state', () => {
  it('reports an empty project state without fabricated media or progress', () => {
    const summary = createEmptyWorkspaceSummary();
    expect(summary.schemaVersion).toBe(PHASE_0_PROJECT_SCHEMA_VERSION);
    expect(summary.projectName).toBeNull();
    expect(summary.clipCount).toBe(0);
    expect(summary.playheadTimecode).toBe('0.000s');
  });

  it('keeps unavailable metrics marked unavailable and blocks stale/unreconciled approvals', () => {
    expect(
      formatSessionUsageLabel({
        available: false,
        inputTokens: null,
        outputTokens: null,
        estimatedCostUsd: null,
        latencyMs: null,
      }),
    ).toBe('Usage: unavailable');

    const proposal: ProposalRecord = {
      proposalId: 'prop-1',
      sessionId: 'sess-1',
      projectId: 'proj-1',
      requestId: 'req-1',
      baseRevision: 'rev-0001',
      proposalHash: 'abc',
      status: 'reviewable',
      summary: 'Trim clip-01',
      commands: [],
      diff: {
        baseRevision: 'rev-0001',
        affectedClipIds: ['clip-01'],
        beforeDuration: { ticks: '30', rateNumerator: 30000, rateDenominator: 1001 },
        afterDuration: { ticks: '24', rateNumerator: 30000, rateDenominator: 1001 },
        deltaSeconds: -0.2002,
        diagnostics: [],
      },
      createdAt: '2026-12-08T00:00:00.000Z',
      updatedAt: '2026-12-08T00:00:00.000Z',
    };

    expect(canApproveProposal(proposal, 'rev-0001', false)).toEqual({
      allowed: true,
      reason: null,
    });
    expect(canApproveProposal(proposal, 'rev-0002', false).allowed).toBe(false);
    expect(canApproveProposal(proposal, 'rev-0001', true).allowed).toBe(false);
  });
});
