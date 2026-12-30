import { describe, expect, it } from 'vitest';
import type { SessionSnapshotResponse } from '../agent-client.js';
import { automaticProposal, mayStage, queuedExportProposalId } from './auto-edit.js';

const turn = {
  mode: 'auto' as const,
  projectId: 'p',
  sessionId: 's',
  revision: 'rev-2',
  afterSeq: 10,
};
function snapshot() {
  return {
    session: { projectId: 'p', sessionId: 's', status: 'completed' },
    events: [
      { seq: 11, type: 'proposal.staged', payload: { proposalId: 'edit' } },
      { seq: 12, type: 'session.completed', payload: { proposalId: 'edit' } },
    ],
    proposals: [
      {
        proposalId: 'edit',
        projectId: 'p',
        sessionId: 's',
        baseRevision: 'rev-2',
        status: 'reviewable',
        diff: { diagnostics: [] },
      },
    ],
  } as unknown as SessionSnapshotResponse;
}
describe('automatic proposal eligibility', () => {
  it('selects only the fresh completed turn', () => {
    const data = snapshot();
    expect(automaticProposal(turn, data)).toBe(data.proposals[0]);
    for (const change of [
      { projectId: 'other' },
      { sessionId: 'older' },
      { revision: 'rev-3' },
      { afterSeq: 11 },
    ]) {
      expect(automaticProposal({ ...turn, ...change }, data)).toBeUndefined();
    }
  });
  it('takes the last edit of a turn once the earlier ones are replaced or refused', () => {
    const data = snapshot();
    const first = { ...data.events[0]!, payload: { proposalId: 'first' } };
    for (const [status, picked] of [
      ['superseded', true],
      ['invalid', true],
      ['reviewable', false],
      ['rejected', false],
    ] as const) {
      const result = automaticProposal(turn, {
        ...data,
        events: [first, ...data.events],
        proposals: [data.proposals[0]!, { ...data.proposals[0]!, proposalId: 'first', status }],
      });
      expect(result?.proposalId).toBe(picked ? 'edit' : undefined);
    }
    expect(automaticProposal(turn, { ...data, events: [first, ...data.events] })).toBeUndefined();
  });
  it('leaves ambiguous and failed turns for the user', () => {
    const data = snapshot();
    expect(
      automaticProposal(turn, { ...data, events: [...data.events, data.events[0]!] }),
    ).toBeUndefined();
    expect(
      automaticProposal(turn, { ...data, session: { ...data.session, status: 'failed' } }),
    ).toBeUndefined();
    expect(
      automaticProposal(turn, {
        ...data,
        events: [data.events[0]!, { ...data.events[1]!, payload: { proposalId: 'other' } }],
      }),
    ).toBeUndefined();
  });
  it('never auto-applies warnings, repairs or stale edits', () => {
    const data = snapshot();
    const edit = data.proposals[0]!;
    for (const severity of ['warning', 'info', 'error'] as const) {
      expect(
        automaticProposal(turn, {
          ...data,
          proposals: [
            {
              ...edit,
              diff: {
                ...edit.diff,
                diagnostics: [{ severity, code: 'SOURCE_RANGE_OUT_OF_BOUNDS', message: 'test' }],
              },
            },
          ],
        }),
      ).toBeUndefined();
    }
    expect(
      automaticProposal(turn, { ...data, proposals: [{ ...edit, status: 'stale' }] }),
    ).toBeUndefined();
  });
});

it('limits Full access to staging, repairs and warnings', () => {
  const data = snapshot();
  const full = { ...turn, mode: 'full' as const };
  const edit = data.proposals[0]!;
  for (const severity of ['info', 'warning', 'error'] as const) {
    const result = automaticProposal(full, {
      ...data,
      proposals: [
        {
          ...edit,
          diff: {
            ...edit.diff,
            diagnostics: [{ severity, code: 'REPAIR_APPLIED', message: 'test' }],
          },
        },
      ],
    });
    expect(Boolean(result)).toBe(severity !== 'error');
  }
  for (const toolName of [
    'propose_revision',
    'assemble_rough_cut',
    'export_sequence',
    'translate_captions',
    'get_transcript',
    'transcribe_asset',
  ]) {
    const detail: SessionSnapshotResponse = {
      ...data,
      session: { ...data.session, status: 'awaiting_permission' },
      events: [
        {
          ...data.events[0]!,
          type: 'permission.requested',
          payload: { permissionId: 'ask', scope: 'propose', toolName },
        },
      ],
    };
    expect(mayStage(full, detail, 'ask')).toBe(
      ['propose_revision', 'assemble_rough_cut', 'export_sequence'].includes(toolName),
    );
    expect(mayStage(turn, detail, 'ask')).toBe(false);
    expect(mayStage(full, detail, 'other')).toBe(false);
  }
});

it('queues an export only for the final edit of the turn this window sent', () => {
  const data = snapshot();
  const [staged, completed] = data.events;
  const asked = (id: unknown, more: object = {}) => ({
    ...data,
    events: [
      staged!,
      {
        ...completed!,
        payload: { proposalId: 'edit', exportRequestedForProposalId: id, ...more },
      },
    ],
  });
  expect(queuedExportProposalId(turn, asked('edit'))).toBe('edit');
  for (const refused of [data, asked(null), asked('other'), asked('edit', { proposalId: null })]) {
    expect(queuedExportProposalId(turn, refused)).toBeNull();
  }
  for (const change of [{ sessionId: 'older' }, { projectId: 'other' }, { afterSeq: 12 }]) {
    expect(queuedExportProposalId({ ...turn, ...change }, asked('edit'))).toBeNull();
  }
  const cancelled = {
    ...asked('edit'),
    session: { ...data.session, status: 'cancelled' as const },
  };
  expect(queuedExportProposalId(turn, cancelled)).toBeNull();
});
