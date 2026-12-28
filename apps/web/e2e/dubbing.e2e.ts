import fs from 'node:fs';
import path from 'node:path';
import { expect, newProject, openEditor, test } from './harness.js';

test.use({ viewport: { width: 1440, height: 900 } });

test('mounts Khmer Dubbing workspace, shows actionable errors, and renders review controls', async ({
  page,
}) => {
  const screenshotDir = process.env['KATOR_DUBBING_SCREENSHOT_DIR'];
  if (screenshotDir) fs.mkdirSync(screenshotDir, { recursive: true });

  const project = newProject();
  await project.start();
  try {
    // 1. Real server-backed mount inside EditorShell -> Voice tab
    await openEditor(page);
    await page.getByRole('button', { name: 'Voice', exact: true }).click();
    await page.getByRole('button', { name: 'Dub', exact: true }).click();

    const dubbingRegion = page.getByRole('region', { name: 'Khmer Dubbing' });
    await expect(dubbingRegion).toBeVisible();
    await dubbingRegion.scrollIntoViewIfNeeded();

    if (screenshotDir) {
      await page.screenshot({
        path: path.join(screenshotDir, 'dubbing-workspace-live.png'),
      });
    }

    // 2. Populated review session + actionable PROVIDER_UNAVAILABLE message
    const reviewSession = {
      sessionId: 'dub-smoke-1',
      assetId: 'asset-01',
      mode: 'dialogue',
      resolvedMode: 'dialogue',
      sourceLanguage: 'zh',
      targetLanguage: 'km',
      stage: 'review',
      progress: 1,
      separation: null,
      voices: [
        {
          speakerId: 'speaker-1',
          label: 'Speaker 1 (Female)',
          role: 'character',
          referenceId: 'authorized-km-female',
          referenceAuthorized: true,
          pitchRatio: 1,
        },
      ],
      cues: [
        {
          id: 'cue-1',
          index: 0,
          startMs: 9500,
          endMs: 11200,
          speakerId: 'speaker-1',
          sourceText: '今天是我们结婚！',
          sourceOrigin: 'reconciled',
          captionText: 'ថ្ងៃនេះជាថ្ងៃរៀបការរបស់យើង!',
          spokenText: 'តែថ្ងៃនេះយើងរៀបការណាបង!',
          status: 'ready',
          locked: false,
          generationId: 'gen-1',
          generatedDurationMs: 1680,
          appliedTempo: 1,
          appliedPitch: 1,
          warnings: [],
          cacheKey: 'k1',
        },
      ],
      context: {},
      quality: {
        totalCues: 1,
        readyCues: 1,
        flaggedCues: 0,
        lockedCues: 0,
        hallucinatedSilenceFiltered: 1,
        runawayTtsPrevented: 1,
        overlappingCues: 0,
        clippingCues: 0,
      },
      missingModels: [],
      stagedProposalId: null,
      errorCode: null,
      updatedAt: new Date().toISOString(),
    };

    await page.route('**/api/dubbing/sessions', async (route) => {
      if (route.request().method() === 'POST') {
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ session: reviewSession }),
        });
        return;
      }
      await route.continue();
    });
    await page.route('**/api/dubbing/sessions/dub-smoke-1/generate', async (route) => {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'PROVIDER_UNAVAILABLE', session: reviewSession }),
      });
    });

    // Switch mode to trigger session reload with the populated Khmer review state
    await dubbingRegion.getByRole('button', { name: 'Dialogue' }).click();
    await expect(dubbingRegion.getByText(/Cues: 1\/1 ready/)).toBeVisible();
    await expect(dubbingRegion.getByRole('button', { name: 'Stage to Timeline' })).toBeVisible();

    // Trigger generate to verify actionable PROVIDER_UNAVAILABLE alert keeps panel usable
    await dubbingRegion.getByRole('button', { name: 'Generate Khmer Dub' }).click();
    const alert = page.locator('.kator-dubbing-error[role="alert"]');
    await expect(alert).toContainText('No translation provider is configured');
    await expect(dubbingRegion.getByRole('button', { name: 'Stage to Timeline' })).toBeVisible();

    if (screenshotDir) {
      await dubbingRegion.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(screenshotDir, 'dubbing-workspace-review-and-alert.png'),
      });
    }
  } finally {
    await project.stop();
  }
});
