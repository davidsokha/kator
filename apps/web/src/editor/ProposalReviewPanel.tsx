import type { DiagnosticEntry, ProposalRecord, RationalTime, SafeScalar } from '@kator/contracts';
import { rationalTimeToSeconds, type ProposalComparison } from '@kator/core';
import { Button, EmptyState, StatusBadge } from '../ui/primitives.js';

export type ReviewLoadState = 'idle' | 'loading' | 'loaded' | 'error';

export interface ProposalReviewPanelProps {
  readonly proposal: ProposalRecord | null;
  readonly comparison: ProposalComparison | null;
  readonly reviewLoadState?: ReviewLoadState | undefined;
  readonly reviewError?: string | null | undefined;
  readonly onRetryReview?: (() => void) | undefined;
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

const SETTING_LABEL: Record<ProposalComparison['settingChanges'][number]['setting'], string> = {
  framing: 'Framing',
  masks: 'Covered areas',
  volume: 'Volume',
  ducking: 'Lowering other tracks',
};
const MAX_CAPTION_CHANGES = 40;

function captionSpan(cue: { readonly startMs: number; readonly endMs: number }): string {
  return `${(cue.startMs / 1000).toFixed(2)}–${(cue.endMs / 1000).toFixed(2)}s`;
}

function fmtSec(time: RationalTime): string {
  return `${rationalTimeToSeconds(time).toFixed(2)}s`;
}

function fmtDelta(deltaSeconds: number): string {
  if (!Number.isFinite(deltaSeconds) || Math.abs(deltaSeconds) < 0.005) return '0.00s';
  const sign = deltaSeconds > 0 ? '+' : '−';
  return `${sign}${Math.abs(deltaSeconds).toFixed(2)}s`;
}

function fmtTemplateProps(props?: Readonly<Record<string, SafeScalar>>): string {
  if (!props) return '';
  const parts: string[] = [];
  if (typeof props['text'] === 'string') parts.push(`text="${props['text']}"`);
  if (typeof props['subtitle'] === 'string') parts.push(`subtitle="${props['subtitle']}"`);
  if (typeof props['anchor'] === 'string') parts.push(`anchor=${props['anchor']}`);
  return parts.join(', ');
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
  reviewLoadState = comparison ? 'loaded' : 'idle',
  reviewError = null,
  onRetryReview,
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
  const validationErrors = comparison?.validationErrors ?? [];
  const comparisonReady = reviewLoadState === 'loaded' && comparison !== null;
  const canPreviewAfter =
    comparisonReady &&
    !isStale &&
    proposal.status === 'reviewable' &&
    Boolean(comparison.proposedDocument) &&
    lockConflicts.length === 0 &&
    validationErrors.length === 0;
  const canApprove =
    !disabled &&
    comparisonReady &&
    !hasUnreconciled &&
    !isStale &&
    proposal.status === 'reviewable' &&
    lockConflicts.length === 0 &&
    validationErrors.length === 0;
  const canReject = !disabled && proposal.status === 'reviewable';

  const beforeDur = comparison?.beforeDuration ?? proposal.diff.beforeDuration;
  const afterDur = comparison?.afterDuration ?? proposal.diff.afterDuration;
  const deltaSec = comparison?.deltaSeconds ?? proposal.diff.deltaSeconds;
  const { errors, warnings, repairs } = splitDiagnostics(proposal.diff.diagnostics);

  const hasAnyChanges =
    comparison !== null &&
    (comparison.addedClips.length > 0 ||
      comparison.removedClips.length > 0 ||
      comparison.movedClips.length > 0 ||
      comparison.trimmedClips.length > 0 ||
      comparison.templateChanges.length > 0 ||
      comparison.trackChanges.length > 0 ||
      comparison.overrideChanges.length > 0 ||
      comparison.settingChanges.length > 0 ||
      comparison.captionChanges.length > 0 ||
      comparison.trackListChanges.length > 0 ||
      comparison.stageChange !== null);

  return (
    <section className="kator-surface-box kator-stack" aria-label="Staged proposal review">
      <div className="kator-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <strong>Review proposal</strong>
        <StatusBadge tone={badge.tone} label={badge.label} />
      </div>

      <div>{proposal.summary}</div>
      <div className="kator-muted kator-num">
        {proposal.proposalId} · Base {proposal.baseRevision}
      </div>

      <div className="kator-proposal-metrics">
        <div className="kator-proposal-metric">
          <span className="kator-section-label">Before</span>
          <span className="kator-num">
            {fmtSec(beforeDur)}
            {comparison ? ` · ${String(comparison.beforeClipCount)} clips` : ''}
          </span>
        </div>
        <div className="kator-proposal-metric">
          <span className="kator-section-label">Proposed</span>
          <span className="kator-num">
            {fmtSec(afterDur)}
            {comparison ? ` · ${String(comparison.afterClipCount)} clips` : ''} (
            {fmtDelta(deltaSec)})
          </span>
        </div>
      </div>

      {proposal.status === 'reviewable' ? (
        <div className="kator-proposal-compare" role="group" aria-label="Preview comparison">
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

      {reviewLoadState === 'loading' ? (
        <div className="kator-muted" role="status">
          Loading revision comparison…
        </div>
      ) : null}

      {reviewLoadState === 'error' ? (
        <div className="kator-stack" role="alert">
          <div className="kator-muted">
            Comparison unavailable{reviewError ? `: ${reviewError}` : '.'} Approval is disabled
            until the comparison loads.
          </div>
          {onRetryReview ? (
            <div>
              <Button size="sm" variant="secondary" onClick={onRetryReview}>
                Retry comparison
              </Button>
            </div>
          ) : null}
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

      {validationErrors.length > 0 ? (
        <div className="kator-stack" aria-label="Validation errors">
          <strong>Validation errors ({validationErrors.length})</strong>
          <ul className="kator-stack" style={{ margin: 0, paddingLeft: '1.1rem' }}>
            {validationErrors.map((msg, idx) => (
              <li key={`verr-${String(idx)}`} className="kator-muted">
                {msg}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {comparisonReady &&
      !isStale &&
      lockConflicts.length === 0 &&
      validationErrors.length === 0 ? (
        <div className="kator-stack" aria-label="Proposal changes">
          <strong>Changes</strong>
          {!hasAnyChanges ? (
            <div className="kator-muted">No composition changes.</div>
          ) : (
            <ul className="kator-proposal-changes">
              {comparison.addedClips.map((c) => (
                <li key={`add-${c.clipId}`} className="kator-num">
                  + {c.clipId} on {c.trackId} ({c.templateId ?? c.sourcePath} @ {fmtSec(c.at)},{' '}
                  {fmtSec(c.duration)})
                </li>
              ))}
              {comparison.removedClips.map((c) => (
                <li key={`rem-${c.clipId}`} className="kator-num">
                  − {c.clipId} from {c.trackId} ({c.templateId ?? c.sourcePath} @ {fmtSec(c.at)},{' '}
                  {fmtSec(c.duration)})
                </li>
              ))}
              {comparison.movedClips.map((m) => (
                <li key={`mov-${m.clipId}`} className="kator-num">
                  Move {m.clipId}: {m.fromTrackId}@{fmtSec(m.beforeAt)} → {m.toTrackId}@
                  {fmtSec(m.afterAt)}
                </li>
              ))}
              {comparison.trimmedClips.map((t) => (
                <li key={`trm-${t.clipId}`} className="kator-num">
                  Trim {t.clipId}: {fmtSec(t.beforeSourceIn)}–{fmtSec(t.beforeSourceOut)} →{' '}
                  {fmtSec(t.afterSourceIn)}–{fmtSec(t.afterSourceOut)}
                </li>
              ))}
              {comparison.templateChanges.map((tc) => (
                <li key={`tpl-${tc.clipId}-${tc.kind}`} className="kator-num">
                  Template {tc.kind}: {tc.templateId} ({tc.clipId})
                  {tc.kind === 'updated' && tc.beforeProps
                    ? ` [${fmtTemplateProps(tc.beforeProps)}] → [${fmtTemplateProps(tc.afterProps)}]`
                    : tc.afterProps
                      ? ` [${fmtTemplateProps(tc.afterProps)}]`
                      : tc.beforeProps
                        ? ` [${fmtTemplateProps(tc.beforeProps)}]`
                        : ''}
                </li>
              ))}
              {comparison.trackChanges.map((tr) => (
                <li key={`trk-${tr.trackId}-${tr.kind}`} className="kator-num">
                  Track {tr.trackId}: {tr.kind} {String(tr.before)} → {String(tr.after)}
                </li>
              ))}
              {comparison.trackListChanges.map((tr) => (
                <li key={`tl-${tr.trackId}-${tr.kind}`} className="kator-num">
                  {tr.kind === 'added'
                    ? `+ Track ${tr.trackId}`
                    : tr.kind === 'removed'
                      ? `− Track ${tr.trackId}`
                      : 'Subtitle style changed'}
                </li>
              ))}
              {comparison.settingChanges.map((sc) => (
                <li key={`set-${sc.clipId}-${sc.setting}`} className="kator-num">
                  {SETTING_LABEL[sc.setting]} of {sc.clipId}: {sc.before} → {sc.after}
                </li>
              ))}
              {comparison.captionChanges.slice(0, MAX_CAPTION_CHANGES).map((cc) => (
                <li key={`cap-${cc.clipId}`}>
                  {cc.before && cc.after
                    ? `Subtitle “${cc.before.text}” (${captionSpan(cc.before)}) → “${cc.after.text}” (${captionSpan(cc.after)})`
                    : cc.after
                      ? `+ Subtitle “${cc.after.text}” (${captionSpan(cc.after)})`
                      : cc.before
                        ? `− Subtitle “${cc.before.text}” (${captionSpan(cc.before)})`
                        : null}
                </li>
              ))}
              {comparison.captionChanges.length > MAX_CAPTION_CHANGES ? (
                <li className="kator-muted">
                  and {comparison.captionChanges.length - MAX_CAPTION_CHANGES} more subtitle changes
                </li>
              ) : null}
              {comparison.overrideChanges.map((ov) => (
                <li key={`ovr-${ov.clipId}-${ov.elementId}-${ov.property}`} className="kator-num">
                  Override {ov.clipId}.{ov.elementId}.{ov.property}: {ov.beforeValue ?? '(unset)'} →{' '}
                  {ov.afterValue}
                </li>
              ))}
              {comparison.stageChange ? (
                <li className="kator-num">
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
