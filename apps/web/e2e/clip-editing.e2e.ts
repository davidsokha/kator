import type { Page } from '@playwright/test';
import { expect, openEditor, revisionNumber, test } from './harness.js';

/** Real playback, layout and pointer input for linking, source preview, ripple and speed. */
test.describe('clip editing', () => {
  const playing = (page: Page, selector: string) =>
    page.evaluate((query) => {
      const video = document.querySelector<HTMLVideoElement>(query);
      return video ? { time: video.currentTime, rate: video.playbackRate } : null;
    }, selector);

  test('previews a source, adds it linked, retimes it, picks it in the preview and ripples', async ({
    page,
    project,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditor(page);
    const revision = async () => revisionNumber(await project.revision());
    const start = await revision();
    const clips = page.locator('[data-clip-id]');
    const before = await clips.count();

    // Source preview: plays, and leaves the project alone.
    const card = page.getByRole('option', { name: /bars_a\.mp4/ }).first();
    await card.dblclick();
    const source = page.getByRole('region', { name: /Source preview/ });
    await expect(source).toBeVisible();
    await expect(source.getByRole('button', { name: 'Play source' })).toBeEnabled();
    await page.keyboard.press('Space');
    await expect
      .poll(async () => (await playing(page, '.kator-source-monitor video'))?.time ?? 0)
      .toBeGreaterThan(0.3);
    await page.keyboard.press('Space');
    await expect(source.getByRole('button', { name: 'Play source' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('source.png') });
    expect(await revision()).toBe(start);

    // Added as a linked picture and sound.
    await source.getByRole('button', { name: 'Add to timeline' }).click();
    await expect(clips).toHaveCount(before + 2);
    await page.keyboard.press('Escape');
    await expect(source).toHaveCount(0);
    const added = page.locator('.kator-timeline-track-row--video [data-clip-id]', {
      has: page.locator('[title^="Linked"]'),
    });
    await expect(added).toHaveCount(1);

    // Twice the speed, for both; the preview plays it at that rate.
    await added.click();
    const speed = page.getByRole('textbox', { name: 'Clip speed, percent' });
    await speed.fill('200');
    await speed.press('Enter');
    await expect(page.locator('[title="Plays at 200% speed"]')).toHaveCount(2);
    await page.screenshot({ path: test.info().outputPath('speed.png') });

    await page.locator('.kator-timeline-toolbar__summary').click();
    await speed.blur();
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.getByRole('button', { name: 'Play preview' }).click();
    await expect
      .poll(async () => (await playing(page, '.kator-preview-stage video'))?.rate)
      .toBe(2);
    await page.getByRole('button', { name: 'Pause preview' }).click();

    // Unlink and link again from the keyboard.
    await added.click();
    await page.keyboard.press('l');
    await expect(page.locator('[title^="Linked"]')).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect(page.locator('[title^="Linked"]')).toHaveCount(2);

    // Selecting in the preview.
    await page.keyboard.press('Home');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-clip-id][aria-selected="true"]')).toHaveCount(0);
    await page.locator('.kator-preview-stage').click();
    const picked = page.locator('[data-clip-id][aria-selected="true"]');
    await expect(picked).toHaveCount(1);

    // Ripple delete closes the gap: the next picture starts at zero.
    await page.keyboard.press('Shift+Delete');
    await expect
      .poll(() =>
        page
          .locator('.kator-timeline-track-row--video [data-clip-id]')
          .evaluateAll((items) => Math.min(...items.map((item) => parseFloat(item.style.left)))),
      )
      .toBe(0);
  });
});
