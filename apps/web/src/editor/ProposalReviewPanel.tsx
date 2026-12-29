import type { ReactNode } from 'react';
import type { DiagnosticEntry, ProposalRecord, RationalTime, SafeScalar } from '@kator/contracts';
import {
  hasVisibleChanges,
  isDrawnShapeKind,
  rationalTimeToSeconds,
  type ProposalComparison,
} from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { AlertTriangleIcon, ChevronDownIcon } from '../ui/icons.js';
import { Button, EmptyState, StatusBadge } from '../ui/primitives.js';

export type ReviewLoadState = 'idle' | 'loading' | 'loaded' | 'error';

export interface ProposalNavigateTarget {
  readonly mode: 'before' | 'after';
  readonly clipId?: string | undefined;
  readonly time?: RationalTime | undefined;
}

export interface ProposalReviewPanelProps {
  readonly proposal: ProposalRecord | null;
  readonly comparison: ProposalComparison | null;
  /** Readable clip names by ID, so review rows avoid showing raw clip IDs when known. */
  readonly clipNames?: ReadonlyMap<string, string> | undefined;
  readonly reviewLoadState?: ReviewLoadState | undefined;
  readonly reviewError?: string | null | undefined;
  readonly onRetryReview?: (() => void) | undefined;
  readonly activeRevision: string;
  readonly hasUnreconciled: boolean;
  /** True while the proposal's own agent turn is still running; decisions wait until it finishes. */
  readonly turnRunning?: boolean | undefined;
  readonly onNavigateChange?: ((target: ProposalNavigateTarget) => void) | undefined;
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
      | 'review.status.stale'
      | 'review.status.superseded';
    readonly tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
  }
> = {
  draft: { labelKey: 'review.status.draft', tone: 'neutral' },
  invalid: { labelKey: 'review.status.invalid', tone: 'danger' },
  reviewable: { labelKey: 'review.status.reviewable', tone: 'info' },
  applied: { labelKey: 'review.status.applied', tone: 'success' },
  rejected: { labelKey: 'review.status.rejected', tone: 'neutral' },
  stale: { labelKey: 'review.status.stale', tone: 'warning' },
  superseded: { labelKey: 'review.status.superseded', tone: 'neutral' },
};

const SETTING_LABEL_KEYS: Record<
  ProposalComparison['settingChanges'][number]['setting'],
  | 'review.setting.transition'
  | 'review.setting.framing'
  | 'review.setting.masks'
  | 'review.setting.shape'
  | 'review.setting.group'
  | 'review.setting.volume'
  | 'review.setting.ducking'
  | 'review.setting.speed'
  | 'review.setting.look'
  | 'review.setting.blend'
  | 'review.setting.fades'
  | 'review.setting.keyframes'
> = {
  transition: 'review.setting.transition',
  framing: 'review.setting.framing',
  masks: 'review.setting.masks',
  shape: 'review.setting.shape',
  group: 'review.setting.group',
  volume: 'review.setting.volume',
  ducking: 'review.setting.ducking',
  speed: 'review.setting.speed',
  look: 'review.setting.look',
  blend: 'review.setting.blend',
  fades: 'review.setting.fades',
  keyframes: 'review.setting.keyframes',
};
const MAX_CAPTION_CHANGES = 40;

function captionSpan(cue: { readonly startMs: number; readonly endMs: number }): string {
  return `${(cue.startMs / 1000).toFixed(2)}–${(cue.endMs / 1000).toFixed(2)}s`;
}

function fmtSec(time: RationalTime): string {
  return `${rationalTimeToSeconds(time).toFixed(2)}s`;
}

function fmtLength(seconds: number, unknownLabel: string): string {
  if (!Number.isFinite(seconds)) return unknownLabel;
  const tenths = Math.round(Math.abs(seconds) * 10);
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`;
  const whole = Math.round(Math.abs(seconds));
  return `${String(Math.floor(whole / 60))}m ${String(whole % 60).padStart(2, '0')}s`;
}

function fmtDelta(deltaSeconds: number, sameLabel: string): string {
  if (!Number.isFinite(deltaSeconds) || Math.abs(deltaSeconds) < 0.05) return sameLabel;
  return `${deltaSeconds > 0 ? '+' : '−'}${fmtLength(deltaSeconds, '')}`;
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
  if (typeof props['motion'] === 'string') parts.push(`motion=${props['motion']}`);
  for (const [key, value] of Object.entries(props)) {
    if (!['text', 'subtitle', 'anchor', 'motion'].includes(key)) {
      parts.push(`${key}=${String(value)}`);
    }
  }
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
  clipNames,
  reviewLoadState = comparison ? 'loaded' : 'idle',
  reviewError = null,
  onRetryReview,
  activeRevision,
  hasUnreconciled,
  turnRunning = false,
  onNavigateChange,
  onApprove,
  onReject,
  disabled = false,
}: ProposalReviewPanelProps) {
  const { t, tPlural } = useI18n();
  const clipLabel = (clipId: string) => clipNames?.get(clipId) || clipId;
  const renderChangeRow = (content: ReactNode, target?: ProposalNavigateTarget): ReactNode =>
    onNavigateChange && target ? (
      <button
        type="button"
        className="kator-proposal-change-btn"
        onClick={() => onNavigateChange(target)}
      >
        {content}
      </button>
    ) : (
      content
    );
  /** The kind of a drawn shape; titles go by the name of their design. */
  const templateName = (change: ProposalComparison['templateChanges'][number]) => {
    const kind = (change.afterProps ?? change.beforeProps)?.['shape'];
    return isDrawnShapeKind(kind) ? t(`shape.${kind}`) : change.templateId;
  };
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
  const canApprove =
    !disabled &&
    !turnRunning &&
    comparisonReady &&
    !hasUnreconciled &&
    !isStale &&
    proposal.status === 'reviewable' &&
    lockConflicts.length === 0 &&
    validationErrors.length === 0;
  const canReject = !disabled && !turnRunning && proposal.status === 'reviewable';

  // The comparison is against the current project, so once a proposal is settled its own diff is
  // the only record of what "before" was.
  const liveComparison = isOpen ? comparison : null;
  const beforeDur = liveComparison?.beforeDuration ?? proposal.diff.beforeDuration;
  const afterDur = liveComparison?.afterDuration ?? proposal.diff.afterDuration;
  const deltaSec = liveComparison?.deltaSeconds ?? proposal.diff.deltaSeconds;
  const { errors, warnings, repairs } = splitDiagnostics(proposal.diff.diagnostics);

  const hasAnyChanges = comparison !== null && hasVisibleChanges(comparison);

  return (
    <section className="kator-review" aria-label={t('review.cardAria')}>
      <header className="kator-review__header">
        <StatusBadge tone={badge.tone} label={t(badge.labelKey)} />
        <h3 className="kator-review__title">{proposal.summary}</h3>
        {proposal.agentName ? (
          <span className="kator-muted">{t('review.fromAgent', { name: proposal.agentName })}</span>
        ) : null}
      </header>

      <dl className="kator-review__stats">
        <div>
          <dt>{t('review.before')}</dt>
          <dd>
            {fmtLength(rationalTimeToSeconds(beforeDur), t('review.lengthUnknown'))}
            {liveComparison
              ? ` · ${tPlural('review.clipCount', liveComparison.beforeClipCount)}`
              : ''}
          </dd>
        </div>
        <div>
          <dt>{t('review.previewAfter')}</dt>
          <dd>
            {fmtLength(rationalTimeToSeconds(afterDur), t('review.lengthUnknown'))}
            {liveComparison
              ? ` · ${tPlural('review.clipCount', liveComparison.afterClipCount)}`
              : ''}
            <span className="kator-review__delta">
              {fmtDelta(deltaSec, t('review.sameLength'))}
            </span>
          </dd>
        </div>
      </dl>

      {isStale ? (
        <div role="status">
          <Notice tone="warning">
            {t(isOpen ? 'review.changedSinceOpen' : 'review.changedSinceClosed')}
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
          {turnRunning ? (
            <div className="kator-review__hint" role="status">
              {t('review.availableWhenFinished')}
            </div>
          ) : null}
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
                  {renderChangeRow(
                    t('review.change.added', {
                      clip: clipLabel(c.clipId),
                      track: c.trackId,
                      source: c.templateId ?? c.sourcePath,
                      at: fmtSec(c.at),
                      duration: fmtSec(c.duration),
                    }),
                    { mode: 'after', clipId: c.clipId, time: c.at },
                  )}
                </li>
              ))}
              {comparison.removedClips.map((c) => (
                <li key={`rem-${c.clipId}`} className="kator-num">
                  {renderChangeRow(
                    t('review.change.removed', {
                      clip: clipLabel(c.clipId),
                      track: c.trackId,
                      source: c.templateId ?? c.sourcePath,
                      at: fmtSec(c.at),
                      duration: fmtSec(c.duration),
                    }),
                    { mode: 'before', clipId: c.clipId, time: c.at },
                  )}
                </li>
              ))}
              {comparison.movedClips.map((m) => (
                <li key={`mov-${m.clipId}`} className="kator-num">
                  {renderChangeRow(
                    t('review.change.move', {
                      clip: clipLabel(m.clipId),
                      from: `${m.fromTrackId}@${fmtSec(m.beforeAt)}`,
                      to: `${m.toTrackId}@${fmtSec(m.afterAt)}`,
                    }),
                    { mode: 'after', clipId: m.clipId, time: m.afterAt },
                  )}
                </li>
              ))}
              {comparison.trimmedClips.map((trim) => (
                <li key={`trm-${trim.clipId}`} className="kator-num">
                  {renderChangeRow(
                    t('review.change.trim', {
                      clip: clipLabel(trim.clipId),
                      before: `${fmtSec(trim.beforeSourceIn)}–${fmtSec(trim.beforeSourceOut)}`,
                      after: `${fmtSec(trim.afterSourceIn)}–${fmtSec(trim.afterSourceOut)}`,
                    }),
                    { mode: 'after', clipId: trim.clipId },
                  )}
                </li>
              ))}
              {comparison.templateChanges.map((tc) => (
                <li key={`tpl-${tc.clipId}-${tc.kind}`} className="kator-num">
                  {renderChangeRow(
                    <>
                      {t(`review.change.template.${tc.kind}`, {
                        template: templateName(tc),
                        clip: clipLabel(tc.clipId),
                      })}
                      {tc.kind === 'updated' && tc.beforeProps
                        ? ` [${fmtTemplateProps(tc.beforeProps)}] → [${fmtTemplateProps(tc.afterProps)}]`
                        : tc.afterProps
                          ? ` [${fmtTemplateProps(tc.afterProps)}]`
                          : tc.beforeProps
                            ? ` [${fmtTemplateProps(tc.beforeProps)}]`
                            : ''}
                    </>,
                    { mode: tc.kind === 'removed' ? 'before' : 'after', clipId: tc.clipId },
                  )}
                </li>
              ))}
              {comparison.trackChanges.map((tr) => (
                <li key={`trk-${tr.trackId}-${tr.kind}`} className="kator-num">
                  {t('review.change.track', {
                    track: tr.trackId,
                    kind: tr.kind,
                    before: String(tr.before),
                    after: String(tr.after),
                  })}
                </li>
              ))}
              {comparison.trackListChanges.map((tr) => (
                <li key={`tl-${tr.trackId}-${tr.kind}`} className="kator-num">
                  {tr.kind === 'added'
                    ? t('review.change.trackAdded', { track: tr.trackId })
                    : tr.kind === 'removed'
                      ? t('review.change.trackRemoved', { track: tr.trackId })
                      : t('review.change.captionStyle')}
                </li>
              ))}
              {comparison.settingChanges.map((sc) => (
                <li key={`set-${sc.clipId}-${sc.setting}`} className="kator-num">
                  {renderChangeRow(
                    t('review.change.setting', {
                      setting: t(SETTING_LABEL_KEYS[sc.setting]),
                      clip: clipLabel(sc.clipId),
                      before: sc.before,
                      after: sc.after,
                    }),
                    { mode: 'after', clipId: sc.clipId },
                  )}
                </li>
              ))}
              {comparison.captionChanges.slice(0, MAX_CAPTION_CHANGES).map((cc) => {
                const targetCue = cc.after ?? cc.before;
                const targetTime: RationalTime | undefined = targetCue
                  ? {
                      ticks: String(Math.round(targetCue.startMs)),
                      rateNumerator: 1000,
                      rateDenominator: 1,
                    }
                  : undefined;
                return (
                  <li key={`cap-${cc.clipId}`}>
                    {renderChangeRow(
                      cc.before && cc.after
                        ? t('review.change.captionChanged', {
                            before: cc.before.text,
                            beforeSpan: captionSpan(cc.before),
                            after: cc.after.text,
                            afterSpan: captionSpan(cc.after),
                          })
                        : cc.after
                          ? t('review.change.captionAdded', {
                              text: cc.after.text,
                              span: captionSpan(cc.after),
                            })
                          : cc.before
                            ? t('review.change.captionRemoved', {
                                text: cc.before.text,
                                span: captionSpan(cc.before),
                              })
                            : null,
                      targetTime
                        ? {
                            mode: cc.after ? 'after' : 'before',
                            clipId: cc.clipId,
                            time: targetTime,
                          }
                        : undefined,
                    )}
                  </li>
                );
              })}
              {comparison.captionChanges.length > MAX_CAPTION_CHANGES ? (
                <li className="kator-muted">
                  {t('review.change.moreCaptions', {
                    count: comparison.captionChanges.length - MAX_CAPTION_CHANGES,
                  })}
                </li>
              ) : null}
              {comparison.overrideChanges.map((ov) => (
                <li key={`ovr-${ov.clipId}-${ov.elementId}-${ov.property}`} className="kator-num">
                  {t('review.change.override', {
                    target: `${ov.clipId}.${ov.elementId}.${ov.property}`,
                    before: String(ov.beforeValue ?? t('review.change.unset')),
                    after: String(ov.afterValue),
                  })}
                </li>
              ))}
              {comparison.stageChange ? (
                <li className="kator-num">
                  {t('review.change.stage', {
                    before: `${comparison.stageChange.before.width}×${comparison.stageChange.before.height}`,
                    after: `${comparison.stageChange.after.width}×${comparison.stageChange.after.height}`,
                  })}
                </li>
              ) : null}
            </ul>
          )}
        </div>
      ) : null}

      <details className="kator-review__details">
        <summary>
          <span>
            {t('review.details')}
            {repairs.length > 0 ? ` · ${tPlural('review.autoFixCount', repairs.length)}` : ''}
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
            {t('review.detailsBasedOn', {
              proposalId: proposal.proposalId,
              revision: proposal.baseRevision,
            })}
          </p>
        </div>
      </details>
    </section>
  );
}
