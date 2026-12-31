import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, newProject, openEditor, runDir, test, waitForMediaSettled } from './harness.js';

const SIZE = 90;

/** The stage as the browser draws it, small and grey, so that only shapes and places count. */
async function stagePicture(page: Page): Promise<Buffer> {
  const png = await page.locator('.kator-preview-stage').screenshot();
  return execFileSync(
    'ffmpeg',
    [
      ...['-v', 'error', '-f', 'png_pipe', '-i', 'pipe:0'],
      ...['-vf', `scale=${String(SIZE)}:${String(SIZE)}:flags=area,format=gray`],
      ...['-frames:v', '1', '-f', 'rawvideo', 'pipe:1'],
    ],
    { input: png },
  );
}

const difference = (a: Buffer, b: Buffer) =>
  a.reduce((sum, value, index) => sum + Math.abs(value - b[index]!), 0) / a.length;

/** The small pictures shown in a drag are 16:9 with bars, whatever the shape of the video is. */
for (const [shape, width, height] of [
  ['upright', 360, 640],
  ['square', 480, 480],
  ['wide', 640, 360],
] as const) {
  test(`dragging the playhead over an ${shape} video keeps its shape`, async ({ page }) => {
    const media = fs.mkdtempSync(path.join(runDir(), 'scrub-shape-'));
    const size = `${String(width)}x${String(height)}`;
    // A still picture, so the time at which the small one was taken makes no difference.
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=0x404040:s=${size}:r=30:d=8`],
      '-vf',
      [
        'drawbox=x=0:y=0:w=iw/2:h=ih/2:color=white:t=fill',
        'drawbox=x=iw*0.6:y=ih*0.6:w=iw*0.3:h=ih*0.3:color=0xb0b0b0:t=fill',
      ].join(','),
      ...['-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', path.join(media, 'shape.mp4')],
    ]);
    const project = newProject(media);
    await project.start();
    try {
      await page.addInitScript(() => {
        window.localStorage.setItem('kator.previewProxyMode', 'proxy');
      });
      const sheet = page.waitForResponse((res) => /contact-sheet/.test(res.url()) && res.ok());
      await openEditor(page, { expectProject: false });
      await waitForMediaSettled(page);
      await sheet;
      const clip = (await page.locator('.kator-timeline-clip').first().boundingBox())!;
      const ruler = (await page.locator('.kator-timeline-ruler__lane').boundingBox())!;
      const y = ruler.y + ruler.height / 2;
      const hideLabel = '[data-contact-sheet-overlay] > span { visibility: hidden; }';
      await page.addStyleTag({ content: hideLabel });
      await page.mouse.move(clip.x + 10, y);
      await page.mouse.down();
      const small = page.locator('[data-contact-sheet-overlay]');
      await expect(async () => {
        await page.mouse.move(clip.x + 40, y, { steps: 3 });
        await page.mouse.move(clip.x + 60, y, { steps: 3 });
        await expect(small).toBeVisible({ timeout: 200 });
      }).toPass();
      const dragged = await stagePicture(page);
      await page.screenshot({ path: test.info().outputPath('dragged.png') });
      await page.mouse.up();
      await expect(small).toHaveCount(0);
      const still = await stagePicture(page);
      expect(difference(dragged, still)).toBeLessThan(5);
    } finally {
      await project.stop();
    }
  });
}

/** Until the next clip has a picture, the last small one stays, in the shape of its own clip. */
test('dragging on to a clip of another shape does not stretch the last picture', async ({
  page,
}) => {
  const media = fs.mkdtempSync(path.join(runDir(), 'scrub-shapes-'));
  for (const [name, size] of [
    ['a-upright.mp4', '360x640'],
    ['b-wide.mp4', '640x360'],
  ] as const) {
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=${size}:r=30:d=4`],
      ...['-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', path.join(media, name)],
    ]);
  }
  const project = newProject(media);
  await project.start();
  try {
    const { metadata, document } = await project.snapshot();
    const wide = metadata.assets.find(({ aliasPath }) => aliasPath.includes('b-wide'))!.assetId;
    const clips = document.tracks.flatMap((track) => track.clips);
    expect(clips).toHaveLength(2);
    await page.addInitScript(() => {
      window.localStorage.setItem('kator.previewProxyMode', 'proxy');
    });
    await page.route('**/proxy-prepare', async (route) => {
      // Never answered: the next clip stays without a picture.
      if (!route.request().postData()?.includes(wide)) await route.continue();
    });
    const sheet = page.waitForResponse((res) => /contact-sheet/.test(res.url()) && res.ok());
    await openEditor(page, { expectProject: false });
    await waitForMediaSettled(page);
    await sheet;
    const boxes = page.locator('.kator-timeline-clip');
    const [first, second] = [
      (await boxes.nth(0).boundingBox())!,
      (await boxes.nth(1).boundingBox())!,
    ];
    const ruler = (await page.locator('.kator-timeline-ruler__lane').boundingBox())!;
    const y = ruler.y + ruler.height / 2;
    const small = page.locator('[data-contact-sheet-overlay]');
    const place = () =>
      small.locator('> div').evaluate(({ style }) => [style.left, style.width, style.height]);
    await page.mouse.move(first.x + 10, y);
    await page.mouse.down();
    await expect(async () => {
      await page.mouse.move(first.x + 20, y, { steps: 2 });
      await page.mouse.move(first.x + 30, y, { steps: 2 });
      await expect(small).toBeVisible({ timeout: 200 });
    }).toPass();
    const before = await place();
    await page.mouse.move(second.x + 20, y, { steps: 6 });
    await expect(page.locator('[data-contact-sheet-overlay][data-stale]')).toBeAttached();
    expect(await place()).toEqual(before);
    await page.mouse.up();
  } finally {
    await project.stop();
  }
});
