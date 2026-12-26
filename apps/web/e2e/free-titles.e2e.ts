import { expect, openEditor, revisionNumber, test } from './harness.js';

/** Real layout, server drawing and input for a title of the person's own design. */
test('adds a Khmer title that comes in word by word, and restyles it', async ({
  page,
  project,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openEditor(page);
  await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
  const revision = async () => revisionNumber(await project.revision());
  const start = await revision();

  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Home');
  await page.getByRole('button', { name: 'Add title' }).click();
  const form = page.locator('.kator-template-composer');
  await form.getByRole('combobox', { name: 'Title or subtitle style' }).click();
  await page.getByRole('option', { name: 'Free text' }).click();
  await form
    .getByRole('textbox', { name: 'Title or subtitle text' })
    .fill('ខ្ញុំស្រឡាញ់កម្ពុជា\nMade in Kator');
  await form.getByRole('button', { name: 'Serif' }).click();
  await form.getByRole('button', { name: 'Yellow' }).click();
  await form.getByRole('combobox', { name: 'How the title enters' }).click();
  await page.getByRole('option', { name: 'Rise word by word' }).click();
  await form.getByRole('button', { name: 'Spacing and shadow' }).click();
  await page.screenshot({ path: test.info().outputPath('form.png') });
  const submit = form.getByRole('button', { name: 'Insert at playhead' });
  await expect(submit).toBeInViewport();
  await submit.click();
  await expect.poll(revision).toBe(start + 1);

  // The words are on their way in, then the finished title takes over.
  const entering = page.locator('[data-title-entrance]');
  await expect(entering).toBeVisible();
  await page.locator('.kator-timeline-toolbar__summary').click();
  for (let step = 0; step < 6; step += 1) await page.keyboard.press('ArrowRight');
  await expect(entering).toHaveAttribute('data-frame', '6');
  await page.screenshot({ path: test.info().outputPath('entering.png') });
  await page.keyboard.press('Shift+ArrowRight');
  await expect(entering).toHaveCount(0);
  const title = page.locator('img[data-template-clip]');
  await expect(title).toBeVisible();

  // Selected on the timeline, it opens as it was left and can be changed.
  await page.locator('[data-clip-id^="tpl-"]').first().click();
  const right = page.locator('.kator-inspector-stack .kator-template-composer');
  await expect(right.getByRole('button', { name: 'Serif' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await right.getByRole('button', { name: 'Sans' }).click();
  await right.getByRole('button', { name: 'Heavy' }).click();
  const size = right.getByRole('slider', { name: 'Size', exact: true });
  await size.fill('12');
  await right.getByRole('button', { name: 'Update title' }).click();
  await expect.poll(revision).toBe(start + 2);
  await expect(title).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('restyled.png') });
});
