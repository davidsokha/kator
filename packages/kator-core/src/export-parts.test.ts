import { describe, expect, it } from 'vitest';
import { planExportParts } from './export-parts.js';

const parts = (endSec: number, splitSec: number, fps = 30) =>
  planExportParts({ startSec: 0, endSec }, splitSec, fps);

describe('planExportParts', () => {
  it('cuts five-minute parts and leaves the rest in the last one', () => {
    expect(parts(720, 300)).toEqual([
      { startSec: 0, endSec: 300 },
      { startSec: 300, endSec: 600 },
      { startSec: 600, endSec: 720 },
    ]);
    expect(parts(600, 300)).toHaveLength(2);
    expect(parts(120, 300)).toEqual([{ startSec: 0, endSec: 120 }]);
  });

  it('joins a leftover under one second to the part before it', () => {
    expect(parts(600.5, 300).map((p) => p.endSec)).toEqual([300, 600.5]);
    expect(parts(601, 300)).toHaveLength(3);
  });

  it('cuts on whole frames without gaps at fractional rates and inside a range', () => {
    const fps = 30000 / 1001;
    const cut = planExportParts({ startSec: 10, endSec: 1000 }, 61.7, fps);
    for (const [i, part] of cut.slice(1).entries()) {
      expect(part.startSec).toBe(cut[i]!.endSec);
      const frames = (part.startSec - 10) * fps;
      expect(Math.abs(frames - Math.round(frames))).toBeLessThan(1e-6);
    }
    expect(cut.at(-1)!.endSec).toBe(1000);
  });

  it('refuses lengths it cannot use and too many files', () => {
    for (const bad of [0, -5, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => parts(60, bad)).toThrow('EXPORT_SPLIT_INVALID');
    }
    expect(() => parts(3600, 1)).toThrow('EXPORT_SPLIT_TOO_MANY_PARTS');
  });
});
