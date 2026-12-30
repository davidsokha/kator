import fs from 'node:fs';
import path from 'node:path';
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

  test('Header ProjectStatus uses portaled Popover with Escape focus return; switching projects opens the home screen', async ({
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

    // Switching projects goes to the home screen, and the open project is one click away.
    await statusBtn.click();
    await detailsDialog.getByRole('button', { name: 'New or open project' }).click();
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
    await page.getByRole('button', { name: /^Back to/ }).click();
    await expect(statusBtn).toBeVisible();

    // This project was given to the server, not opened here, and is listed all the same.
    await statusBtn.click();
    await detailsDialog.getByRole('button', { name: 'New or open project' }).click();
    const card = page.locator('.kator-start__project');
    await expect(card).toHaveCount(1);
    await expect(card).toHaveAttribute('aria-current', 'true');
    await card.click();
    await expect(statusBtn).toBeVisible();
  });

  test('The project menu renames, duplicates and removes without losing edits or files', async ({
    page,
    project,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    const clips = page.getByRole('button', { name: /on v1/i });
    await page.getByRole('button', { name: /^bars a on v1/i }).click();
    await page.getByLabel('Playhead timecode').waitFor();
    await page.keyboard.press('ArrowRight');
    const before = await clips.count();
    await page.keyboard.press('s');
    await expect(clips).toHaveCount(before + 1);

    await page.getByRole('button', { name: /rev-000/ }).click();
    await page.getByRole('button', { name: 'New or open project' }).click();
    const cards = page.locator('.kator-start__project');
    const choose = async (name: string, action: string) => {
      await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
      await page.getByRole('menuitem', { name: action }).click();
    };

    // The open project: renamed in place, and the split can still be undone.
    await choose('E2E', 'Rename…');
    const field = page.getByRole('textbox', { name: 'Name' });
    await expect(field).toBeFocused();
    await field.fill('វីដេអូ ថ្មី');
    await field.press('Enter');
    await expect(cards.first()).toContainText('វីដេអូ ថ្មី');
    await expect(page.getByRole('button', { name: 'Back to វីដេអូ ថ្មី' })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Actions for វីដេអូ ថ្មី', exact: true }),
    ).toBeFocused();

    await choose('វីដេអូ ថ្មី', 'Duplicate');
    await expect(cards).toHaveCount(2);
    await cards.first().click();
    await expect(clips).toHaveCount(before + 1);
    await page.keyboard.press('Control+z');
    await expect(clips).toHaveCount(before);
    expect((await project.snapshot()).metadata.name).toBe('វីដេអូ ថ្មី');

    // The copy goes off the list; its folder stays.
    await page.getByRole('button', { name: /rev-000/ }).click();
    await page.getByRole('button', { name: 'New or open project' }).click();
    const copy = path.join(path.dirname(project.projectDir), 'projects', 'វីដេអូ ថ្មី copy');
    await choose('វីដេអូ ថ្មី copy', 'Remove from list…');
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await expect(cards).toHaveCount(1);
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeFocused();
    expect(fs.readFileSync(path.join(copy, 'film.html'), 'utf8')).toContain('bars');
  });

  test('PR D: Preview transport uses 28px IconButtons, supports keyboard seek, and Timeline + Track uses DropdownMenu', async ({
    page,
    project: _project,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);

    for (const label of [
      'Jump to start',
      'Step backward one frame',
      'Play preview',
      'Step forward one frame',
      'Jump to end',
    ]) {
      const box = await page.getByRole('button', { name: label }).boundingBox();
      expect(box).not.toBeNull();
      expect(Math.round(box!.width)).toBe(32);
      expect(Math.round(box!.height)).toBe(32);
    }
    const muteBox = await page.getByRole('button', { name: 'Mute preview audio' }).boundingBox();
    expect(muteBox).not.toBeNull();
    expect(Math.round(muteBox!.width)).toBe(28);
    expect(Math.round(muteBox!.height)).toBe(28);

    // Keyboard seek via transport slider updates playhead timecode.
    const slider = page.getByRole('slider', { name: 'Scrub playhead' });
    await slider.focus();
    await page.keyboard.press('ArrowRight');
    const timecode = page.getByLabel('Playhead timecode');
    await expect(timecode).not.toHaveText('00:00:00.000');
    await page.keyboard.press('Home');
    await expect(timecode).toHaveText('00:00:00.000');

    // Timeline + Track opens shared DropdownMenu and lists track options.
    const addTrackBtn = page.getByRole('button', { name: 'Add a track' });
    await addTrackBtn.click();
    await expect(page.getByRole('menuitem', { name: 'Video or picture' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Sound' })).toBeVisible();
    await page.keyboard.press('Escape');

    // F-11: Compact 22x22px track-row toggles maintain >= 2px target spacing without overlap.
    const toggles = page
      .locator('.kator-timeline-track-header__toggles')
      .first()
      .locator('.kator-track-toggle');
    const toggleCount = await toggles.count();
    expect(toggleCount).toBeGreaterThanOrEqual(2);
    const boxes = await Promise.all(
      Array.from({ length: toggleCount }, (_, idx) => toggles.nth(idx).boundingBox()),
    );
    for (let i = 0; i < boxes.length; i += 1) {
      const box = boxes[i]!;
      expect(Math.round(box.width)).toBe(22);
      expect(Math.round(box.height)).toBe(22);
      if (i > 0) {
        expect(box.x - (boxes[i - 1]!.x + boxes[i - 1]!.width)).toBeGreaterThanOrEqual(2);
      }
    }
  });

  test('PR D (F-06 & F-12): Captions panel keeps Khmer Find unclipped and rows accessible with Style and Find open at 1280x800 and 900x670', async ({
    page,
    project: _project,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);

    await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
    await page.getByRole('button', { name: 'Add at playhead' }).click();
    const newText = page.getByRole('textbox', { name: 'New subtitle text' });
    await newText.fill('សួស្តី Hello');
    await page.getByRole('button', { name: 'Add subtitle' }).click();
    await expect(page.getByRole('list', { name: 'Subtitles' }).locator('li')).toHaveCount(1);

    // Open Find and enter mixed Khmer/English text (F-06).
    await page.getByRole('button', { name: 'Find' }).click();
    const findInput = page.getByRole('textbox', { name: 'Find' });
    await findInput.fill('សួស្តី Hello');
    const findMetrics = await findInput.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return {
        height: rect.height,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      };
    });
    expect(findMetrics.height).toBeGreaterThanOrEqual(28);
    expect(findMetrics.scrollHeight).toBeLessThanOrEqual(findMetrics.clientHeight + 1);

    // Both Style and Find open at 1280x800 and 900x670: no horizontal overflow and subtitle row reachable (F-12).
    const styleToggle = page.getByRole('button', { name: 'Style', exact: true });
    await expect(styleToggle).toHaveAttribute('aria-expanded', 'true');
    for (const vp of [
      { width: 1280, height: 800 },
      { width: 900, height: 670 },
    ]) {
      await page.setViewportSize(vp);
      const overflow = await page
        .getByRole('region', { name: 'Subtitles', exact: true })
        .evaluate((el) => ({
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
      const row = page.getByRole('list', { name: 'Subtitles' }).locator('li').first();
      await row.scrollIntoViewIfNeeded();
      await expect(row).toBeVisible();
    }

    // Switching to Table auto-collapses Style; switching back restores Style open.
    const tableBtn = page.getByRole('button', { name: 'Table' });
    await tableBtn.click();
    await expect(styleToggle).toHaveAttribute('aria-expanded', 'false');
    await tableBtn.click();
    await expect(styleToggle).toHaveAttribute('aria-expanded', 'true');
  });
});
