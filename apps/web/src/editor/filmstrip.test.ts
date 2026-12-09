import { describe, expect, it } from 'vitest';
import { filmstripFrameCount, planFilmstripTiles } from './filmstrip.js';

describe('filmstrip', () => {
  it('asks for two frames per second, bounded', () => {
    expect(filmstripFrameCount(10)).toBe(20);
    expect(filmstripFrameCount(0.2)).toBe(1);
    expect(filmstripFrameCount(279.6)).toBe(60);
    expect(filmstripFrameCount(Number.NaN)).toBe(1);
  });

  it('spreads frames across the clip instead of repeating one', () => {
    // 9:16 frames 40 px tall are 22.5 px wide: a 450 px clip gets 20 tiles, one per frame.
    const tiles = planFilmstripTiles({
      widthPx: 450,
      heightPx: 40,
      frameAspect: 9 / 16,
      frames: 20,
      startRatio: 0,
      endRatio: 1,
    });
    expect(tiles).toHaveLength(20);
    expect(tiles.map((tile) => tile.frame)).toEqual(Array.from({ length: 20 }, (_, i) => i));
  });

  it('shows only the trimmed range', () => {
    const tiles = planFilmstripTiles({
      widthPx: 100,
      heightPx: 50,
      frameAspect: 1,
      frames: 20,
      startRatio: 0.5,
      endRatio: 1,
    });
    expect(tiles.map((tile) => tile.frame)).toEqual([12, 17]);
  });

  it('caps the tile count on very wide clips by widening tiles', () => {
    const tiles = planFilmstripTiles({
      widthPx: 100_000,
      heightPx: 40,
      frameAspect: 1,
      frames: 60,
      startRatio: 0,
      endRatio: 1,
    });
    expect(tiles).toHaveLength(200);
    expect(tiles[0]!.width).toBe(500);
    expect(tiles.at(-1)!.frame).toBe(59);
  });

  it('draws nothing for empty sizes', () => {
    expect(
      planFilmstripTiles({
        widthPx: 0,
        heightPx: 40,
        frameAspect: 1,
        frames: 4,
        startRatio: 0,
        endRatio: 1,
      }),
    ).toEqual([]);
  });
});
