import type { Page } from '@playwright/test';
import { expect, openEditor, test, waitForMediaSettled } from './harness.js';

/**
 * Template screenshot fixtures: each of the three templates at a landscape and a portrait
 * stage, as the preview monitor shows the PNG the server drew. Like the workspace fixtures,
 * every file is a candidate until the owner approves it in e2e/baselines.json.
 *
 * The templates sit after the footage (the synthetic clips on v1 end at 13 s), so the stage
 * behind them is empty: the capture shows the template layer alone and does not depend on
 * video decoding. Synthetic project at 30 fps; the timeline is at 48 px/s with a 12 px lead.
 */
const FPS = 30;
const at = (seconds: number) => ({
  ticks: String(Math.round(seconds * FPS)),
  rateNumerator: FPS,
  rateDenominator: 1,
});

const TEMPLATES = [
  {
    clipId: 'title-01',
    templateId: 'editorial_title',
    start: 14,
    props: { text: 'The River Remembers', subtitle: 'A short film about Tonle Sap' },
  },
  {
    clipId: 'lower-01',
    templateId: 'lower_third',
    start: 17,
    props: { text: 'Sokha Chan', subtitle: 'Fisher, Kampong Chhnang' },
  },
  {
    clipId: 'callout-01',
    templateId: 'callout',
    start: 20,
    props: { text: 'Water level: 9.2 m', subtitle: 'Peak season', anchor: 'top_right' },
  },
] as const;

const STAGES = [
  { name: 'landscape', width: 1920, height: 1080 },
  { name: 'portrait', width: 1080, height: 1920 },
] as const;

async function seekTo(page: Page, seconds: number): Promise<void> {
  const box = await page.locator('.kator-timeline-ruler__lane').boundingBox();
  if (!box) throw new Error('No timeline ruler');
  await page.mouse.click(box.x + 12 + seconds * 48, box.y + box.height / 2);
  await page.mouse.move(0, 0);
}

test.describe('template fixtures', () => {
  test.use({ viewport: { width: 1920, height: 1080 } });

  for (const stage of STAGES) {
    test(`three templates on a ${stage.name} stage`, async ({ page, project }) => {
      const commands = [
        { kind: 'setStage', width: stage.width, height: stage.height },
        ...TEMPLATES.map((template) => ({
          kind: 'applyTemplate',
          clipId: template.clipId,
          trackId: 'v1',
          at: at(template.start),
          duration: at(2),
          templateId: template.templateId,
          version: 1,
          props: template.props,
        })),
      ];
      expect(await project.postEdit(await project.revision(), commands)).toBe(200);
      await openEditor(page);

      for (const template of TEMPLATES) {
        // Mid-interval, where the fade gives full opacity.
        await seekTo(page, template.start + 1);
        const img = page.locator(`img[data-template-clip="${template.clipId}"]`);
        await expect(img).toHaveCSS('opacity', '1');
        await expect
          .poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth))
          .toBe(stage.width);
        await expect(page.locator('.kator-preview-template-status')).toHaveCount(0);
        await waitForMediaSettled(page);
        await expect(page.locator('.kator-preview-stage')).toHaveScreenshot(
          `${template.clipId}-${stage.name}.png`,
        );
      }
    });
  }
});
