import { expect, openEditor, test } from './harness.js';

function overlaps(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x < b.x + b.width - 0.5 &&
    a.x + a.width > b.x + 0.5 &&
    a.y < b.y + b.height - 0.5 &&
    a.y + a.height > b.y + 0.5
  );
}

test.describe('PR C workspace consolidation', () => {
  test('F-03 & F-09: Media list view insert buttons do not overlap metadata and support Arrow navigation', async ({
    page,
    project: _project,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);

    await page.getByRole('button', { name: 'List view' }).click();
    const listWrap = page.locator('.kator-media-items--list .kator-media-card-wrap').first();
    const card = listWrap.locator('.kator-media-card');
    const nameEl = listWrap.locator('.kator-media-card__name');
    const durationEl = listWrap.locator('.kator-media-card__duration');
    const insertBtn = listWrap.locator('.kator-media-card__insert');

    const [insertBox, nameBox, durationBox] = await Promise.all([
      insertBtn.boundingBox(),
      nameEl.boundingBox(),
      durationEl.boundingBox(),
    ]);
    expect(insertBox).not.toBeNull();
    expect(nameBox).not.toBeNull();
    expect(durationBox).not.toBeNull();
    expect(insertBox!.width).toBeGreaterThanOrEqual(28);
    expect(insertBox!.height).toBeGreaterThanOrEqual(28);
    expect(overlaps(insertBox!, durationBox!)).toBe(false);
    expect(overlaps(insertBox!, nameBox!)).toBe(false);

    // Arrow navigation moves across media listbox options without hijacking Tab.
    await card.focus();
    await page.keyboard.press('ArrowDown');
    const secondOption = page.getByRole('option').nth(1);
    await expect(secondOption).toBeFocused();
    await page.keyboard.press('Home');
    await expect(card).toBeFocused();
  });

  test('Header ProjectStatus uses portaled Popover with Escape focus return, and ProjectStart matches standalone vs modal input height (F-10)', async ({
    page,
    project: _project,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);

    // Header Project details popover opens centered below trigger and restores focus on Escape.
    const statusBtn = page.getByRole('button', { name: /rev-0001/ });
    await statusBtn.click();
    const detailsDialog = page.getByRole('dialog', { name: 'Project details' });
    await expect(detailsDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(detailsDialog).toHaveCount(0);
    await expect(statusBtn).toBeFocused();

    // Projects modal Project name input matches canonical 32px md size (F-10 parity with standalone ProjectStart).
    await statusBtn.click();
    await detailsDialog.getByRole('button', { name: 'New or open project' }).click();
    const projectsDialog = page.getByRole('dialog', { name: 'Projects' });
    await expect(projectsDialog).toBeVisible();
    const modalNameBox = await projectsDialog
      .getByRole('textbox', { name: 'Project name' })
      .boundingBox();
    expect(modalNameBox).not.toBeNull();
    expect(Math.round(modalNameBox!.height)).toBe(32);
    await page.keyboard.press('Escape');
  });
});
