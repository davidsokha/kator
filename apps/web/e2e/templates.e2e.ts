import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, openEditor, test, type KatorProject } from './harness.js';

/**
 * Templates in the real editor against the real server: the preview shows the PNG the server
 * drew for the active revision, at the opacity the playhead gives, above the video on v1.
 *
 * These are functional checks, not visual baselines. With KATOR_TEMPLATE_REVIEW_DIR set, the
 * test also saves preview screenshots there for owner review; nothing is written to the repo.
 *
 * Synthetic project at 30 fps (48 px/s default zoom); its clips on v1 cover 0–13 s.
 */
const PX_PER_SECOND = 48;
const LANE_LEAD_PX = 12;
const FPS = 30;

const at = (seconds: number) => ({
  ticks: String(Math.round(seconds * FPS)),
  rateNumerator: FPS,
  rateDenominator: 1,
});

function template(
  clipId: string,
  templateId: string,
  start: number,
  props: Record<string, string>,
) {
  return {
    kind: 'applyTemplate',
    clipId,
    trackId: 'v1',
    at: at(start),
    duration: at(2),
    templateId,
    version: 1,
    props,
  };
}

async function seek(page: Page, seconds: number): Promise<void> {
  const ruler = page.locator('.kator-timeline-ruler__lane');
  const box = await ruler.boundingBox();
  if (!box) throw new Error('No ruler');
  await page.mouse.click(box.x + LANE_LEAD_PX + seconds * PX_PER_SECOND, box.y + box.height / 2);
}

async function edit(project: KatorProject, commands: readonly unknown[]): Promise<void> {
  expect(await project.postEdit(await project.revision(), commands)).toBe(200);
}

async function saveForReview(page: Page, name: string): Promise<void> {
  const dir = process.env['KATOR_TEMPLATE_REVIEW_DIR'];
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.locator('.kator-preview-stage').screenshot({ path: path.join(dir, `${name}.png`) });
}

test.describe('templates in the preview', () => {
  test('shows each template over the video, fully opaque mid-way and absent outside', async ({
    page,
    project,
  }) => {
    await edit(project, [
      template('title-01', 'editorial_title', 1, {
        text: 'The River Remembers',
        subtitle: 'A short film about Tonle Sap',
      }),
      template('lower-01', 'lower_third', 4, {
        text: 'Sokha Chan',
        subtitle: 'Fisher, Kampong Chhnang',
      }),
      template('callout-01', 'callout', 7, {
        text: 'Water level: 9.2 m',
        subtitle: 'Peak season',
        anchor: 'top_left',
      }),
    ]);
    await openEditor(page);
    const revision = await project.revision();

    for (const [clipId, seconds] of [
      ['title-01', 2],
      ['lower-01', 5],
      ['callout-01', 8],
    ] as const) {
      await seek(page, seconds);
      const img = page.locator(`img[data-template-clip="${clipId}"]`);
      await expect(img).toBeVisible();
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(640);
      await expect(img).toHaveCSS('opacity', '1');
      // The monitor still plays the footage underneath.
      await expect(page.locator('.kator-preview-stage video')).toHaveCount(1);
      await expect(page.locator('img[data-template-clip]')).toHaveCount(1);
      await saveForReview(page, `${clipId}-${revision}`);
    }

    await seek(page, 3.5);
    await expect(page.locator('img[data-template-clip]')).toHaveCount(0);
  });

  test('follows the stage size and hidden tracks', async ({ page, project }) => {
    await edit(project, [
      { kind: 'setStage', width: 360, height: 640 },
      template('lower-01', 'lower_third', 4, {
        text: 'Sokha Chan',
        subtitle: 'Fisher, Kampong Chhnang',
      }),
    ]);
    await openEditor(page);
    await seek(page, 5);
    const img = page.locator('img[data-template-clip="lower-01"]');
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalHeight)).toBe(640);
    await saveForReview(page, 'lower-01-portrait-360x640');

    // Hidden through the editor's own track control, as a user would.
    const before = await project.revision();
    await page.getByRole('button', { name: /^Hide V1$/i }).click();
    await expect.poll(() => project.revision()).not.toBe(before);
    await expect(page.locator('img[data-template-clip]')).toHaveCount(0);
  });
});
