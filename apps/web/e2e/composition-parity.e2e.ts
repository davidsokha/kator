import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Page } from '@playwright/test';
import { expect, newProject, openEditor, runDir, test, waitForMediaSettled } from './harness.js';

const FPS = 30;
const at = (seconds: number) => ({
  ticks: String(Math.round(seconds * FPS)),
  rateNumerator: FPS,
  rateDenominator: 1,
});

async function seekTo(page: Page, seconds: number): Promise<void> {
  const box = await page.locator('.kator-timeline-ruler__lane').boundingBox();
  if (!box) throw new Error('No timeline ruler');
  await page.mouse.click(box.x + 12 + seconds * 48, box.y + box.height / 2);
  await page.mouse.move(0, 0);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([typeBuf, data])) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function writeTransparentCenterBoxPng(filePath: string, width: number, height: number): void {
  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  const x0 = Math.floor(width * 0.375);
  const x1 = Math.floor(width * 0.625);
  const y0 = Math.floor(height * 0.375);
  const y1 = Math.floor(height * 0.625);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const p = rowStart + 1 + x * 4;
      if (x >= x0 && x < x1 && y >= y0 && y < y1) {
        raw[p] = 255;
        raw[p + 1] = 0;
        raw[p + 2] = 0;
        raw[p + 3] = 255;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(filePath, png);
}

function decodePngToRgb(pngBuffer: Buffer, targetWidth: number, targetHeight: number): Buffer {
  return execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'png_pipe',
      '-i',
      'pipe:0',
      '-vf',
      `scale=${String(targetWidth)}:${String(targetHeight)}:flags=bilinear`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1',
    ],
    { input: pngBuffer, maxBuffer: 32 * 1024 * 1024 },
  );
}

function decodeMp4FrameToRgb(mp4Path: string, frameIndex: number): Buffer {
  return execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      mp4Path,
      '-vf',
      `select=eq(n\\,${String(frameIndex)})`,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1',
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
}

function readRgb(
  buf: Buffer,
  width: number,
  x: number,
  y: number,
): readonly [number, number, number] {
  const offset = (y * width + x) * 3;
  return [buf[offset]!, buf[offset + 1]!, buf[offset + 2]!];
}

function measureBandMeanDb(
  filePath: string,
  startSec: number,
  endSec: number,
  centerHz: number,
): number {
  const proc = spawnSync(
    'ffmpeg',
    [
      '-v',
      'info',
      '-i',
      filePath,
      '-af',
      `atrim=start=${String(startSec)}:end=${String(endSec)},bandpass=f=${String(centerHz)}:w=60,volumedetect`,
      '-f',
      'null',
      '-',
    ],
    { encoding: 'utf8' },
  );
  if (proc.status !== 0) {
    throw new Error(`ffmpeg audio probe failed: ${proc.stderr}`);
  }
  const match = /mean_volume:\s*([-\d.]+)\s*dB/.exec(proc.stderr);
  if (!match?.[1]) {
    throw new Error(`mean_volume missing from ffmpeg output: ${proc.stderr}`);
  }
  return Number(match[1]);
}

function expectRgbMatch(
  browserRgb: Buffer,
  exportRgb: Buffer,
  x: number,
  y: number,
  label: string,
): void {
  const [br, bg, bb] = readRgb(browserRgb, 640, x, y);
  const [er, eg, eb] = readRgb(exportRgb, 640, x, y);
  expect(Math.abs(br - er), `${label} R browser=${String(br)} export=${String(er)}`).toBeLessThan(
    35,
  );
  expect(Math.abs(bg - eg), `${label} G browser=${String(bg)} export=${String(eg)}`).toBeLessThan(
    35,
  );
  expect(Math.abs(bb - eb), `${label} B browser=${String(bb)} export=${String(eb)}`).toBeLessThan(
    35,
  );
}

test.use({
  viewport: { width: 1280, height: 800 },
  launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
});

test.describe('G6-C browser-to-export composition parity', () => {
  test('browser preview matches exported MP4 pixels (overlapping video, transparent PNG, template) and mixes 440+880 Hz audio', async ({
    page,
  }) => {
    const mediaDir = fs.mkdtempSync(path.join(runDir(), 'g6c-media-'));
    const greenVid = path.join(mediaDir, 'green_440.mp4');
    const blueVid = path.join(mediaDir, 'blue.mp4');
    const overlayPng = path.join(mediaDir, 'transparent_box.png');
    const tone880 = path.join(mediaDir, 'tone_880.wav');

    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x00FF00:s=640x360:r=30:d=2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-shortest',
      greenVid,
    ]);
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x0000FF:s=640x360:r=30:d=1',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      blueVid,
    ]);
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:sample_rate=48000:duration=1',
      '-c:a',
      'pcm_s16le',
      tone880,
    ]);
    writeTransparentCenterBoxPng(overlayPng, 640, 360);

    const project = newProject(mediaDir);
    await project.start();
    try {
      const snap = await project.snapshot();
      const assets = (
        snap.metadata as { assets?: readonly { assetId: string; aliasPath: string }[] }
      ).assets!;
      const greenAsset = assets.find((a) => a.aliasPath.endsWith('green_440.mp4'))!;
      const blueAsset = assets.find((a) => a.aliasPath.endsWith('blue.mp4'))!;
      const pngAsset = assets.find((a) => a.aliasPath.endsWith('transparent_box.png'))!;
      const audioAsset = assets.find((a) => a.aliasPath.endsWith('tone_880.wav'))!;

      // Clear auto-placed clips and build the G6-B/G6-C synthetic parity composition:
      // - green_440.mp4 [0, 2s)
      // - blue.mp4 [0.5s, 1.5s) (overlapping green)
      // - transparent_box.png [0, 2s) (red center over green/blue)
      // - lower_third template [0.5s, 1.8s) (stacked above all video/image layers)
      // - tone_880.wav [0.5s, 1.5s) on a1 (mixed with green_440's 440 Hz audio)
      const removeCommands = snap.document.tracks.flatMap((tr) =>
        tr.clips.map((c) => ({ kind: 'removeClip', clipId: c.id })),
      );
      const commands = [
        ...removeCommands,
        { kind: 'setStage', width: 640, height: 360 },
        {
          kind: 'insertClip',
          clipId: 'c-green',
          mediaId: greenAsset.assetId,
          trackId: 'v1',
          at: at(0),
          sourceIn: at(0),
          sourceOut: at(2),
        },
        {
          kind: 'insertClip',
          clipId: 'c-blue',
          mediaId: blueAsset.assetId,
          trackId: 'v1',
          at: at(0.5),
          sourceIn: at(0),
          sourceOut: at(1),
        },
        {
          kind: 'insertClip',
          clipId: 'c-png',
          mediaId: pngAsset.assetId,
          trackId: 'v1',
          at: at(0),
          sourceIn: at(0),
          sourceOut: at(2),
        },
        {
          kind: 'applyTemplate',
          clipId: 'c-tpl',
          trackId: 'v1',
          at: at(0.5),
          duration: at(1.3),
          templateId: 'lower_third',
          version: 1,
          props: { text: 'Sokha Chan', subtitle: 'Fisher, Kampong Chhnang' },
        },
        {
          kind: 'insertClip',
          clipId: 'c-a880',
          mediaId: audioAsset.assetId,
          trackId: 'a1',
          at: at(0.5),
          sourceIn: at(0),
          sourceOut: at(1),
        },
      ];
      expect(await project.postEdit(await project.revision(), commands)).toBe(200);

      await openEditor(page, { expectProject: false });
      const stage = page.locator('.kator-preview-stage');
      await expect(page.getByRole('button', { name: /^c-green on /i })).toBeVisible();
      const exportedMp4 = await project.exportMp4('g6c-full-parity.mp4');

      // 1. Pixel parity at t = 0.25s (frame 7): green corner (20,20), red PNG center (320,180).
      await seekTo(page, 0.25);
      const primaryVideo = stage.locator('video').first();
      await expect
        .poll(() =>
          primaryVideo.evaluate(
            (el: HTMLVideoElement) => Boolean(el.currentSrc) && el.readyState >= 2 && !el.seeking,
          ),
        )
        .toBe(true);
      await waitForMediaSettled(page);
      await expect(page.locator('[data-contact-sheet-overlay="true"]')).toHaveCount(0);
      const rgb025 = decodePngToRgb(await stage.screenshot(), 640, 360);
      const exp025 = decodeMp4FrameToRgb(exportedMp4, 7);
      expectRgbMatch(rgb025, exp025, 20, 20, 't=0.25 corner');
      expectRgbMatch(rgb025, exp025, 320, 180, 't=0.25 center');

      // 2. Pixel parity at t = 1.00s (frame 30): blue corner (20,20), red PNG center (320,180),
      //    and lower_third lime bar stacked ABOVE both video and PNG overlays.
      await seekTo(page, 1.0);
      const blueVideo = page.locator('video[data-preview-layer="overlay"][data-clip-id="c-blue"]');
      const templateImg = page.locator('img[data-template-clip="c-tpl"]');
      await expect(blueVideo).toBeVisible();
      await expect
        .poll(() =>
          blueVideo.evaluate(
            (el: HTMLVideoElement) => Boolean(el.currentSrc) && el.readyState >= 2 && !el.seeking,
          ),
        )
        .toBe(true);
      await expect(templateImg).toHaveCSS('opacity', '1');
      await waitForMediaSettled(page);
      await expect(page.locator('[data-contact-sheet-overlay="true"]')).toHaveCount(0);
      const rgb100 = decodePngToRgb(await stage.screenshot(), 640, 360);
      const exp100 = decodeMp4FrameToRgb(exportedMp4, 30);
      expectRgbMatch(rgb100, exp100, 20, 20, 't=1.00 corner (blue)');
      expectRgbMatch(rgb100, exp100, 320, 180, 't=1.00 center (red PNG)');
      // Template z-index must exceed video/PNG overlay z-index (verified via non-blue template pixels).
      const tplZ = await templateImg.evaluate((el) => Number(getComputedStyle(el).zIndex));
      const pngZ = await page
        .locator('img[data-preview-layer="overlay"][data-clip-id="c-png"]')
        .evaluate((el) => Number(getComputedStyle(el).zIndex));
      expect(tplZ).toBeGreaterThan(pngZ);

      // 3. Pixel parity at t = 1.75s (frame 52): green corner again after c-blue ends.
      await seekTo(page, 1.75);
      await waitForMediaSettled(page);
      await expect(page.locator('[data-contact-sheet-overlay="true"]')).toHaveCount(0);
      const rgb175 = decodePngToRgb(await stage.screenshot(), 640, 360);
      const exp175 = decodeMp4FrameToRgb(exportedMp4, 52);
      expectRgbMatch(rgb175, exp175, 20, 20, 't=1.75 corner (green)');
      expectRgbMatch(rgb175, exp175, 320, 180, 't=1.75 center (red PNG)');

      // 4. Live browser audio mixing measurement (440 Hz from c-green + 880 Hz from c-a880)
      //    during playback at [0.75s, 1.3s), compared against exported MP4 bandpass probes.
      await seekTo(page, 0.75);
      await waitForMediaSettled(page);
      const audioSpectrum = await page.evaluate(async () => {
        const ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 4096;
        const mediaEls = Array.from(
          document.querySelectorAll('.kator-preview-stage video, .kator-preview-stage audio'),
        ) as HTMLMediaElement[];
        for (const el of mediaEls) {
          if (!el.muted) {
            const cap = (
              el as HTMLMediaElement & { captureStream?: () => MediaStream }
            ).captureStream?.();
            if (cap && cap.getAudioTracks().length > 0) {
              const src = ctx.createMediaStreamSource(cap);
              src.connect(analyser);
            }
          }
        }
        await ctx.resume();
        const playBtn = document.querySelector(
          'button[aria-label="Play preview"]',
        ) as HTMLButtonElement;
        playBtn.click();
        await new Promise((r) => setTimeout(r, 450));
        const bins = new Float32Array(analyser.frequencyBinCount);
        analyser.getFloatFrequencyData(bins);
        const binHz = ctx.sampleRate / analyser.fftSize;
        const peakAround = (targetHz: number) => {
          const center = Math.round(targetHz / binHz);
          let best = -Infinity;
          for (
            let i = Math.max(0, center - 2);
            i <= Math.min(bins.length - 1, center + 2);
            i += 1
          ) {
            if (bins[i]! > best) best = bins[i]!;
          }
          return best;
        };
        const db440 = peakAround(440);
        const db880 = peakAround(880);
        const pauseBtn = document.querySelector(
          'button[aria-label="Pause preview"]',
        ) as HTMLButtonElement | null;
        pauseBtn?.click();
        await ctx.close();
        return { db440, db880, mediaCount: mediaEls.length };
      });
      expect(audioSpectrum.mediaCount).toBe(3); // primary green video + blue overlay video + 880 Hz audio
      expect(audioSpectrum.db440).toBeGreaterThan(-55);
      expect(audioSpectrum.db880).toBeGreaterThan(-55);
      expect(measureBandMeanDb(exportedMp4, 0.7, 1.3, 440)).toBeGreaterThan(-30);
      expect(measureBandMeanDb(exportedMp4, 0.7, 1.3, 880)).toBeGreaterThan(-30);
    } finally {
      await project.stop();
      fs.rmSync(mediaDir, { recursive: true, force: true });
    }
  });
});
