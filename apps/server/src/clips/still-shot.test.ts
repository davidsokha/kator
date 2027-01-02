import { describe, expect, it } from 'vitest';
import { changeBeyondCamera, isStillShot, type SmallPicture } from './still-shot.js';

const [width, height] = [54, 96];
/** Hills and a lamp seen by a camera, with a figure at `walker`. */
function picture(zoom = 1, shift = 0, walker = 20, lamp = 200): SmallPicture {
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const u = (x - width / 2 - shift) / zoom + width / 2;
      const v = (y - height / 2) / zoom + height / 2;
      const ground = 90 + 40 * Math.sin(u / 7) + 40 * Math.cos(v / 9);
      const light = lamp * Math.exp(-((u - 40) ** 2 + (v - 20) ** 2) / 60);
      // Soft edges, as footage has once it is this small.
      const edge = (distance: number) => 1 / (1 + Math.exp(distance * 3));
      const figure = edge(Math.abs(u - walker) - 2.5) * edge(Math.abs(v - 70) - 5);
      const value = Math.min(255, ground * 0.5 + light) * (1 - figure) + 230 * figure;
      rgb.set([value, value * 0.8, value * 0.6], (y * width + x) * 3);
    }
  }
  return { width, height, rgb };
}

describe('a shot in which nothing happens', () => {
  it('takes the camera out of what changed', () => {
    expect(changeBeyondCamera(picture(), picture(1.06, 2))).toBeLessThan(0.7);
    // A small figure that walks, also while the camera moves, and a light that goes out.
    expect(changeBeyondCamera(picture(), picture(1.06, 2, 30))).toBeGreaterThan(1);
    expect(changeBeyondCamera(picture(), picture(1, 0, 20, 0))).toBeGreaterThan(1);
  });

  it('is still when only the camera moves, all the time', async () => {
    const drift = [0, 1, 2, 3, 4].map((n) => picture(1 + n * 0.02, n * 0.5));
    const times = [0, 1, 2, 3, 4];
    expect(await isStillShot(drift, times)).toBe(true);
    const walks = drift.map((still, n) => (n < 3 ? still : picture(1 + n * 0.02, n * 0.5, 32)));
    expect(await isStillShot(walks, times)).toBe(false);
    // Light that spreads over a larger part counts, though no spot changes strongly.
    const spread = (size: number) => {
      const shown = picture();
      const rgb = Uint8Array.from(shown.rgb);
      for (let y = 40; y < 40 + size; y += 1) {
        for (let x = 20; x < 20 + size; x += 1) {
          for (let c = 0; c < 3; c += 1) rgb[(y * width + x) * 3 + c]! += 80;
        }
      }
      return { ...shown, rgb };
    };
    expect(changeBeyondCamera(picture(), spread(5))).toBeLessThan(1);
    expect(changeBeyondCamera(picture(), spread(12))).toBeGreaterThan(1);
  });

  it('is not judged by pictures that are close together', async () => {
    expect(await isStillShot([picture(), picture()], [0, 1])).toBe(false);
    expect(await isStillShot([picture()], [0])).toBe(false);
  });
});
