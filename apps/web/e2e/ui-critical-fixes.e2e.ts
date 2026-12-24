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

    // Re-open, enter text, and submit a real edit; focus restores to Add title button.
    await page.getByRole('button', { name: 'Add title' }).click();
    await expect(popover).toBeVisible();
    await popover.getByRole('textbox', { name: 'Title or subtitle text' }).fill('Title Clip');
    await popover.getByRole('button', { name: 'Insert at playhead' }).click();
    await expect(popover).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add title' })).toBeFocused();
    await expect
      .poll(async () => revisionNumber(await project.revision()))
      .toBeGreaterThan(revisionNumber(beforeRev));
  });

  test('F-01 keyboard/focus/resize: Tab, Space, nested Escape, outer Escape, outside click, and pane resize', async ({
    page,
    project: _project,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);

    // Select a clip and start playback so any leaked Space/Escape shortcut is observable.
    const firstClip = page.getByRole('button', { name: /^bars a on v1/i });
    await firstClip.click();
    await expect(firstClip).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: 'Play preview' }).click();
    await expect(page.getByRole('button', { name: 'Pause preview' })).toBeVisible();

    const addTitleBtn = page.getByRole('button', { name: 'Add title' });
    const popover = page.getByRole('dialog', { name: 'Add title' });

    // 1. Keyboard open (Enter on focused Title trigger) moves focus into composer.
    await addTitleBtn.focus();
    await page.keyboard.press('Enter');
    await expect(popover).toBeVisible();
    expect(await popover.evaluate((el) => el.contains(document.activeElement))).toBe(true);

    // 2. Space on focused Style combobox opens Select without pausing playback, and first Escape closes only Select.
    const styleCombo = popover.getByRole('combobox', { name: 'Title or subtitle style' });
    await styleCombo.focus();
    await page.keyboard.press('Space');
    await expect(page.locator('.kator-select-menu[data-open]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pause preview' })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.locator('.kator-select-menu[data-open]')).toHaveCount(0);
    await expect(popover).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pause preview' })).toBeVisible();
    await expect(firstClip).toHaveAttribute('aria-selected', 'true');

    // 3. Outer Escape closes composer, restores focus to Add title button, and does NOT stop playback or clear selection.
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
    await expect(addTitleBtn).toBeFocused();
    await expect(page.getByRole('button', { name: 'Pause preview' })).toBeVisible();
    await expect(firstClip).toHaveAttribute('aria-selected', 'true');

    // 4. Keyboard Tab to Cancel + Space activates Cancel (does not toggle playback) and restores focus to Title button.
    await page.keyboard.press('Enter');
    await expect(popover).toBeVisible();
    const cancelBtn = popover.getByRole('button', { name: 'Cancel' });
    for (let i = 0; i < 8; i += 1) {
      if (await cancelBtn.evaluate((el) => el === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(cancelBtn).toBeFocused();
    await page.keyboard.press('Space');
    await expect(popover).toHaveCount(0);
    await expect(addTitleBtn).toBeFocused();
    await expect(page.getByRole('button', { name: 'Pause preview' })).toBeVisible();

    // 5. Panel resize (keyboard resize on timeline separator) keeps popover anchored to moved Add title button.
    await page.keyboard.press('Enter');
    await expect(popover).toBeVisible();
    const beforeAnchor = await box(addTitleBtn);
    const resizeHandle = page.getByRole('separator', { name: 'Resize timeline height' });
    await resizeHandle.focus();
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press('ArrowUp');
    }
    const afterAnchor = await box(addTitleBtn);
    const afterPopover = await box(popover);
    expect(afterAnchor.y).toBeLessThan(beforeAnchor.y - 30);
    expect(afterPopover.y).toBeGreaterThanOrEqual(0);
    expect(Math.abs(afterPopover.y + afterPopover.height - afterAnchor.y)).toBeLessThanOrEqual(16);

    // 6. Outside pointer click closes composer without yanking focus away from the clicked control.
    const splitBtn = page.getByRole('button', { name: 'Split clip at playhead' });
    await splitBtn.click();
    await expect(popover).toHaveCount(0);
    await expect(splitBtn).toBeFocused();
  });

  test('F-02: Script Table intermediate pane widths keep preview transport unclipped and non-overlapping', async ({
    page,
    project: _project,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);

    // Pick wider zoom label ("200%") to verify no hidden overflow clipping at intermediate pane widths.
    await page.getByRole('combobox', { name: 'Preview zoom' }).click();
    await page.getByRole('option', { name: '200%' }).click();
    await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
    await page.getByRole('button', { name: 'Table' }).click();
    await expect(page.getByRole('button', { name: 'Toggle safe zones' })).toBeVisible();

    for (const width of [900, 960, 1020, 1080, 1140, 1280]) {
      await page.setViewportSize({ width, height: 670 });
      const timecodeBox = await box(page.getByLabel('Playhead timecode'));
      const rightSide = page.locator('.kator-preview-transport__side--right');
      const rightControlsBox = await box(rightSide);
      const transportGroupBox = await box(page.locator('.kator-preview-transport__group'));
      const safeBox = await box(page.getByRole('button', { name: 'Toggle safe zones' }));
      const zoomBox = await box(page.getByRole('combobox', { name: 'Preview zoom' }));
      const muteBox = await box(page.getByRole('button', { name: 'Mute preview' }));

      const overflowCheck = await page.evaluate(() => {
        const left = document.querySelector(
          '.kator-preview-transport__side:not(.kator-preview-transport__side--right)',
        );
        const right = document.querySelector('.kator-preview-transport__side--right');
        return {
          leftClipped: (left?.scrollWidth ?? 0) > (left?.clientWidth ?? 0) + 1,
          rightClipped: (right?.scrollWidth ?? 0) > (right?.clientWidth ?? 0) + 1,
        };
      });

      expect(overflowCheck.leftClipped).toBe(false);
      expect(overflowCheck.rightClipped).toBe(false);
      expect(overlaps(timecodeBox, rightControlsBox)).toBe(false);
      expect(overlaps(timecodeBox, safeBox)).toBe(false);
      expect(overlaps(rightControlsBox, transportGroupBox)).toBe(false);
      expect(overlaps(timecodeBox, transportGroupBox)).toBe(false);
      expect(safeBox.width).toBeGreaterThanOrEqual(20);
      expect(zoomBox.width).toBeGreaterThanOrEqual(40);
      expect(muteBox.width).toBeGreaterThanOrEqual(20);
      expect(rightControlsBox.x + rightControlsBox.width).toBeLessThanOrEqual(width);
    }
  });

  test('F-04: completed Export Open folder CTA stays completely inside the viewport', async ({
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
    const openFolder = dialog.getByRole('button', { name: 'Open folder' });
    await expect(openFolder).toBeVisible();
    const openFolderBox = await box(openFolder);
    expect(openFolderBox.y).toBeGreaterThanOrEqual(0);
    expect(openFolderBox.height).toBeGreaterThanOrEqual(32);
    expect(openFolderBox.y + openFolderBox.height).toBeLessThanOrEqual(670);
  });

  test('F-07: media sidebar at its minimum width keeps its controls unclipped', async ({
    page,
    project: _project,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);

    const divider = await box(page.getByRole('separator', { name: 'Resize sidebar' }));
    await page.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2);
    await page.mouse.down();
    await page.mouse.move(divider.x - 160, divider.y + divider.height / 2, { steps: 8 });
    await page.mouse.up();

    const panel = page.getByRole('complementary', { name: 'Asset library' });
    const panelBox = await box(panel);
    expect(panelBox.width).toBeGreaterThanOrEqual(239);
    expect(panelBox.width).toBeLessThanOrEqual(241);

    const geometry = await page.evaluate(() => {
      const pane = document.querySelector('.kator-sidebar-pane');
      const sidebar = document.querySelector('.kator-workspace-sidebar');
      const mediaPanel = document.querySelector('.kator-side-panel--left');
      return {
        paneWidth: pane?.getBoundingClientRect().width ?? 0,
        sidebarWidth: sidebar?.getBoundingClientRect().width ?? 0,
        panelWidth: mediaPanel?.getBoundingClientRect().width ?? 0,
        panelClipped: (mediaPanel?.scrollWidth ?? 0) > (mediaPanel?.clientWidth ?? 0) + 1,
      };
    });
    expect(geometry.panelWidth).toBeCloseTo(panelBox.width, 0);
    expect(geometry.sidebarWidth).toBeCloseTo(geometry.paneWidth, 0);
    expect(geometry.panelWidth).toBeCloseTo(geometry.paneWidth, 0);
    expect(geometry.panelClipped).toBe(false);

    for (const locator of [
      page.getByRole('button', { name: 'Import media' }),
      page.getByRole('searchbox', { name: 'Search assets' }),
      page.getByRole('button', { name: 'Grid view' }),
      page.getByRole('button', { name: 'List view' }),
    ]) {
      await expect(locator).toBeVisible();
      const rect = await box(locator);
      expect(rect.x).toBeGreaterThanOrEqual(panelBox.x - 0.5);
      expect(rect.x + rect.width).toBeLessThanOrEqual(panelBox.x + panelBox.width + 0.5);
    }
  });

  test('F-08: media grid cards fill the row and stay card-sized while the sidebar resizes', async ({
    page,
    project: _project,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);

    const cards = page.locator('.kator-media-items--grid .kator-media-card');
    const card = cards.first();
    // Cards share the row, and another column is added before they could reach twice their minimum.
    const expectCardSized = async () => {
      const { width } = await box(card);
      expect(width).toBeGreaterThanOrEqual(111.5);
      expect(width).toBeLessThan(2 * 112 + 8);
    };
    await expectCardSized();

    const divider = page.getByRole('separator', { name: 'Resize sidebar' });
    const dragSidebar = async (dx: number) => {
      const rect = await box(divider);
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
      await page.mouse.down();
      await page.mouse.move(rect.x + dx, rect.y + rect.height / 2, { steps: 8 });
      await page.mouse.up();
    };

    await dragSidebar(160);
    await expectCardSized();
    const first = await box(card);
    const second = await box(cards.nth(1));
    expect(second.y).toBeCloseTo(first.y, 0);
    expect(second.x).toBeGreaterThan(first.x + first.width);

    // At its narrowest the sidebar has room for one column.
    await dragSidebar(-220);
    await expectCardSized();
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
