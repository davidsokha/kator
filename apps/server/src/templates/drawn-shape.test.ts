import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SafeScalar } from '@kator/contracts';
import { layoutTemplate, normalizeTemplateProps, titleDetail, titleWindow } from '@kator/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MediaProxyManager } from '../media-proxy.js';

const STAGE = { width: 640, height: 360 };
let dir: string;
let media: MediaProxyManager;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-drawn-shape-'));
  media = new MediaProxyManager({ cacheDir: path.join(dir, 'cache') });
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const draw = async (props: Record<string, SafeScalar>, scale?: number) => {
  const normalized = normalizeTemplateProps('shape', 1, props);
  const layout = layoutTemplate('shape', normalized, STAGE);
  const window = titleWindow(layout);
  const { imagePath } = await media.ensureTemplateRaster({
    templateId: 'shape',
    version: 1,
    props: normalized,
    ...STAGE,
    ...(scale ? { detail: { window, scale } } : {}),
  });
  const size = scale ? titleDetail(layout, window, scale) : STAGE;
  const pixels = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', imagePath, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
    { maxBuffer: 1 << 28 },
  );
  expect(pixels).toHaveLength(size.width * size.height * 4);
  const at = (x: number, y: number) => {
    const i = (Math.floor(y) * size.width + Math.floor(x)) * 4;
    return [...pixels.subarray(i, i + 4)];
  };
  /** How much of the picture is covered, in pixels. */
  let covered = 0;
  for (let i = 3; i < pixels.length; i += 4) covered += pixels[i]! / 255;
  return { at, covered, window };
};
const near = (pixel: number[], color: readonly number[], within = 2) =>
  color.forEach((value, i) => expect(Math.abs(pixel[i]! - value)).toBeLessThanOrEqual(within));

describe('drawn shapes', () => {
  it('draws a box with a sharp edge, its outline inside it, on nothing', async () => {
    const box = await draw({
      shape: 'rectangle',
      width: 50,
      height: 50,
      color: 'D3EF8D',
      outline: 5,
      outlineColor: '171916',
    });
    near(box.at(320, 180), [0xd3, 0xef, 0x8d, 255]);
    near(box.at(231, 180), [0x17, 0x19, 0x16, 255]);
    near(box.at(247, 180), [0x17, 0x19, 0x16, 255]);
    near(box.at(248, 180), [0xd3, 0xef, 0x8d, 255]);
    expect(box.at(229, 180)[3]).toBe(0);
    expect(box.covered).toBeCloseTo(180 ** 2, 0);
  });

  it('leaves the middle of a frame and a ring open', async () => {
    const frame = await draw({
      shape: 'rectangle',
      width: 1000,
      height: 100,
      filled: false,
      outline: 5,
    });
    expect(frame.at(320, 180)[3]).toBe(0);
    near(frame.at(0, 0), [0, 0, 0, 255]);
    expect(frame.covered / (640 * 360 - 604 * 324)).toBeCloseTo(1, 3);
    const ring = await draw({ shape: 'ellipse', width: 50, height: 50, filled: false, outline: 5 });
    expect(ring.at(320, 180)[3]).toBe(0);
    expect(ring.covered / (Math.PI * (90 ** 2 - 72 ** 2))).toBeCloseTo(1, 2);
  });

  it('draws a line and an arrow, turned and in their own colour', async () => {
    const line = await draw({ shape: 'line', x: 25, y: 25, toX: 75, toY: 75, color: 'FF0000' });
    near(line.at(320, 180), [255, 0, 0, 255]);
    expect(line.covered / (Math.hypot(320, 180) * 4)).toBeCloseTo(1, 1);
    const arrow = await draw({ shape: 'arrow', x: 50, y: 80, toX: 50, toY: 20, thickness: 5 });
    // The head is at the end, twice as wide as it is far from the tip.
    expect(arrow.at(320 - 14, 72 + 40)[3]).toBe(255);
    expect(arrow.at(320 - 14, 288 - 40)[3]).toBe(0);
  });

  it('lays a soft shadow below it', async () => {
    const { at } = await draw({ shape: 'rectangle', width: 40, height: 40, shadow: true });
    near(at(320, 180), [255, 255, 255, 255]);
    const [under, over] = [at(320, 180 + 72 + 4)[3]!, at(320, 180 - 72 - 4)[3]!];
    expect(under).toBeGreaterThan(40);
    expect(under).toBeGreaterThan(over + 20);
    expect(at(320, 180 + 72 + 30)[3]).toBe(0);
  });

  it('is as sharp when it is drawn larger for a clip that grows', async () => {
    const props = { shape: 'ellipse', width: 30, height: 30 };
    const { covered } = await draw(props, 4);
    expect(covered / (16 * Math.PI * 54 ** 2)).toBeCloseTo(1, 2);
  });

  it.each([undefined, 2])(
    'plays its entrance and ends as the finished shape (%s)',
    async (scale) => {
      const props = normalizeTemplateProps('shape', 1, {
        ...{ shape: 'rectangle', width: 60, height: 40, round: 40, color: 'D3EF8D' },
        ...{ outline: 4, outlineColor: '171916', shadow: true, motion: 'draw' },
      });
      const window = titleWindow(layoutTemplate('shape', props, STAGE));
      const detail = scale ? { detail: { window, scale } } : {};
      const input = { templateId: 'shape' as const, props, ...STAGE, ...detail };
      const movie = (await media.ensureTitleEntrance({ ...input, durationSeconds: 2, fps: 30 }))!;
      expect(movie).toMatchObject({ frames: 24, detailed: scale !== undefined });
      const still = await media.ensureTemplateRaster({ ...input, version: 1 });
      const read = (file: string) =>
        execFileSync(
          'ffmpeg',
          ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
          {
            maxBuffer: 1 << 28,
          },
        );
      const done = read(still.imagePath);
      const frames = read(movie.moviePath);
      expect(frames.length).toBe(done.length * 25);
      expect(frames.subarray(done.length * 24).equals(done)).toBe(true);
      const covered = Array.from({ length: 25 }, (_, frame) => {
        let sum = 0;
        for (let i = 3; i < done.length; i += 4) sum += frames[frame * done.length + i]!;
        return sum;
      });
      expect(covered).toEqual([...covered].sort((a, b) => a - b));
      expect(covered[0]).toBeGreaterThan(0);
    },
  );
});
