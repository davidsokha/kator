import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, openEditor, test } from './harness.js';

const STYLE = {
  preset: 'outline',
  size: 6.5,
  bottom: 24,
  color: 'FFFFFF',
};

async function ensureSubtitlesOpen(page: Page): Promise<void> {
  const btn = page.getByRole('button', { name: 'Subtitles', exact: true });
  await expect(btn).toBeVisible();
  if ((await btn.getAttribute('aria-pressed')) !== 'true') {
    await btn.click();
  }
  await expect(page.getByRole('textbox', { name: 'Subtitle 1 text' })).toBeVisible();
}

test('locked caption controls disable locked edits, keep selective version switch and unlocked edits, and survive reload', async ({
  page,
  project,
}) => {
  const existingCues = [
    { clipId: 'cap-orig', startMs: 200, endMs: 1200, text: 'សួស្តី', originalText: 'Hello' },
    {
      clipId: 'cap-trans',
      startMs: 1500,
      endMs: 2500,
      text: 'Line two',
      translatedText: 'បន្ទាត់ទីពីរ',
    },
    { clipId: 'cap-plain', startMs: 3000, endMs: 3900, text: 'Editable line' },
  ];
  const baseRev = await project.revision();
  expect(
    await project.postEdit(baseRev, [
      { kind: 'setCaptions', trackId: 't-captions', cues: existingCues, style: STYLE },
    ]),
  ).toBe(200);

  // Fixture setup only: no HTTP/UI route exists to create per-clip caption locks.
  await project.stop();
  const metaPath = path.join(project.projectDir, 'project.json');
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
    locks: { clipId: string; property: string }[];
  };
  meta.locks = [{ clipId: 'cap-orig', property: 'caption' }];
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  await project.start();

  const lockedRev = await project.revision();

  await page.setViewportSize({ width: 1280, height: 800 });
  await openEditor(page);
  await ensureSubtitlesOpen(page);

  // Locked row 1: disabled edit/timing/delete, visible lock state, enabled Go to / Play.
  const row1 = page
    .getByRole('textbox', { name: 'Subtitle 1 text' })
    .locator('xpath=ancestor::li[1]');
  await expect(row1).toHaveAttribute('data-locked', 'true');
  await expect(page.getByRole('textbox', { name: 'Subtitle 1 start' })).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'Subtitle 1 end' })).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'Subtitle 1 text' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Delete subtitle 1' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Go to subtitle 1' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Play subtitle 1' })).toBeEnabled();

  // Clicking Go to subtitle 1 selects/seeks without creating a revision.
  await page.getByRole('button', { name: 'Go to subtitle 1' }).click();
  expect(await project.revision()).toBe(lockedRev);

  // Selective version switch: Original is disabled (affects locked cap-orig), Translated stays enabled (affects only cap-trans).
  const subtitles = page.getByRole('region', { name: 'Subtitles' });
  const versionGroup = subtitles.getByRole('group', { name: 'Subtitle version' });
  await expect(versionGroup.getByRole('button', { name: 'Original' })).toBeDisabled();
  await expect(versionGroup.getByRole('button', { name: 'Translated' })).toBeEnabled();
  await expect(subtitles.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();

  const shots = process.env['KATOR_E2E_SHOTS'];
  if (shots) {
    fs.mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, 'locked-captions-1280x800.png') });
  }

  // Switching to Translated updates only unlocked cap-trans and preserves locked cap-orig unchanged.
  await versionGroup.getByRole('button', { name: 'Translated' }).click();
  await expect(page.getByRole('textbox', { name: 'Subtitle 2 text' })).toHaveValue('បន្ទាត់ទីពីរ');
  await expect(page.getByRole('textbox', { name: 'Subtitle 1 text' })).toHaveValue('សួស្តី');
  const afterSwitchRev = await project.revision();
  expect(afterSwitchRev).not.toBe(lockedRev);

  // Editing unlocked row 3 succeeds cleanly without disturbing locked row 1.
  const text3 = page.getByRole('textbox', { name: 'Subtitle 3 text' });
  await text3.fill('Edited line');
  await text3.blur();
  await expect.poll(() => project.revision()).not.toBe(afterSwitchRev);

  // Verify compact viewport layout keeps the lock indicator inside the row with no extra overflow.
  await page.setViewportSize({ width: 900, height: 670 });
  await row1.scrollIntoViewIfNeeded();
  await expect(row1).toBeVisible();
  const lockFits = await page.evaluate(() => {
    const row = document.querySelector('.kator-cue[data-locked="true"]') as HTMLElement | null;
    const speed = row?.querySelector('.kator-cue__speed') as HTMLElement | null;
    if (!row || !speed) return false;
    return speed.getBoundingClientRect().right <= row.getBoundingClientRect().right + 0.5;
  });
  expect(lockFits).toBe(true);
  if (shots) {
    await page.screenshot({ path: path.join(shots, 'locked-captions-900x670.png') });
  }

  // Reload preserves locked state, selective disablement, metadata, and unlocked edits.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.reload();
  await ensureSubtitlesOpen(page);
  await expect(row1).toHaveAttribute('data-locked', 'true');
  await expect(page.getByRole('textbox', { name: 'Subtitle 1 text' })).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'Subtitle 1 text' })).toHaveValue('សួស្តី');
  await expect(page.getByRole('textbox', { name: 'Subtitle 2 text' })).toHaveValue('បន្ទាត់ទីពីរ');
  await expect(page.getByRole('textbox', { name: 'Subtitle 3 text' })).toHaveValue('Edited line');
  await expect(
    page
      .getByRole('region', { name: 'Subtitles' })
      .getByRole('group', { name: 'Subtitle version' })
      .getByRole('button', { name: 'Original' }),
  ).toBeDisabled();
  await expect(
    page
      .getByRole('region', { name: 'Subtitles' })
      .getByRole('button', { name: 'Import', exact: true }),
  ).toBeDisabled();

  const snap = await project.snapshot();
  const clips = snap.document.tracks.filter((t) => t.id === 't-captions').flatMap((t) => t.clips);
  const byId = new Map(clips.map((c) => [c.id, c]));
  expect(snap.metadata.locks).toEqual([{ clipId: 'cap-orig', property: 'caption' }]);
  expect(byId.get('cap-orig')?.attrs['data-kator-original']).toBe('Hello');
  expect(byId.get('cap-trans')?.attrs['data-kator-original']).toBe('Line two');
});
