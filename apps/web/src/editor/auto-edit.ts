import type { ProposalRecord } from '@kator/contracts';
import type { SessionSnapshotResponse } from '../agent-client.js';

export type EditMode = 'propose' | 'auto' | 'full';
export interface AuthorizedTurn {
  readonly mode: 'auto' | 'full';
  readonly projectId: string;
  readonly sessionId: string;
  readonly revision: string;
  readonly afterSeq: number;
}

/** Auto edit takes only clean edits. Full access also takes repairs and warnings, never errors. */
export function eligibleDiagnostics(proposal: ProposalRecord, mode: EditMode) {
  return (
    mode !== 'propose' &&
    proposal.diff.diagnostics.every(
      (d) => mode === 'full' && (d.severity === 'info' || d.severity === 'warning'),
    )
  );
}

/** Whether Full access answers this question of the turn: staging an edit, or an export. */
export function mayStage(
  turn: AuthorizedTurn | null,
  detail: SessionSnapshotResponse,
  permissionId: string,
) {
  if (
    !turn ||
    turn.mode !== 'full' ||
    detail.session.sessionId !== turn.sessionId ||
    detail.session.projectId !== turn.projectId ||
    detail.session.status !== 'awaiting_permission'
  )
    return false;
  return detail.events.some(
    (e) =>
      e.seq > turn.afterSeq &&
      e.type === 'permission.requested' &&
      e.payload['permissionId'] === permissionId &&
      e.payload['scope'] === 'propose' &&
      (e.payload['toolName'] === 'propose_revision' ||
        e.payload['toolName'] === 'assemble_rough_cut' ||
        e.payload['toolName'] === 'export_sequence'),
  );
}

/** The edit an outside agent just staged, if the edit mode lets Kator apply it unasked. */
export function outsideProposal(
  proposals: readonly ProposalRecord[],
  proposalId: string,
  mode: EditMode,
): ProposalRecord | undefined {
  return proposals.find(
    (p) =>
      p.proposalId === proposalId &&
      p.agentName !== undefined &&
      p.status === 'reviewable' &&
      eligibleDiagnostics(p, mode),
  );
}

// Never infer consent from a restored conversation or from the latest project proposal.
export function automaticProposal(
  turn: AuthorizedTurn,
  detail: SessionSnapshotResponse,
): ProposalRecord | undefined {
  const { session, events, proposals } = detail;
  if (
    session.status !== 'completed' ||
    session.sessionId !== turn.sessionId ||
    session.projectId !== turn.projectId
  )
    return;
  const current = events.filter((e) => e.seq > turn.afterSeq);
  const staged = current.filter((e) => e.type === 'proposal.staged');
  const completed = current.filter((e) => e.type === 'session.completed');
  if (completed.length !== 1) return;
  const id = staged.at(-1)?.payload['proposalId'];
  if (!id || completed[0]?.payload['proposalId'] !== id) return;
  // An agent may correct its edit within a turn. Any other edit still open leaves it to the user.
  const settled = staged.slice(0, -1).every((e) => {
    const earlier = proposals.find((p) => p.proposalId === e.payload['proposalId']);
    return (
      earlier !== undefined &&
      earlier.proposalId !== id &&
      (earlier.status === 'superseded' || earlier.status === 'invalid')
    );
  });
  if (!settled) return;
  return proposals.find(
    (p) =>
      p.proposalId === id &&
      p.projectId === turn.projectId &&
      p.sessionId === turn.sessionId &&
      p.baseRevision === turn.revision &&
      p.status === 'reviewable' &&
      eligibleDiagnostics(p, turn.mode),
  );
}
