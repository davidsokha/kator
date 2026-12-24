import { expect, openEditor, revisionNumber, test } from './harness.js';

/** Real files, decoding and placement for the built-in sounds. */
test('plays a built-in sound, places it at the playhead and undoes it', async ({
  page,
  project,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEditor(page);
  await page.getByRole('button', { name: 'Sounds', exact: true }).click();
  await expect(page.locator('[data-sound-id]')).toHaveCount(20);
  await page.screenshot({ path: test.info().outputPath('library.png') });

  // It decodes, plays, and returns to Play by itself when it ends.
  await page.getByRole('button', { name: 'Play Long whoosh' }).click();
  await expect(page.getByRole('button', { name: 'Stop Long whoosh' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play Long whoosh' })).toBeVisible();
  await expect(page.getByText('Kator could not play this sound.')).toHaveCount(0);

  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Shift+ArrowRight');
  const start = revisionNumber(await project.revision());
  await page.getByRole('button', { name: 'Insert Long whoosh at playhead' }).click();
  const clip = page.getByRole('button', { name: /^whoosh-long on a/ });
  await expect(clip).toBeVisible();
  // One revision registers the file, one places it.
  await expect.poll(async () => revisionNumber(await project.revision())).toBe(start + 2);
  // At the playhead, whole; sounds are cut in milliseconds.
  const placed = (await project.snapshot()).document.tracks
    .filter((track) => track.id.startsWith('a'))
    .flatMap((track) => track.clips);
  expect(placed.map((item) => [item.at.ticks, item.sourceOut.ticks])).toEqual([['30', '1496']]);
  await page.screenshot({ path: test.info().outputPath('placed.png') });

  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Control+z');
  await expect(clip).toHaveCount(0);
});
