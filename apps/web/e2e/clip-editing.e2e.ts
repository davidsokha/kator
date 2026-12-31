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
    // The pasted clips are drawn before the server has saved them.
    await expect.poll(revision).toBe(copiedAt + 2);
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

  test('crops, turns and places a picture from the Inspector', async ({ page, project }) => {
    const first = revisionNumber(await project.revision());
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openEditor(page);
    await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
    await page.locator('[data-clip-id]').first().click();
    const enter = async (name: string, value: string) => {
      const field = page.getByRole('textbox', { name, exact: true });
      await field.fill(value);
      await field.press('Enter');
      await expect(field).toHaveValue(value);
    };
    await enter('Picture width, pixels', '320');
    await enter('Angle, degrees clockwise', '20');
    await page.getByRole('button', { name: '1:1', exact: true }).click();
    const outline = page.locator('.kator-transform__outline');
    // 180 × 180 of a 640-wide frame, turned 20°.
    const size = async () => {
      const box = (await outline.boundingBox())!;
      const stage = (await page.locator('.kator-preview-stage').boundingBox())!;
      return (box.width / stage.width) * 640;
    };
    await expect.poll(size).toBeGreaterThan(228);
    expect(await size()).toBeLessThan(234);
    await expect.poll(async () => revisionNumber(await project.revision())).toBe(first + 3);
    await page.screenshot({ path: test.info().outputPath('inspector.png') });

    // Just outside a corner turns it, a side handle crops it, and each drag is one edit.
    const pull = async (handle: string, dx: number, dy: number, during?: string) => {
      const before = revisionNumber(await project.revision());
      const box = (await page.locator(handle).boundingBox())!;
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 6 });
      if (during) await page.screenshot({ path: test.info().outputPath(during) });
      await page.mouse.up();
      await expect.poll(async () => revisionNumber(await project.revision())).toBe(before + 1);
    };
    const value = (name: string) =>
      page.getByRole('textbox', { name, exact: true }).inputValue().then(Number);
    const turned = revisionNumber(await project.revision());
    const corner = (await page.locator('[data-picture-corner="ne"]').boundingBox())!;
    const centre = (await outline.boundingBox())!;
    const [cx, cy] = [corner.x + corner.width / 2, corner.y + corner.height / 2];
    const [mx, my] = [centre.x + centre.width / 2, centre.y + centre.height / 2];
    const out = 1 + 18 / Math.hypot(cx - mx, cy - my);
    const from = { x: mx + (cx - mx) * out, y: my + (cy - my) * out };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y + 60, { steps: 6 });
    await page.screenshot({ path: test.info().outputPath('inspector-turning.png') });
    await page.mouse.up();
    await expect.poll(async () => revisionNumber(await project.revision())).toBe(turned + 1);
    expect(await value('Angle, degrees clockwise')).toBeGreaterThan(25);
    await pull('[data-picture-side="right"]', -40, -20, 'inspector-cropping.png');
    expect(await value('Crop from the right, percent')).toBeGreaterThan(25);
    expect(await value('Crop from the left, percent')).toBe(21.9);
    // A small picture keeps its middle free: a drag that starts near its edge still moves it.
    await enter('Angle, degrees clockwise', '0');
    await enter('Picture width, pixels', '64');
    await expect(page.locator('[data-picture-side="top"]')).toBeHidden();
    await page.screenshot({ path: test.info().outputPath('inspector-small.png') });
    const small = (await outline.boundingBox())!;
    // Hovering it without a selection outlines just what a click would select.
    await page.locator('.kator-preview-viewport').click({ position: { x: 20, y: 5 } });
    await expect(outline).toHaveCount(0);
    await page.mouse.move(small.x + small.width / 2, small.y + small.height / 2);
    const hover = page.locator('.kator-preview-hover__box');
    await expect(hover).toBeVisible();
    expect(Math.abs((await hover.boundingBox())!.width - small.width)).toBeLessThan(1);
    await page.screenshot({ path: test.info().outputPath('inspector-hover.png') });
    // One drag selects it and moves it.
    const middle = { x: small.x + small.width / 2, y: small.y + small.height / 2 };
    const beforeGrab = revisionNumber(await project.revision());
    await page.mouse.down();
    await page.mouse.move(middle.x - 60, middle.y + 50, { steps: 5 });
    await expect(outline).toBeVisible();
    await page.mouse.up();
    await expect.poll(async () => revisionNumber(await project.revision())).toBe(beforeGrab + 1);
    const grabbed = (await outline.boundingBox())!;
    expect(Math.abs(grabbed.x - (small.x - 60))).toBeLessThan(2);
    await pull('.kator-transform__outline', 60, -50);
    await expect(hover).toHaveCount(0);
    const left = await value('Left–right, exact value');
    await page.mouse.move(small.x + 6, small.y + 6);
    await page.mouse.down();
    await page.mouse.move(small.x + 86, small.y + 6, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => value('Left–right, exact value')).toBeGreaterThan(left + 50);
    expect(await value('Picture width, pixels')).toBe(64);
    await pull('[data-picture-corner="se"]', 60, 40);
    expect(await value('Picture width, pixels')).toBeGreaterThan(64);
    // A picture as large as the frame.
    await page.locator('[data-clip-id]').nth(1).click();
    await page.keyboard.press('ArrowDown');
    await page.screenshot({ path: test.info().outputPath('inspector-full.png') });
    await page.keyboard.press('Home');
    await page.locator('[data-clip-id]').first().click();
    await page.getByRole('button', { name: '2×', exact: true }).scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: '2×', exact: true }).click();
    await page.screenshot({ path: test.info().outputPath('inspector-lower.png') });
  });

  test('turns a picture by dragging just outside its corners', async ({ page, project }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openEditor(page);
    await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
    await page.locator('[data-clip-id]').first().click();
    const revision = async () => revisionNumber(await project.revision());
    const field = page.getByRole('textbox', { name: 'Angle, degrees clockwise', exact: true });
    const angle = () => field.inputValue().then(Number);
    const width = page.getByRole('textbox', { name: 'Picture width, pixels', exact: true });
    const outline = page.locator('.kator-transform__outline');
    const enter = async (box: typeof field, value: string) => {
      const before = await revision();
      await box.fill(value);
      await box.press('Enter');
      await expect.poll(revision).toBe(before + 1);
    };
    const grab = async (corner: string, out: number) => {
      const box = (await outline.boundingBox())!;
      const x = corner.includes('e') ? box.x + box.width + out : box.x - out;
      const y = corner.includes('s') ? box.y + box.height + out : box.y - out;
      const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      // A quarter of the way round it, clockwise, at the same distance from the middle.
      const turn = (degrees: number) => {
        const r = (degrees * Math.PI) / 180;
        const [dx, dy] = [x - centre.x, y - centre.y];
        return [
          centre.x + dx * Math.cos(r) - dy * Math.sin(r),
          centre.y + dx * Math.sin(r) + dy * Math.cos(r),
        ] as const;
      };
      await page.mouse.move(x, y);
      expect(
        await page.evaluate(
          ([px, py]) => getComputedStyle(document.elementFromPoint(px!, py!)!).cursor,
          [x, y],
        ),
      ).toContain('data:image/svg+xml');
      await page.mouse.down();
      return turn;
    };

    // The first clip fills the frame, so its corners lie at the edge of the stage.
    for (const size of [null, '320']) {
      if (size) await enter(width, size);
      for (const corner of ['nw', 'ne', 'sw', 'se']) {
        const before = await revision();
        const turn = await grab(corner, 18);
        await page.mouse.move(...turn(30), { steps: 6 });
        if (corner === 'ne')
          await page.screenshot({ path: test.info().outputPath(`turning-${size ?? 'full'}.png`) });
        await page.mouse.up();
        await expect.poll(revision).toBe(before + 1);
        expect(Math.abs((await angle()) - 30)).toBeLessThan(1.5);
        await enter(field, '0');
      }
    }

    // Shift goes in steps, Escape puts it back, and a corner itself still zooms.
    const before = await revision();
    let turn = await grab('se', 18);
    await page.keyboard.down('Shift');
    await page.mouse.move(...turn(41), { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await expect.poll(revision).toBe(before + 1);
    expect(await angle()).toBe(45);
    await enter(field, '0');
    turn = await grab('se', 18);
    await page.mouse.move(...turn(60), { steps: 6 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect.poll(angle).toBe(0);
    expect(await revision()).toBe(before + 2);
    const box = (await outline.boundingBox())!;
    await page.mouse.move(box.x + box.width + 4, box.y + box.height + 4);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width + 44, box.y + box.height + 30, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => width.inputValue().then(Number)).toBeGreaterThan(320);
    expect(await angle()).toBe(0);
  });

  test('keeps a picture under the pointer while earlier drags are being saved', async ({
    page,
    project,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditor(page);
    const start = revisionNumber(await project.revision());
    const picture = page
      .locator('.kator-preview-group video:not(.kator-preview-video--standby)')
      .first();
    await expect(picture).toBeVisible();
    await page.locator('[data-clip-id]').first().click();
    const width = page.getByRole('textbox', { name: 'Picture width, pixels' });
    await width.fill('160');
    await width.press('Enter');
    await expect.poll(async () => revisionNumber(await project.revision())).toBe(start + 1);
    // Answers arrive in the middle of a later drag.
    await page.route('**/commands', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 180));
      await route.continue();
    });
    const box = (await picture.boundingBox())!;
    const grip = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    // Every drawn frame: how far the picture's middle is from the pointer, and how wide it is.
    await page.evaluate(() => {
      const frames: { off: number; width: number }[] = [];
      let pointer: { x: number; y: number } | null = null;
      Object.assign(window, { frames });
      window.addEventListener(
        'pointermove',
        (event) => (pointer = { x: event.clientX, y: event.clientY }),
        true,
      );
      const look = () => {
        const shown = document.querySelector(
          '.kator-preview-group video:not(.kator-preview-video--standby)',
        );
        const rect = shown?.getBoundingClientRect();
        if (pointer) {
          frames.push({
            off: rect
              ? Math.hypot(
                  rect.x + rect.width / 2 - pointer.x,
                  rect.y + rect.height / 2 - pointer.y,
                )
              : Infinity,
            width: rect?.width ?? 0,
          });
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    let at = grip;
    await page.mouse.move(at.x, at.y);
    for (const [dx, dy] of [
      [150, 60],
      [-220, 40],
      [90, -130],
      [120, 80],
      [-160, -50],
    ] as const) {
      await page.mouse.down();
      for (let step = 1; step <= 24; step += 1) {
        await page.mouse.move(at.x + (dx * step) / 24, at.y + (dy * step) / 24);
      }
      at = { x: at.x + dx, y: at.y + dy };
      await page.mouse.up();
    }
    await expect.poll(async () => revisionNumber(await project.revision())).toBe(start + 6);
    const frames = await page.evaluate(
      () => (window as unknown as { frames: { off: number; width: number }[] }).frames,
    );
    expect(frames.length).toBeGreaterThan(60);
    // A step of the pointer, or the snap to the middle, is as far as it gets.
    expect(Math.max(...frames.map((frame) => frame.off))).toBeLessThan(25);
    expect(Math.max(...frames.map((frame) => frame.width))).toBeLessThan(box.width + 2);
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

    // Without unused footage at the cut it says that the film gets shorter; after a trim it does not.
    await pictures.nth(1).click();
    const kind = page.getByRole('combobox', { name: 'Transition', exact: true });
    const choose = async (name: string) => {
      await kind.click();
      await page.getByRole('option', { name, exact: true }).click();
    };
    const shorter = page.getByText(/makes the film 0\.50 s shorter/);
    await expect(shorter).toBeVisible();
    await page.keyboard.press('?');
    await expect(page.getByRole('heading', { name: 'Keyboard shortcuts' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('shortcuts.png') });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+Q');
    await expect.poll(revision).toBe(start + 2);
    await expect(shorter).toHaveCount(0);
    await choose('Dissolve');
    await expect.poll(revision).toBe(start + 3);
    const length = page.getByRole('textbox', { name: 'Transition length, seconds' });
    await expect(length).toHaveValue('0.50');
    await length.fill('1');
    await length.press('Enter');
    await expect.poll(revision).toBe(start + 4);
    await page.screenshot({ path: test.info().outputPath('transition.png') });
    // Leaves the field, so that the keys below move the playhead.
    await length.blur();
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
