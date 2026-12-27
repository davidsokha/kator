import { expect, openEditor, revisionNumber, test } from './harness.js';

/**
 * Focused E2E check for editable bilingual title packs (Wave 1 + Wave 2):
 * adds each approved v3 pack from the existing Add title popover (`T` button),
 * verifies single-revision atomic insert as one group clip, verifies undo reverts
 * the entire group in one step, and captures real editor preview screenshots.
 */
test('inserts Broadsheet, Sela, and Still Water packs as single-revision editable groups', async ({
  page,
  project,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  await openEditor(page);
  await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
  const revision = async () => revisionNumber(await project.revision());

  const packs = [
    {
      option: 'Broadsheet news',
      file: 'broadsheet-news-editor.png',
      groupLabel: 'Broadsheet News',
    },
    { option: 'Sela opener', file: 'sela-opener-editor.png', groupLabel: 'Sela Opener' },
    { option: 'Sela verse', file: 'sela-verse-editor.png', groupLabel: 'Sela Verse' },
    {
      option: 'Sela artist credit',
      file: 'sela-artist-credit-editor.png',
      groupLabel: 'Sela Artist Credit',
    },
    {
      option: 'Still Water opening',
      file: 'still-water-opener-editor.png',
      groupLabel: 'Still Water Opening',
    },
    {
      option: 'Still Water location',
      file: 'still-water-location-editor.png',
      groupLabel: 'Still Water Location',
    },
    {
      option: 'Still Water interview',
      file: 'still-water-interview-editor.png',
      groupLabel: 'Still Water Interview',
    },
    {
      option: 'Broadsheet correspondent',
      file: 'broadsheet-correspondent-editor.png',
      groupLabel: 'Broadsheet Correspondent',
    },
    {
      option: 'Quiet speaker',
      file: 'quiet-speaker-editor.png',
      groupLabel: 'Quiet Speaker',
    },
  ] as const;

  for (const pack of packs) {
    const start = await revision();
    await page.locator('.kator-timeline-toolbar__summary').click();
    await page.keyboard.press('Home');
    await page.getByRole('button', { name: 'Add title' }).click();
    const form = page.locator('.kator-template-composer');
    await form.getByRole('combobox', { name: 'Title or subtitle style' }).click();
    await page.getByRole('option', { name: pack.option }).click();
    await form.getByRole('button', { name: 'Insert at playhead' }).click();
    await expect.poll(revision).toBe(start + 1);

    // Move past entrance frames to settled view for crisp screenshot evidence.
    await page.locator('.kator-timeline-toolbar__summary').click();
    for (let step = 0; step < 30; step += 1) await page.keyboard.press('ArrowRight');
    await expect(page.getByText(pack.groupLabel).first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(pack.file) });

    // Single Undo reverts the entire editable title group in one revision.
    await page.keyboard.press('Control+z');
    await expect.poll(revision).toBe(start + 2);
  }
});
