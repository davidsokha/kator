import { expect, openEditor, test } from './harness.js';

test.describe('one-shot video creation', () => {
  test('one-shot create a video from Home prompt, auto-apply edit, and export MP4 in Full access', async ({
    page,
    project,
  }) => {
    await project.revision();
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);

    // Go to Home screen where the prompt-first composer lives.
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    const promptBox = page.getByRole('textbox', { name: 'Describe your video' });
    await expect(promptBox).toBeVisible();

    // Switch edit mode to Full access in the Home composer's ModelPicker.
    await page.locator('.kator-start__composer .kator-chat-model').click();
    await page.getByRole('button', { name: /Edit mode:/i }).click();
    await page.getByRole('button', { name: 'Full access' }).click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // Type prompt and click Create video.
    await promptBox.fill('Create a 3-second title card video and export it');
    await page.getByRole('button', { name: 'Create video' }).click();

    // Kator creates the project, opens the editor with the Agent sidebar, applies the edit,
    // and automatically exports the MP4.
    await expect(page.getByRole('button', { name: /One-Shot Video on t2/i })).toBeVisible({
      timeout: 30_000,
    });
    const exportCard = page.getByRole('region', { name: 'Export MP4' });
    await expect(exportCard).toBeVisible({ timeout: 30_000 });
    await expect(exportCard).toContainText('Exported', { timeout: 60_000 });
    await expect(exportCard).toContainText(/\.mp4/i);
  });
});
