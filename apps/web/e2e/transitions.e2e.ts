import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, openEditor, revisionNumber, test } from './harness.js';

/** The preview's stage as the browser draws it. */
async function stageShot(page: Page): Promise<Buffer> {
  const stage = (await page.locator('.kator-preview-stage').first().boundingBox())!;
  return page.screenshot({ clip: stage });
}

/** One frame of an exported film. */
const exportedFrame = (file: string, seconds: number) =>
  execFileSync('ffmpeg', [
    ...['-v', 'error', '-ss', String(seconds), '-i', file, '-frames:v', '1'],
    ...['-f', 'image2pipe', '-c:v', 'png', '-'],
  ]);

/** How far two pictures are apart: the mean over a grid, and the part of it that clearly differs. */
async function difference(page: Page, a: Buffer, b: Buffer) {
  return page.evaluate(
    async (images) => {
      const [width, height] = [64, 36];
      const [one, two] = await Promise.all(
        images.map(async (data) => {
          const image = await createImageBitmap(await (await fetch(data)).blob());
          const context = new OffscreenCanvas(width, height).getContext('2d')!;
          context.imageSmoothingQuality = 'high';
          context.drawImage(image, 0, 0, width, height);
          return context.getImageData(0, 0, width, height).data;
        }),
      );
      let [sum, off] = [0, 0];
      for (let i = 0; i < one!.length; i += 4) {
        const by =
          (Math.abs(one![i]! - two![i]!) +
            Math.abs(one![i + 1]! - two![i + 1]!) +
            Math.abs(one![i + 2]! - two![i + 2]!)) /
          3;
        sum += by;
        if (by > 60) off += 1;
      }
      return { mean: sum / (width * height), off: off / (width * height) };
    },
    [a, b].map((data) => `data:image/png;base64,${data.toString('base64')}`),
  );
}

test('shows each transition as it is exported', async ({ page, project }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openEditor(page);
  await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
  const revision = async () => revisionNumber(await project.revision());

  // The library puts one at the cut of the selected clip, and says first what it costs.
  await page.getByRole('button', { name: 'Transitions', exact: true }).click();
  const library = page.getByRole('complementary', { name: 'Asset library' });
  await library.getByRole('option', { name: /^Slide/ }).click();
  await expect(library.getByRole('button', { name: 'Apply transition' })).toBeDisabled();
  const second = page.locator('[data-clip-id]').filter({ hasText: 'bars b' }).first();
  await second.click();
  await expect(
    library.getByText(/Not enough trim — shortens by 0\.50 s \(Fade through black does not\)\./),
  ).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('library.png') });

  // The clips meet at 4 s and overlap by half a second.
  const middle = 3.5 + 8 / 30;
  const shots: Buffer[] = [];
  for (const name of ['Slide', 'Push', 'Wipe', 'Circle', 'Zoom']) {
    const before = await revision();
    await second.click();
    const option = library.getByRole('option', { name: new RegExp(`^${name}`) });
    if ((await option.getAttribute('aria-selected')) !== 'true') {
      await option.click();
    }
    await library.getByRole('button', { name: 'Apply transition' }).click();
    await expect.poll(revision).toBe(before + 1);
    await expect(library.getByRole('button', { name: 'Remove transition' })).toBeVisible();
    await page.locator('.kator-timeline-toolbar__summary').click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Home');
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('Shift+ArrowRight');
    for (let i = 0; i < 23; i += 1) await page.keyboard.press('ArrowRight');
    await expect(page.getByText('00:00:03.767').first()).toBeVisible();
    await expect(page.locator('.kator-preview-group')).toHaveCount(2);
    const frame = exportedFrame(
      await project.exportMp4(`${name.toLowerCase()}.mp4`),
      // A little before it, so that rounding cannot pick the next one.
      middle - 0.01,
    );
    fs.writeFileSync(test.info().outputPath(`${name}-export.png`), frame);
    await expect
      .poll(async () => (await difference(page, await stageShot(page), frame)).mean, {
        message: `${name} in the preview and the export`,
      })
      .toBeLessThan(12);
    const shot = await stageShot(page);
    fs.writeFileSync(test.info().outputPath(`${name}-preview.png`), shot);
    expect((await difference(page, shot, frame)).off).toBeLessThan(0.05);
    shots.push(shot);
  }
  // They do not merely all show the same picture.
  for (let i = 1; i < shots.length; i += 1) {
    expect((await difference(page, shots[i - 1]!, shots[i]!)).mean).toBeGreaterThan(5);
  }
});
