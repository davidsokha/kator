import { describe, expect, it } from 'vitest';
import {
  MANNEQUIN_PACK,
  MANNEQUIN_PACK_ID,
  planMotionSequence,
  sampleMotionSequence,
  validateMotionSequence,
} from './motion-sequence.js';

const base = { packId: MANNEQUIN_PACK_ID, moves: [{ moveId: 'jab' }] };

describe('motion sequence validation', () => {
  it('normalizes defaults and accepts the closed pack', () => {
    expect(validateMotionSequence(base)).toEqual({
      packId: MANNEQUIN_PACK_ID,
      background: 'studio_dark',
      moves: [{ moveId: 'jab', speed: 1, pauseAfterMs: 0 }],
    });
    expect(validateMotionSequence({ ...base, background: 'studio_dark' })).toEqual(
      validateMotionSequence(base),
    );
    expect(
      validateMotionSequence({
        packId: MANNEQUIN_PACK_ID,
        moves: [
          { moveId: 'jab', speed: 0.5, pauseAfterMs: 220 },
          { moveId: 'cross', speed: 1.25 },
        ],
      }).moves,
    ).toEqual([
      { moveId: 'jab', speed: 0.5, pauseAfterMs: 220 },
      { moveId: 'cross', speed: 1.25, pauseAfterMs: 0 },
    ]);
  });

  it.each([
    { packId: 'unknown', moves: [{ moveId: 'jab' }] },
    { packId: MANNEQUIN_PACK_ID, moves: [] },
    { packId: MANNEQUIN_PACK_ID, moves: [{ moveId: 'kick' }] },
    { packId: 'toString', moves: [{ moveId: 'jab' }] },
    { packId: MANNEQUIN_PACK_ID, moves: [{ moveId: 'jab', speed: null }] },
    { packId: MANNEQUIN_PACK_ID, moves: [{ moveId: 'jab', pauseAfterMs: null }] },
    { packId: MANNEQUIN_PACK_ID, background: null, moves: [{ moveId: 'jab' }] },
    { packId: MANNEQUIN_PACK_ID, background: 'studio_bright', moves: [{ moveId: 'jab' }] },
    { packId: MANNEQUIN_PACK_ID, moves: [{ moveId: 'jab', speed: 0 }] },
    { packId: MANNEQUIN_PACK_ID, moves: [{ moveId: 'jab', speed: 3 }] },
    { packId: MANNEQUIN_PACK_ID, moves: [{ moveId: 'jab', pauseAfterMs: 1.5 }] },
    { packId: MANNEQUIN_PACK_ID, moves: [{ moveId: 'jab', extra: true }] },
    { packId: MANNEQUIN_PACK_ID, moves: [{ moveId: 'jab' }], html: '<script>' },
    { packId: MANNEQUIN_PACK_ID, moves: [{ moveId: '<script>' }] },
  ])('refuses malformed input %j', (input) => {
    expect(() => validateMotionSequence(input)).toThrow();
  });

  it('refuses an absurd frame rate instead of planning an unbounded bake', () => {
    expect(() =>
      planMotionSequence(base, { rateNumerator: 10_000_000, rateDenominator: 1 }),
    ).toThrow(/exceeds 7200 frames/);
  });

  it('refuses a missing timebase cleanly', () => {
    expect(() => planMotionSequence(base, null as never)).toThrow(/timebase|whole rates/);
  });

  it('refuses more than 10 moves', () => {
    expect(() =>
      planMotionSequence(
        {
          packId: MANNEQUIN_PACK_ID,
          moves: Array.from({ length: 11 }, () => ({ moveId: 'jab' })),
        },
        { rateNumerator: 30, rateDenominator: 1 },
      ),
    ).toThrow(/1 to 10 moves/);
  });

  it('refuses a sequence longer than the limit', () => {
    expect(() =>
      planMotionSequence(
        {
          packId: MANNEQUIN_PACK_ID,
          moves: Array.from({ length: 10 }, () => ({ moveId: 'cross', pauseAfterMs: 5000 })),
        },
        { rateNumerator: 30, rateDenominator: 1 },
      ),
    ).toThrow(/longest is 30 s/);
  });
});

describe('motion timing plan', () => {
  it('quantizes picture boundaries and cues once, then places sound on the sample grid', () => {
    const plan = planMotionSequence(
      {
        packId: MANNEQUIN_PACK_ID,
        moves: [
          { moveId: 'jab', speed: 1, pauseAfterMs: 200 },
          { moveId: 'jab', speed: 0.5, pauseAfterMs: 0 },
          { moveId: 'cross', speed: 1.5, pauseAfterMs: 100 },
          { moveId: 'slip', speed: 1, pauseAfterMs: 0 },
        ],
      },
      { rateNumerator: 30, rateDenominator: 1 },
      48000,
    );
    expect(plan.frameCount).toBe(13 + 6 + 26 + 0 + 10 + 3 + 14 + 0);
    expect(plan.steps.map((step) => [step.startFrame, step.endFrame, step.pauseEndFrame])).toEqual([
      [0, 13, 19],
      [19, 45, 45],
      [45, 55, 58],
      [58, 72, 72],
    ]);
    expect(plan.cues.map((cue) => [cue.moveId, cue.frame, cue.sample])).toEqual([
      ['jab', 5, 8000],
      ['jab', 29, 46400],
      ['cross', 49, 78400],
      ['slip', 64, 102400],
    ]);
    expect(plan.cues.map((cue) => cue.time)).toEqual(
      [5, 29, 49, 64].map((frame) => ({
        ticks: String(frame),
        rateNumerator: 30,
        rateDenominator: 1,
      })),
    );
    expect(plan.hud).toEqual([
      { stepIndex: 0, moveId: 'jab', label: 'Jab', startFrame: 0, endFrame: 19 },
      { stepIndex: 1, moveId: 'jab', label: 'Jab', startFrame: 19, endFrame: 45 },
      { stepIndex: 2, moveId: 'cross', label: 'Cross', startFrame: 45, endFrame: 58 },
      { stepIndex: 3, moveId: 'slip', label: 'Slip', startFrame: 58, endFrame: 72 },
    ]);
  });

  it('keeps rational fractional rates exact for cues and audio samples', () => {
    const plan = planMotionSequence(
      { packId: MANNEQUIN_PACK_ID, moves: [{ moveId: 'jab', speed: 1 }, { moveId: 'slip' }] },
      { rateNumerator: 30000, rateDenominator: 1001 },
      44100,
    );
    expect(plan.frameCount).toBe(13 + 14);
    const cue = plan.cues[0]!;
    expect(cue.frame).toBe(5);
    const seconds = (5 * 1001) / 30000;
    expect(cue.sample).toBe(Math.round(seconds * 44100));
    expect(cue.time).toEqual({ ticks: '5', rateNumerator: 30000, rateDenominator: 1001 });
  });

  it('changes cue and step timing when the sequence is reordered or retimed', () => {
    const timebase = { rateNumerator: 30, rateDenominator: 1 };
    const first = planMotionSequence(
      {
        packId: MANNEQUIN_PACK_ID,
        moves: [{ moveId: 'jab' }, { moveId: 'cross' }, { moveId: 'slip' }],
      },
      timebase,
    );
    const reordered = planMotionSequence(
      {
        packId: MANNEQUIN_PACK_ID,
        moves: [{ moveId: 'slip' }, { moveId: 'jab' }, { moveId: 'cross' }],
      },
      timebase,
    );
    expect(reordered.cues.map((cue) => cue.moveId)).toEqual(['slip', 'jab', 'cross']);
    expect(reordered.cues.map((cue) => cue.frame)).not.toEqual(first.cues.map((cue) => cue.frame));
    const slower = planMotionSequence(
      {
        packId: MANNEQUIN_PACK_ID,
        moves: [{ moveId: 'jab', speed: 0.5 }],
      },
      timebase,
    );
    expect(slower.frameCount).toBe(26);
    expect(slower.cues[0]!.frame).toBe(10);
    expect(slower.cues[0]!.sample).toBe(Math.round((10 / 30) * 48000));
  });
});

describe('deterministic pose sampling', () => {
  const timebase = { rateNumerator: 30, rateDenominator: 1 };
  const plan = planMotionSequence(
    {
      packId: MANNEQUIN_PACK_ID,
      moves: [
        { moveId: 'jab', speed: 1, pauseAfterMs: 200 },
        { moveId: 'cross', speed: 1, pauseAfterMs: 0 },
        { moveId: 'slip', speed: 1, pauseAfterMs: 200 },
      ],
    },
    timebase,
  );

  it('returns the same pose for random seeks and sequential sampling, including blends', () => {
    const sequential = Array.from({ length: plan.frameCount }, (_, frame) =>
      sampleMotionSequence(plan, frame),
    );
    const random = [41, 0, 17, 34, 12, 54, 1, 40, 25, 6].map((frame) =>
      sampleMotionSequence(plan, frame),
    );
    for (const sample of random) {
      expect(sample).toEqual(sequential[sample.frame]);
    }
    expect(sequential.find((sample) => sample.phase === 'move' && sample.weight === 0)).toEqual(
      expect.objectContaining({ pose: MANNEQUIN_PACK.basePose }),
    );
    expect(sequential.every((sample) => sample.weight >= 0 && sample.weight <= 1)).toBe(true);
  });

  it('holds the base pose through pauses without changing the HUD step', () => {
    const pauseFrame = plan.steps[0]!.endFrame + 2;
    const sample = sampleMotionSequence(plan, pauseFrame);
    expect(sample).toMatchObject({
      stepIndex: 0,
      phase: 'pause',
      moveId: null,
      weight: 0,
      pose: MANNEQUIN_PACK.basePose,
    });
    const hud = plan.hud.find(
      (span) => pauseFrame >= span.startFrame && pauseFrame < span.endFrame,
    );
    expect(hud?.stepIndex).toBe(0);
  });

  it('reaches the authored move near its cue and returns to guard at the next step', () => {
    const cue = plan.cues[0]!;
    const peak = sampleMotionSequence(plan, cue.frame);
    expect(peak.phase).toBe('move');
    expect(peak.moveId).toBe('jab');
    expect(peak.weight).toBe(1);
    expect(peak.pose).not.toEqual(MANNEQUIN_PACK.basePose);
    const next = sampleMotionSequence(plan, plan.steps[1]!.startFrame);
    expect(next.pose).toEqual(MANNEQUIN_PACK.basePose);
  });

  it('shows the authored peak when a very low frame rate compresses a move to two frames', () => {
    const low = planMotionSequence(
      { packId: MANNEQUIN_PACK_ID, moves: [{ moveId: 'jab', speed: 1 }] },
      { rateNumerator: 5, rateDenominator: 1 },
    );
    expect(low.frameCount).toBe(2);
    const first = sampleMotionSequence(low, 0);
    const second = sampleMotionSequence(low, 1);
    expect(first.weight).toBe(1);
    expect(first.pose).toEqual(MANNEQUIN_PACK.basePose);
    expect(second.weight).toBe(1);
    expect(second.pose).not.toEqual(MANNEQUIN_PACK.basePose);
  });

  it('shows the authored peak when a very low frame rate compresses a move to one frame', () => {
    const low = planMotionSequence(base, { rateNumerator: 1, rateDenominator: 1 });
    expect(low.frameCount).toBe(1);
    const only = sampleMotionSequence(low, 0);
    expect(only.weight).toBe(1);
    expect(only.pose).not.toEqual(MANNEQUIN_PACK.basePose);
  });

  it('refuses frames outside the plan', () => {
    expect(() => sampleMotionSequence(plan, -1)).toThrow();
    expect(() => sampleMotionSequence(plan, plan.frameCount)).toThrow();
    expect(() => sampleMotionSequence(plan, 1.5)).toThrow();
  });
});
