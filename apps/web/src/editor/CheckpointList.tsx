import { useState } from 'react';
import type { CheckpointRecord } from '@kator/contracts';
import {
  formatLocalizedDateTime,
  translate,
  translatePlural,
  useI18n,
  type SupportedLocale,
} from '../i18n/index.js';
import { Button } from '../ui/primitives.js';

const RECENT_COUNT = 8;

/** What a checkpoint did, in words. Stored summaries carry IDs meant for logs. */
export function describeCheckpoint(
  checkpoint: CheckpointRecord,
  locale: SupportedLocale = 'en',
): string {
  const summary = checkpoint.summary.trim();
  const proposal = /^Applied proposal \S+: (.+)$/s.exec(summary);
  if (proposal?.[1]) return proposal[1];
  if (/^Applied \d+ command\(s\)$/.test(summary)) {
    return translate(
      locale,
      checkpoint.authorKind === 'agent' ? 'checkpoint.agentEdit' : 'checkpoint.manualEdit',
    );
  }
  if (/^Initial revision /.test(summary)) return translate(locale, 'checkpoint.projectCreated');
  if (/^Recovered checkpoint /.test(summary))
    return translate(locale, 'checkpoint.projectRecovered');
  const restored = /^Restored checkpoint (\S+)$/.exec(summary);
  if (restored?.[1])
    return translate(locale, 'checkpoint.restoredRevision', { revision: restored[1] });
  const imported = /^Imported (\d+) media file\(s\)$/.exec(summary);
  if (imported?.[1]) return translatePlural(locale, 'checkpoint.imported', Number(imported[1]));
  return summary || translate(locale, 'checkpoint.edit');
}

/** "just now", "12 min ago", "3 h ago", then the date; null when the time is unreadable. */
export function describeCheckpointTime(
  createdAt: string,
  nowMs: number,
  locale: SupportedLocale = 'en',
): string | null {
  const at = Date.parse(createdAt);
  if (!Number.isFinite(at)) return null;
  const minutes = Math.floor((nowMs - at) / 60_000);
  if (minutes < 1) return translate(locale, 'checkpoint.justNow');
  if (minutes < 60) return translate(locale, 'checkpoint.minutesAgo', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return translate(locale, 'checkpoint.hoursAgo', { count: hours });
  const options = { month: 'short', day: 'numeric' } as const;
  return locale === 'en'
    ? new Date(at).toLocaleDateString(undefined, options)
    : formatLocalizedDateTime(locale, at, options);
}

export function CheckpointList({
  checkpoints,
  agentNames,
  activeRevision,
  disabled,
  onRestore,
}: {
  readonly checkpoints: readonly CheckpointRecord[];
  /** The outside agent that made an edit, by the ID of its proposal. */
  readonly agentNames?: ReadonlyMap<string, string> | undefined;
  readonly activeRevision: string;
  readonly disabled: boolean;
  readonly onRestore: (revisionId: string) => void;
}) {
  const { locale, t } = useI18n();
  const [showAll, setShowAll] = useState(false);
  if (checkpoints.length === 0) return null;
  const newestFirst = [...checkpoints].reverse();
  const visible = showAll ? newestFirst : newestFirst.slice(0, RECENT_COUNT);
  const now = Date.now();

  return (
    <section className="kator-checkpoints" aria-label={t('checkpoint.listAria')}>
      <span className="kator-section-label">{t('checkpoint.title')}</span>
      <ul className="kator-checkpoints__list">
        {visible.map((cp) => {
          const isCurrent = cp.revisionId === activeRevision;
          const label = describeCheckpoint(cp, locale);
          const agentName = agentNames?.get(cp.sourceId);
          const time = describeCheckpointTime(cp.createdAt, now, locale);
          return (
            <li
              key={cp.checkpointId}
              className="kator-checkpoints__row"
              aria-current={isCurrent || undefined}
            >
              <div className="kator-checkpoints__text">
                <span className="kator-checkpoints__label" title={label}>
                  {label}
                </span>
                <span className="kator-checkpoints__meta">
                  {cp.revisionId}
                  {agentName ? ` · ${agentName}` : ''}
                  {time ? ` · ${time}` : ''}
                </span>
              </div>
              {isCurrent ? (
                <span className="kator-checkpoints__current">{t('checkpoint.current')}</span>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={t('checkpoint.restoreAria', { revision: cp.revisionId })}
                  disabled={disabled}
                  data-agent-confirm="Restores this checkpoint and replaces later project changes"
                  onClick={() => onRestore(cp.revisionId)}
                >
                  {t('common.restore')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {checkpoints.length > RECENT_COUNT ? (
        <div>
          <Button size="sm" variant="ghost" onClick={() => setShowAll((prev) => !prev)}>
            {showAll
              ? t('review.showRecent')
              : t('checkpoint.showAllCount', { count: checkpoints.length })}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
