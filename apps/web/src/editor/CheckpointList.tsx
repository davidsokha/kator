import { useState } from 'react';
import type { CheckpointRecord } from '@kator/contracts';
import { Button } from '../ui/primitives.js';

const RECENT_COUNT = 8;

/** What a checkpoint did, in words. Stored summaries carry IDs meant for logs. */
export function describeCheckpoint(checkpoint: CheckpointRecord): string {
  const summary = checkpoint.summary.trim();
  const proposal = /^Applied proposal \S+: (.+)$/s.exec(summary);
  if (proposal?.[1]) return proposal[1];
  if (/^Applied \d+ command\(s\)$/.test(summary)) {
    return checkpoint.authorKind === 'agent' ? 'Agent edit' : 'Manual edit';
  }
  if (/^Initial revision /.test(summary)) return 'Project created';
  if (/^Recovered checkpoint /.test(summary)) return 'Recovered project';
  const restored = /^Restored checkpoint (\S+)$/.exec(summary);
  if (restored?.[1]) return `Restored ${restored[1]}`;
  const imported = /^Imported (\d+) media file\(s\)$/.exec(summary);
  if (imported?.[1]) return `Imported ${imported[1]} ${imported[1] === '1' ? 'file' : 'files'}`;
  return summary || 'Edit';
}

/** "just now", "12 min ago", "3 h ago", then the date; null when the time is unreadable. */
export function describeCheckpointTime(createdAt: string, nowMs: number): string | null {
  const at = Date.parse(createdAt);
  if (!Number.isFinite(at)) return null;
  const minutes = Math.floor((nowMs - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)} h ago`;
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function CheckpointList({
  checkpoints,
  activeRevision,
  disabled,
  onRestore,
}: {
  readonly checkpoints: readonly CheckpointRecord[];
  readonly activeRevision: string;
  readonly disabled: boolean;
  readonly onRestore: (revisionId: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  if (checkpoints.length === 0) return null;
  const newestFirst = [...checkpoints].reverse();
  const visible = showAll ? newestFirst : newestFirst.slice(0, RECENT_COUNT);
  const now = Date.now();

  return (
    <section className="kator-checkpoints" aria-label="Checkpoints">
      <span className="kator-section-label">History</span>
      <ul className="kator-checkpoints__list">
        {visible.map((cp) => {
          const isCurrent = cp.revisionId === activeRevision;
          const label = describeCheckpoint(cp);
          const time = describeCheckpointTime(cp.createdAt, now);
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
                  {time ? ` · ${time}` : ''}
                </span>
              </div>
              {isCurrent ? (
                <span className="kator-checkpoints__current">Current</span>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`Restore ${cp.revisionId}`}
                  disabled={disabled}
                  data-agent-confirm="Restores this checkpoint and replaces later project changes"
                  onClick={() => onRestore(cp.revisionId)}
                >
                  Restore
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {checkpoints.length > RECENT_COUNT ? (
        <div>
          <Button size="sm" variant="ghost" onClick={() => setShowAll((prev) => !prev)}>
            {showAll ? 'Show recent' : `Show all ${String(checkpoints.length)}`}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
