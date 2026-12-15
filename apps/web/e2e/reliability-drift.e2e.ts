import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, newProject, openEditor, runDir, test, waitForMediaSettled } from './harness.js';

const FPS = 25;
const at = (frames: number) => ({
  ticks: String(frames),
  rateNumerator: FPS,
  rateDenominator: 1,
});

function decodePngToRgb(pngBuffer: Buffer, targetWidth: number, targetHeight: number): Buffer {
  return execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'png_pipe',
      '-i',
      'pipe:0',
      '-vf',
      `scale=${String(targetWidth)}:${String(targetHeight)}:flags=bilinear`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1',
    ],
    { input: pngBuffer, maxBuffer: 32 * 1024 * 1024 },
  );
}

function decodeMp4FrameToRgb(mp4Path: string, frameIndex: number): Buffer {
  return execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      mp4Path,
      '-vf',
      `select=eq(n\\,${String(frameIndex)})`,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1',
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
}

function readRgb(
  buf: Buffer,
  width: number,
  x: number,
  y: number,
): readonly [number, number, number] {
  const offset = (y * width + x) * 3;
  return [buf[offset]!, buf[offset + 1]!, buf[offset + 2]!];
}

test.use({
  viewport: { width: 1280, height: 800 },
  launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
});

test.describe('Gate 6 G6-D: single-frame identity and short multi-track synchronization', () => {
  test('verifies exact single-frame white flash identity in browser and MP4 and measures short multi-track playback synchronization (< 60 ms)', async ({
    page,
  }) => {
    const mediaDir = fs.mkdtempSync(path.join(runDir(), 'g6d-drift-media-'));
    const flashVid = path.join(mediaDir, 'flash.mp4');
    const greenVid = path.join(mediaDir, 'green_2s.mp4');
    const blueVid = path.join(mediaDir, 'blue_2s.mp4');
    const tone440 = path.join(mediaDir, 'tone_440.wav');
    const tone880 = path.join(mediaDir, 'tone_880.wav');

    // 10-frame 25fps video (exact 40ms/frame boundaries) where ONLY frame 4 is white (frames 3 and 5 are black).
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=640x360:r=25:d=0.4',
      '-vf',
      "geq=r='if(eq(N,4),255,0)':g='if(eq(N,4),255,0)':b='if(eq(N,4),255,0)'",
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      flashVid,
    ]);
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x00FF00:s=640x360:r=25:d=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      greenVid,
    ]);
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x0000FF:s=640x360:r=25:d=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      blueVid,
    ]);
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=2',
      '-c:a',
      'pcm_s16le',
      tone440,
    ]);
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:sample_rate=48000:duration=2',
      '-c:a',
      'pcm_s16le',
      tone880,
    ]);

    const project = newProject(mediaDir);
    await project.start();
    await project.stop();
    const filmPath = path.join(project.projectDir, 'film.html');
    const filmHtml = fs.readFileSync(filmPath, 'utf8');
    fs.writeFileSync(
      filmPath,
      filmHtml.replace('</body>', '<section id="v2"></section><section id="a2"></section></body>'),
      'utf8',
    );
    await project.start();

    try {
      const snap = await project.snapshot();
      const assets = (
        snap.metadata as { assets?: readonly { assetId: string; aliasPath: string }[] }
      ).assets!;
      const flashAsset = assets.find((a) => a.aliasPath.endsWith('flash.mp4'))!;
      const greenAsset = assets.find((a) => a.aliasPath.endsWith('green_2s.mp4'))!;
      const blueAsset = assets.find((a) => a.aliasPath.endsWith('blue_2s.mp4'))!;
      const a440Asset = assets.find((a) => a.aliasPath.endsWith('tone_440.wav'))!;
      const a880Asset = assets.find((a) => a.aliasPath.endsWith('tone_880.wav'))!;

      const removeCommands = snap.document.tracks.flatMap((tr) =>
        tr.clips.map((c) => ({ kind: 'removeClip', clipId: c.id })),
      );

      // Part 1: Exact single-frame white flash identity on flash.mp4 (frame 3 black, frame 4 white, frame 5 black).
      expect(
        await project.postEdit(await project.revision(), [
          ...removeCommands,
          { kind: 'setStage', width: 640, height: 360 },
          {
            kind: 'insertClip',
            clipId: 'c-flash',
            mediaId: flashAsset.assetId,
            trackId: 'v1',
            at: at(0),
            sourceIn: at(0),
            sourceOut: at(10),
          },
        ]),
      ).toBe(200);

      await openEditor(page, { expectProject: false });
      const stage = page.locator('.kator-preview-stage');
      await expect(page.locator('.kator-timeline-clip[data-clip-id="c-flash"]')).toBeVisible();
      const stepForward = page.getByRole('button', { name: 'Step forward one frame' });
      const primaryVideo = stage.locator('video').first();

      const captureFrameRgb = async (expectedFrame: number) => {
        const expectedSec = expectedFrame / FPS;
        await expect
          .poll(() =>
            primaryVideo.evaluate(
              (el: HTMLVideoElement, target: number) =>
                Boolean(el.currentSrc) &&
                el.readyState >= 2 &&
                !el.seeking &&
                Math.abs(el.currentTime - target) < 0.015,
              expectedSec,
            ),
          )
          .toBe(true);
        await waitForMediaSettled(page);
        await expect(page.locator('[data-contact-sheet-overlay="true"]')).toHaveCount(0);
        await page.evaluate(
          () =>
            new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
        );
        return decodePngToRgb(await stage.screenshot(), 640, 360);
      };

      // Step to frame 3 (black), frame 4 (white), frame 5 (black).
      for (let i = 0; i < 3; i += 1) await stepForward.click();
      const rgb3 = await captureFrameRgb(3);
      expect(Math.max(...readRgb(rgb3, 640, 320, 180))).toBeLessThan(25);

      await stepForward.click();
      const rgb4 = await captureFrameRgb(4);
      const [r4, g4, b4] = readRgb(rgb4, 640, 320, 180);
      expect(r4).toBeGreaterThan(220);
      expect(g4).toBeGreaterThan(220);
      expect(b4).toBeGreaterThan(220);

      await stepForward.click();
      const rgb5 = await captureFrameRgb(5);
      expect(Math.max(...readRgb(rgb5, 640, 320, 180))).toBeLessThan(25);

      const flashMp4 = await project.exportMp4('g6d-single-frame-flash.mp4');
      const exp3 = decodeMp4FrameToRgb(flashMp4, 3);
      const exp4 = decodeMp4FrameToRgb(flashMp4, 4);
      const exp5 = decodeMp4FrameToRgb(flashMp4, 5);
      expect(Math.max(...readRgb(exp3, 640, 320, 180))).toBeLessThan(25);
      const [er4, eg4, eb4] = readRgb(exp4, 640, 320, 180);
      expect(er4).toBeGreaterThan(220);
      expect(eg4).toBeGreaterThan(220);
      expect(eb4).toBeGreaterThan(220);
      expect(Math.max(...readRgb(exp5, 640, 320, 180))).toBeLessThan(25);

      // Part 2: Short multi-track playback synchronization measurement across v1 + v2 + a1 + a2
      // (settling within 0.6s and sampled over 0.6s..1.8s; long-duration drift is reserved for PERF-09).
      expect(
        await project.postEdit(await project.revision(), [
          { kind: 'removeClip', clipId: 'c-flash' },
          {
            kind: 'insertClip',
            clipId: 'c-v1',
            mediaId: greenAsset.assetId,
            trackId: 'v1',
            at: at(0),
            sourceIn: at(0),
            sourceOut: at(50),
          },
          {
            kind: 'insertClip',
            clipId: 'c-v2',
            mediaId: blueAsset.assetId,
            trackId: 'v2',
            at: at(0),
            sourceIn: at(0),
            sourceOut: at(50),
          },
          {
            kind: 'insertClip',
            clipId: 'c-a1',
            mediaId: a440Asset.assetId,
            trackId: 'a1',
            at: at(0),
            sourceIn: at(0),
            sourceOut: at(50),
          },
          {
            kind: 'insertClip',
            clipId: 'c-a2',
            mediaId: a880Asset.assetId,
            trackId: 'a2',
            at: at(0),
            sourceIn: at(0),
            sourceOut: at(50),
          },
        ]),
      ).toBe(200);

      await page.reload();
      await expect(page.locator('.kator-timeline-clip[data-clip-id="c-v1"]')).toBeVisible();
      await page.getByRole('button', { name: 'Jump to start' }).click();
      await expect(page.locator('video[data-preview-layer="overlay"]')).toHaveCount(1);
      await expect(page.locator('audio[data-preview-audio-layer="extra"]')).toHaveCount(1);
      await waitForMediaSettled(page);

      if (process.env['KATOR_SYNC_TRACE'] === '1') {
        await page.evaluate(() => {
          const stage = document.querySelector('.kator-preview-stage')!;
          const media = Array.from(stage.querySelectorAll<HTMLMediaElement>('video, audio'));
          const clocks = () =>
            media.map((el) => ({
              time: el.currentTime,
              rate: el.playbackRate,
              ready: el.readyState,
              paused: el.paused,
              seeking: el.seeking,
            }));
          const trace: unknown[] = [];
          const started = performance.now();
          const record = (event: string, details: object = {}) => {
            if (trace.length < 400)
              trace.push({ ms: performance.now() - started, event, ...details });
          };
          const listener = (event: Event) =>
            record(event.type, {
              layer: media.indexOf(event.currentTarget as HTMLMediaElement),
              clocks: clocks(),
            });
          const events = ['play', 'playing', 'waiting', 'pause', 'seeking', 'seeked', 'ratechange'];
          for (const el of media) for (const event of events) el.addEventListener(event, listener);
          let mutations = 0;
          const observer = new MutationObserver((records) => {
            mutations += records.length;
          });
          observer.observe(stage, { subtree: true, childList: true, attributes: true });
          let previous = started;
          let frame = requestAnimationFrame(function sample(now) {
            record('animation-frame', { gapMs: now - previous, mutations, clocks: clocks() });
            previous = now;
            mutations = 0;
            frame = requestAnimationFrame(sample);
          });
          Object.assign(window, {
            stopGate6SyncTrace: () => {
              cancelAnimationFrame(frame);
              observer.disconnect();
              for (const el of media)
                for (const event of events) el.removeEventListener(event, listener);
              return trace;
            },
          });
        });
      }
      await page.getByRole('button', { name: 'Play preview' }).click();
      const driftReport = await page.evaluate(async () => {
        const samples: Array<{ t: number; kind: string; drift: number }> = [];
        const perFollowerCounts: Record<string, number> = { v2: 0, a1: 0, a2: 0 };
        let skippedMasterBeforeSettle = 0;
        let skippedMasterAfterSettle = 0;
        let settled = false;
        const start = performance.now();
        while (performance.now() - start < 1400) {
          await new Promise((r) => setTimeout(r, 100));
          const videos = Array.from(
            document.querySelectorAll('.kator-preview-stage video'),
          ) as HTMLVideoElement[];
          const audios = Array.from(
            document.querySelectorAll('.kator-preview-stage audio'),
          ) as HTMLAudioElement[];
          const master = videos[0];
          if (!master || master.paused || master.readyState < 2) {
            if (settled) {
              skippedMasterAfterSettle += 1;
            } else {
              skippedMasterBeforeSettle += 1;
            }
            continue;
          }
          const t = master.currentTime;
          if (t < 0.6) continue;
          settled = true;
          if (videos.length < 2 || audios.length < 2) {
            throw new Error(
              `EXPECTED_FOLLOWERS_MISSING: videos=${String(videos.length)} audios=${String(audios.length)}`,
            );
          }
          videos.slice(1).forEach((v, idx) => {
            const kind = `v${String(idx + 2)}`;
            if (v.paused || v.readyState < 2) {
              throw new Error(
                `FOLLOWER_UNAVAILABLE: ${kind} paused=${String(v.paused)} readyState=${String(v.readyState)}`,
              );
            }
            perFollowerCounts[kind] = (perFollowerCounts[kind] ?? 0) + 1;
            samples.push({ t, kind, drift: v.currentTime - t });
          });
          audios.forEach((a, idx) => {
            const kind = `a${String(idx + 1)}`;
            if (a.paused || a.readyState < 2) {
              throw new Error(
                `FOLLOWER_UNAVAILABLE: ${kind} paused=${String(a.paused)} readyState=${String(a.readyState)}`,
              );
            }
            perFollowerCounts[kind] = (perFollowerCounts[kind] ?? 0) + 1;
            samples.push({ t, kind, drift: a.currentTime - t });
          });
        }
        if (samples.length === 0) throw new Error('NO_PLAYBACK_DRIFT_SAMPLES');
        const firstT = samples[0]!.t;
        const lastT = samples[samples.length - 1]!.t;
        const maxAbs = Math.max(...samples.map((s) => Math.abs(s.drift)));
        return {
          firstT,
          lastT,
          perFollowerCounts,
          skippedMasterBeforeSettle,
          skippedMasterAfterSettle,
          maxAbs,
          worst: samples.filter((s) => Math.abs(s.drift) >= 0.05),
        };
      });
      if (process.env['KATOR_SYNC_TRACE'] === '1') {
        const trace = await page.evaluate(() => {
          const stop = (window as Window & { stopGate6SyncTrace?: () => unknown[] })
            .stopGate6SyncTrace;
          if (!stop) throw new Error('Synchronization trace was not initialized');
          return stop();
        });
        await test.info().attach('sync-clocks', {
          body: JSON.stringify({ driftReport, trace }),
          contentType: 'application/json',
        });
      }
      await page.getByRole('button', { name: 'Pause preview' }).click();
      expect(driftReport.skippedMasterAfterSettle, JSON.stringify(driftReport)).toBe(0);
      expect(
        driftReport.lastT - driftReport.firstT,
        JSON.stringify(driftReport),
      ).toBeGreaterThanOrEqual(0.5);
      expect(driftReport.perFollowerCounts.v2, JSON.stringify(driftReport)).toBeGreaterThanOrEqual(
        5,
      );
      expect(driftReport.perFollowerCounts.a1, JSON.stringify(driftReport)).toBeGreaterThanOrEqual(
        5,
      );
      expect(driftReport.perFollowerCounts.a2, JSON.stringify(driftReport)).toBeGreaterThanOrEqual(
        5,
      );
      expect(driftReport.maxAbs, JSON.stringify(driftReport)).toBeLessThan(0.06);
    } finally {
      await project.stop();
      fs.rmSync(mediaDir, { recursive: true, force: true });
    }
  });
});
