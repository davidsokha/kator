import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import type { KatorProject } from './harness.js';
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
      // The timeline reaches the bottom of the window: no dead space under the workspace.
      const timeline = await page.locator('.kator-timeline-row').boundingBox();
      expect((timeline?.y ?? 0) + (timeline?.height ?? 0)).toBeGreaterThan(viewport.height - 4);
      await expect(page).toHaveScreenshot(`populated-${viewport.name}.png`);
    });

    test('populated workspace, panels collapsed', async ({ page, project }) => {
      await openEditor(page);
      await page.getByRole('button', { name: 'Toggle sidebar' }).click();
      await page.getByRole('button', { name: 'Toggle inspector panel' }).click();
      await expect(page.getByRole('complementary', { name: 'Asset library' })).toHaveCount(0);
      await blur(page);
      await waitForMediaSettled(page);
      await expect(page).toHaveScreenshot(`collapsed-${viewport.name}.png`);
      // Layout changes are transient workspace state, never project revisions.
      expect(await project.revision()).toBe('rev-0001');
    });

    test('populated workspace, panels resized', async ({ page, project }) => {
      await openEditor(page);
      await dragBy(page, 'Resize sidebar', 60, 0);
      await dragBy(page, 'Resize inspector panel', 40, 0);
      await dragBy(page, 'Resize timeline height', 0, -60);
      await blur(page);
      await page.mouse.move(0, 0);
      await waitForMediaSettled(page);
      // A clipped button is too small a change for the screenshot tolerance to notice.
      const fit = (await page
        .getByRole('toolbar', { name: 'Timeline zoom' })
        .getByRole('button')
        .last()
        .boundingBox())!;
      expect(fit.x + fit.width).toBeLessThanOrEqual(viewport.width);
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
      await expect.poll(() => project.revision()).toBe('rev-0002');
      await blur(page);
      await page.mouse.move(0, 0);
      await waitForMediaSettled(page);
      await expect(page).toHaveScreenshot(`locked-track-${viewport.name}.png`);
    });

    test('missing media clip', async ({ page }) => {
      // Real behaviour: create the project, remove one linked original, reopen the project.
      // The media is a private synthetic copy, never a user original. The server reports the
      // original as unavailable, so the media card, the timeline clip and the preview at the
      // playhead all mark it as missing without trying to play it.
      const mediaDir = copyOfSharedMedia();
      const project = newProject(mediaDir);
      await project.start();
      await project.stop();
      fs.rmSync(path.join(mediaDir, 'bars_b.mp4'));
      await project.start();
      try {
        await openEditor(page);
        await seekTo(page, 5);
        await expect(
          page.getByRole('button', { name: /^bars b on v1, missing media$/i }),
        ).toBeVisible();
        await expect(
          page.getByRole('option', { name: /bars_b\.mp4/ }).getByText('Missing'),
        ).toBeVisible();
        await expect(page.getByText('Missing media', { exact: true }).first()).toBeVisible();
        await waitForMediaSettled(page);
        await expect(page).toHaveScreenshot(`missing-media-${viewport.name}.png`);
      } finally {
        await project.stop();
      }
    });
  });
}

/** Opens the agent panel; with `prompt`, sends it. */
async function openAgent(page: Page, prompt?: string): Promise<void> {
  await page.getByRole('tab', { name: /^Agent/ }).click();
  if (prompt === undefined) return;
  await page.getByRole('textbox', { name: 'Message the agent' }).fill(prompt);
  await page.getByRole('button', { name: 'Send' }).click();
}

async function settleAgent(page: Page, project: KatorProject): Promise<void> {
  await blur(page);
  await page.mouse.move(0, 0);
  await waitForMediaSettled(page);
  // Agent turns never commit edits on their own.
  expect(await project.revision()).toBe('rev-0001');
}

for (const viewport of VIEWPORTS.filter((v) => v.name !== 'wide')) {
  test.describe(`agent panel ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });
    // The running state shows elapsed time; a fixed clock keeps it at zero. It stands at the real
    // time, because media links carry the server's date: with a much older one, the page would
    // renew them without a pause and restart the preview video each time.
    test.beforeEach(async ({ page }) => {
      await page.clock.setFixedTime(new Date());
    });

    test('agent idle', async ({ page, project }) => {
      await openEditor(page);
      await openAgent(page);
      await expect(page.getByRole('textbox', { name: 'Message the agent' })).toBeVisible();
      await settleAgent(page, project);
      await expect(page).toHaveScreenshot(`agent-idle-${viewport.name}.png`);
    });

    test('agent running', async ({ page, project }) => {
      await openEditor(page);
      await openAgent(page, 'hold here while I look');
      // The mock reads the project summary, then holds: one step, still working.
      const log = page.getByRole('log', { name: 'Agent chat' });
      await expect(log.getByText('Working', { exact: true })).toBeVisible();
      await expect(log.getByText('Read the project', { exact: true })).toBeVisible();
      await expect(log.getByRole('status')).toHaveText('Thinking');
      await settleAgent(page, project);
      await expect(page).toHaveScreenshot(`agent-running-${viewport.name}.png`);
    });

    test('agent error', async ({ page, project }) => {
      await openEditor(page);
      await openAgent(page, 'try something unsafe');
      // The refused tool fails the turn, and the reply says so instead of a progress note.
      const log = page.getByRole('log', { name: 'Agent chat' });
      await expect(log.getByText('The agent could not finish.')).toBeVisible({ timeout: 15_000 });
      await expect(log.getByText('Working', { exact: true })).toHaveCount(0);
      await expect(log.getByRole('button', { name: 'Try again' })).toBeVisible();
      await settleAgent(page, project);
      await expect(page).toHaveScreenshot(`agent-error-${viewport.name}.png`);
    });
  });
}
