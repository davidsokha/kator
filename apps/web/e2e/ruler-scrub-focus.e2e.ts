import { expect, openEditor, test, waitForMediaSettled } from './harness.js';

/**
 * Verifies keyboard focus behavior on real primary pointer scrub of the timeline ruler when a
 * text field had focus, while preserving text-field protection, normal blur/commit semantics,
 * non-primary/modal guards, drag capture, and native range slider arrow stepping.
 */
test('primary ruler scrub exits a focused text field without breaking capture, blur commit, or guards', async ({
  page,
  project,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openEditor(page);
  await waitForMediaSettled(page);

  const clip = page.getByRole('button', { name: /^bars a on v1/i });
  await clip.click();
  const zoomInput = page.getByLabel('Zoom, exact value');
  const ruler = page.locator('.kator-timeline-ruler__lane');
  const timelineBody = page.locator('.kator-timeline-body');
  const scrollBefore = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));

  // 1. Text-field protection before scrub: typing `s` in Zoom input must not split.
  await zoomInput.focus();
  await expect(zoomInput).toBeFocused();
  const revBefore = await project.revision();
  await page.keyboard.press('s');
  await expect(page.getByRole('button', { name: /bars a on v1/i })).toHaveCount(1);
  expect(await project.revision()).toBe(revBefore);

  // Restore clean text value so the unchanged scrub creates zero revisions.
  await zoomInput.fill('100');
  await zoomInput.press('Enter');
  await expect(zoomInput).toBeFocused();
  const revUnchanged = await project.revision();

  // 2. Real primary pointer scrub from unchanged text field:
  //    moves focus to timeline body, does not scroll, drags smoothly, creates zero revisions.
  const box = (await ruler.boundingBox())!;
  const targetX = box.x + 106;
  const targetY = box.y + box.height / 2;
  await page.mouse.move(box.x + 20, targetY);
  await page.mouse.down({ button: 'left' });
  const afterDownTime = (await page.getByLabel('Playhead timecode').textContent())?.trim() ?? '';
  await page.mouse.move(targetX, targetY, { steps: 6 });
  await page.mouse.up({ button: 'left' });

  await expect(zoomInput).not.toBeFocused();
  await expect(timelineBody).toBeFocused();
  expect(await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))).toEqual(
    scrollBefore,
  );
  expect(await project.revision()).toBe(revUnchanged);
  const scrubbedTime = (await page.getByLabel('Playhead timecode').textContent())?.trim() ?? '';
  expect(scrubbedTime).not.toBe('00:00:00.000');
  expect(scrubbedTime).not.toBe(afterDownTime);

  // Convert HH:MM:SS.mmm timecode to exact frame ticks using the authoritative clip timebase.
  const toFrames = (tc: string, rateNum: number, rateDen: number) => {
    const match = /^(\d{2}):(\d{2}):(\d{2})\.(\d{3})$/.exec(tc);
    expect(match, `Unexpected timecode format: ${tc}`).not.toBeNull();
    const seconds =
      Number(match![1]) * 3600 +
      Number(match![2]) * 60 +
      Number(match![3]) +
      Number(match![4]) / 1000;
    return Math.round((seconds * rateNum) / rateDen);
  };

  // 3. Keyboard split (`S`) works immediately at the exact scrubbed frame.
  await page.keyboard.press('s');
  await expect(page.getByRole('button', { name: /bars a on v1/i })).toHaveCount(2);
  const splitClips = (await project.snapshot()).document.tracks
    .flatMap((t) => t.clips)
    .filter((c) => c.tag === 'video' && c.attrs['src']?.toString().includes('bars_a'))
    .sort((a, b) => Number(a.at.ticks) - Number(b.at.ticks));
  expect(splitClips).toHaveLength(2);
  const cutAt = splitClips[1]!.at as {
    ticks: string;
    rateNumerator: number;
    rateDenominator: number;
  };
  const expectedCutFrame = toFrames(scrubbedTime, cutAt.rateNumerator, cutAt.rateDenominator);
  expect(expectedCutFrame).toBeGreaterThan(
    toFrames(afterDownTime, cutAt.rateNumerator, cutAt.rateDenominator),
  );
  expect(Number(cutAt.ticks)).toBe(expectedCutFrame);

  // 4. Non-primary pointerdown guard: handleRulerPointerDown must not move focus to timeline body.
  await zoomInput.focus();
  await expect(zoomInput).toBeFocused();
  await ruler.evaluate((el) => {
    el.dispatchEvent(new PointerEvent('pointerdown', { button: 2, bubbles: true }));
  });
  await expect(zoomInput).toBeFocused();
  await expect(timelineBody).not.toBeFocused();

  // 5. Primary ruler scrub with a pending edited text value commits via normal blur exactly once.
  await page
    .getByRole('button', { name: /bars a on v1/i })
    .first()
    .click();
  await zoomInput.fill('125');
  const revBeforeBlurCommit = await project.revision();
  const countBeforeBlurCommit = Number(revBeforeBlurCommit.replace(/\D+/g, ''));

  await page.mouse.move(box.x + 40, targetY);
  await page.mouse.down({ button: 'left' });
  await page.mouse.up({ button: 'left' });

  await expect(timelineBody).toBeFocused();
  await expect
    .poll(async () => {
      const snap = await project.snapshot();
      const first = snap.document.tracks
        .flatMap((t) => t.clips)
        .find((c) => c.id === splitClips[0]!.id);
      return String(first?.attrs['data-kator-framing'] ?? '');
    })
    .toContain('1.25');
  const revAfterBlurCommit = await project.revision();
  expect(Number(revAfterBlurCommit.replace(/\D+/g, ''))).toBe(countBeforeBlurCommit + 1);

  // 6. Native slider arrow stepping on `Scrub playhead` remains intact.
  const seek = page.getByRole('slider', { name: 'Scrub playhead' });
  await seek.focus();
  await page.keyboard.press('Home');
  await expect(page.getByLabel('Playhead timecode')).toHaveText('00:00:00.000');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByLabel('Playhead timecode')).toHaveText('00:00:00.033');

  // 7. Open modal guard: focus inside an open dialog must not be stolen by ruler pointerdown.
  await page.getByRole('button', { name: 'Settings' }).click();
  const settingsDialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(settingsDialog).toBeVisible();
  const search = settingsDialog.getByRole('searchbox');
  await search.focus();
  await expect(search).toBeFocused();
  await ruler.evaluate((el) => {
    el.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true }));
  });
  await expect(search).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(settingsDialog).toBeHidden();
});
