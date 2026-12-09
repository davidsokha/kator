import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  connectionFile,
  copyOfSharedMedia,
  expect,
  newProject,
  openEditor,
  test,
  waitForMediaSettled,
} from './harness.js';

/**
 * Workspace screenshot fixtures (docs/09-ux-ui-guidelines.md §8). Every baseline these cases
 * produce is a candidate until the owner approves it in e2e/baselines.json; a default run never
 * writes or replaces one.
 */
const VIEWPORTS = [
  { name: 'compact', width: 900, height: 670 },
  { name: 'standard', width: 1280, height: 800 },
  { name: 'wide', width: 1920, height: 1080 },
] as const;

/** Removes focus so no focus ring from the setup clicks lands in the screenshot. */
async function blur(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

async function dragBy(page: Page, name: string, dx: number, dy: number): Promise<void> {
  const box = await page.getByRole('separator', { name }).boundingBox();
  if (!box) throw new Error(`No separator ${name}`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}

/** Seeks by clicking the timeline ruler (48 px/s default zoom, 12 px lead). */
async function seekTo(page: Page, seconds: number): Promise<void> {
  const box = await page.locator('.kator-timeline-ruler__lane').boundingBox();
  if (!box) throw new Error('No timeline ruler');
  await page.mouse.click(box.x + 12 + seconds * 48, box.y + box.height / 2);
  await page.mouse.move(0, 0);
}

for (const viewport of VIEWPORTS) {
  test.describe(`workspace ${viewport.name} ${String(viewport.width)}x${String(viewport.height)}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test('empty workspace', async ({ page }) => {
      // No server is running, so the editor has no project to open.
      fs.rmSync(connectionFile(), { force: true });
      await openEditor(page, { expectProject: false });
      await expect(page.getByRole('button', { name: 'Export' })).toBeDisabled();
      await waitForMediaSettled(page);
      await expect(page).toHaveScreenshot(`empty-${viewport.name}.png`);
    });

    test('populated workspace, panels expanded', async ({ page, project }) => {
      await openEditor(page);
      await expect(page.getByRole('button', { name: /on v1/i })).toHaveCount(4);
      expect(await project.revision()).toBe('rev-0001');
      await waitForMediaSettled(page);
      await expect(page).toHaveScreenshot(`populated-${viewport.name}.png`);
    });

    test('populated workspace, panels collapsed', async ({ page, project }) => {
      await openEditor(page);
      await page.getByRole('button', { name: 'Toggle media panel' }).click();
      await page.getByRole('button', { name: 'Toggle inspector and agent panel' }).click();
      await expect(page.getByRole('complementary', { name: 'Media panel' })).toHaveCount(0);
      await blur(page);
      await waitForMediaSettled(page);
      await expect(page).toHaveScreenshot(`collapsed-${viewport.name}.png`);
      // Layout changes are transient workspace state, never project revisions.
      expect(await project.revision()).toBe('rev-0001');
    });

    test('populated workspace, panels resized', async ({ page, project }) => {
      await openEditor(page);
      await dragBy(page, 'Resize media panel', 60, 0);
      await dragBy(page, 'Resize inspector and agent panel', 40, 0);
      await dragBy(page, 'Resize timeline height', 0, -60);
      await blur(page);
      await page.mouse.move(0, 0);
      await waitForMediaSettled(page);
      await expect(page).toHaveScreenshot(`resized-${viewport.name}.png`);
      expect(await project.revision()).toBe('rev-0001');
    });
  });
}

for (const viewport of VIEWPORTS.filter((v) => v.name !== 'wide')) {
  test.describe(`clip states ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test('selected clip', async ({ page, project }) => {
      await openEditor(page);
      const clip = page.getByRole('button', { name: /^bars b on v1/i });
      await clip.click();
      await expect(clip).toHaveAttribute('aria-selected', 'true');
      await blur(page);
      await page.mouse.move(0, 0);
      await waitForMediaSettled(page);
      await expect(page).toHaveScreenshot(`selected-clip-${viewport.name}.png`);
      // Selection is transient workspace state.
      expect(await project.revision()).toBe('rev-0001');
    });

    test('locked track', async ({ page, project }) => {
      await openEditor(page);
      await page.getByRole('button', { name: 'Lock V1' }).click();
      await expect(page.getByRole('button', { name: 'Lock V1' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page.getByRole('button', { name: /^bars a on v1.*, locked$/i })).toBeVisible();
      expect(await project.revision()).toBe('rev-0002');
      await blur(page);
      await page.mouse.move(0, 0);
      await waitForMediaSettled(page);
      await expect(page).toHaveScreenshot(`locked-track-${viewport.name}.png`);
    });

    test('missing media clip', async ({ page }) => {
      // Real behaviour: create the project, remove one linked original, reopen the project.
      // The media is a private synthetic copy, never a user original.
      //
      // Known gap: after reopening, the timeline does not mark the clip "missing media"; that
      // badge only appears for a clip whose asset is not registered at all, which import cannot
      // produce. What the editor shows today is the preview's "Media unavailable" state when the
      // playhead is on the clip, so that is what this fixture captures.
      const mediaDir = copyOfSharedMedia();
      const project = newProject(mediaDir);
      await project.start();
      await project.stop();
      fs.rmSync(path.join(mediaDir, 'bars_b.mp4'));
      await project.start();
      try {
        await openEditor(page);
        await seekTo(page, 5);
        await expect(page.getByText('Media unavailable')).toBeVisible();
        await expect(page.getByRole('button', { name: /^bars b on v1$/i })).toBeVisible();
        await waitForMediaSettled(page);
        await expect(page).toHaveScreenshot(`missing-media-${viewport.name}.png`);
      } finally {
        await project.stop();
      }
    });
  });
}
