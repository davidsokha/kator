import path from 'node:path';
import {
  copyOfSharedMedia,
  expect,
  newProject,
  openEditor,
  revisionNumber,
  test,
} from './harness.js';
import { generateSyntheticMedia } from './media.js';

/** The real path: FFmpeg decodes the sound, the server finds the beat, one edit adds the markers. */
test('marks the beats of a music clip, replaces them and undoes in one step', async ({ page }) => {
  const mediaDir = copyOfSharedMedia();
  // A 60 Hz thump every half second (120 BPM) for 80 s: more beats than one edit has commands.
  const thump = 'aevalsrc=0.8*sin(2*PI*60*t)*exp(-25*mod(t\\,0.5)):s=22050:d=80';
  generateSyntheticMedia(path.resolve(mediaDir), [
    { name: 'beat_120.wav', args: ['-f', 'lavfi', '-i', thump, '-c:a', 'pcm_s16le'] },
  ]);
  const project = newProject(mediaDir);
  await project.start();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditor(page);
    await page
      .getByRole('option', { name: /beat_120\.wav/ })
      .first()
      .click();
    await page.getByRole('button', { name: 'Insert beat_120.wav at playhead' }).click();
    const clip = page.getByRole('button', { name: /^beat_120 on / });
    await expect(clip).toBeVisible();
    const revision = async () => revisionNumber(await project.revision());
    const start = await revision();
    const markers = page.locator('[data-marker-id]');
    const add = page.getByRole('button', { name: 'Add markers', exact: true });
    const open = async () => {
      await clip.click({ button: 'right', position: { x: 40, y: 12 } });
      await page.getByRole('menuitem', { name: /Add markers on beats/ }).click();
      await expect(add).toBeEnabled();
    };

    await open();
    await expect(page.getByRole('status').filter({ hasText: 'About 120 BPM.' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('dialog.png') });
    // Editing keys stay off behind the dialog.
    await page.keyboard.press('m');
    expect(await revision()).toBe(start);
    await add.click();
    await expect.poll(() => markers.count()).toBeGreaterThan(150);
    const all = await markers.count();
    expect(await revision()).toBe(start + 1);
    // Zoomed out, most are ticks, and the ruler between the flags still takes a press.
    const flags = page.locator('.kator-timeline-marker__flag');
    await expect(flags).toHaveCount(all);
    await page.screenshot({ path: test.info().outputPath('markers-near.png') });
    await page.getByRole('button', { name: 'Fit timeline to view' }).click();
    await expect.poll(() => flags.count()).toBeLessThan(all / 2);
    await expect(markers).toHaveCount(all);
    await page.screenshot({ path: test.info().outputPath('markers.png') });

    await open();
    await page.getByRole('combobox', { name: 'Add a marker on' }).click();
    await page.getByRole('option', { name: 'Every 4th beat' }).click();
    await expect(page.getByRole('combobox', { name: 'Start on' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('fourth.png') });
    await add.click();
    await expect(markers).toHaveCount(Math.ceil(all / 4));

    await page.keyboard.press('Control+z');
    await expect(markers).toHaveCount(all);
    await page.keyboard.press('Control+z');
    await expect(markers).toHaveCount(0);
    await expect.poll(revision).toBe(start + 4);
    await page.reload();
    await expect(clip).toBeVisible();
    await expect(markers).toHaveCount(0);
  } finally {
    await project.stop();
  }
});
