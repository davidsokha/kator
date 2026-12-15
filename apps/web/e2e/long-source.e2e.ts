import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { expect, newProject, openEditor, runDir, test } from './harness.js';

/**
 * A source long enough that its preview proxy takes a while to build, in a real browser against
 * the real server. The MKV is generated here with FFmpeg (nothing is checked in): fifteen minutes of
 * 720p H.264 with one AAC stream. The monitor must say what is happening with FFmpeg's real
 * progress, mount no video until the proxy is ready, stay usable meanwhile, stop on request and
 * start again on request.
 */
function makeLongEpisode(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=900:size=1280x720:rate=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=330:duration=900',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      path.join(dir, 'long.mkv'),
    ],
    { stdio: 'ignore' },
  );
}

/** Evidence only, written when KATOR_E2E_EVIDENCE_DIR is set. Never a baseline. */
async function evidence(page: Page, name: string): Promise<void> {
  const dir = process.env['KATOR_E2E_EVIDENCE_DIR'];
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

test.use({ viewport: { width: 1440, height: 900 } });

test('a long source shows real preview progress, stays usable, stops and starts again, then plays', async ({
  page,
}) => {
  test.setTimeout(420_000);
  const mediaDir = path.join(runDir(), 'long-media');
  makeLongEpisode(mediaDir);
  const project = newProject(mediaDir);
  await project.start();
  try {
    const originalRequested: string[] = [];
    page.on('request', (request) => {
      if (/\/media\/asset-01\?grant=/.test(request.url())) originalRequested.push(request.url());
    });
    await openEditor(page, { expectProject: false });
    const panel = page.locator('.kator-preview-proxy');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    // No video element while the proxy is built: nothing waits on a request.
    await expect(page.locator('video.kator-preview-video')).toHaveCount(0);

    // The bar carries FFmpeg's own number.
    const bar = panel.getByRole('progressbar');
    await expect
      .poll(async () => Number((await bar.getAttribute('aria-valuenow')) ?? '0'), {
        timeout: 120_000,
      })
      .toBeGreaterThan(0);
    await evidence(page, 'long-source-progress');

    // The editor stays usable while it builds.
    await page.getByRole('button', { name: /^long on /i }).click();
    await page.getByRole('tab', { name: 'Inspector' }).click();
    await expect(page.getByRole('tab', { name: 'Inspector' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(panel).toBeVisible();

    // Stop is honored and not undone by the next poll.
    await panel.getByRole('button', { name: 'Stop' }).click();
    await expect(panel.getByText('Preview preparation was stopped.')).toBeVisible({
      timeout: 30_000,
    });
    await page.waitForTimeout(2500);
    await expect(panel.getByText('Preview preparation was stopped.')).toBeVisible();
    await evidence(page, 'long-source-stopped');

    // Start again builds it for real, and then the proxy plays.
    await panel.getByRole('button', { name: 'Start again' }).click();
    const video = page.locator('video.kator-preview-video');
    await expect(video).toHaveCount(1, { timeout: 300_000 });
    await expect(video).toHaveAttribute('src', /\/media\/asset-01\/proxy\?grant=.+&audio=1$/);
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const el = document.querySelector(
              'video.kator-preview-video',
            ) as HTMLVideoElement | null;
            return el ? el.readyState : 0;
          }),
        { timeout: 60_000 },
      )
      .toBeGreaterThanOrEqual(2);
    expect(originalRequested).toEqual([]);
  } finally {
    await project.stop();
  }
});
