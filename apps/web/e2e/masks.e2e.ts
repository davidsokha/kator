import type { Page } from '@playwright/test';
import { expect, openEditor, revisionNumber, test } from './harness.js';

/** How bright a place of the preview is, as the browser really draws it, 0 to 255. */
async function brightness(page: Page, x: number, y: number): Promise<number> {
  const stage = (await page.locator('.kator-preview-stage').first().boundingBox())!;
  const shot = await page.screenshot({
    clip: {
      x: stage.x + stage.width * x - 2,
      y: stage.y + stage.height * y - 2,
      width: 4,
      height: 4,
    },
  });
  return page.evaluate(
    async (data) => {
      const image = await createImageBitmap(await (await fetch(data)).blob());
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, image.width, image.height).data;
      let sum = 0;
      for (let i = 0; i < pixels.length; i += 4)
        sum += pixels[i]! + pixels[i + 1]! + pixels[i + 2]!;
      return sum / ((pixels.length / 4) * 3);
    },
    `data:image/png;base64,${shot.toString('base64')}`,
  );
}

/** Real drawing, layout and input for a clip that is seen through a shape or a text. */
test('shows a clip through a circle that moves, and through a text', async ({ page, project }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openEditor(page);
  await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
  const revision = async () => revisionNumber(await project.revision());
  const start = await revision();
  const screenshot = (name: string) =>
    page.screenshot({ path: test.info().outputPath(`${name}.png`) });
  await page.locator('.kator-timeline-track-row--video [data-clip-id]').first().click();
  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Home');
  const plain = await brightness(page, 0.2, 0.3);

  // A circle hides the corners of the picture.
  await page.getByRole('button', { name: 'Mask', exact: true }).click();
  const kinds = page.getByRole('group', { name: 'Mask shape' });
  await kinds.getByRole('button', { name: 'Circle' }).click();
  await expect.poll(revision).toBe(start + 1);
  await expect(page.locator('mask[data-shape-kind="ellipse"]').first()).toBeAttached();
  await expect.poll(() => brightness(page, 0.2, 0.3)).toBeLessThan(5);
  expect(plain).toBeGreaterThan(20);
  expect(await brightness(page, 0.45, 0.35)).toBeGreaterThan(20);
  await screenshot('circle');

  // It moves with its grip. The picture stays where it is.
  await page.getByRole('button', { name: 'Add a keyframe: Mask' }).click();
  await expect.poll(revision).toBe(start + 2);
  await page.locator('.kator-timeline-toolbar__summary').click();
  for (let step = 0; step < 2; step++) await page.keyboard.press('Shift+ArrowRight');
  const picture = page.locator('.kator-preview-stage video').first();
  const before = await picture.boundingBox();
  const grip = (await page.locator('.kator-transform__grip').boundingBox())!;
  const stage = (await page.locator('.kator-preview-stage').first().boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(stage.x + stage.width * 0.4, stage.y + stage.height * 0.5, { steps: 4 });
  await page.mouse.move(stage.x + stage.width * 0.2, stage.y + stage.height * 0.5, { steps: 4 });
  await screenshot('dragging');
  await page.mouse.up();
  await expect.poll(revision).toBe(start + 3);
  expect(await picture.boundingBox()).toEqual(before);
  await expect.poll(() => brightness(page, 0.2, 0.3)).toBeGreaterThan(20);
  await expect(
    page.locator('.kator-timeline-track-row--video .kator-timeline-clip__keyframe'),
  ).toHaveCount(2);

  // Letters come from the export's renderer.
  await kinds.getByRole('button', { name: 'Text' }).click();
  await expect.poll(revision).toBe(start + 4);
  const text = page.getByRole('textbox', { name: 'Mask text' });
  await text.fill('កម្ពុជា\nKATOR');
  await text.blur();
  await expect.poll(revision).toBe(start + 5);
  await expect(page.locator('mask image').first()).toBeAttached();
  await screenshot('text');

  const soft = page.getByRole('slider', { name: 'Soft edge', exact: true });
  await soft.fill('30');
  await soft.press('Tab');
  await expect.poll(revision).toBe(start + 6);
  await page.getByRole('switch', { name: 'Hide the inside instead' }).click();
  await expect.poll(revision).toBe(start + 7);
  await screenshot('inverted');

  await kinds.getByRole('button', { name: 'None' }).click();
  await expect(page.locator('mask')).toHaveCount(0);
  await expect(page.locator('.kator-timeline-clip__keyframe')).toHaveCount(0);
});

test('lets the hidden part show as far as the mask is open', async ({ page, project }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openEditor(page);
  await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
  const revision = async () => revisionNumber(await project.revision());
  const start = await revision();
  await page.locator('.kator-timeline-track-row--video [data-clip-id]').first().click();
  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Home');
  const plain = await brightness(page, 0.2, 0.3);
  await page.getByRole('button', { name: 'Mask', exact: true }).click();
  await page
    .getByRole('group', { name: 'Mask shape' })
    .getByRole('button', { name: 'Circle' })
    .click();
  await expect.poll(() => brightness(page, 0.2, 0.3)).toBeLessThan(5);
  const open = page.getByRole('slider', { name: 'Show the rest', exact: true });
  for (const [step, part] of [40, 100].entries()) {
    await open.fill(String(part));
    await open.press('Tab');
    await expect.poll(revision).toBe(start + 2 + step);
    await expect
      .poll(async () => Math.abs((await brightness(page, 0.2, 0.3)) - (plain * part) / 100))
      .toBeLessThan(4);
    await page.screenshot({ path: test.info().outputPath(`open-${String(part)}.png`) });
  }
});

test('leaves the mask in place when the picture is flipped or turned', async ({
  page,
  project,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openEditor(page);
  await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
  const revision = async () => revisionNumber(await project.revision());
  const start = await revision();
  await page.locator('.kator-timeline-track-row--video [data-clip-id]').first().click();
  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Home');
  await page.getByRole('button', { name: 'Mask', exact: true }).click();
  await page
    .getByRole('group', { name: 'Mask shape' })
    .getByRole('button', { name: 'Circle' })
    .click();
  await expect.poll(revision).toBe(start + 1);
  const across = page.getByRole('textbox', { name: 'Mask position across, percent' });
  await across.fill('20');
  await across.press('Tab');
  await expect.poll(revision).toBe(start + 2);

  await page.getByRole('button', { name: 'Flip left to right' }).click();
  await expect.poll(revision).toBe(start + 3);
  await expect.poll(() => brightness(page, 0.2, 0.3)).toBeGreaterThan(20);
  expect(await brightness(page, 0.8, 0.3)).toBeLessThan(5);

  // The turned picture is 0.316 of the frame wide, so the circle's middle is at 0.405.
  await page.getByRole('button', { name: 'Rotate 90° clockwise' }).click();
  await expect.poll(revision).toBe(start + 4);
  await expect.poll(() => brightness(page, 0.435, 0.46)).toBeGreaterThan(20);
  expect(await brightness(page, 0.595, 0.46)).toBeLessThan(5);
  expect(await brightness(page, 0.5, 0.2)).toBeLessThan(5);
  await page.screenshot({ path: test.info().outputPath('turned.png') });
});
