import { describe, expect, it } from 'vitest';
import { getSharedMediaJobStats, withSharedMediaJobSlot } from './media-job-slot.js';

describe('Gate 6 / Track D shared media-job slot', () => {
  it('enforces max concurrency 1, strict FIFO ordering, cancellation removal, and queue saturation', async () => {
    const order: string[] = [];
    let active = 0;
    let maxActive = 0;

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });

    const j1 = withSharedMediaJobSlot(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push('j1-start');
      await firstGate;
      order.push('j1-end');
      active -= 1;
      return 'r1';
    });

    const ac2 = new AbortController();
    const j2 = withSharedMediaJobSlot(
      async () => {
        order.push('j2-should-not-run');
        return 'r2';
      },
      { maxQueued: 2, signal: ac2.signal },
    );

    const j3 = withSharedMediaJobSlot(
      async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        order.push('j3');
        active -= 1;
        return 'r3';
      },
      { maxQueued: 2 },
    );

    // Queue is now full (2 waiting: j2 and j3); a 3rd waiter must be rejected.
    await expect(withSharedMediaJobSlot(async () => 'r4', { maxQueued: 2 })).rejects.toThrow(
      /MEDIA_JOB_QUEUE_FULL/,
    );

    // Cancel j2 while queued; it must be removed from the queue so j3 runs next cleanly.
    ac2.abort();
    await expect(j2).rejects.toThrow(/aborted/i);
    expect(getSharedMediaJobStats().queued).toBe(1);

    releaseFirst();
    const [r1, r3] = await Promise.all([j1, j3]);
    expect(r1).toBe('r1');
    expect(r3).toBe('r3');
    expect(maxActive).toBe(1);
    expect(order).toEqual(['j1-start', 'j1-end', 'j3']);
    expect(getSharedMediaJobStats()).toEqual({ running: 0, queued: 0 });
  });
});
