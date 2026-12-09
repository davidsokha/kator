import type { EditCommand } from '@kator/contracts';
import { createRationalTime, parseFilmComposition } from '@kator/core';
import { describe, expect, it } from 'vitest';
import {
  MAX_HISTORY_STEPS,
  describeHistoryError,
  keepStepAfterRefusal,
  pushHistoryStep,
  reverseStepFor,
  type HistoryStep,
} from './edit-history.js';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);
const DOC = parseFilmComposition(
  `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1"><video id="clip-01" src="assets/originals/a.mp4#t=0,4" at="0"></video></section>
</body></html>`,
  TB,
);

describe('edit history', () => {
  it('records a split as a join of the same clips, not a checkpoint restore', () => {
    const split: EditCommand[] = [
      { kind: 'split', clipId: 'clip-01', at: f(30), newClipId: 'clip-02' },
    ];
    expect(reverseStepFor(DOC, split, 'rev-7')).toEqual({
      kind: 'commands',
      commands: [{ kind: 'join', clipId: 'clip-01', nextClipId: 'clip-02' }],
    });
  });

  it('falls back to restoring the base revision only when the edit cannot be reversed by clip', () => {
    const override: EditCommand[] = [
      { kind: 'setOverride', clipId: 'clip-01', elementId: 'e', property: 'color', value: 'red' },
    ];
    expect(reverseStepFor(DOC, override, 'rev-7')).toEqual({
      kind: 'restore',
      revisionId: 'rev-7',
    });
    expect(reverseStepFor(undefined, [], 'rev-7')).toEqual({
      kind: 'restore',
      revisionId: 'rev-7',
    });
  });

  it('keeps at most the newest MAX_HISTORY_STEPS steps', () => {
    let stack: HistoryStep[] = [];
    for (let i = 0; i < MAX_HISTORY_STEPS + 5; i += 1) {
      stack = pushHistoryStep(stack, { kind: 'restore', revisionId: `rev-${String(i)}` });
    }
    expect(stack).toHaveLength(MAX_HISTORY_STEPS);
    expect(stack[0]).toEqual({ kind: 'restore', revisionId: 'rev-5' });
  });

  it('keeps a step refused only because this window was behind, and drops one that no longer fits', () => {
    expect(keepStepAfterRefusal('STALE_REVISION: Base revision "a" is stale')).toBe(true);
    expect(keepStepAfterRefusal('UNSUPPORTED_MUTATION: not continuous')).toBe(false);
    expect(keepStepAfterRefusal('LOCKED_PROPERTY: locked')).toBe(false);
    expect(describeHistoryError('undo', 'UNSUPPORTED_MUTATION: x')).toMatch(
      /Nothing was undone.*removed from history/,
    );
    expect(describeHistoryError('redo', 'STALE_REVISION: x')).toMatch(
      /Nothing was redone.*try again/,
    );
  });
});
