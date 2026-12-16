// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CheckpointRecord } from '@kator/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CheckpointList, describeCheckpoint, describeCheckpointTime } from './CheckpointList.js';

afterEach(cleanup);

function checkpoint(n: number, summary: string): CheckpointRecord {
  return {
    checkpointId: `cp-${String(n)}`,
    revisionId: `rev-${String(n)}`,
    parentRevisionId: null,
    gitCommitSha: 'a'.repeat(40),
    authorKind: 'human',
    sourceId: 'test',
    summary,
    createdAt: '2026-12-16T10:00:00.000Z',
  };
}

describe('checkpoint history', () => {
  it.each([
    ['Applied proposal prop-1af255fe: 30-second concert reel', '30-second concert reel'],
    ['Applied 2 command(s)', 'Manual edit'],
    ['Initial revision rev-0001', 'Project created'],
    ['Imported 1 media file(s)', 'Imported 1 file'],
    ['Restored checkpoint rev-0072', 'Restored rev-0072'],
    ['Something else', 'Something else'],
  ])('describes "%s" as "%s"', (summary, expected) => {
    expect(describeCheckpoint(checkpoint(1, summary))).toBe(expected);
  });

  it('describes age, and nothing for an unreadable time', () => {
    const at = Date.parse('2026-12-16T10:00:00.000Z');
    expect(describeCheckpointTime('2026-12-16T10:00:00.000Z', at + 20_000)).toBe('just now');
    expect(describeCheckpointTime('2026-12-16T10:00:00.000Z', at + 12 * 60_000)).toBe('12 min ago');
    expect(describeCheckpointTime('2026-12-16T10:00:00.000Z', at + 3 * 3_600_000)).toBe('3 h ago');
    expect(describeCheckpointTime('nope', at)).toBeNull();
  });

  it('offers Restore on every checkpoint but the current one, newest first', () => {
    const onRestore = vi.fn();
    render(
      <CheckpointList
        checkpoints={[
          checkpoint(1, 'Initial revision rev-1'),
          checkpoint(2, 'Applied 1 command(s)'),
        ]}
        activeRevision="rev-2"
        disabled={false}
        onRestore={onRestore}
      />,
    );
    expect(screen.getByText('Current')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Restore rev-2' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Restore rev-1' }));
    expect(onRestore).toHaveBeenCalledWith('rev-1');
  });

  it('shows the recent checkpoints until asked for all of them', () => {
    const many = Array.from({ length: 12 }, (_, i) => checkpoint(i + 1, 'Applied 1 command(s)'));
    render(
      <CheckpointList checkpoints={many} activeRevision="rev-12" disabled onRestore={vi.fn()} />,
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(8);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 12' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(12);
  });
});
