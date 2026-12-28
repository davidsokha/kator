import { fileURLToPath } from 'node:url';
import { expect, openEditor, test } from './harness.js';

const RECORDING = fileURLToPath(
  new URL('../../server/assets/voice-presets/km-male-deep.wav', import.meta.url),
);

test('manages voices in Assets and speaks with the one chosen there', async ({ page, project }) => {
  void project;
  // No voice model is installed here; only the choice of a voice is under test, not its speech.
  let englishInstalled = false;
  await page.route('**/api/local-ai/tts-readiness', (route) =>
    route.fulfill({
      json: {
        ...{ modelInstalled: true, workerAvailable: true, workerProblem: null },
        ...{ englishInstalled, englishWorkerAvailable: true, experimental: true },
      },
      headers: { 'Access-Control-Allow-Origin': '*' },
    }),
  );
  await openEditor(page);
  await page.getByRole('group', { name: 'Asset categories' }).getByText('Voices').click();
  await expect(page.getByRole('option', { name: /Warm Narrator/ })).toBeVisible();

  await page.screenshot({ path: test.info().outputPath('groups.png') });

  // Voice opens on Speak.
  await page.getByRole('button', { name: 'Voice', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Speech language' })).toBeVisible();

  // A built-in voice plays its recording.
  await page.getByRole('option', { name: /Warm Narrator/ }).click();
  const builtin = page.getByRole('region', { name: /Preview Warm Narrator/ });
  await builtin.getByRole('button', { name: /^Play/ }).click();
  await expect(builtin.getByText('Stop')).toBeVisible();

  // Without the English model the reason and the way to install it are beside the button.
  await page.getByRole('option', { name: /Heart/ }).click();
  const heart = page.getByRole('region', { name: /Preview Heart/ });
  await heart.getByRole('button', { name: /^Play/ }).click();
  await expect(heart.getByRole('alert')).toBeVisible();
  await expect(
    heart.getByRole('button', { name: /Download Kokoro-82M|Open Local AI/ }),
  ).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('error.png') });
  englishInstalled = true;

  // The other English voices are listed too.
  await page.getByRole('option', { name: /George/ }).click();
  await expect(page.getByRole('region', { name: /Preview George/ })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('english.png') });

  await page.getByRole('button', { name: 'Add voice' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add voice' });
  await page.screenshot({ path: test.info().outputPath('add-empty.png') });
  await dialog.getByLabel('Name').fill('Deep test voice');
  await dialog.getByLabel('Recording', { exact: true }).setInputFiles(RECORDING);
  await dialog.getByLabel('What the recording says').fill('រឿងនេះសំខាន់ណាស់');
  await expect(dialog.getByText(/^\d+\.\d s · /)).toBeVisible();
  await dialog.getByRole('button', { name: 'Save voice' }).hover();
  await expect(page.getByText('Confirm that you may use this voice first')).toBeVisible();
  await dialog.getByRole('checkbox').check();
  await page.screenshot({ path: test.info().outputPath('add.png') });
  await dialog.getByRole('button', { name: 'Save voice' }).click();
  await expect(dialog).toBeHidden();

  const card = page.getByRole('option', { name: /My Voice: Deep test voice/ });
  await card.click();
  const preview = page.getByRole('region', { name: /Preview My Voice/ });
  await preview.getByRole('button', { name: /^Play/ }).click();
  await expect(preview.getByRole('button', { name: /^Stop/ })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('selected.png') });
  await preview.getByRole('button', { name: 'Use in Speak' }).click();

  const khmer = page.getByRole('combobox', { name: 'Khmer voice' });
  await expect(khmer).toContainText('My Voice: Deep test voice');
  const language = page.getByRole('group', { name: 'Speech language' });
  await language.getByRole('button', { name: 'English' }).click();
  await expect(page.getByRole('combobox', { name: 'English voice' })).toContainText('Heart');
  await language.getByRole('button', { name: 'Khmer' }).click();
  await expect(khmer).toContainText('My Voice: Deep test voice');
  await page.screenshot({ path: test.info().outputPath('speak.png') });

  await page.getByRole('group', { name: 'Asset categories' }).getByText('Media').click();
  await page.getByRole('button', { name: 'Manage voices' }).click();
  await card.click();
  await preview.getByRole('button', { name: 'Delete Deep test voice' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete voice' }).click();
  await expect(card).toBeHidden();
  await expect(khmer).toContainText('Warm Narrator');
});
