import { describe, expect, it } from 'vitest';
import {
  CoreValidationError,
  addRationalTime,
  assertHalfOpenInterval,
  assertWithinSourceBounds,
  compareRationalTime,
  convertRationalTime,
  createRationalTime,
  formatMediaFragmentSeconds,
  intervalsAdjacent,
  intervalsOverlap,
  rationalTimeToSeconds,
  secondsToRationalTime,
  subtractRationalTime,
} from './index.js';

describe('@kator/core rational timing', () => {
  it('represents 29.97 fps (30000/1001) accurately and compares exact cross-rates', () => {
    const ntsc30Frames = createRationalTime('30', 30000, 1001);
    const exactSecond = createRationalTime('1', 1, 1);

    expect(compareRationalTime(ntsc30Frames, exactSecond)).toBe(1);
    expect(rationalTimeToSeconds(ntsc30Frames)).toBeCloseTo(1.001, 9);
    expect(secondsToRationalTime(1.001, 30000, 1001)).toEqual(ntsc30Frames);
  });

  it('rejects malformed ticks, -0 ambiguity, and non-positive or overflow rates', () => {
    expect(createRationalTime(-0, 30, 1).ticks).toBe('0');
    expect(createRationalTime('-0', 30, 1).ticks).toBe('0');
    expect(() => createRationalTime('12.5', 30, 1)).toThrow(CoreValidationError);
    expect(() => createRationalTime(' 12 ', 30, 1)).toThrow(CoreValidationError);
    expect(() => createRationalTime('+12', 30, 1)).toThrow(CoreValidationError);
    expect(() => createRationalTime('10', 0, 1)).toThrow(CoreValidationError);
    expect(() => createRationalTime('10', 30, -1)).toThrow(CoreValidationError);
    expect(() => secondsToRationalTime(Number.POSITIVE_INFINITY, 30, 1)).toThrow(
      CoreValidationError,
    );
    expect(() => secondsToRationalTime(1e16, 1000, 1)).toThrow(CoreValidationError);
  });

  it('performs exact BigInt arithmetic and preserves precision beyond 2^53 ticks', () => {
    const beyondSafe = (BigInt(Number.MAX_SAFE_INTEGER) + 5n).toString();
    const bigA = createRationalTime(beyondSafe, 48000, 1);
    const bigB = createRationalTime((BigInt(beyondSafe) + 1n).toString(), 48000, 1);

    expect(compareRationalTime(bigA, bigB)).toBe(-1);
    expect(subtractRationalTime(bigB, bigA)).toEqual(createRationalTime('1', 48000, 1));

    const oneFrame30 = createRationalTime('1', 30, 1);
    const oneFrame24 = createRationalTime('1', 24, 1);
    const sum = addRationalTime(oneFrame30, oneFrame24);
    // 1/30 + 1/24 = 9/120 = 3/40 seconds
    expect(sum).toEqual(createRationalTime('3', 40, 1));
  });

  it('handles exact and rounded time-base conversions cleanly', () => {
    const ntsc30 = createRationalTime('15', 30000, 1001);
    const ntsc60 = convertRationalTime(ntsc30, 60000, 1001, 'exact');
    expect(ntsc60).toEqual(createRationalTime('30', 60000, 1001));

    const odd60 = createRationalTime('31', 60000, 1001);
    expect(() => convertRationalTime(odd60, 30000, 1001, 'exact')).toThrow(CoreValidationError);
    expect(convertRationalTime(odd60, 30000, 1001, 'floor')).toEqual(
      createRationalTime('15', 30000, 1001),
    );
    expect(convertRationalTime(odd60, 30000, 1001, 'ceil')).toEqual(
      createRationalTime('16', 30000, 1001),
    );
    expect(convertRationalTime(odd60, 30000, 1001, 'round')).toEqual(
      createRationalTime('16', 30000, 1001),
    );
  });

  it('unifies negative rounding semantics between convertRationalTime and secondsToRationalTime', () => {
    const negHalf = createRationalTime('-1', 2, 1);
    const negOneAndHalf = createRationalTime('-3', 2, 1);
    const negQuarter = createRationalTime('-1', 4, 1);

    for (const mode of ['round', 'floor', 'ceil'] as const) {
      expect(convertRationalTime(negHalf, 1, 1, mode)).toEqual(
        secondsToRationalTime(-0.5, 1, 1, mode),
      );
      expect(convertRationalTime(negOneAndHalf, 1, 1, mode)).toEqual(
        secondsToRationalTime(-1.5, 1, 1, mode),
      );
      expect(convertRationalTime(negQuarter, 1, 1, mode)).toEqual(
        secondsToRationalTime(-0.25, 1, 1, mode),
      );
    }

    // Half-away-from-zero ties: -0.5 -> -1, -1.5 -> -2, -0.25 -> 0
    expect(secondsToRationalTime(-0.5, 1, 1)).toEqual(createRationalTime('-1', 1, 1));
    expect(secondsToRationalTime(-1.5, 1, 1)).toEqual(createRationalTime('-2', 1, 1));
    expect(secondsToRationalTime(-0.25, 1, 1)).toEqual(createRationalTime('0', 1, 1));
    expect(secondsToRationalTime(-0.25, 1, 1, 'floor')).toEqual(createRationalTime('-1', 1, 1));
    expect(secondsToRationalTime(-0.25, 1, 1, 'ceil')).toEqual(createRationalTime('0', 1, 1));
  });

  it('enforces half-open [start, end) intervals, adjacency, and cross-rate overlap', () => {
    const zero = createRationalTime('0', 30, 1);
    const mid = createRationalTime('150', 30, 1);
    const end = createRationalTime('300', 30, 1);
    const pastEnd = createRationalTime('301', 30, 1);

    expect(() => assertHalfOpenInterval(mid, mid)).toThrow(CoreValidationError);
    expect(intervalsAdjacent(zero, mid, mid, end)).toBe(true);
    expect(intervalsOverlap(zero, mid, mid, end)).toBe(false);

    // 30 frames at 30000/1001 fps (1.001s) overlaps [1s, 2s) by 0.001s.
    expect(
      intervalsOverlap(
        createRationalTime('0', 30000, 1001),
        createRationalTime('30', 30000, 1001),
        createRationalTime('1', 1, 1),
        createRationalTime('2', 1, 1),
      ),
    ).toBe(true);

    expect(() => assertWithinSourceBounds(zero, mid, end)).not.toThrow();
    expect(() => assertWithinSourceBounds(zero, end, end)).not.toThrow();
    expect(() => assertWithinSourceBounds(zero, pastEnd, end)).toThrow(CoreValidationError);
    expect(() => assertWithinSourceBounds(createRationalTime('-1', 30, 1), mid, end)).toThrow(
      CoreValidationError,
    );
  });

  it('formats non-negative media fragment seconds without trailing noise', () => {
    expect(formatMediaFragmentSeconds(createRationalTime('30', 30000, 1001))).toBe('1.001');
    expect(formatMediaFragmentSeconds(createRationalTime('150', 30, 1))).toBe('5');
    expect(() => formatMediaFragmentSeconds(createRationalTime('-1', 30, 1))).toThrow(
      CoreValidationError,
    );
  });
});
