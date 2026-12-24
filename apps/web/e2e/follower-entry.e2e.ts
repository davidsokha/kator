import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, newProject, openEditor, runDir, test, waitForMediaSettled } from './harness.js';

const FPS = 30;
const at = (frames: number) => ({ ticks: String(frames), rateNumerator: FPS, rateDenominator: 1 });

test.use({ launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } });

test('a clip on V2 joins and leaves without pausing V1 or its separated sound', async ({
  page,
}) => {
  const mediaDir = fs.mkdtempSync(path.join(runDir(), 'follower-entry-media-'));
  const make = (name: string, video: string, tone: number, seconds: number) =>
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-y', '-f', 'lavfi', '-i', `${video}=s=1280x720:r=${String(FPS)}`],
      ...['-f', 'lavfi', '-i', `sine=frequency=${String(tone)}:sample_rate=48000`],
      ...['-t', String(seconds), '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p'],
      ...['-c:a', 'aac', path.join(mediaDir, name)],
    ]);
  make('base.mp4', 'testsrc2', 440, 8);
  make('upper.mp4', 'testsrc', 880, 8);

  const project = newProject(mediaDir);
  await project.start();
  await project.stop();
  const filmPath = path.join(project.projectDir, 'film.html');
  fs.writeFileSync(
    filmPath,
    fs.readFileSync(filmPath, 'utf8').replace('</body>', '<section id="v2"></section></body>'),
  );
  await project.start();
  try {
    const snap = await project.snapshot();
    const assets = (
      snap.metadata as unknown as { assets: readonly { assetId: string; aliasPath: string }[] }
    ).assets;
    const assetId = (name: string) => assets.find((a) => a.aliasPath.endsWith(name))!.assetId;
    const insert = (clipId: string, media: string, trackId: string, start: number, src: number[]) =>
      ({
        kind: 'insertClip',
        clipId,
        mediaId: assetId(media),
        trackId,
        at: at(start),
        sourceIn: at(src[0]!),
        sourceOut: at(src[1]!),
      }) as const;
    expect(
      await project.postEdit(await project.revision(), [
        ...snap.document.tracks.flatMap((track) =>
          track.clips.map((clip) => ({ kind: 'removeClip', clipId: clip.id })),
        ),
        insert('c-v1', 'base.mp4', 'v1', 0, [0, 210]),
        insert('c-v2', 'upper.mp4', 'v2', 90, [60, 120]),
        // A little shorter than the picture, so it plays from its own element.
        insert('c-a1', 'base.mp4', 'a1', 0, [0, 204]),
      ]),
    ).toBe(200);

    await openEditor(page, { expectProject: false });
    await expect(page.locator('.kator-timeline-clip[data-clip-id="c-v2"]')).toBeVisible();
    // Visit the upper clip once so its preview file is built, as it is on any later playback.
    await page.getByRole('slider', { name: 'Scrub playhead' }).fill('4');
    await expect(page.locator('video[data-preview-layer="overlay"]')).toHaveCount(1, {
      timeout: 20_000,
    });
    await waitForMediaSettled(page);
    await page.getByRole('button', { name: 'Jump to start' }).click();
    await waitForMediaSettled(page);
    await page.getByRole('button', { name: 'Play preview' }).click();

    const report = await page.evaluate(async () => {
      const master = document.querySelector<HTMLVideoElement>('video.kator-preview-video')!;
      const sound = document.querySelector<HTMLAudioElement>('.kator-preview-stage audio')!;
      while (master.currentTime < 1 || sound.paused) await new Promise(requestAnimationFrame);
      const interruptions: string[] = [];
      for (const [name, el] of [
        ['V1', master],
        ['A1', sound],
      ] as const) {
        for (const type of ['pause', 'waiting', 'seeking']) {
          el.addEventListener(type, () =>
            interruptions.push(`${name} ${type} at ${master.currentTime.toFixed(2)}`),
          );
        }
      }
      const upperFirstShown: { master: number; upper: number; ready: number }[] = [];
      let upperMaxDrift = 0;
      let lostMs = 0;
      let worstStallMs = 0;
      const [wall0, media0] = [performance.now(), master.currentTime];
      let [lastMove, lastTime] = [wall0, media0];
      while (master.currentTime < 5.6 && performance.now() - wall0 < 12_000) {
        await new Promise(requestAnimationFrame);
        const now = performance.now();
        if (master.currentTime !== lastTime) {
          worstStallMs = Math.max(worstStallMs, now - lastMove);
          [lastMove, lastTime] = [now, master.currentTime];
        }
        const upper = document.querySelector<HTMLVideoElement>(
          'video[data-preview-layer="overlay"]:not([data-preview-upcoming])',
        );
        if (upper) {
          if (upperFirstShown.length === 0) {
            upperFirstShown.push({
              master: master.currentTime,
              upper: upper.currentTime,
              ready: upper.readyState,
            });
          }
          // Upper source 2 s is placed at 3 s; allow its first half second to settle.
          if (master.currentTime > 3.5 && master.currentTime < 4.9) {
            upperMaxDrift = Math.max(
              upperMaxDrift,
              Math.abs(upper.currentTime - 2 - (master.currentTime - 3)),
            );
          }
        }
      }
      lostMs = performance.now() - wall0 - (master.currentTime - media0) * 1000;
      return { interruptions, lostMs, worstStallMs, upperFirstShown, upperMaxDrift };
    });
    console.log(JSON.stringify(report));
    expect(report.interruptions, JSON.stringify(report)).toEqual([]);
    expect(report.lostMs, JSON.stringify(report)).toBeLessThan(150);
    expect(report.upperFirstShown[0]?.ready, JSON.stringify(report)).toBeGreaterThanOrEqual(2);
    expect(report.upperMaxDrift, JSON.stringify(report)).toBeLessThan(0.1);
  } finally {
    await project.stop();
    fs.rmSync(mediaDir, { recursive: true, force: true });
  }
});
