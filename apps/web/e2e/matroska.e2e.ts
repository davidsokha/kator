import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { expect, newProject, openEditor, runDir, test } from './harness.js';

/**
 * Matroska import (ADR-M1-02) in a real browser against the real server. The MKV is generated
 * here with FFmpeg into the run folder (nothing is checked in): H.264 video and two audio tracks,
 * neither marked default, so the file needs a choice. The page must play only the proxy, say that
 * a choice is needed, and play the track that was chosen.
 */
function makeEpisode(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'episode.mkv');
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=3:size=320x240:rate=30',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=3',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:duration=1.5,apad=whole_dur=3',
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-map',
      '2:a',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-disposition:a:0',
      '0',
      '-disposition:a:1',
      '0',
      '-metadata:s:a:0',
      'language=eng',
      '-metadata:s:a:1',
      'language=khm',
      file,
    ],
    { stdio: 'ignore' },
  );
  return file;
}

/**
 * Evidence screenshots for review, written only when KATOR_E2E_EVIDENCE_DIR is set. They are not
 * baselines and are never compared.
 */
async function evidence(page: Page, name: string): Promise<void> {
  const dir = process.env['KATOR_E2E_EVIDENCE_DIR'];
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

test.use({ viewport: { width: 1440, height: 900 } });

test('plays a Matroska file through its proxy, asks for the audio track, and plays the chosen one', async ({
  page,
}) => {
  const mediaDir = path.join(runDir(), 'mkv-media');
  makeEpisode(mediaDir);
  const project = newProject(mediaDir);
  await project.start();
  try {
    // Every request the page makes for the episode: the original must never be one of them.
    const requested: string[] = [];
    const prepared: string[] = [];
    page.on('request', (request) => {
      if (/\/media\/asset-01(\/|\?|$)/.test(request.url())) requested.push(request.url());
      if (/\/proxy-prepare$/.test(request.url())) prepared.push(request.url());
    });

    await openEditor(page, { expectProject: false });
    const clip = page.getByRole('button', { name: /^episode on /i });
    await expect(clip).toBeVisible();

    const registered = (await project.snapshot()) as unknown as {
      metadata: {
        assets: { container?: string; selectedAudioStream?: unknown; aliasPath: string }[];
      };
    };
    expect(registered.metadata.assets[0]).toMatchObject({ container: 'matroska' });
    expect(registered.metadata.assets[0]?.selectedAudioStream).toBeUndefined();
    const base = await project.revision();

    // Until a track is chosen no preview is built, and the monitor says so. The page asked the
    // server to prepare a proxy, never for the original.
    await expect(
      page.getByText(/Choose one in the inspector, and the preview starts/i),
    ).toBeVisible({
      timeout: 20_000,
    });
    expect(prepared.length).toBeGreaterThan(0);

    const video = page.locator('video.kator-preview-video');
    // With two tracks and no default, the inspector says so instead of guessing.
    await clip.click();
    await page.getByRole('tab', { name: 'Inspector' }).click();
    await expect(page.getByText(/plays without sound until you choose one/i)).toBeVisible();
    const chooser = page.getByRole('combobox', { name: 'Audio track' });
    await expect(chooser).toContainText('Choose a track');
    await evidence(page, 'inspector-choice-required');

    // Choosing the second track is one revision, and the preview loads a new proxy for it.
    await chooser.click();
    await page.getByRole('option', { name: /Track 2 · khm · aac/ }).click();
    await expect.poll(async () => project.revision()).not.toBe(base);
    const after = (await project.snapshot()) as unknown as {
      metadata: { assets: { selectedAudioStream?: { streamIndex: number } }[] };
    };
    expect(after.metadata.assets[0]?.selectedAudioStream?.streamIndex).toBe(2);
    await expect(page.getByText(/plays without sound until you choose one/i)).toBeHidden();
    await expect
      .poll(async () => (await video.getAttribute('src')) ?? '', { timeout: 20_000 })
      .toMatch(/\/media\/asset-01\/proxy\?grant=.+&audio=2$/);
    await expect(chooser).toContainText('Track 2');
    await expect
      .poll(() =>
        page.evaluate(() => {
          const el = document.querySelector('video.kator-preview-video') as HTMLVideoElement | null;
          return el ? el.readyState : 0;
        }),
      )
      .toBeGreaterThanOrEqual(2);
    await evidence(page, 'inspector-track-chosen');

    // Undo restores the checkpoint before the choice, so the choice is open again.
    const chosenRevision = await project.revision();
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+z');
    await expect.poll(async () => project.revision()).not.toBe(chosenRevision);
    const undone = (await project.snapshot()) as unknown as {
      metadata: { assets: { selectedAudioStream?: unknown }[] };
    };
    expect(undone.metadata.assets[0]?.selectedAudioStream).toBeUndefined();
    await expect(page.getByText(/plays without sound until you choose one/i)).toBeVisible();

    // The original was never requested by the page, only the proxy and the other derived routes.
    expect(requested.length).toBeGreaterThan(0);
    for (const url of requested) {
      expect(url).not.toMatch(/\/media\/asset-01\?grant=/);
    }
    expect(requested.some((url) => /\/media\/asset-01\/proxy\?/.test(url))).toBe(true);
  } finally {
    await project.stop();
  }
});
