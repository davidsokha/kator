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

  it('bounds 1ms OpenFilm serialization quantization across repeated fractional trims and multi-clip adjacency', () => {
    // Drive 60 repeated 1-frame trims at 30000/1001 and 24000/1001 from authoritative rational ticks.
    for (const [rateNum, framesPerCycle] of [
      [30000, 30],
      [24000, 24],
    ] as const) {
      let cursor = createRationalTime('0', rateNum, 1001);
      const oneFrame = createRationalTime('1', rateNum, 1001);
      let naiveFloatSeconds = 0;

      for (let step = 1; step <= framesPerCycle * 2; step += 1) {
        cursor = addRationalTime(cursor, oneFrame);
        const exactSeconds = rationalTimeToSeconds(cursor);
        const serializedAt3Decimals = Number(formatMediaFragmentSeconds(cursor, 3));
        const boundaryErrorMs = Math.abs(serializedAt3Decimals - exactSeconds) * 1000;

        // Every serialization step remains strictly bounded to <= 0.5 ms with zero cumulative drift.
        expect(boundaryErrorMs).toBeLessThanOrEqual(0.5001);
        if (step % framesPerCycle === 0) {
          expect(formatMediaFragmentSeconds(cursor, 3)).toBe(
            step === framesPerCycle ? '1.001' : '2.002',
          );
          expect(boundaryErrorMs).toBeCloseTo(0, 9);
        }

        // Contrast: accumulating against a previously quantized 3-decimal value drifts past 1 ms.
        naiveFloatSeconds = Number((naiveFloatSeconds + 1001 / rateNum).toFixed(3));
      }

      const cycleExactSec = (framesPerCycle * 2 * 1001) / rateNum;
      expect(Math.abs(naiveFloatSeconds - cycleExactSec) * 1000).toBeGreaterThan(1.0);
    }

    // Multi-clip adjacent intervals at 30000/1001 maintain exact adjacency in Core regardless of clip splits.
    const counts = [7, 11, 13, 17, 12]; // total = 60 frames = 2.002s
    let at = createRationalTime('0', 30000, 1001);
    const clips = counts.map((count) => {
      const len = createRationalTime(String(count), 30000, 1001);
      const start = at;
      const end = addRationalTime(start, len);
      at = end;
      return { start, end };
    });

    for (let i = 0; i < clips.length - 1; i += 1) {
      const prev = clips[i];
      const next = clips[i + 1];
      if (!prev || !next) {
        throw new Error(`Missing adjacent clip pair at index ${String(i)}`);
      }
      expect(intervalsAdjacent(prev.start, prev.end, next.start, next.end)).toBe(true);
      expect(intervalsOverlap(prev.start, prev.end, next.start, next.end)).toBe(false);
    }
    expect(formatMediaFragmentSeconds(at, 3)).toBe('2.002');
  });
});
