import { expect, openEditor, revisionNumber, test } from './harness.js';

/** Real layout and input for settings that change over a clip. */
test('zooms a picture over time with keyframes', async ({ page, project }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openEditor(page);
  await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
  const revision = async () => revisionNumber(await project.revision());
  const start = await revision();
  const clip = page.locator('.kator-timeline-track-row--video [data-clip-id]').first();
  await clip.click();
  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Home');
  const width = () =>
    page
      .locator('.kator-preview-stage video')
      .first()
      .evaluate((video) => video.getBoundingClientRect().width);
  const full = await width();

  await page.getByRole('button', { name: 'Add a keyframe: Position and size' }).click();
  await expect.poll(revision).toBe(start + 1);

  // Two seconds later, a new zoom makes the second keyframe.
  for (let step = 0; step < 2; step++) await page.keyboard.press('Shift+ArrowRight');
  const zoom = page.getByRole('slider', { name: 'Zoom', exact: true }).first();
  await zoom.fill('50');
  await zoom.press('Tab');
  await expect.poll(revision).toBe(start + 2);
  await expect(clip.locator('.kator-timeline-clip__keyframe')).toHaveCount(2);
  await expect.poll(async () => (await width()) / full).toBeCloseTo(0.5, 2);
  await page.screenshot({ path: test.info().outputPath('second-keyframe.png') });

  // On the ruler each diamond stands right above the one on the clip, and a click goes there.
  const onRuler = page.locator('.kator-timeline-keyframe');
  await expect(onRuler).toHaveCount(2);
  for (const index of [0, 1]) {
    const middles = await Promise.all(
      [onRuler, clip.locator('.kator-timeline-clip__keyframe')].map(async (marks) => {
        const box = (await marks.nth(index).boundingBox())!;
        return box.x + box.width / 2;
      }),
    );
    expect(Math.abs(middles[0]! - middles[1]!)).toBeLessThan(2.5);
  }
  await onRuler.first().click();
  await expect.poll(async () => (await width()) / full).toBeCloseTo(1, 2);
  await page.screenshot({ path: test.info().outputPath('on-ruler.png') });
  await onRuler.last().click();
  await expect.poll(async () => (await width()) / full).toBeCloseTo(0.5, 2);

  // Between them the picture is between the two sizes, and nothing is saved by looking.
  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(async () => (await width()) / full).toBeLessThan(0.95);
  expect((await width()) / full).toBeGreaterThan(0.55);
  await page.screenshot({ path: test.info().outputPath('between.png') });

  await page.getByRole('button', { name: 'Previous keyframe: Position and size' }).click();
  await expect.poll(async () => (await width()) / full).toBeCloseTo(1, 2);
  expect(await revision()).toBe(start + 2);

  // Undo takes the second one away again.
  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Control+z');
  await expect(clip.locator('.kator-timeline-clip__keyframe')).toHaveCount(1);
});
