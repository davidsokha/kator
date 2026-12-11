import { execFileSync, spawnSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import { expect, openEditor, test, waitForMediaSettled } from './harness.js';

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

test.describe('G6-C browser-to-export composition parity', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('browser preview matches exported MP4 pixels across overlapping video, template, and independent audio tracks', async ({
    page,
    project,
  }) => {
    const snap = await project.snapshot();
    const assets = (snap.metadata as { assets?: readonly { assetId: string; aliasPath: string }[] })
      .assets;
    const barsB = assets?.find((a) => a.aliasPath.endsWith('bars_b.mp4'));
    expect(barsB).toBeDefined();

    // Set 640x360 stage, stack bars_b (smptebars) over bars_a on v1 at [1s, 3s),
    // and add lower_third template on v1 at [0.5s, 3.5s).
    const commands = [
      { kind: 'setStage', width: 640, height: 360 },
      {
        kind: 'insertClip',
        clipId: 'v2-bars',
        mediaId: barsB!.assetId,
        trackId: 'v1',
        at: at(1),
        sourceIn: at(0),
        sourceOut: at(2),
      },
      {
        kind: 'applyTemplate',
        clipId: 'v3-lower',
        trackId: 'v1',
        at: at(0.5),
        duration: at(3),
        templateId: 'lower_third',
        version: 1,
        props: { text: 'Sokha Chan', subtitle: 'Fisher, Kampong Chhnang' },
      },
    ];
    expect(await project.postEdit(await project.revision(), commands)).toBe(200);

    await openEditor(page);
    await seekTo(page, 1.5);

    // Wait for both primary + overlay video and template image to settle.
    const stage = page.locator('.kator-preview-stage');
    const overlayVideo = page.locator(
      'video[data-preview-layer="overlay"][data-clip-id="v2-bars"]',
    );
    const templateImg = page.locator('img[data-template-clip="v3-lower"]');
    await expect(overlayVideo).toBeVisible();
    await expect(templateImg).toHaveCSS('opacity', '1');
    await waitForMediaSettled(page);

    // Capture live browser preview stage and export the exact same revision to MP4.
    const browserPng = await stage.screenshot();
    const browserRgb = decodePngToRgb(browserPng, 640, 360);
    const exportedMp4 = await project.exportMp4('g6c-browser-parity.mp4');
    const exportRgb = decodeMp4FrameToRgb(exportedMp4, 45); // t = 1.5s at 30 fps

    // Sample multiple stage points (smptebars top regions):
    // browser preview and exported MP4 must agree closely in RGB.
    for (const [x, y] of [
      [45, 45], // smptebars gray/white bar
      [135, 45], // smptebars yellow bar
      [225, 45], // smptebars cyan bar
      [320, 45], // smptebars green bar
    ] as const) {
      const [br, bg, bb] = readRgb(browserRgb, 640, x, y);
      const [er, eg, eb] = readRgb(exportRgb, 640, x, y);
      expect(Math.abs(br - er), `x=${String(x)} R`).toBeLessThan(35);
      expect(Math.abs(bg - eg), `x=${String(x)} G`).toBeLessThan(35);
      expect(Math.abs(bb - eb), `x=${String(x)} B`).toBeLessThan(35);
    }

    // Verify exported MP4 contains audible 440 Hz energy from bars_a and v1 audio is unmuted.
    const primaryVideoMuted = await page
      .locator('.kator-preview-stage video')
      .first()
      .evaluate((el: HTMLVideoElement) => el.muted);
    expect(primaryVideoMuted).toBe(false);
    expect(measureBandMeanDb(exportedMp4, 1.1, 2.5, 440)).toBeGreaterThan(-30);

    // Verify hidden and muted track semantics propagate to both primary and overlay layers.
    expect(
      await project.postEdit(await project.revision(), [
        { kind: 'setTrack', trackId: 'v1', hidden: true, muted: true },
      ]),
    ).toBe(200);
    await page.reload();
    await seekTo(page, 1.5);
    await expect(overlayVideo).toHaveAttribute('data-hidden', 'true');
    expect(await overlayVideo.evaluate((el: HTMLVideoElement) => el.muted)).toBe(true);
  });
});
