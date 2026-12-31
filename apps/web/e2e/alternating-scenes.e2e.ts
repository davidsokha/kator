import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, newProject, openEditor, runDir, test, waitForMediaSettled } from './harness.js';

const FPS = 30;
const SCENES = 5;
const SCENE = 75;
const OVERLAP = 15;
const at = (frames: number) => ({ ticks: String(frames), rateNumerator: FPS, rateDenominator: 1 });

test.use({ launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } });

/** What an agent makes: scenes take turns on V1 and V2 and overlap where one dissolves to the next. */
test('scenes that alternate between V1 and V2 are each shown by one video', async ({ page }) => {
  test.setTimeout(120_000);
  const mediaDir = fs.mkdtempSync(path.join(runDir(), 'alternating-media-'));
  for (let i = 0; i < SCENES; i += 1) {
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=1920x1080:r=${String(FPS)}`],
      ...['-vf', `hue=h=${String(i * 60)}`, '-t', '4', '-c:v', 'libx264', '-preset', 'veryfast'],
      ...['-pix_fmt', 'yuv420p', path.join(mediaDir, `scene${String(i)}.mp4`)],
    ]);
  }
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
    const step = SCENE - OVERLAP;
    expect(
      await project.postEdit(await project.revision(), [
        ...snap.document.tracks.flatMap((track) =>
          track.clips.map((clip) => ({ kind: 'removeClip', clipId: clip.id })),
        ),
        ...Array.from({ length: SCENES }, (_, i) => ({
          kind: 'insertClip',
          clipId: `scene-${String(i)}`,
          mediaId: snap.metadata.assets.find((a) => a.aliasPath.endsWith(`scene${String(i)}.mp4`))!
            .assetId,
          trackId: i % 2 ? 'v2' : 'v1',
          at: at(i * step),
          sourceIn: at(15),
          sourceOut: at(15 + SCENE),
        })),
      ]),
    ).toBe(200);
    await openEditor(page, { expectProject: false });
    // Visit each scene once so its preview file is built, as it is on any later playback.
    for (let i = 0; i < SCENES; i += 1) {
      await page
        .getByRole('slider', { name: 'Scrub playhead' })
        .fill(String((i * step) / FPS + 1.2));
      await waitForMediaSettled(page);
    }
    await page.getByRole('button', { name: 'Jump to start' }).click();
    await waitForMediaSettled(page);
    await page.getByRole('button', { name: 'Play preview' }).click();

    // Counts are checked and frame times are not: those depend on how busy the computer is.
    const report = await page.evaluate(
      async ({ step, scenes }) => {
        const stage = document.querySelector('.kator-preview-stage')!;
        const file = (video: HTMLVideoElement) => video.currentSrc.split('?')[0]!;
        const button = (name: string) =>
          document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
        const frame = () => new Promise(requestAnimationFrame);
        const doubled = new Set<string>();
        const shownBy = new Map<string, Set<HTMLVideoElement>>();
        let mostPlaying = 0;
        let paused: { videos: number; ready: number; stillPlaying: number } | null = null;
        const start = performance.now();
        while (shownBy.size < scenes && performance.now() - start < 40_000) {
          await frame();
          const videos = [...stage.querySelectorAll('video')].filter((v) => v.currentSrc);
          const playing = videos.filter((v) => !v.paused);
          mostPlaying = Math.max(mostPlaying, playing.length);
          for (const video of playing) {
            const same = playing.filter((other) => file(other) === file(video));
            if (same.length > 1) doubled.add(file(video));
          }
          const shown = videos.filter(
            (v) =>
              !v.classList.contains('kator-preview-video--standby') &&
              v.dataset['previewUpcoming'] === undefined,
          );
          for (const video of shown) {
            const by = shownBy.get(file(video)) ?? new Set();
            shownBy.set(file(video), by.add(video));
          }
          // Pause once while one scene runs into the next.
          const [main] = shown;
          if (!paused && shown.length === 2 && main && main.currentTime > step / 30) {
            button('Pause preview').click();
            await new Promise((resolve) => setTimeout(resolve, 500));
            const now = shown.filter((v) => v.isConnected);
            paused = {
              videos: now.length,
              ready: now.filter((v) => v.readyState >= 2).length,
              stillPlaying: now.filter((v) => !v.paused).length,
            };
            button('Play preview').click();
          }
        }
        return {
          mostPlaying,
          doubled: doubled.size,
          videosPerScene: [...shownBy.values()].map((by) => by.size),
          paused,
        };
      },
      { step, scenes: SCENES },
    );
    expect(report).toEqual({
      mostPlaying: 2,
      doubled: 0,
      videosPerScene: Array.from({ length: SCENES }, () => 1),
      paused: { videos: 2, ready: 2, stillPlaying: 0 },
    });
  } finally {
    await project.stop();
    fs.rmSync(mediaDir, { recursive: true, force: true });
  }
});
