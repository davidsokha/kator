import { expect, openEditor, revisionNumber, test, type KatorProject } from './harness.js';

async function stageSize(project: KatorProject): Promise<{ width: number; height: number }> {
  const snap = (await project.snapshot()) as unknown as {
    readonly document: { readonly width: number; readonly height: number };
  };
  return { width: snap.document.width, height: snap.document.height };
}

test('edits stage dimensions and preset in the inspector, persists across reload, and undoes cleanly', async ({
  page,
  project,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEditor(page);

  const initial = await stageSize(project);
  const startRev = revisionNumber(await project.revision());

  const widthInput = page.getByLabel('Stage width in pixels');
  const heightInput = page.getByLabel('Stage height in pixels');
  await expect(widthInput).toHaveValue(String(initial.width));
  await expect(heightInput).toHaveValue(String(initial.height));

  // Edit width and height via the inspector inputs.
  await widthInput.fill('1080');
  await widthInput.press('Enter');
  await expect.poll(async () => revisionNumber(await project.revision())).toBe(startRev + 1);
  await expect.poll(() => stageSize(project)).toEqual({ width: 1080, height: initial.height });

  await heightInput.fill('1350');
  await heightInput.press('Enter');
  await expect.poll(async () => revisionNumber(await project.revision())).toBe(startRev + 2);
  await expect.poll(() => stageSize(project)).toEqual({ width: 1080, height: 1350 });

  // Switch via the Stage size preset selector.
  await page.getByRole('combobox', { name: 'Stage size' }).click();
  await page.getByRole('option', { name: /Square 1:1/i }).click();
  await expect.poll(async () => revisionNumber(await project.revision())).toBe(startRev + 3);
  await expect.poll(() => stageSize(project)).toEqual({ width: 1080, height: 1080 });

  // Undo reverts preset, height, and width cleanly on both UI and server.
  const undoBtn = page.getByRole('button', { name: 'Undo' });
  await undoBtn.click();
  await expect.poll(() => stageSize(project)).toEqual({ width: 1080, height: 1350 });
  await expect(widthInput).toHaveValue('1080');
  await expect(heightInput).toHaveValue('1350');

  await undoBtn.click();
  await expect.poll(() => stageSize(project)).toEqual({ width: 1080, height: initial.height });
  await expect(widthInput).toHaveValue('1080');
  await expect(heightInput).toHaveValue(String(initial.height));

  await undoBtn.click();
  await expect.poll(() => stageSize(project)).toEqual(initial);
  await expect(widthInput).toHaveValue(String(initial.width));
  await expect(heightInput).toHaveValue(String(initial.height));

  // Re-apply a preset, reload, and confirm persisted dimensions hydrate into the inspector.
  await page.getByRole('combobox', { name: 'Stage size' }).click();
  await page.getByRole('option', { name: /Square 1:1/i }).click();
  await expect.poll(() => stageSize(project)).toEqual({ width: 1080, height: 1080 });
  await page.reload();
  await expect(page.getByLabel('Stage width in pixels')).toHaveValue('1080');
  await expect(page.getByLabel('Stage height in pixels')).toHaveValue('1080');
});
