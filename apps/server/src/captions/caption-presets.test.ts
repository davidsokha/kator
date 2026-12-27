import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { CAPTION_PRESETS, CAPTION_PRESET_SPECS, TITLE_FONTS } from '@kator/core';
import { afterEach, describe, expect, it } from 'vitest';
import { renderComposition } from '../media-export.js';
import { resolveRuntimeTool } from '../runtime-tools.js';
import {
  CAPTION_FONTS_DIRNAME,
  assertCaptionFilterAvailable,
  buildCaptionAss,
  captionFontSource,
  captionRasterArgs,
  captionRasterAss,
  captionRasterFingerprint,
  writeCaptionScratch,
} from './caption-render.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-caption-presets-'));
  tempDirs.push(dir);
  return dir;
}

describe('caption presets rendering', () => {
  it('generates valid ASS scripts, font pairs, scratch files, and distinct cache keys for all 8 presets', () => {
    const fingerprints = new Set<string>();
    const sampleCue = { clipId: 'c1', startMs: 1000, endMs: 3000, text: 'សួស្តី EP 01' };

    for (const preset of CAPTION_PRESETS) {
      const spec = CAPTION_PRESET_SPECS[preset];
      const khmer = TITLE_FONTS[spec.khmerFont];
      const latin = TITLE_FONTS[spec.latinFont];
      const style = { preset, size: 6.5, bottom: 24, color: 'FFFFFF' };

      const ass = buildCaptionAss({ cues: [sampleCue], style, width: 1080, height: 1920, fps: 25 });
      expect(ass).toContain(`Style: C,${khmer.family},`);
      expect(ass).toContain(`,${spec.outlineColour},${spec.backColour},${khmer.bold ? '1' : '0'},`);
      expect(ass).toContain(`,${String(spec.borderStyle)},`);
      expect(ass).toContain(`\\b${khmer.bold ? '1' : '0'}\\fn${khmer.family}\\fs`);
      expect(ass).toContain(`\\b${latin.bold ? '1' : '0'}\\fn${latin.family}\\fs`);
      if (spec.card) {
        expect(ass).toContain('\\p4');
        expect(ass).toContain('\\blur');
      }
      if (spec.softShadow) {
        expect(ass).toContain('Dialogue: 0,');
        expect(ass).toContain('Dialogue: 1,');
        expect(ass).toContain('Dialogue: 2,');
        expect(ass).toContain('\\blur');
      }

      const source = captionFontSource(preset);
      expect(source.fingerprint).toBe(khmer.sha256);
      expect(fs.existsSync(source.sourcePath)).toBe(true);

      const dir = makeTempDir();
      writeCaptionScratch(dir, ass, preset);
      const written = fs.readdirSync(path.join(dir, CAPTION_FONTS_DIRNAME)).sort();
      expect(written).toEqual([khmer.file, latin.file].sort());

      const fp = captionRasterFingerprint({
        text: sampleCue.text,
        style,
        width: 1080,
        height: 1920,
      });
      expect(fp).toBe(
        captionRasterFingerprint({ text: sampleCue.text, style, width: 1080, height: 1920 }),
      );
      fingerprints.add(fp);
    }

    expect(fingerprints.size).toBe(CAPTION_PRESETS.length);
  });

  it('keeps outline and box ASS style lines identical to the original format', () => {
    const cues = [{ clipId: 'c1', startMs: 0, endMs: 1000, text: 'សួស្តី EP' }];
    const outlineAss = buildCaptionAss({
      cues,
      style: { preset: 'outline', size: 6.5, bottom: 24, color: 'FFFFFF' },
      width: 1080,
      height: 1920,
      fps: 25,
    });
    expect(outlineAss).toMatch(
      /Style: C,Noto Sans Khmer,\d+,&H00FFFFFF,&H00FFFFFF,&H00000000,&H40000000,1,0,0,0,100,100,0,0,1,5,0,2,0,0,0,1/,
    );
    const boxAss = buildCaptionAss({
      cues,
      style: { preset: 'box', size: 6.5, bottom: 24, color: 'FFFFFF' },
      width: 1080,
      height: 1920,
      fps: 25,
    });
    expect(boxAss).toMatch(
      /Style: C,Noto Sans Khmer,\d+,&H00FFFFFF,&H00FFFFFF,&HFF000000,&H40000000,1,0,0,0,100,100,0,0,4,15,0,2,0,0,0,1/,
    );
  });

  it('renders transparent RGBA PNGs for every preset through real FFmpeg libass', async (ctx) => {
    const ffmpegBin = resolveRuntimeTool('ffmpeg');
    try {
      await assertCaptionFilterAvailable(ffmpegBin);
    } catch {
      ctx.skip();
      return;
    }

    for (const preset of CAPTION_PRESETS) {
      const scratch = makeTempDir();
      const input = {
        text: 'សួស្តី EP 01',
        style: { preset, size: 7, bottom: 24, color: 'FFFFFF' },
        width: 540,
        height: 320,
      };
      const outPath = path.join(scratch, `${preset}.png`);
      writeCaptionScratch(scratch, captionRasterAss(input), preset);
      await execFileAsync(ffmpegBin, captionRasterArgs(input, outPath), {
        cwd: scratch,
        timeout: 30_000,
      });
      const png = fs.readFileSync(outPath);
      expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(png.readUInt32BE(16)).toBe(540);
      expect(png.readUInt32BE(20)).toBe(320);
      expect(png[25]).toBe(6); // RGBA color type
      expect(png.length).toBeGreaterThan(500);
    }
  }, 60_000);

  it('refuses to render captions without captionSpec instead of silently using outline fonts', async () => {
    const dir = makeTempDir();
    const style = { preset: 'editorial_serif' as const, size: 7, bottom: 24, color: 'FFFFFF' };
    const captionAss = buildCaptionAss({
      cues: [{ clipId: 'c1', startMs: 0, endMs: 1000, text: 'សួស្តី' }],
      style,
      width: 540,
      height: 320,
      fps: 25,
    });
    await expect(
      renderComposition(
        {
          width: 540,
          height: 320,
          fpsNumerator: 25,
          fpsDenominator: 1,
          totalDurationSec: 1,
          captionAss,
          clips: [],
        },
        path.join(dir, 'out.mp4'),
        { videoEncoder: 'libx264', mode: 'video', threads: 1 },
        {
          ffmpegBin: resolveRuntimeTool('ffmpeg'),
          signal: new AbortController().signal,
          onProgress: () => undefined,
        },
      ),
    ).rejects.toThrow('CAPTION_SPEC_MISSING');
  });
});
