import { describe, expect, it } from 'vitest';
import { shownPicture, validateFraming } from './reel.js';

const PLACE = { mode: 'fit', zoom: 1, x: 0, y: 0 } as const;
const RECT = { x: 100, y: 50, width: 200, height: 100 };

describe('crop and angle', () => {
  it('are saved only when they change something', () => {
    const none = { top: 0, right: 0, bottom: 0, left: 0 };
    expect(validateFraming({ ...PLACE, angle: 0, crop: none })).toEqual(PLACE);
    expect(JSON.stringify(validateFraming(PLACE))).toBe(JSON.stringify(PLACE));
    expect(validateFraming({ ...PLACE, angle: 12.34 })).toEqual({ ...PLACE, angle: 12.3 });
  });

  it.each([
    { angle: 181 },
    { angle: '5' },
    { crop: { top: 0.5, right: 0, bottom: 0.5, left: 0 } },
    { crop: { top: -0.1, right: 0, bottom: 0, left: 0 } },
    { crop: { top: 0.1 } },
    { crop: { top: 0, right: 0, bottom: 0, left: 0, extra: 1 } },
  ])('refuses %o', (change) => {
    expect(() => validateFraming({ ...PLACE, ...change })).toThrow();
  });

  it('keeps what is left where it was, and turns it around the middle of the picture', () => {
    const crop = { top: 0, right: 0, bottom: 0, left: 0.5 };
    expect(shownPicture({ ...PLACE, crop }, RECT)).toEqual({
      crop: { x: 100, y: 0, width: 100, height: 100 },
      angle: 0,
      bounds: { x: 200, y: 50, width: 100, height: 100 },
    });
    // The right half goes to the bottom with a quarter turn clockwise.
    const { bounds } = shownPicture({ ...PLACE, crop, angle: 90 }, RECT);
    expect(bounds.x).toBeCloseTo(150);
    expect(bounds.y).toBeCloseTo(100);
    expect(bounds.width).toBeCloseTo(100);
  });
});
