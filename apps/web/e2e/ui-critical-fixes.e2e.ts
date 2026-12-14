import fs from 'node:fs';
import type { Locator } from '@playwright/test';
import { connectionFile, expect, openEditor, revisionNumber, test } from './harness.js';

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width - 0.5 &&
    a.x + a.width > b.x + 0.5 &&
    a.y < b.y + b.height - 0.5 &&
    a.y + a.height > b.y + 0.5
  );
}

async function box(locator: Locator): Promise<Rect> {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('Expected element to have a bounding box');
  return rect;
}

test.describe('PR A.1 critical usability regressions', () => {
  test('F-01: Add Title popover opens unclipped, supports Style selection, and submits', async ({
    page,
    project,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    const beforeRev = await project.revision();

    await page.getByRole('button', { name: 'Add title' }).click();
    const popover = page.getByRole('dialog', { name: 'Add title' });
    await expect(popover).toBeVisible();

    const rect = await box(popover);
    expect(rect.width).toBeGreaterThanOrEqual(260);
    expect(rect.height).toBeGreaterThanOrEqual(160);
    expect(rect.y).toBeGreaterThanOrEqual(0);
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(1280);
    expect(rect.y + rect.height).toBeLessThanOrEqual(800);

    // Selecting a style inside the nested Select must keep the popover open and usable.
    await popover.getByRole('combobox', { name: 'Title or subtitle style' }).click();
    await page.getByRole('option', { name: 'Full-screen title' }).click();
    await expect(popover).toBeVisible();

    // Cancel receives real pointer clicks without being intercepted by the pane above.
    await popover.getByRole('button', { name: 'Cancel' }).click();
    await expect(popover).toHaveCount(0);

    // Re-open, enter text, and submit a real edit.
    await page.getByRole('button', { name: 'Add title' }).click();
    await expect(popover).toBeVisible();
    await popover.getByRole('textbox', { name: 'Title or subtitle text' }).fill('Title Clip');
    await popover.getByRole('button', { name: 'Insert at playhead' }).click();
    await expect(popover).toHaveCount(0);
    await expect
      .poll(async () => revisionNumber(await project.revision()))
      .toBeGreaterThan(revisionNumber(beforeRev));
  });

  test('F-02: compact 900x670 Script Table mode keeps preview transport non-overlapping', async ({
    page,
    project: _project,
  }) => {
    await page.setViewportSize({ width: 900, height: 670 });
    await openEditor(page);

    await page.getByRole('tab', { name: 'Subtitles' }).click();
    await page.getByRole('button', { name: 'Table' }).click();
    await expect(page.getByRole('button', { name: 'Toggle safe zones' })).toBeVisible();

    const timecodeBox = await box(page.getByLabel('Playhead timecode'));
    const rightControlsBox = await box(page.locator('.kator-preview-transport__side--right'));
    const transportGroupBox = await box(page.locator('.kator-preview-transport__group'));
    const safeBox = await box(page.getByRole('button', { name: 'Toggle safe zones' }));

    expect(overlaps(timecodeBox, rightControlsBox)).toBe(false);
    expect(overlaps(timecodeBox, safeBox)).toBe(false);
    expect(overlaps(rightControlsBox, transportGroupBox)).toBe(false);
    expect(overlaps(timecodeBox, transportGroupBox)).toBe(false);
    expect(rightControlsBox.x + rightControlsBox.width).toBeLessThanOrEqual(900);
  });

  test('F-04: completed Export Download CTA stays completely inside the viewport', async ({
    page,
    project: _project,
  }) => {
    await page.setViewportSize({ width: 900, height: 670 });
    await openEditor(page);

    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export MP4' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Custom range' }).click();
    await dialog.getByRole('textbox', { name: 'Start time' }).fill('0:00');
    await dialog.getByRole('textbox', { name: 'End time' }).fill('0:01');
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();

    await expect(dialog.getByText('Exported', { exact: true })).toBeVisible({ timeout: 30000 });
    const downloadLink = dialog.getByRole('link', { name: 'Download' });
    await expect(downloadLink).toBeVisible();
    const downloadBox = await box(downloadLink);
    expect(downloadBox.y).toBeGreaterThanOrEqual(0);
    expect(downloadBox.height).toBeGreaterThanOrEqual(32);
    expect(downloadBox.y + downloadBox.height).toBeLessThanOrEqual(670);
    expect(await downloadLink.getAttribute('href')).toMatch(/download=1/);
  });

  test('F-05: light-mode disconnected KatorMark keeps chalk/lime contrast on the dark stage', async ({
    page,
  }) => {
    fs.rmSync(connectionFile(), { force: true });
    await openEditor(page, { expectProject: false });
    await page.evaluate(() => {
      localStorage.setItem('kator.settings.theme', 'light');
      document.documentElement.dataset['theme'] = 'light';
      document.documentElement.style.colorScheme = 'light';
    });

    const stagePaths = page.locator('.kator-preview-onboarding svg path');
    await expect(stagePaths).toHaveCount(2);
    const stageKFill = await stagePaths.nth(0).evaluate((el) => getComputedStyle(el).fill);
    const stageChevronFill = await stagePaths.nth(1).evaluate((el) => getComputedStyle(el).fill);
    const stageBg = await page
      .locator('.kator-preview-stage')
      .evaluate((el) => getComputedStyle(el).backgroundColor);

    expect(stageBg).toBe('rgb(0, 0, 0)');
    expect(stageKFill).toBe('rgb(240, 242, 233)');
    expect(stageChevronFill).toBe('rgb(211, 239, 141)');

    // Header brand mark in light mode retains dark carbon fill against the light header surface.
    const headerKFill = await page
      .locator('.kator-header-brand svg path')
      .nth(0)
      .evaluate((el) => getComputedStyle(el).fill);
    expect(headerKFill).toBe('rgb(23, 25, 22)');
  });
});
