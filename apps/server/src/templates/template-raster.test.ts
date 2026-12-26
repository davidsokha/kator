import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TemplateId } from '@kator/contracts';
import { layoutTemplate, normalizeTemplateProps } from '@kator/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MediaProxyManager } from '../media-proxy.js';
import {
  buildTemplateRasterJob,
  readPngHeader,
  templateRasterFingerprint,
} from './template-raster.js';

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** The three fixed designs; free text and shapes have tests of their own. */
type FixedTemplateId = Exclude<TemplateId, 'free_text' | 'shape'>;
const SAMPLES: Record<FixedTemplateId, Record<string, string>> = {
  editorial_title: { text: 'The River Remembers', subtitle: 'A short film about Tonle Sap' },
  lower_third: { text: 'Sokha Chan', subtitle: 'Fisher, Kampong Chhnang' },
  callout: { text: 'Water level: 9.2 m', subtitle: 'Peak season', anchor: 'top_left' },
};
const STAGES = [
  [1920, 1080],
  [1080, 1920],
  [640, 360],
] as const;

/** RGBA of one pixel, decoded by FFmpeg itself. */
function pixel(file: string, x: number, y: number): number[] {
  const out = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    file,
    '-vf',
    `crop=1:1:${String(x)}:${String(y)},format=rgba`,
    '-f',
    'rawvideo',
    '-',
  ]);
  return [...out.subarray(0, 4)];
}

describe('template raster job', () => {
  it('passes text only through files and keeps filter arguments to fixed names and numbers', () => {
    const props = normalizeTemplateProps('lower_third', 1, {
      text: `50% off: it's "%{pts}" & a\\b`,
      subtitle: "x=1:y=2,drawtext=text='pwn'",
    });
    const layout = layoutTemplate('lower_third', props, { width: 1920, height: 1080 });
    const job = buildTemplateRasterJob(layout, '/out/x.png');
    const filter = job.args[job.args.indexOf('-vf') + 1]!;
    expect(Object.values(job.files)).toEqual([props.text, props.subtitle]);
    expect(filter).not.toContain('pwn');
    expect(filter).not.toContain('%{');
    expect(filter.match(/textfile=line\d\.txt:expansion=none/g)).toHaveLength(2);
    expect(filter).toMatch(/fontfile=font\.ttf/);
    expect(job.args.at(-1)).toBe('/out/x.png');
  });

  it('draws one picture for a title whether or not it moves', () => {
    const key = (props: Record<string, string>) =>
      templateRasterFingerprint({
        templateId: 'lower_third',
        version: 1,
        props: normalizeTemplateProps('lower_third', 1, props),
        width: 640,
        height: 360,
      });
    expect(key({ text: 'A', motion: 'slide_up' })).toBe(key({ text: 'A' }));
    expect(key({ text: 'B' })).not.toBe(key({ text: 'A' }));
  });
});

describe.skipIf(!hasFfmpeg())('template rasterization with FFmpeg', () => {
  let cacheDir: string;
  let manager: MediaProxyManager;

  beforeEach(() => {
    cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-template-cache-'));
    manager = new MediaProxyManager({ cacheDir });
  });
  afterEach(() => {
    manager.cancelAll();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  });

  it('draws all three templates as transparent stage-size PNGs', async () => {
    const review = process.env['KATOR_TEMPLATE_REVIEW_DIR'];
    for (const [width, height] of STAGES) {
      for (const id of Object.keys(SAMPLES) as FixedTemplateId[]) {
        const props = normalizeTemplateProps(id, 1, SAMPLES[id]);
        const { imagePath } = await manager.ensureTemplateRaster({
          templateId: id,
          version: 1,
          props,
          width,
          height,
        });
        expect(readPngHeader(imagePath)).toEqual({ width, height, rgba: true });
        // Outside the layout the PNG is fully transparent; inside the first box it is not.
        expect(pixel(imagePath, 0, height - 1)[3]).toBe(0);
        const box = layoutTemplate(id, props, { width, height }).boxes[0]!;
        const inside = pixel(imagePath, box.x + 1, box.y + 1);
        expect(inside[3]).toBeGreaterThan(100);
        if (review) {
          fs.mkdirSync(review, { recursive: true });
          fs.copyFileSync(
            imagePath,
            path.join(review, `${id}-${String(width)}x${String(height)}.png`),
          );
        }
      }
    }
  }, 60_000);

  it('draws text glyphs, opaque, over a translucent plate', async () => {
    const props = normalizeTemplateProps('editorial_title', 1, { text: 'IIII' });
    const layout = layoutTemplate('editorial_title', props, { width: 640, height: 360 });
    const { imagePath } = await manager.ensureTemplateRaster({
      templateId: 'editorial_title',
      version: 1,
      props,
      width: 640,
      height: 360,
    });
    const band = layout.boxes[0]!;
    const line = layout.lines[0]!;
    // Plate only, at its own opacity (0.6 of 255).
    expect(pixel(imagePath, 2, band.y + 2)[3]).toBeGreaterThanOrEqual(150);
    expect(pixel(imagePath, 2, band.y + 2)[3]).toBeLessThanOrEqual(156);
    // Scan the text row for a chalk-coloured, fully opaque glyph pixel.
    const capMiddle = line.baseline - Math.round(line.size * 0.35);
    let found = false;
    for (let x = 240; x < 400 && !found; x += 1) {
      const [r, g, b, a] = pixel(imagePath, x, capMiddle);
      found = r! > 200 && g! > 200 && b! > 200 && a! > 240;
    }
    expect(found).toBe(true);
  }, 60_000);

  it('reuses the cached PNG and keys it by props, stage and template', async () => {
    const props = normalizeTemplateProps('callout', 1, SAMPLES.callout);
    const base = { templateId: 'callout' as const, version: 1, props, width: 640, height: 360 };
    const first = await manager.ensureTemplateRaster(base);
    const mtime = fs.statSync(first.imagePath).mtimeMs;
    const again = await manager.ensureTemplateRaster(base);
    expect(again).toEqual(first);
    expect(fs.statSync(again.imagePath).mtimeMs).toBe(mtime);

    const keys = new Set([first.key]);
    keys.add(
      (
        await manager.ensureTemplateRaster({
          ...base,
          props: normalizeTemplateProps('callout', 1, { ...SAMPLES.callout, text: 'Other' }),
        })
      ).key,
    );
    keys.add((await manager.ensureTemplateRaster({ ...base, width: 360, height: 640 })).key);
    keys.add(
      (
        await manager.ensureTemplateRaster({
          ...base,
          templateId: 'lower_third',
          props: normalizeTemplateProps('lower_third', 1, { text: 'Water level: 9.2 m' }),
        })
      ).key,
    );
    expect(keys.size).toBe(4);
    const pngs = fs.readdirSync(cacheDir).filter((name) => name.endsWith('.png'));
    expect(pngs).toHaveLength(4);
  }, 60_000);

  it('publishes nothing when cancelled or when the text no longer fits', async () => {
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      manager.ensureTemplateRaster({
        templateId: 'lower_third',
        version: 1,
        props: normalizeTemplateProps('lower_third', 1, SAMPLES.lower_third),
        width: 640,
        height: 360,
        signal: aborted.signal,
      }),
    ).rejects.toThrow();
    await expect(
      manager.ensureTemplateRaster({
        templateId: 'lower_third',
        version: 1,
        props: normalizeTemplateProps('lower_third', 1, { text: 'W'.repeat(40) }),
        width: 640,
        height: 360,
      }),
    ).rejects.toThrow(/does not fit/);
    expect(fs.readdirSync(cacheDir).filter((name) => !name.startsWith('.'))).toEqual([]);
  }, 60_000);
});
