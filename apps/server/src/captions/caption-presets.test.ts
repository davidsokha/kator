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
  layoutCaption,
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

  it('renders optional speaker ID only on amber_pill when supplied and never fabricates one', () => {
    const style = { preset: 'amber_pill' as const, size: 6.5, bottom: 24, color: 'FFFFFF' };
    const withoutSpeaker = buildCaptionAss({
      cues: [{ clipId: 'c1', startMs: 0, endMs: 1000, text: 'សួស្តី' }],
      style,
      width: 1080,
      height: 1920,
      fps: 25,
    });
    const withSpeaker = buildCaptionAss({
      cues: [{ clipId: 'c1', startMs: 0, endMs: 1000, text: 'សួស្តី', speaker: 'សុខា' }],
      style,
      width: 1080,
      height: 1920,
      fps: 25,
    });
    expect(withoutSpeaker).not.toContain('សុខា');
    expect(withSpeaker).toContain('សុខា');
    expect(withSpeaker).toContain('\\an4');
    expect(
      captionRasterFingerprint({ text: 'សួស្តី', speaker: 'សុខា', style, width: 1080, height: 1920 }),
    ).not.toBe(captionRasterFingerprint({ text: 'សួស្តី', style, width: 1080, height: 1920 }));
  });

  it('bounds long 40-char speaker IDs inside safe stage margins without dropping text', () => {
    const longSpeaker = 'អ្នករៀបរាប់រឿងប្រចាំកម្មវិធីពិសេស · Host';
    const ass = buildCaptionAss({
      cues: [{ clipId: 'c1', startMs: 0, endMs: 1000, text: 'សួស្តី', speaker: longSpeaker }],
      style: { preset: 'amber_pill', size: 12, bottom: 20, color: 'FFFFFF' },
      width: 640,
      height: 360,
      fps: 25,
    });
    // Every vector drawing X coordinate (\p4 in eighths of a pixel) stays within 4%..96% of 640.
    const drawLine = ass.split('\n').find((line) => line.startsWith('Dialogue: 1,'))!;
    const coords = [...drawLine.matchAll(/(\d+)\s+(-?\d+)/g)].map((m) => Number(m[1]) / 8);
    expect(coords.length).toBeGreaterThan(4);
    expect(Math.min(...coords)).toBeGreaterThanOrEqual(640 * 0.03);
    expect(Math.max(...coords)).toBeLessThanOrEqual(640 * 0.97);
    expect(ass).toContain('អ្នករៀបរាប់');
    expect(ass).toContain('Host');
  });

  it('keeps portrait 3-line mixed card presets within 5% horizontal safe margins', () => {
    const mixed3 = 'សួស្តីអ្នកទាំងអស់គ្នា!\nWelcome to Kator Studio\nអត្ថបទ 3 ជួរជាមួយ subscripts';
    const longSpeaker = 'អ្នករៀបរាប់រឿងប្រចាំកម្មវិធីពិសេស · Host';
    for (const [preset, speaker] of [
      ['cream_pill', undefined],
      ['amber_pill', longSpeaker],
      ['noir_strip', undefined],
    ] as const) {
      const ass = buildCaptionAss({
        cues: [
          { clipId: 'c1', startMs: 0, endMs: 1000, text: mixed3, ...(speaker ? { speaker } : {}) },
        ],
        style: { preset, size: 6.5, bottom: 24, color: 'FFFFFF' },
        width: 540,
        height: 960,
        fps: 25,
      });
      const drawLine = ass.split('\n').find((line) => line.startsWith('Dialogue: 1,'))!;
      const coords = [...drawLine.matchAll(/(\d+)\s+(-?\d+)/g)].map((m) => Number(m[1]) / 8);
      expect(Math.min(...coords)).toBeGreaterThanOrEqual(540 * 0.05);
      expect(Math.max(...coords)).toBeLessThanOrEqual(540 * 0.95);
    }
  });

  it('matches preview PNG opacity to direct FFmpeg export on bright backgrounds', async (ctx) => {
    const ffmpegBin = resolveRuntimeTool('ffmpeg');
    try {
      await assertCaptionFilterAvailable(ffmpegBin);
    } catch {
      ctx.skip();
      return;
    }

    const width = 540;
    const height = 320;
    const text = 'សួស្តី EP 01\nរឿងនេះល្អណាស់!';
    for (const preset of ['box', 'noir_strip'] as const) {
      const scratch = makeTempDir();
      const input = {
        text,
        style: { preset, size: 7, bottom: 24, color: 'FFFFFF' },
        width,
        height,
      };
      const pngPath = path.join(scratch, `${preset}.png`);
      writeCaptionScratch(scratch, captionRasterAss(input), preset);
      await execFileAsync(ffmpegBin, captionRasterArgs(input, pngPath), {
        cwd: scratch,
        timeout: 30_000,
      });
      const direct = (
        await execFileAsync(
          ffmpegBin,
          [
            '-hide_banner',
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            `color=c=0xFFFFFF:s=${String(width)}x${String(height)},format=rgb24`,
            '-vf',
            'ass=filename=captions.ass:fontsdir=fonts',
            '-frames:v',
            '1',
            '-f',
            'rawvideo',
            '-pix_fmt',
            'rgb24',
            '-',
          ],
          { cwd: scratch, encoding: 'buffer', maxBuffer: 10 * 1024 * 1024 },
        )
      ).stdout;
      const overlaid = (
        await execFileAsync(
          ffmpegBin,
          [
            '-hide_banner',
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            `color=c=0xFFFFFF:s=${String(width)}x${String(height)},format=rgb24`,
            '-i',
            pngPath,
            '-filter_complex',
            '[0:v][1:v]overlay=0:0:format=auto',
            '-frames:v',
            '1',
            '-f',
            'rawvideo',
            '-pix_fmt',
            'rgb24',
            '-',
          ],
          { cwd: scratch, encoding: 'buffer', maxBuffer: 10 * 1024 * 1024 },
        )
      ).stdout;
      let diffSum = 0;
      for (let i = 0; i < direct.length; i++) {
        diffSum += Math.abs(direct[i]! - overlaid[i]!);
      }
      expect(diffSum / direct.length).toBeLessThan(0.1);
    }
  }, 60_000);

  it('keeps amber_pill horizontal padding balanced for Khmer split vowels and long speakers', async (ctx) => {
    const ffmpegBin = resolveRuntimeTool('ffmpeg');
    try {
      await assertCaptionFilterAvailable(ffmpegBin);
    } catch {
      ctx.skip();
      return;
    }

    const cases = [
      {
        text: 'សួស្តី EP 01\nរឿងនេះល្អណាស់!',
        width: 1080,
        height: 1920,
        size: 6.5,
      },
      {
        text: 'សួស្តី',
        speaker: 'អ្នករៀបរាប់រឿងប្រចាំកម្មវិធីពិសេស · Host',
        width: 640,
        height: 360,
        size: 12,
      },
      {
        text: 'ស្ត្រីខ្មែរចេះគ្រប់គ្រងគ្រួសារនិងអភិវឌ្ឍន៍អាជីវកម្មនៅ\nភ្នំពេញ',
        width: 1920,
        height: 1080,
        size: 6.5,
      },
    ] as const;

    for (const c of cases) {
      const scratch = makeTempDir();
      const input = {
        text: c.text,
        ...('speaker' in c ? { speaker: c.speaker } : {}),
        style: { preset: 'amber_pill' as const, size: c.size, bottom: 24, color: 'FFFFFF' },
        width: c.width,
        height: c.height,
      };
      const pngPath = path.join(scratch, 'amber.png');
      writeCaptionScratch(scratch, captionRasterAss(input), 'amber_pill');
      await execFileAsync(ffmpegBin, captionRasterArgs(input, pngPath), {
        cwd: scratch,
        timeout: 30_000,
      });
      const raw = (
        await execFileAsync(
          ffmpegBin,
          ['-hide_banner', '-v', 'error', '-i', pngPath, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
          { encoding: 'buffer', maxBuffer: 40 * 1024 * 1024 },
        )
      ).stdout;
      let cl: number = c.width;
      let cr = -1;
      let ct: number = c.height;
      let cb = -1;
      for (let y = 0; y < c.height; y++) {
        for (let x = 0; x < c.width; x++) {
          const i = (y * c.width + x) * 4;
          if (
            raw[i + 3]! > 235 &&
            Math.abs(raw[i]! - 245) <= 12 &&
            Math.abs(raw[i + 1]! - 166) <= 12 &&
            Math.abs(raw[i + 2]! - 35) <= 12
          ) {
            if (x < cl) cl = x;
            if (x > cr) cr = x;
            if (y < ct) ct = y;
            if (y > cb) cb = y;
          }
        }
      }
      let il: number = c.width;
      let ir = -1;
      let it: number = c.height;
      let ib = -1;
      for (let y = ct; y <= cb; y++) {
        for (let x = cl; x <= cr; x++) {
          const i = (y * c.width + x) * 4;
          if (
            raw[i + 3]! > 200 &&
            (Math.abs(raw[i]! - 245) > 45 ||
              Math.abs(raw[i + 1]! - 166) > 45 ||
              Math.abs(raw[i + 2]! - 35) > 45)
          ) {
            if (x < il) il = x;
            if (x > ir) ir = x;
            if (y < it) it = y;
            if (y > ib) ib = y;
          }
        }
      }
      const leftPad = il - cl;
      const rightPad = cr - ir;
      expect(Math.abs(rightPad - leftPad)).toBeLessThanOrEqual(10);
      expect(cl / c.width).toBeGreaterThanOrEqual(0.05);
      expect((c.width - 1 - cr) / c.width).toBeGreaterThanOrEqual(0.05);
      expect(it - ct).toBeGreaterThanOrEqual(10);
      expect(cb - ib).toBeGreaterThanOrEqual(10);
    }
  }, 60_000);

  it('breaks a vertical transcript cue into three even lines instead of shrinking it', () => {
    // As refined from speech: two lines made for a wide stage.
    const cue = 'ខ្ញុំចង់និយាយថាប្រទេសកម្ពុជាមាន\nវប្បធម៌ដ៏សម្បូរបែបនៅខាងក្រៅកោរពគោលដៅ';
    const style = { preset: 'outline' as const, size: 6.5, bottom: 24, color: 'FFFFFF' };
    const wide = layoutCaption(cue, style, { width: 1920, height: 1080 });
    expect(wide).toEqual({ lines: cue.split('\n'), sizePx: 70 });
    const tall = layoutCaption(cue, style, { width: 1080, height: 1920 });
    expect(tall.sizePx).toBe(70);
    expect(tall.lines).toHaveLength(3);
    expect(tall.lines.join('').replaceAll('\u200B', '')).toBe(cue.replace('\n', ''));
    expect(tall.lines.some((line) => line.includes('កោរព'))).toBe(true);
    const lengths = tall.lines.map((line) => line.length);
    expect(Math.min(...lengths) / Math.max(...lengths)).toBeGreaterThan(0.5);
  });

  it('keeps every character of any caption, on lines that fit', () => {
    const stage = { width: 1080, height: 1920 };
    const style = { preset: 'outline' as const, size: 15, bottom: 24, color: 'FFFFFF' };
    const long = 'ក្នុងសម័យអង្គរព្រះមហាក្សត្រខ្មែរបានកសាងប្រាសាទជាច្រើនដែលមានសារៈសំខាន់'.repeat(3);
    for (const text of [long, 'W'.repeat(120), '- សួស្តី\n- សួស្តីអ្នកទាំងអស់គ្នានៅប្រទេសកម្ពុជា']) {
      const layout = layoutCaption(text, style, stage);
      expect(layout.lines.join('').replaceAll(/[\s\u200B]/g, '')).toBe(text.replaceAll(/\s/g, ''));
      // Roughly: no line may hold more letters than the widest stage line at this size.
      for (const line of layout.lines) {
        expect(layoutCaption(line, { ...style, size: layout.sizePx / 10.8 }, stage).lines).toEqual([
          line,
        ]);
      }
    }
    expect(layoutCaption('- ក\n- ខ', style, stage).lines).toEqual(['- ក', '- ខ']);
  });

  it('draws Khmer lines clear of each other and inside the box panel', async (ctx) => {
    try {
      await assertCaptionFilterAvailable();
    } catch {
      ctx.skip();
      return;
    }
    const draw = async (preset: 'outline' | 'box', text: string) => {
      const input = {
        text,
        style: { preset, size: 12, bottom: 24, color: 'FFFFFF' },
        width: 600,
        height: 600,
      };
      const dir = makeTempDir();
      writeCaptionScratch(dir, captionRasterAss(input), preset);
      const png = path.join(dir, 'out.png');
      await execFileAsync(resolveRuntimeTool('ffmpeg'), captionRasterArgs(input, png), {
        cwd: dir,
      });
      const { stdout } = await execFileAsync(
        resolveRuntimeTool('ffmpeg'),
        ['-v', 'error', '-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
        { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 },
      );
      const rows = (test: (r: number, a: number) => boolean) =>
        Array.from({ length: 600 }, (_, y) =>
          Array.from({ length: 600 }, (_, x) => (y * 600 + x) * 4).some((i) =>
            test(stdout[i]!, stdout[i + 3]!),
          ),
        );
      return { ink: rows((r, a) => r > 200 && a > 200), any: rows((_r, a) => a > 60) };
    };
    // The deepest subscript above the tallest mark: an empty row must remain between the lines.
    const outline = await draw('outline', 'ក្នុង\nខ្ញុំ');
    const first = outline.ink.indexOf(true);
    const last = outline.ink.lastIndexOf(true);
    expect(outline.ink.slice(first, last).includes(false)).toBe(true);

    const box = await draw('box', 'អង្គុយ');
    expect(box.any.lastIndexOf(true) - box.ink.lastIndexOf(true)).toBeGreaterThanOrEqual(8);
  }, 30_000);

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
    const style = { preset: 'noir_strip' as const, size: 7, bottom: 24, color: 'FFFFFF' };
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
