import type { ReactNode } from 'react';
import type { DiagnosticEntry, ProposalRecord, RationalTime, SafeScalar } from '@kator/contracts';
import { rationalTimeToSeconds, type ProposalComparison } from '@kator/core';
import { AlertTriangleIcon, ChevronDownIcon } from '../ui/icons.js';
import { Button, EmptyState, Segmented, StatusBadge } from '../ui/primitives.js';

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

function fmtLength(seconds: number): string {
  if (!Number.isFinite(seconds)) return 'unknown';
  const tenths = Math.round(Math.abs(seconds) * 10);
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`;
  const whole = Math.round(Math.abs(seconds));
  return `${String(Math.floor(whole / 60))}m ${String(whole % 60).padStart(2, '0')}s`;
}

function fmtDelta(deltaSeconds: number): string {
  if (!Number.isFinite(deltaSeconds) || Math.abs(deltaSeconds) < 0.05) return 'same length';
  return `${deltaSeconds > 0 ? '+' : '−'}${fmtLength(deltaSeconds)}`;
}

function Notice({
  tone,
  children,
}: {
  readonly tone: 'warning' | 'danger';
  readonly children: ReactNode;
}) {
  return (
    <div className={`kator-review__notice kator-review__notice--${tone}`}>
      <AlertTriangleIcon size={16} />
      <div>{children}</div>
    </div>
  );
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
        description="When the agent proposes an edit, you can compare and accept it here."
      />
    );
  }

  // Only an open proposal can go out of date. An accepted one is behind the current revision by
  // definition, and the comparison is made against the current project.
  const isOpen = proposal.status === 'reviewable';
  const isStale =
    proposal.status === 'stale' ||
    (isOpen && (proposal.baseRevision !== activeRevision || Boolean(comparison?.stale)));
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

  // The comparison is against the current project, so once a proposal is settled its own diff is
  // the only record of what "before" was.
  const liveComparison = isOpen ? comparison : null;
  const beforeDur = liveComparison?.beforeDuration ?? proposal.diff.beforeDuration;
  const afterDur = liveComparison?.afterDuration ?? proposal.diff.afterDuration;
  const deltaSec = liveComparison?.deltaSeconds ?? proposal.diff.deltaSeconds;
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
    <section className="kator-review" aria-label="Staged proposal review">
      <header className="kator-review__header">
        <StatusBadge tone={badge.tone} label={badge.label} />
        <h3 className="kator-review__title">{proposal.summary}</h3>
      </header>

      <dl className="kator-review__stats">
        <div>
          <dt>Before</dt>
          <dd>
            {fmtLength(rationalTimeToSeconds(beforeDur))}
            {liveComparison ? ` · ${String(liveComparison.beforeClipCount)} clips` : ''}
          </dd>
        </div>
        <div>
          <dt>After</dt>
          <dd>
            {fmtLength(rationalTimeToSeconds(afterDur))}
            {liveComparison ? ` · ${String(liveComparison.afterClipCount)} clips` : ''}
            <span className="kator-review__delta">{fmtDelta(deltaSec)}</span>
          </dd>
        </div>
      </dl>

      {isStale ? (
        <div role="status">
          <Notice tone="warning">
            The project has changed since this was proposed, so it can’t be accepted.{' '}
            {isOpen ? 'Reject it and ask the agent again.' : 'Ask the agent for a new one.'}
          </Notice>
        </div>
      ) : null}

      {isOpen && reviewLoadState === 'loading' ? (
        <div className="kator-review__hint" role="status">
          Loading revision comparison…
        </div>
      ) : null}

      {isOpen && reviewLoadState === 'error' ? (
        <div role="alert">
          <Notice tone="danger">
            Comparison unavailable{reviewError ? `: ${reviewError}` : '.'} Approval is disabled
            until the comparison loads.
            {onRetryReview ? (
              <div className="kator-review__retry">
                <Button size="sm" variant="secondary" onClick={onRetryReview}>
                  Retry comparison
                </Button>
              </div>
            ) : null}
          </Notice>
        </div>
      ) : null}

      {isOpen && lockConflicts.length > 0 ? (
        <div aria-label="Lock conflicts">
          <Notice tone="danger">
            <strong>Lock conflicts ({lockConflicts.length})</strong>
            <ul className="kator-review__list">
              {lockConflicts.map((c, idx) => (
                <li key={`${c.clipId}-${String(idx)}`}>{c.reason}</li>
              ))}
            </ul>
          </Notice>
        </div>
      ) : null}

      {isOpen && validationErrors.length > 0 ? (
        <div aria-label="Validation errors">
          <Notice tone="danger">
            <strong>Validation errors ({validationErrors.length})</strong>
            <ul className="kator-review__list">
              {validationErrors.map((msg, idx) => (
                <li key={`verr-${String(idx)}`}>{msg}</li>
              ))}
            </ul>
          </Notice>
        </div>
      ) : null}

      {errors.map((e, i) => (
        <Notice key={`err-${String(i)}`} tone="danger">
          {e.message}
        </Notice>
      ))}
      {warnings.map((w, i) => (
        <Notice key={`warn-${String(i)}`} tone="warning">
          {w.message}
        </Notice>
      ))}

      {isOpen ? (
        <>
          <Segmented
            size="sm"
            ariaLabel="Preview comparison"
            value={previewMode}
            options={[
              { value: 'before', label: 'Before' },
              { value: 'after', label: 'After', disabled: !canPreviewAfter },
            ]}
            onChange={onPreviewModeChange}
          />
          <div className="kator-review__actions">
            <Button
              size="md"
              variant="primary"
              disabled={!canApprove}
              data-agent-confirm="Applies the staged proposal and creates a new project revision"
              onClick={onApprove}
            >
              Approve changes
            </Button>
            <Button
              size="md"
              variant="secondary"
              disabled={!canReject}
              data-agent-confirm="Rejects the staged proposal"
              onClick={() => onReject('Rejected in review panel')}
            >
              Reject
            </Button>
          </div>
        </>
      ) : null}

      {isOpen &&
      comparisonReady &&
      !isStale &&
      lockConflicts.length === 0 &&
      validationErrors.length === 0 ? (
        <div className="kator-review__changes" aria-label="Proposal changes">
          <span className="kator-section-label">Changes</span>
          {!hasAnyChanges ? (
            <div className="kator-review__hint">No composition changes.</div>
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

      <details className="kator-review__details">
        <summary>
          <span>
            Details
            {repairs.length > 0
              ? ` · ${String(repairs.length)} automatic ${repairs.length === 1 ? 'fix' : 'fixes'}`
              : ''}
          </span>
          <ChevronDownIcon size={12} />
        </summary>
        <div className="kator-review__details-body">
          {repairs.length > 0 ? (
            <ul className="kator-review__list">
              {repairs.map((r, i) => (
                <li key={`rep-${String(i)}`}>{r.message}</li>
              ))}
            </ul>
          ) : null}
          <p>
            {proposal.proposalId} · based on {proposal.baseRevision}
          </p>
        </div>
      </details>
    </section>
  );
}
