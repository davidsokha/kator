import fs from 'node:fs';
import path from 'node:path';
import { expect, openEditor, runDir, test } from './harness.js';

const SRT = `1
00:00:00,500 --> 00:00:01,500
Hello world
`;

let previousRoots: string | undefined;

test.beforeAll(() => {
  previousRoots = process.env['KATOR_MEDIA_ROOTS'];
  const root = path.join(runDir(), 'modal-test-root');
  for (const name of ['dir-a', 'dir-b', 'dir-c', 'dir-d', 'dir-e', 'dir-f']) {
    fs.mkdirSync(path.join(root, name), { recursive: true });
  }
  const subsDir = path.join(root, 'subs');
  fs.mkdirSync(subsDir, { recursive: true });
  fs.writeFileSync(path.join(subsDir, 'ep1.srt'), SRT);
  process.env['KATOR_MEDIA_ROOTS'] = root;
});

test.afterAll(() => {
  if (previousRoots === undefined) delete process.env['KATOR_MEDIA_ROOTS'];
  else process.env['KATOR_MEDIA_ROOTS'] = previousRoots;
});

test('clicking a modal button over an enclosing split handle reaches the button and preserves backdrop dismissal', async ({
  page,
  project: _project,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openEditor(page);
  await page.getByRole('button', { name: 'Transcript', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Read subtitles' })).toBeVisible();

  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('button', { name: 'Subtitle file…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Choose a subtitle file' });
  await expect(dialog).toBeVisible();

  // Wait for the folder list and modal open animation to settle before measuring overlap geometry.
  const subsButton = dialog.getByRole('button', { name: /^subs/ });
  await expect(subsButton).toBeVisible();
  await dialog.evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((anim) => anim.finished));
  });

  const handle = page.locator('.kator-split-handle--horizontal').first();
  const handleBox = await handle.boundingBox();
  expect(handleBox).not.toBeNull();
  const handleBandTop = handleBox!.y - 4;
  const handleBandBottom = handleBox!.y + handleBox!.height + 4;
  const handleValueBefore = await handle.getAttribute('aria-valuenow');

  // Pick a point strictly inside both a folder button and the split handle's hit band (inset: -4px 0).
  const folderButtons = dialog.getByRole('listitem').getByRole('button');
  const count = await folderButtons.count();
  let overlapTarget: { name: string; x: number; y: number } | null = null;
  for (let i = 0; i < count; i += 1) {
    const item = folderButtons.nth(i);
    const box = await item.boundingBox();
    if (!box) continue;
    const overlapTop = Math.max(box.y + 1, handleBandTop + 1);
    const overlapBottom = Math.min(box.y + box.height - 1, handleBandBottom - 1);
    if (overlapBottom >= overlapTop) {
      overlapTarget = {
        name: (await item.textContent())?.trim() ?? '',
        x: box.x + box.width / 2,
        y: (overlapTop + overlapBottom) / 2,
      };
      break;
    }
  }
  expect(
    overlapTarget,
    `Expected a folder button overlapping handle hit band [${handleBandTop.toFixed(1)}, ${handleBandBottom.toFixed(1)}]`,
  ).not.toBeNull();

  // Click the exact coordinates overlapping the split handle hit band.
  await page.mouse.click(overlapTarget!.x, overlapTarget!.y);
  await expect(handle).toHaveAttribute('aria-valuenow', handleValueBefore ?? '');
  await expect(dialog).toBeVisible();
  // The clicked folder must have actually opened instead of losing pointerup/click to the split handle.
  await expect(dialog.getByRole('button', { name: 'Up one folder' })).toBeEnabled();

  // Pressing inside the modal and releasing on the backdrop must keep the modal open.
  const dialogBox = await dialog.boundingBox();
  expect(dialogBox).not.toBeNull();
  const insideX = dialogBox!.x + dialogBox!.width / 2;
  const insideY = dialogBox!.y + 24;
  const backdropX = 12;
  const backdropY = 120;
  await page.mouse.move(insideX, insideY);
  await page.mouse.down();
  await page.mouse.move(backdropX, backdropY);
  await page.mouse.up();
  await expect(dialog).toBeVisible();

  // Pressing and releasing directly on the backdrop must still dismiss the modal.
  await page.mouse.click(backdropX, backdropY);
  await expect(dialog).toBeHidden();

  // Reopen the modal to verify existing keyboard/focus behavior (focus enters dialog, Escape closes and restores focus).
  const trigger = page.getByRole('button', { name: 'Subtitle file…' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();

  // Normal pointer drag on the enclosing split handle must still resize after modal dismissal.
  const boxAfter = await handle.boundingBox();
  expect(boxAfter).not.toBeNull();
  const handleValueBeforeDrag = Number(await handle.getAttribute('aria-valuenow'));
  const dragX = boxAfter!.x + boxAfter!.width / 2;
  const dragY = boxAfter!.y + boxAfter!.height / 2;
  await page.mouse.move(dragX, dragY);
  await page.mouse.down();
  await page.mouse.move(dragX, dragY - 50, { steps: 5 });
  await page.mouse.up();
  // Dragging up shrinks the top pane, so aria-valuenow decreases and the handle moves upward.
  await expect
    .poll(async () => Number(await handle.getAttribute('aria-valuenow')))
    .toBeLessThan(handleValueBeforeDrag);
  const movedBox = await handle.boundingBox();
  expect(movedBox).not.toBeNull();
  expect(movedBox!.y).toBeLessThan(boxAfter!.y);
});
