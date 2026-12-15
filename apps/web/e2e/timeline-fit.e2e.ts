import { expect, openEditor, revisionNumber, test } from './harness.js';

async function assertRulerFitsWithoutLabelOverlap(page: import('@playwright/test').Page): Promise<{
  readonly scrollWidth: number;
  readonly clientWidth: number;
  readonly labelTexts: string[];
}> {
  const result = await page.evaluate(() => {
    const body = document.querySelector('.kator-timeline-body');
    if (!body) throw new Error('TIMELINE_BODY_MISSING');
    const labels = Array.from(document.querySelectorAll('.kator-timeline-tick__label'))
      .map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          text: el.textContent ?? '',
          left: rect.left,
          right: rect.right,
        };
      })
      .sort((a, b) => a.left - b.left);
    for (let i = 1; i < labels.length; i += 1) {
      if (labels[i]!.left < labels[i - 1]!.right) {
        throw new Error(
          `OVERLAPPING_TICKS:${labels[i - 1]!.text}(${String(labels[i - 1]!.right)})>=${labels[i]!.text}(${String(labels[i]!.left)})`,
        );
      }
    }
    return {
      scrollWidth: body.scrollWidth,
      clientWidth: body.clientWidth,
      labelTexts: labels.map((l) => l.text),
    };
  });
  expect(result.scrollWidth).toBeLessThanOrEqual(result.clientWidth);
  return result;
}

test.describe('timeline fit across durations', () => {
  test('fits short clip, 65-minute episode, and 3-hour composition via toolbar and context menu', async ({
    page,
    project,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);

    const fitButton = page.getByRole('button', { name: 'Fit timeline to view' });
    const resetButton = page.getByRole('button', { name: 'Reset timeline zoom' });

    // 1. Short clip (13 s default composition): fits cleanly, reset restores 48px/s.
    await expect(resetButton).toHaveText('48px/s');
    await fitButton.click();
    await expect(resetButton).not.toHaveText('48px/s');
    const shortClipRight = await page.evaluate(() => {
      const body = document.querySelector('.kator-timeline-body')!.getBoundingClientRect();
      const lastClip = Array.from(document.querySelectorAll('.kator-timeline-clip')).at(-1)!;
      return {
        clipRight: lastClip.getBoundingClientRect().right,
        bodyRight: body.right,
      };
    });
    expect(shortClipRight.clipRight).toBeLessThanOrEqual(shortClipRight.bodyRight);
    await resetButton.click();
    await expect(resetButton).toHaveText('48px/s');

    // 2. 65-minute episode (3,907 s at 30 fps -> move 3 s clip-04 to 3904 s = frame 117120).
    let rev = await project.revision();
    const status65 = await project.postEdit(rev, [
      {
        kind: 'move',
        clipId: 'clip-04',
        trackId: 'v1',
        at: { ticks: '117120', rateNumerator: 30, rateDenominator: 1 },
      },
    ]);
    expect(status65).toBe(200);
    await expect
      .poll(async () => revisionNumber(await project.revision()))
      .toBeGreaterThan(revisionNumber(rev));
    await openEditor(page);

    // Confirm default 48 px/s overflows horizontally, then Fit makes the whole episode fit.
    await expect(page.locator('.kator-timeline-toolbar__summary')).toContainText('01:05:07');
    const beforeFitScroll = await page.evaluate(() => {
      const body = document.querySelector('.kator-timeline-body')!;
      return { scrollWidth: body.scrollWidth, clientWidth: body.clientWidth };
    });
    expect(beforeFitScroll.scrollWidth).toBeGreaterThan(100_000);

    await fitButton.click();
    const epZoomLabel = (await resetButton.textContent()) ?? '';
    expect(epZoomLabel).toMatch(/^0\.\d+px\/s$/);
    const epFit = await assertRulerFitsWithoutLabelOverlap(page);
    expect(epFit.labelTexts).toContain('01:00:00');
    expect(epFit.labelTexts.length).toBeGreaterThanOrEqual(4);
    expect(epFit.labelTexts.length).toBeLessThanOrEqual(16);

    // Context-menu "Fit timeline" produces the exact same zoom after resetting to 48px/s.
    await resetButton.click();
    await expect(resetButton).toHaveText('48px/s');
    await page
      .locator('.kator-timeline-track-lane')
      .first()
      .click({ button: 'right', position: { x: 550, y: 20 } });
    await page.getByRole('menuitem', { name: 'Fit timeline' }).click();
    await expect(resetButton).toHaveText(epZoomLabel);
    await assertRulerFitsWithoutLabelOverlap(page);

    // Seeking on the fitted ruler moves the playhead cleanly inside the composition.
    const ruler = page.locator('.kator-timeline-ruler__lane');
    const rulerBox = (await ruler.boundingBox())!;
    await page.mouse.click(rulerBox.x + rulerBox.width * 0.5, rulerBox.y + rulerBox.height / 2);
    await expect(page.locator('.kator-preview-timecode')).not.toContainText('00:00:00.000');

    // 3. Multi-hour composition (3 hours = 10,800 s -> move clip-04 to 10797 s = frame 323910) at compact viewport.
    await resetButton.click();
    await expect(resetButton).toHaveText('48px/s');
    await page.setViewportSize({ width: 900, height: 670 });
    rev = await project.revision();
    const status3h = await project.postEdit(rev, [
      {
        kind: 'move',
        clipId: 'clip-04',
        trackId: 'v1',
        at: { ticks: '323910', rateNumerator: 30, rateDenominator: 1 },
      },
    ]);
    expect(status3h).toBe(200);
    await openEditor(page);
    await expect(page.locator('.kator-timeline-toolbar__summary')).toContainText('03:00:00');

    await fitButton.click();
    await expect(resetButton).toHaveText(/^0\.\d+px\/s$/);
    const multiFit = await assertRulerFitsWithoutLabelOverlap(page);
    expect(multiFit.labelTexts).toContain('03:00:00');
    expect(multiFit.labelTexts.length).toBeGreaterThanOrEqual(4);
    expect(multiFit.labelTexts.length).toBeLessThanOrEqual(16);
  });
});
