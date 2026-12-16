import type { ReactNode } from 'react';
import type { DiagnosticEntry, ProposalRecord, RationalTime, SafeScalar } from '@kator/contracts';
import { rationalTimeToSeconds, type ProposalComparison } from '@kator/core';
import { useI18n } from '../i18n/index.js';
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

const STATUS_BADGE_KEYS: Record<
  ProposalRecord['status'],
  {
    readonly labelKey:
      | 'review.status.draft'
      | 'review.status.invalid'
      | 'review.status.reviewable'
      | 'review.status.applied'
      | 'review.status.rejected'
      | 'review.status.stale';
    readonly tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
  }
> = {
  draft: { labelKey: 'review.status.draft', tone: 'neutral' },
  invalid: { labelKey: 'review.status.invalid', tone: 'danger' },
  reviewable: { labelKey: 'review.status.reviewable', tone: 'info' },
  applied: { labelKey: 'review.status.applied', tone: 'success' },
  rejected: { labelKey: 'review.status.rejected', tone: 'neutral' },
  stale: { labelKey: 'review.status.stale', tone: 'warning' },
};

const SETTING_LABEL_KEYS: Record<
  ProposalComparison['settingChanges'][number]['setting'],
  | 'review.setting.framing'
  | 'review.setting.masks'
  | 'review.setting.volume'
  | 'review.setting.ducking'
> = {
  framing: 'review.setting.framing',
  masks: 'review.setting.masks',
  volume: 'review.setting.volume',
  ducking: 'review.setting.ducking',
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
  const { t, tPlural } = useI18n();
  if (!proposal) {
    return <EmptyState title={t('review.emptyTitle')} description={t('review.emptyDesc')} />;
  }

  // Only an open proposal can go out of date. An accepted one is behind the current revision by
  // definition, and the comparison is made against the current project.
  const isOpen = proposal.status === 'reviewable';
  const isStale =
    proposal.status === 'stale' ||
    (isOpen && (proposal.baseRevision !== activeRevision || Boolean(comparison?.stale)));
  const displayStatus: ProposalRecord['status'] =
    proposal.status === 'reviewable' && isStale ? 'stale' : proposal.status;
  const badge = STATUS_BADGE_KEYS[displayStatus];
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
    <section className="kator-review" aria-label={t('review.cardAria')}>
      <header className="kator-review__header">
        <StatusBadge tone={badge.tone} label={t(badge.labelKey)} />
        <h3 className="kator-review__title">{proposal.summary}</h3>
      </header>

      <dl className="kator-review__stats">
        <div>
          <dt>{t('review.before')}</dt>
          <dd>
            {fmtLength(rationalTimeToSeconds(beforeDur))}
            {liveComparison
              ? ` · ${tPlural('review.clipCount', liveComparison.beforeClipCount)}`
              : ''}
          </dd>
        </div>
        <div>
          <dt>After</dt>
          <dd>
            {fmtLength(rationalTimeToSeconds(afterDur))}
            {liveComparison
              ? ` · ${tPlural('review.clipCount', liveComparison.afterClipCount)}`
              : ''}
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
          {t('review.loading')}
        </div>
      ) : null}

      {isOpen && reviewLoadState === 'error' ? (
        <div role="alert">
          <Notice tone="danger">
            {t('review.comparisonUnavailable', { detail: reviewError ? `: ${reviewError}` : '.' })}{' '}
            {t('review.approvalDisabledUntilLoad')}
            {onRetryReview ? (
              <div className="kator-review__retry">
                <Button size="sm" variant="secondary" onClick={onRetryReview}>
                  {t('review.retryComparison')}
                </Button>
              </div>
            ) : null}
          </Notice>
        </div>
      ) : null}

      {isOpen && lockConflicts.length > 0 ? (
        <div aria-label={t('review.lockConflicts', { count: lockConflicts.length })}>
          <Notice tone="danger">
            <strong>{t('review.lockConflicts', { count: lockConflicts.length })}</strong>
            <ul className="kator-review__list">
              {lockConflicts.map((c, idx) => (
                <li key={`${c.clipId}-${String(idx)}`}>{c.reason}</li>
              ))}
            </ul>
          </Notice>
        </div>
      ) : null}

      {isOpen && validationErrors.length > 0 ? (
        <div aria-label={t('review.validationErrors', { count: validationErrors.length })}>
          <Notice tone="danger">
            <strong>{t('review.validationErrors', { count: validationErrors.length })}</strong>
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
            ariaLabel={t('review.previewComparisonAria')}
            value={previewMode}
            options={[
              { value: 'before', label: t('review.previewBefore') },
              { value: 'after', label: t('review.previewAfter'), disabled: !canPreviewAfter },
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
              {t('review.approveChanges')}
            </Button>
            <Button
              size="md"
              variant="secondary"
              disabled={!canReject}
              data-agent-confirm="Rejects the staged proposal"
              onClick={() => onReject('Rejected in review panel')}
            >
              {t('review.reject')}
            </Button>
          </div>
        </>
      ) : null}

      {isOpen &&
      comparisonReady &&
      !isStale &&
      lockConflicts.length === 0 &&
      validationErrors.length === 0 ? (
        <div className="kator-review__changes" aria-label={t('review.changes')}>
          <span className="kator-section-label">{t('review.changes')}</span>
          {!hasAnyChanges ? (
            <div className="kator-review__hint">{t('review.noChanges')}</div>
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
                  {t(SETTING_LABEL_KEYS[sc.setting])} of {sc.clipId}: {sc.before} → {sc.after}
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
