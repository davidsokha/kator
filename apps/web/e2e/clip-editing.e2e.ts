import type { Page } from '@playwright/test';
import { expect, openEditor, revisionNumber, test } from './harness.js';

/** Real playback, layout and pointer input for linking, source preview, ripple and speed. */
test.describe('clip editing', () => {
  const playing = (page: Page, selector: string) =>
    page.evaluate((query) => {
      const video = document.querySelector<HTMLVideoElement>(query);
      return video ? { time: video.currentTime, rate: video.playbackRate } : null;
    }, selector);

  test('previews a source, adds it linked, retimes it, picks it in the preview and ripples', async ({
    page,
    project,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditor(page);
    const revision = async () => revisionNumber(await project.revision());
    const start = await revision();
    const clips = page.locator('[data-clip-id]');
    const before = await clips.count();

    // Source preview: plays, and leaves the project alone.
    const card = page.getByRole('option', { name: /bars_a\.mp4/ }).first();
    await card.dblclick();
    const source = page.getByRole('region', { name: /Source preview/ });
    await expect(source).toBeVisible();
    await expect(source.getByRole('button', { name: 'Play source' })).toBeEnabled();
    await page.keyboard.press('Space');
    await expect
      .poll(async () => (await playing(page, '.kator-source-monitor video'))?.time ?? 0)
      .toBeGreaterThan(0.3);
    await page.keyboard.press('Space');
    await expect(source.getByRole('button', { name: 'Play source' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('source.png') });
    expect(await revision()).toBe(start);

    // Added as a linked picture and sound.
    await source.getByRole('button', { name: 'Add to timeline' }).click();
    await expect(clips).toHaveCount(before + 2);
    await page.keyboard.press('Escape');
    await expect(source).toHaveCount(0);
    const added = page.locator('.kator-timeline-track-row--video [data-clip-id]', {
      has: page.locator('[title^="Linked"]'),
    });
    await expect(added).toHaveCount(1);

    // Twice the speed, for both; the preview plays it at that rate.
    await added.click();
    const speed = page.getByRole('textbox', { name: 'Clip speed, percent' });
    await speed.fill('200');
    await speed.press('Enter');
    await expect(page.locator('[title="Plays at 200% speed"]')).toHaveCount(2);
    await page.screenshot({ path: test.info().outputPath('speed.png') });

    await page.locator('.kator-timeline-toolbar__summary').click();
    await speed.blur();
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.getByRole('button', { name: 'Play preview' }).click();
    await expect
      .poll(async () => (await playing(page, '.kator-preview-stage video'))?.rate)
      .toBe(2);
    await page.getByRole('button', { name: 'Pause preview' }).click();

    // Unlink and link again from the keyboard.
    await added.click();
    await page.keyboard.press('Shift+L');
    await expect(page.locator('[title^="Linked"]')).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect(page.locator('[title^="Linked"]')).toHaveCount(2);

    // Selecting in the preview.
    await page.keyboard.press('Home');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-clip-id][aria-selected="true"]')).toHaveCount(0);
    await page.locator('.kator-preview-stage').click();
    const picked = page.locator('[data-clip-id][aria-selected="true"]');
    await expect(picked).toHaveCount(1);

    // Ripple delete closes the gap: the next picture starts at zero.
    await page.keyboard.press('Shift+Delete');
    await expect
      .poll(() =>
        page
          .locator('.kator-timeline-track-row--video [data-clip-id]')
          .evaluateAll((items) => Math.min(...items.map((item) => parseFloat(item.style.left)))),
      )
      .toBe(0);
  });

  test('marks a part of a source, copies, moves a group and ripple trims', async ({
    page,
    project,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditor(page);
    const revision = async () => revisionNumber(await project.revision());
    const start = await revision();
    const clips = page.locator('[data-clip-id]');
    const selected = page.locator('[data-clip-id][aria-selected="true"]');
    const before = await clips.count();
    await page.keyboard.press('End');

    // One second of the source, marked with the keys.
    await page
      .getByRole('option', { name: /bars_a\.mp4/ })
      .first()
      .dblclick();
    const source = page.getByRole('region', { name: /Source preview/ });
    await expect(source.getByRole('button', { name: 'Play source' })).toBeEnabled();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('i');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('o');
    await expect(source.getByRole('group', { name: 'Marked part' })).toContainText('00:00:01.000');

    // Playback stops at the mark, on its last frame.
    await page.keyboard.press('Space');
    await page.keyboard.press('Space');
    await page.keyboard.press('Home');
    await page.keyboard.press('Space');
    await expect(source.getByRole('button', { name: 'Pause source' })).toBeVisible();
    await expect(source.getByRole('button', { name: 'Play source' })).toBeVisible({
      timeout: 8000,
    });
    const stopped = (await playing(page, '.kator-source-monitor video'))!.time;
    expect(stopped).toBeGreaterThan(1.8);
    expect(stopped).toBeLessThan(2);
    await page.screenshot({ path: test.info().outputPath('marks.png') });
    expect(await revision()).toBe(start);

    await page.keyboard.press('Shift+I');
    await expect(clips).toHaveCount(before + 2);
    await page.keyboard.press('Escape');

    // Copy, then paste twice: each paste continues after the last.
    const added = page.locator('.kator-timeline-track-row--video [data-clip-id]', {
      has: page.locator('[title^="Linked"]'),
    });
    await added.click();
    const copiedAt = await revision();
    await page.keyboard.press('Control+c');
    await page.keyboard.press('End');
    await page.keyboard.press('Control+v');
    await expect(clips).toHaveCount(before + 4);
    await expect(selected).toHaveCount(2);
    await page.keyboard.press('Control+v');
    await expect(clips).toHaveCount(before + 6);
    await expect(selected).toHaveCount(2);
    expect(await revision()).toBe(copiedAt + 2);
    await expect(page.locator('.kator-timeline-track-row--video')).toHaveCount(1);
    await page.screenshot({ path: test.info().outputPath('pasted.png') });

    const lefts = () =>
      page
        .locator('.kator-timeline-track-row--video [data-clip-id]')
        .evaluateAll((items) =>
          items.map((item) => item.getBoundingClientRect().left).sort((a, b) => a - b),
        );
    const box = async (locator: ReturnType<Page['locator']>) => (await locator.boundingBox())!;

    // The last two pictures move together, and are drawn moving before the drop.
    const last = added.nth(2);
    await added.nth(1).click();
    await last.click({ modifiers: ['Control'] });
    const from = await box(last);
    const other = await box(added.nth(1));
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 60, from.y + from.height / 2, { steps: 5 });
    await expect.poll(async () => (await box(added.nth(1))).x).toBeGreaterThan(other.x + 40);
    await page.screenshot({ path: test.info().outputPath('group-drag.png') });
    const beforeDrop = await revision();
    await page.mouse.up();
    await expect.poll(revision).toBe(beforeDrop + 1);
    expect((await box(last)).x - (await box(added.nth(1))).x).toBeCloseTo(from.x - other.x, 0);

    // Ripple trim: the clips behind follow the dragged edge, before and after the drop.
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Ripple trim' }).click();
    const positions = await lefts();
    const second = await box(added.nth(1));
    await page.mouse.move(second.x + second.width - 3, second.y + second.height / 2);
    await page.mouse.down();
    await page.mouse.move(second.x + second.width - 33, second.y + second.height / 2, { steps: 5 });
    await expect.poll(async () => (await lefts()).at(-1)!).toBeLessThan(positions.at(-1)! - 15);
    await page.screenshot({ path: test.info().outputPath('ripple-trim.png') });
    await page.mouse.up();
    await expect.poll(revision).toBe(beforeDrop + 2);
    expect((await lefts()).at(-1)!).toBeLessThan(positions.at(-1)! - 15);
  });

  test('aligns a smaller picture to the frame edges', async ({ page, project }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditor(page);
    // The preview is prepared after the editor opens.
    await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
    await page.locator('[data-clip-id]').first().click();
    const zoom = page.getByRole('slider', { name: 'Zoom', exact: true }).first();
    await zoom.fill('50');
    await zoom.press('Tab');
    const revision = async () => revisionNumber(await project.revision());
    await expect(page.getByRole('button', { name: 'Align left' })).toBeEnabled();
    const start = await revision();
    await page.getByRole('button', { name: 'Align left' }).click();
    await expect.poll(revision).toBe(start + 1);
    await page.getByRole('button', { name: 'Align bottom' }).click();
    await expect.poll(revision).toBe(start + 2);
    const gaps = () =>
      page.evaluate(() => {
        const stage = document.querySelector('.kator-preview-stage')!.getBoundingClientRect();
        const video = document.querySelector('.kator-preview-stage video')!.getBoundingClientRect();
        return Math.max(Math.abs(video.left - stage.left), Math.abs(video.bottom - stage.bottom));
      });
    await expect.poll(gaps).toBeLessThan(2);
    await page.screenshot({ path: test.info().outputPath('align.png') });
  });

  test('turns, colours and fades a picture, and pastes its settings', async ({ page, project }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditor(page);
    const revision = async () => revisionNumber(await project.revision());
    const pictures = page.locator('.kator-timeline-track-row--video [data-clip-id]');
    const video = page.locator('.kator-preview-group video:not(.kator-preview-video--standby)');
    const style = () =>
      video.first().evaluate((element) => {
        const { filter, transform } = getComputedStyle(element);
        const opacity = getComputedStyle(element.parentElement!).opacity;
        const box = element.getBoundingClientRect();
        const stage = element.closest('.kator-preview-stage')!.getBoundingClientRect();
        return {
          filter,
          transform,
          opacity: Number(opacity),
          upright: box.height > box.width,
          centred: Math.abs(box.left + box.width / 2 - (stage.left + stage.width / 2)) < 2,
          inside: box.height <= stage.height + 1,
        };
      });

    await pictures.first().click();
    const start = await revision();
    await page.getByRole('button', { name: 'Rotate 90° clockwise' }).click();
    await expect.poll(revision).toBe(start + 1);
    await expect.poll(style).toMatchObject({ upright: true, centred: true, inside: true });
    await page.screenshot({ path: test.info().outputPath('rotated.png') });

    const contrast = page.getByRole('slider', { name: 'Contrast' });
    await contrast.fill('40');
    await contrast.press('Tab');
    await expect.poll(async () => (await style()).filter).toContain('contrast(1.4)');
    const fadeIn = page.getByRole('textbox', { name: 'Fade in, seconds' });
    await fadeIn.fill('1');
    await fadeIn.press('Enter');
    await expect(page.locator('.kator-timeline-clip__fade--in')).not.toHaveCount(0);
    await fadeIn.blur();

    // Half way through the fade the picture is half there, paused and while playing.
    await page.keyboard.press('Home');
    await expect.poll(async () => (await style()).opacity).toBe(0);
    await page.getByRole('button', { name: 'Play preview' }).click();
    await expect.poll(async () => (await style()).opacity).toBeGreaterThan(0.95);
    await page.getByRole('button', { name: 'Pause preview' }).click();
    await page.screenshot({ path: test.info().outputPath('look.png') });

    // Down goes to the next cut; settings go to the clip there in one edit.
    await page.keyboard.press('Home');
    await pictures.first().click();
    await page.keyboard.press('Control+c');
    await pictures.nth(1).click();
    const before = await revision();
    await page.keyboard.press('Control+Alt+v');
    await expect.poll(revision).toBe(before + 1);
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await style()).opacity).toBe(0);
    await page.screenshot({ path: test.info().outputPath('pasted-settings.png') });
  });

  test('drags a fade, dissolves between clips and lists the shortcuts', async ({
    page,
    project,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditor(page);
    await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
    const revision = async () => revisionNumber(await project.revision());
    const pictures = page.locator('.kator-timeline-track-row--video [data-clip-id]');
    const start = await revision();

    await pictures.first().click();
    const handle = pictures.first().locator('[data-fade-edge="in"]');
    const from = (await handle.boundingBox())!;
    const [x, y] = [from.x + from.width / 2, from.y + from.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 5 });
    await expect(page.locator('.kator-timeline-clip__fade-value')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('fade-drag.png') });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(page.locator('.kator-timeline-clip__fade--in')).toHaveCount(0);
    expect(await revision()).toBe(start);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(revision).toBe(start + 1);
    await expect(page.locator('.kator-timeline-clip__fade--in')).toHaveCount(1);

    // Without footage past the cut the reason is shown; after a trim it works.
    await pictures.nth(1).click();
    const dissolve = page.getByRole('button', { name: 'Dissolve from previous clip' });
    await dissolve.click();
    await expect(page.getByText(/spare footage past the cut/)).toBeVisible();
    await page.keyboard.press('?');
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('shortcuts.png') });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+Q');
    await expect.poll(revision).toBe(start + 2);
    await dissolve.click();
    await expect.poll(revision).toBe(start + 3);
    await expect(page.locator('.kator-timeline-track-row--video')).toHaveCount(2);

    // Half way through, both pictures show.
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    for (let i = 0; i < 15; i += 1) await page.keyboard.press('ArrowRight');
    const opacities = () =>
      page
        .locator('.kator-preview-group')
        .evaluateAll((groups) => groups.map((group) => Number(getComputedStyle(group).opacity)));
    await expect.poll(async () => (await opacities()).length).toBe(2);
    await page.screenshot({ path: test.info().outputPath('dissolve.png') });
    expect((await opacities()).sort()).toEqual([expect.closeTo(0.5, 1), 1]);

    // It plays through the blend without stopping, and lands on the second clip alone.
    await page.getByRole('button', { name: 'Play preview' }).click();
    await expect.poll(async () => (await opacities()).join()).toBe('1');
    await page.getByRole('button', { name: 'Pause preview' }).click();
  });

  test('plays a clip louder than it was recorded', async ({ page, project }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditor(page);
    await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
    await page.locator('[data-clip-id]').first().click();
    /** The loudest level the meter shows during a second of playback, in dB. */
    const level = async () => {
      await page.keyboard.press('Home');
      await page.getByRole('button', { name: 'Play preview' }).click();
      await page.waitForTimeout(500);
      const loudest = await page.evaluate(async () => {
        const meter = document.querySelector('[role="meter"]')!;
        let top = -60;
        const end = performance.now() + 1000;
        while (performance.now() < end) {
          top = Math.max(top, Number(meter.getAttribute('aria-valuenow')));
          await new Promise(requestAnimationFrame);
        }
        return top;
      });
      await page.getByRole('button', { name: 'Pause preview' }).click();
      return loudest;
    };
    await level();
    const recorded = await level();
    expect(recorded).toBeGreaterThan(-50);
    const start = revisionNumber(await project.revision());
    const volume = page.getByRole('slider', { name: 'Volume', exact: true });
    await volume.fill('200');
    await volume.press('Tab');
    await expect.poll(async () => revisionNumber(await project.revision())).toBe(start + 1);
    const raised = await level();
    // Twice the level is 6 dB more.
    expect(raised - recorded).toBeGreaterThanOrEqual(Math.min(5, -recorded - 1));
    expect(raised - recorded).toBeLessThanOrEqual(7);
  });

  test('plays with J, K and L, marks places and freezes a frame', async ({ page, project }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditor(page);
    const revision = async () => revisionNumber(await project.revision());
    const seconds = async () => {
      const text = await page.getByLabel('Playhead timecode').innerText();
      const [h, m, s] = text.split(':').map(Number);
      return h! * 3600 + m! * 60 + s!;
    };
    const stage = '.kator-preview-stage video';
    const rate = page.locator('.kator-preview-rate');
    const play = page.getByRole('button', { name: 'Play preview' });
    const pause = page.getByRole('button', { name: 'Pause preview' });
    const start = await revision();
    await expect
      .poll(() =>
        page.evaluate((q) => document.querySelector<HTMLVideoElement>(q)?.readyState, stage),
      )
      .toBeGreaterThanOrEqual(2);

    // L plays, and again twice as fast; the media itself runs at that rate.
    await page.keyboard.press('l');
    await expect(pause).toBeVisible();
    await expect(rate).toHaveCount(0);
    await page.keyboard.press('l');
    await expect(rate).toHaveText('2×');
    await expect.poll(async () => (await playing(page, stage))?.rate).toBe(2);
    await expect.poll(seconds).toBeGreaterThan(1);
    await page.screenshot({ path: test.info().outputPath('shuttle.png') });

    // J runs back, and the picture follows; K stops there and stays.
    await page.keyboard.press('j');
    await expect(rate).toHaveText('−1×');
    const turned = await seconds();
    await expect.poll(seconds).toBeLessThan(turned - 0.4);
    await page.keyboard.press('k');
    await expect(play).toBeVisible();
    await expect(rate).toHaveCount(0);
    const stopped = await seconds();
    await page.waitForTimeout(300);
    expect(await seconds()).toBe(stopped);

    // It stops by itself at the start.
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    await expect(rate).toHaveText('−2×');
    await expect(play).toBeVisible({ timeout: 8000 });
    expect(await seconds()).toBe(0);
    // Moving the playhead takes over from it.
    await page.keyboard.press('End');
    await page.keyboard.press('j');
    await expect.poll(async () => (await rate.count()) === 1).toBe(true);
    await page.keyboard.press('Home');
    await expect(play).toBeVisible();
    expect(await seconds()).toBe(0);
    expect(await revision()).toBe(start);

    // A marker one second in, named with a second M.
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('m');
    const flags = page.locator('.kator-timeline-marker__flag');
    await expect(flags).toHaveCount(1);
    await page.keyboard.press('m');
    const name = page.getByRole('textbox', { name: 'Marker name' });
    await expect(name).toBeFocused();
    await name.fill('Smile');
    await page.screenshot({ path: test.info().outputPath('marker.png') });
    await name.press('Enter');
    await expect(page.getByRole('button', { name: /^Smile, marker at 00:00:01/ })).toBeVisible();
    expect(await revision()).toBe(start + 2);
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+ArrowDown');
    expect(await seconds()).toBe(1);

    // The frame there is held for two seconds, and one undo removes it.
    const pictures = page.locator('.kator-timeline-track-row--video [data-clip-id]');
    const before = await pictures.count();
    const shown = () =>
      page.evaluate(async (query) => {
        const element = document.querySelector<HTMLVideoElement | HTMLImageElement>(query);
        if (!element) return null;
        let source: CanvasImageSource = element;
        if (element instanceof HTMLImageElement) {
          // Loaded again in a way that lets the page read its pixels.
          const readable = new Image();
          readable.crossOrigin = 'anonymous';
          readable.src = `${element.src}&readable=1`;
          await readable.decode();
          source = readable;
        }
        const canvas = document.createElement('canvas');
        [canvas.width, canvas.height] = [8, 8];
        const context = canvas.getContext('2d')!;
        context.drawImage(source, 0, 0, 8, 8);
        return [...context.getImageData(0, 0, 8, 8).data];
      }, '.kator-preview-stage img, .kator-preview-stage video');
    const playingFrame = (await shown())!;
    await page.keyboard.press('Shift+F');
    const still = page.locator('[data-clip-id^="freeze-"]');
    await expect(still).toHaveCount(1);
    await expect(still).toHaveAttribute('aria-selected', 'true');
    await expect(pictures).toHaveCount(before + 2);
    await expect(page.locator('.kator-preview-stage img')).toBeVisible();
    const heldFrame = (await shown())!;
    const difference = playingFrame.map((value, i) => Math.abs(value - heldFrame[i]!));
    expect(difference.reduce((a, b) => a + b) / difference.length).toBeLessThan(4);
    await page.screenshot({ path: test.info().outputPath('freeze.png') });
    await page.keyboard.press('Control+z');
    await expect(still).toHaveCount(0);
    await expect(pictures).toHaveCount(before);
  });
});
