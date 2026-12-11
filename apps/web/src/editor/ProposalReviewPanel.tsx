import type { DiagnosticEntry, ProposalRecord, RationalTime } from '@kator/contracts';
import { rationalTimeToSeconds, type ProposalComparison } from '@kator/core';
import { Button, EmptyState, StatusBadge } from '../ui/primitives.js';

export interface ProposalReviewPanelProps {
  readonly proposal: ProposalRecord | null;
  readonly comparison: ProposalComparison | null;
  readonly activeRevision: string;
  readonly hasUnreconciled: boolean;
  readonly previewMode: 'before' | 'after';
  readonly onPreviewModeChange: (mode: 'before' | 'after') => void;
  readonly onApprove: () => void;
  readonly onReject: (reason: string) => void;
  readonly disabled?: boolean | undefined;
}

const STATUS_BADGE: Record<
  ProposalRecord['status'],
  { readonly label: string; readonly tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger' }
> = {
  draft: { label: 'Being prepared', tone: 'neutral' },
  invalid: { label: 'Invalid', tone: 'danger' },
  reviewable: { label: 'Ready to review', tone: 'info' },
  applied: { label: 'Accepted', tone: 'success' },
  rejected: { label: 'Rejected', tone: 'neutral' },
  stale: { label: 'Out of date', tone: 'warning' },
};

function fmtSec(time: RationalTime): string {
  return `${rationalTimeToSeconds(time).toFixed(2)}s`;
}

function fmtDelta(deltaSeconds: number): string {
  if (!Number.isFinite(deltaSeconds) || Math.abs(deltaSeconds) < 0.005) return '0.00s';
  const sign = deltaSeconds > 0 ? '+' : '−';
  return `${sign}${Math.abs(deltaSeconds).toFixed(2)}s`;
}

function splitDiagnostics(diagnostics: readonly DiagnosticEntry[]) {
  const errors: DiagnosticEntry[] = [];
  const warnings: DiagnosticEntry[] = [];
  const repairs: DiagnosticEntry[] = [];
  for (const d of diagnostics) {
    if (d.code === 'REPAIR_APPLIED' || d.severity === 'info') repairs.push(d);
    else if (d.severity === 'warning') warnings.push(d);
    else errors.push(d);
  }
  return { errors, warnings, repairs };
}

export function ProposalReviewPanel({
  proposal,
  comparison,
  activeRevision,
  hasUnreconciled,
  previewMode,
  onPreviewModeChange,
  onApprove,
  onReject,
  disabled = false,
}: ProposalReviewPanelProps) {
  if (!proposal) {
    return (
      <EmptyState
        title="No pending proposals"
        description="Staged agent proposals will appear here with base revision, clip diffs, and lock conflicts before apply."
      />
    );
  }

  const isStale =
    proposal.status === 'stale' ||
    (proposal.status === 'reviewable' && proposal.baseRevision !== activeRevision) ||
    Boolean(comparison?.stale);
  const displayStatus: ProposalRecord['status'] =
    proposal.status === 'reviewable' && isStale ? 'stale' : proposal.status;
  const badge = STATUS_BADGE[displayStatus];
  const lockConflicts = comparison?.lockConflicts ?? [];
  const canPreviewAfter =
    !isStale &&
    proposal.status === 'reviewable' &&
    Boolean(comparison?.proposedDocument) &&
    lockConflicts.length === 0;
  const canApprove =
    !disabled &&
    !hasUnreconciled &&
    !isStale &&
    proposal.status === 'reviewable' &&
    lockConflicts.length === 0;
  const canReject = !disabled && proposal.status === 'reviewable';

  const beforeDur = comparison?.beforeDuration ?? proposal.diff.beforeDuration;
  const afterDur = comparison?.afterDuration ?? proposal.diff.afterDuration;
  const deltaSec = comparison?.deltaSeconds ?? proposal.diff.deltaSeconds;
  const { errors, warnings, repairs } = splitDiagnostics(proposal.diff.diagnostics);

  return (
    <section className="kator-surface-box kator-stack" aria-label="Staged proposal review">
      <div className="kator-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <strong>Review proposal</strong>
        <StatusBadge tone={badge.tone} label={badge.label} />
      </div>

      <div>{proposal.summary}</div>
      <div className="kator-muted kator-mono">
        {proposal.proposalId} · Base {proposal.baseRevision}
      </div>

      <div className="kator-row" style={{ justifyContent: 'space-between' }}>
        <div>
          <div className="kator-muted">Before</div>
          <div className="kator-mono">
            {fmtSec(beforeDur)}
            {comparison ? ` · ${String(comparison.beforeClipCount)} clips` : ''}
          </div>
        </div>
        <div>
          <div className="kator-muted">Proposed</div>
          <div className="kator-mono">
            {fmtSec(afterDur)}
            {comparison ? ` · ${String(comparison.afterClipCount)} clips` : ''} (
            {fmtDelta(deltaSec)})
          </div>
        </div>
      </div>

      {proposal.status === 'reviewable' ? (
        <div className="kator-row" role="group" aria-label="Preview comparison">
          <Button
            size="sm"
            variant={previewMode === 'before' ? 'primary' : 'secondary'}
            aria-pressed={previewMode === 'before'}
            onClick={() => onPreviewModeChange('before')}
          >
            Before
          </Button>
          <Button
            size="sm"
            variant={previewMode === 'after' ? 'primary' : 'secondary'}
            aria-pressed={previewMode === 'after'}
            disabled={!canPreviewAfter}
            onClick={() => onPreviewModeChange('after')}
          >
            After
          </Button>
        </div>
      ) : null}

      {isStale ? (
        <div className="kator-muted" role="status">
          Project advanced to {activeRevision} after this proposal was staged on{' '}
          {proposal.baseRevision}. Reject it and request a new proposal if still needed.
        </div>
      ) : null}

      {lockConflicts.length > 0 ? (
        <div className="kator-stack" aria-label="Lock conflicts">
          <strong>Lock conflicts ({lockConflicts.length})</strong>
          <ul className="kator-stack" style={{ margin: 0, paddingLeft: '1.1rem' }}>
            {lockConflicts.map((c, idx) => (
              <li key={`${c.clipId}-${String(idx)}`} className="kator-muted">
                {c.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {comparison && !isStale ? (
        <div className="kator-stack" aria-label="Proposal changes">
          <strong>Changes</strong>
          {comparison.addedClips.length === 0 &&
          comparison.removedClips.length === 0 &&
          comparison.movedClips.length === 0 &&
          comparison.trimmedClips.length === 0 &&
          comparison.templateChanges.length === 0 &&
          !comparison.stageChange ? (
            <div className="kator-muted">No composition changes.</div>
          ) : (
            <ul className="kator-stack" style={{ margin: 0, paddingLeft: '1.1rem' }}>
              {comparison.addedClips.map((c) => (
                <li key={`add-${c.clipId}`} className="kator-mono">
                  + {c.clipId} on {c.trackId} ({c.templateId ?? c.sourcePath} @ {fmtSec(c.at)},{' '}
                  {fmtSec(c.duration)})
                </li>
              ))}
              {comparison.removedClips.map((c) => (
                <li key={`rem-${c.clipId}`} className="kator-mono">
                  − {c.clipId} from {c.trackId} ({c.templateId ?? c.sourcePath} @ {fmtSec(c.at)},{' '}
                  {fmtSec(c.duration)})
                </li>
              ))}
              {comparison.movedClips.map((m) => (
                <li key={`mov-${m.clipId}`} className="kator-mono">
                  Move {m.clipId}: {m.fromTrackId}@{fmtSec(m.beforeAt)} → {m.toTrackId}@
                  {fmtSec(m.afterAt)}
                </li>
              ))}
              {comparison.trimmedClips.map((t) => (
                <li key={`trm-${t.clipId}`} className="kator-mono">
                  Trim {t.clipId}: [{fmtSec(t.beforeSourceIn)}, {fmtSec(t.beforeSourceOut)}) → [
                  {fmtSec(t.afterSourceIn)}, {fmtSec(t.afterSourceOut)})
                </li>
              ))}
              {comparison.templateChanges.map((tc) => (
                <li key={`tpl-${tc.clipId}-${tc.kind}`} className="kator-mono">
                  Template {tc.kind}: {tc.templateId} ({tc.clipId})
                  {tc.afterProps && typeof tc.afterProps['text'] === 'string'
                    ? ` "${tc.afterProps['text']}"`
                    : ''}
                </li>
              ))}
              {comparison.stageChange ? (
                <li className="kator-mono">
                  Stage: {comparison.stageChange.before.width}×
                  {comparison.stageChange.before.height} → {comparison.stageChange.after.width}×
                  {comparison.stageChange.after.height}
                </li>
              ) : null}
            </ul>
          )}
        </div>
      ) : null}

      {errors.length > 0 || warnings.length > 0 || repairs.length > 0 ? (
        <div className="kator-stack" aria-label="Proposal diagnostics">
          {errors.map((e, i) => (
            <div key={`err-${String(i)}`} className="kator-muted">
              Error ({e.code}): {e.message}
            </div>
          ))}
          {warnings.map((w, i) => (
            <div key={`warn-${String(i)}`} className="kator-muted">
              Warning ({w.code}): {w.message}
            </div>
          ))}
          {repairs.map((r, i) => (
            <div key={`rep-${String(i)}`} className="kator-muted">
              Automatic repair: {r.message}
            </div>
          ))}
        </div>
      ) : null}

      {proposal.status === 'reviewable' ? (
        <div className="kator-row">
          <Button size="sm" variant="primary" disabled={!canApprove} onClick={onApprove}>
            Approve changes
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!canReject}
            onClick={() => onReject('Rejected in review panel')}
          >
            Reject
          </Button>
        </div>
      ) : null}
    </section>
  );
}
