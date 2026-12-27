import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, newProject, openEditor, runDir, test, waitForMediaSettled } from './harness.js';

const at25 = (frames: number) => ({
  ticks: String(frames),
  rateNumerator: 25,
  rateDenominator: 1,
});

function createClip(
  outPath: string,
  {
    fpsExpr,
    durationSec,
    width = 320,
    height = 180,
    vfr = false,
  }: {
    fpsExpr: string;
    durationSec: number;
    width?: number;
    height?: number;
    vfr?: boolean;
  },
) {
  const args = [
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=${String(width)}x${String(height)}:rate=${fpsExpr}:duration=${String(durationSec)}`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '15',
    '-movflags',
    '+faststart',
  ];
  if (vfr) {
    args.push('-vf', 'setpts=PTS*(1+0.05*sin(N))', '-fps_mode', 'vfr');
  }
  args.push(outPath);
  execFileSync('ffmpeg', args);
}

interface PresentedFrame {
  readonly mediaTime: number;
  readonly timelineSec: number;
  /** Source times of all frames that could be seen on the way there. */
  readonly shown: readonly number[];
}

async function installPresentedObserver(page: import('@playwright/test').Page) {
  await page.evaluate(() => {
    (
      window as unknown as {
        __seekArm?: () => boolean;
        __pendingSeekPromise?: Promise<PresentedFrame>;
      }
    ).__seekArm = () => {
      (
        window as unknown as {
          __pendingSeekPromise?: Promise<PresentedFrame>;
        }
      ).__pendingSeekPromise = new Promise((resolve, reject) => {
        let settled = false;
        const lastMediaTimeByVideo = new Map<HTMLVideoElement, number>();
        const watchedVideos = new WeakSet<HTMLVideoElement>();
        const latestFrame = new Map<HTMLVideoElement, number>();
        const shown: number[] = [];
        /** Calls back once a frame can be seen, unless the next one has taken its place by then. */
        const whenVisible = (video: HTMLVideoElement, mediaTime: number, then: () => void) => {
          requestAnimationFrame(() => {
            if (latestFrame.get(video) !== mediaTime || !video.isConnected) return;
            if (getComputedStyle(video).opacity === '0') whenVisible(video, mediaTime, then);
            else then();
          });
        };
        let sawSeeked = false;
        let seekedTarget: HTMLVideoElement | null = null;
        let overlayMediaTime: number | null = null;
        let resolveOverlay: ((t: number) => void) | null = null;
        (
          window as unknown as {
            __overlaySeekPromise?: Promise<number>;
          }
        ).__overlaySeekPromise = new Promise<number>((res) => {
          resolveOverlay = res;
        });
        const cleanupListenersIfDone = () => {
          if (settled && resolveOverlay === null) {
            document.removeEventListener('seeking', onSeekingOrLoaded, true);
            document.removeEventListener('loadedmetadata', onSeekingOrLoaded, true);
            document.removeEventListener('seeked', onSeeked, true);
          }
        };
        const finish = (mediaTime: number) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          cleanupListenersIfDone();
          const slider = document.querySelector('.kator-scrub-slider') as HTMLInputElement | null;
          const timelineSec = slider ? Number(slider.value) : 0;
          resolve({ mediaTime, timelineSec, shown });
        };
        const finishOverlay = (mediaTime: number) => {
          overlayMediaTime = mediaTime;
          if (resolveOverlay) {
            resolveOverlay(mediaTime);
            resolveOverlay = null;
          }
          cleanupListenersIfDone();
        };
        const attachWatch = (video: HTMLVideoElement) => {
          if (watchedVideos.has(video) || typeof video.requestVideoFrameCallback !== 'function') {
            return;
          }
          watchedVideos.add(video);
          const watchRvfc = (_now: number, meta: { mediaTime: number }) => {
            latestFrame.set(video, meta.mediaTime);
            whenVisible(video, meta.mediaTime, () => onVisibleFrame(meta));
            if (!settled || resolveOverlay !== null) video.requestVideoFrameCallback(watchRvfc);
          };
          const onVisibleFrame = (meta: { mediaTime: number }) => {
            if (video.dataset.previewLayer === 'overlay') {
              overlayMediaTime = meta.mediaTime;
              if (video.readyState >= 2 && !video.seeking) {
                finishOverlay(meta.mediaTime);
              }
              return;
            }
            if (settled) return;
            lastMediaTimeByVideo.set(video, meta.mediaTime);
            shown.push(meta.mediaTime);
            if (sawSeeked && (seekedTarget === null || seekedTarget === video)) {
              finish(meta.mediaTime);
            }
          };
          video.requestVideoFrameCallback(watchRvfc);
        };
        const timer = setTimeout(() => {
          if (settled) return;
          const recorded = seekedTarget ? lastMediaTimeByVideo.get(seekedTarget) : undefined;
          if (sawSeeked && recorded !== undefined) {
            finish(recorded);
            return;
          }
          document.removeEventListener('seeking', onSeekingOrLoaded, true);
          document.removeEventListener('loadedmetadata', onSeekingOrLoaded, true);
          document.removeEventListener('seeked', onSeeked, true);
          reject(new Error(`SEEK_RVFC_TIMEOUT sawSeeked=${String(sawSeeked)}`));
        }, 3000);
        for (const el of document.querySelectorAll(
          'video.kator-preview-video, video[data-preview-layer="overlay"]',
        )) {
          if (el instanceof HTMLVideoElement) attachWatch(el);
        }
        const isTrackedPreviewVideo = (el: EventTarget | null): el is HTMLVideoElement =>
          el instanceof HTMLVideoElement &&
          (el.classList.contains('kator-preview-video') || el.dataset.previewLayer === 'overlay');
        const onSeekingOrLoaded = (ev: Event) => {
          const target = ev.target;
          if (!isTrackedPreviewVideo(target)) {
            return;
          }
          attachWatch(target);
        };
        const onSeeked = (ev: Event) => {
          const target = ev.target;
          if (!isTrackedPreviewVideo(target)) {
            return;
          }
          if (target.dataset.previewLayer === 'overlay') {
            if (overlayMediaTime !== null) {
              finishOverlay(overlayMediaTime);
            } else {
              attachWatch(target);
            }
            return;
          }
          sawSeeked = true;
          seekedTarget = target;
          const recorded = lastMediaTimeByVideo.get(target);
          if (recorded !== undefined) {
            finish(recorded);
            return;
          }
          attachWatch(target);
        };
        document.addEventListener('seeking', onSeekingOrLoaded, true);
        document.addEventListener('loadedmetadata', onSeekingOrLoaded, true);
        document.addEventListener('seeked', onSeeked, true);
      });
      return true;
    };
  });
}

async function clickRulerAtSec(
  page: import('@playwright/test').Page,
  targetSec: number,
): Promise<PresentedFrame> {
  const coords = await page.evaluate((sec) => {
    const lane = document.querySelector('.kator-timeline-ruler__lane');
    if (!lane) throw new Error('RULER_LANE_MISSING');
    const rect = lane.getBoundingClientRect();
    const ticks = Array.from(document.querySelectorAll('.kator-timeline-tick--major'))
      .map((el) => {
        const label = el.querySelector('.kator-timeline-tick__label')?.textContent ?? '';
        const leftPx = parseFloat((el as HTMLElement).style.left || '0');
        const parts = label.split(':').map(Number);
        const s = parts.length === 2 ? parts[0]! * 60 + parts[1]! : NaN;
        return { sec: s, leftPx };
      })
      .filter((t) => Number.isFinite(t.sec));
    let x = rect.left + 8;
    if (ticks.length >= 2) {
      const first = ticks[0]!;
      const last = ticks[ticks.length - 1]!;
      const pxPerSec = (last.leftPx - first.leftPx) / Math.max(1, last.sec - first.sec);
      x = Math.round(rect.left + first.leftPx + (sec - first.sec) * pxPerSec);
    }
    return { x, y: Math.round(rect.top + rect.height / 2) };
  }, targetSec);

  await page.evaluate(() => (window as unknown as { __seekArm: () => boolean }).__seekArm());
  await page.mouse.click(coords.x, coords.y);
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __pendingSeekPromise: Promise<PresentedFrame>;
        }
      ).__pendingSeekPromise,
  );
}

async function stepFramesAndRead(
  page: import('@playwright/test').Page,
  direction: 'forward' | 'backward',
  steps: number,
): Promise<PresentedFrame> {
  const label = direction === 'forward' ? 'Step forward' : 'Step backward';
  let last: PresentedFrame = { mediaTime: 0, timelineSec: 0, shown: [] };
  for (let i = 0; i < steps; i += 1) {
    await page.evaluate(() => (window as unknown as { __seekArm: () => boolean }).__seekArm());
    await page.getByRole('button', { name: label }).click();
    last = await page.evaluate(
      () =>
        (
          window as unknown as {
            __pendingSeekPromise: Promise<PresentedFrame>;
          }
        ).__pendingSeekPromise,
    );
  }
  return last;
}

test.use({
  viewport: { width: 1280, height: 800 },
  launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
});

test.describe('Video seek frame-boundary accuracy', () => {
  test('lands on exact intended 25 fps (8.360 s both directions), first/final, and 30 fps (35/30 s) frames', async ({
    page,
  }) => {
    const mediaDir = fs.mkdtempSync(path.join(runDir(), 'seek-boundary-25-30-'));
    const vid25 = path.join(mediaDir, 'clip_25fps.mp4');
    const vid30 = path.join(mediaDir, 'clip_30fps.mp4');
    createClip(vid25, { fpsExpr: '25', durationSec: 10 });
    createClip(vid30, { fpsExpr: '30', durationSec: 4 });

    const project = newProject(mediaDir);
    await project.start();
    try {
      const snap = await project.snapshot();
      const assets = (
        snap.metadata as { assets?: readonly { assetId: string; aliasPath: string }[] }
      ).assets!;
      const a25 = assets.find((a) => a.aliasPath.endsWith('clip_25fps.mp4'))!;
      const a30 = assets.find((a) => a.aliasPath.endsWith('clip_30fps.mp4'))!;
      const removeCommands = snap.document.tracks.flatMap((tr) =>
        tr.clips.map((c) => ({ kind: 'removeClip', clipId: c.id })),
      );

      expect(
        await project.postEdit(await project.revision(), [
          ...removeCommands,
          { kind: 'setStage', width: 640, height: 360 },
          {
            kind: 'insertClip',
            clipId: 'c-25',
            mediaId: a25.assetId,
            trackId: 'v1',
            at: at25(0),
            sourceIn: at25(0),
            sourceOut: at25(250),
          },
          {
            kind: 'insertClip',
            clipId: 'c-30-f35',
            mediaId: a30.assetId,
            trackId: 'v1',
            at: at25(250),
            sourceIn: { ticks: '5', rateNumerator: 30, rateDenominator: 1 },
            sourceOut: { ticks: '95', rateNumerator: 30, rateDenominator: 1 },
          },
        ]),
      ).toBe(200);

      await openEditor(page, { expectProject: false });
      await expect(page.locator('.kator-timeline-clip[data-clip-id="c-25"]')).toBeVisible();
      await waitForMediaSettled(page);
      await installPresentedObserver(page);

      // 25 fps: seek near 8.32 s, then step forward 1 frame to exact 8.360 s (frame 209).
      const near832 = await clickRulerAtSec(page, 8.32);
      const stepsTo836 = Math.round((8.36 - near832.timelineSec) * 25);
      const fwd836 =
        stepsTo836 > 0
          ? await stepFramesAndRead(page, 'forward', stepsTo836)
          : stepsTo836 < 0
            ? await stepFramesAndRead(page, 'backward', -stepsTo836)
            : near832;
      expect(fwd836.timelineSec).toBeCloseTo(8.36, 3);
      expect(Math.abs(fwd836.mediaTime - 8.36)).toBeLessThan(0.017);

      // Seek past 8.360 s (9.20 s) and step backward to exact 8.360 s.
      await clickRulerAtSec(page, 9.2);
      const near840 = await clickRulerAtSec(page, 8.4);
      const backSteps = Math.round((near840.timelineSec - 8.36) * 25);
      const bwd836 =
        backSteps > 0
          ? await stepFramesAndRead(page, 'backward', backSteps)
          : backSteps < 0
            ? await stepFramesAndRead(page, 'forward', -backSteps)
            : near840;
      expect(bwd836.timelineSec).toBeCloseTo(8.36, 3);
      expect(Math.abs(bwd836.mediaTime - 8.36)).toBeLessThan(0.017);

      // First frame (0 s) via Jump to start, and trimmed final frame (9.96 s).
      await page.evaluate(() => (window as unknown as { __seekArm: () => boolean }).__seekArm());
      await page.getByRole('button', { name: 'Jump to start' }).click();
      const firstFrame = await page.evaluate(
        () =>
          (
            window as unknown as {
              __pendingSeekPromise: Promise<PresentedFrame>;
            }
          ).__pendingSeekPromise,
      );
      expect(Math.abs(firstFrame.mediaTime - 0)).toBeLessThan(0.017);

      const nearEnd = await clickRulerAtSec(page, 9.96);
      expect(Math.abs(nearEnd.mediaTime - nearEnd.timelineSec)).toBeLessThan(0.017);

      // 30 fps clip starting at timeline t=10.0 s with sourceIn=5/30 s -> timeline t=11.0 s is source frame 35 (35/30 s).
      const in30 = await clickRulerAtSec(page, 11.0);
      const expected30 = 5 / 30 + (in30.timelineSec - 10.0);
      expect(Math.abs(in30.mediaTime - expected30)).toBeLessThan(0.017);

      // Each jump into the other clip loads its file, whose first frame must not flash up.
      for (const sec of [8.32, 11.0, 8.32, 11.0, 8.32, 11.0]) {
        const { shown, timelineSec } = await clickRulerAtSec(page, sec);
        const expected = timelineSec < 10 ? timelineSec : 5 / 30 + (timelineSec - 10);
        for (const frame of shown) expect(Math.abs(frame - expected)).toBeLessThan(0.017);
      }
    } finally {
      await project.stop();
      fs.rmSync(mediaDir, { recursive: true, force: true });
    }
  });

  test('preserves fractional (23.976 / 29.97), mixed-rate, VFR, secondary video, and export parity', async ({
    page,
  }) => {
    const mediaDir = fs.mkdtempSync(path.join(runDir(), 'seek-boundary-ntsc-vfr-'));
    const vid23976 = path.join(mediaDir, 'clip_23976.mp4');
    const vid2997 = path.join(mediaDir, 'clip_2997.mp4');
    const vidVfr = path.join(mediaDir, 'clip_vfr.mp4');
    createClip(vid23976, { fpsExpr: '24000/1001', durationSec: 3 });
    createClip(vid2997, { fpsExpr: '30000/1001', durationSec: 3 });
    createClip(vidVfr, { fpsExpr: '25', durationSec: 3, vfr: true });

    const project = newProject(mediaDir);
    await project.start();
    await project.stop();
    const filmPath = path.join(project.projectDir, 'film.html');
    const filmHtml = fs.readFileSync(filmPath, 'utf8');
    fs.writeFileSync(
      filmPath,
      filmHtml.replace('</body>', '<section id="v2"></section></body>'),
      'utf8',
    );
    await project.start();

    try {
      const snap = await project.snapshot();
      const assets = (
        snap.metadata as { assets?: readonly { assetId: string; aliasPath: string }[] }
      ).assets!;
      const a23976 = assets.find((a) => a.aliasPath.endsWith('clip_23976.mp4'))!;
      const a2997 = assets.find((a) => a.aliasPath.endsWith('clip_2997.mp4'))!;
      const aVfr = assets.find((a) => a.aliasPath.endsWith('clip_vfr.mp4'))!;
      const removeCommands = snap.document.tracks.flatMap((tr) =>
        tr.clips.map((c) => ({ kind: 'removeClip', clipId: c.id })),
      );

      const expected23976 = (35 * 1001) / 24000;
      const expected2997 = (35 * 1001) / 30000;
      expect(
        await project.postEdit(await project.revision(), [
          ...removeCommands,
          { kind: 'setStage', width: 640, height: 360 },
          {
            kind: 'insertClip',
            clipId: 'c-23976',
            mediaId: a23976.assetId,
            trackId: 'v1',
            at: at25(0),
            sourceIn: { ticks: '35', rateNumerator: 24000, rateDenominator: 1001 },
            sourceOut: { ticks: '59', rateNumerator: 24000, rateDenominator: 1001 },
          },
          {
            kind: 'insertClip',
            clipId: 'c-2997-ov',
            mediaId: a2997.assetId,
            trackId: 'v2',
            at: at25(0),
            sourceIn: { ticks: '35', rateNumerator: 30000, rateDenominator: 1001 },
            sourceOut: { ticks: '65', rateNumerator: 30000, rateDenominator: 1001 },
          },
          {
            kind: 'insertClip',
            clipId: 'c-vfr',
            mediaId: aVfr.assetId,
            trackId: 'v1',
            at: at25(25),
            sourceIn: at25(0),
            sourceOut: at25(50),
          },
        ]),
      ).toBe(200);

      await openEditor(page, { expectProject: false });
      await expect(page.locator('.kator-timeline-clip[data-clip-id="c-23976"]')).toBeVisible();
      await waitForMediaSettled(page);
      await installPresentedObserver(page);

      // Seek into VFR clip (t=1.2 s) then Jump to start (t=0 s) for 23.976 fps + 29.97 fps overlay.
      const vfrSample = await clickRulerAtSec(page, 1.2);
      expect(Math.abs(vfrSample.mediaTime - (vfrSample.timelineSec - 1.0))).toBeLessThan(0.05);

      await page.evaluate(() => (window as unknown as { __seekArm: () => boolean }).__seekArm());
      await page.getByRole('button', { name: 'Jump to start' }).click();
      const ntscSample = await page.evaluate(
        () =>
          (
            window as unknown as {
              __pendingSeekPromise: Promise<PresentedFrame>;
            }
          ).__pendingSeekPromise,
      );
      expect(Math.abs(ntscSample.mediaTime - expected23976)).toBeLessThan(0.017);

      const secTime = await page.evaluate(() =>
        Promise.race([
          (window as unknown as { __overlaySeekPromise: Promise<number> }).__overlaySeekPromise,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
        ]),
      );
      expect(secTime).not.toBeNull();
      expect(Math.abs((secTime ?? 0) - expected2997)).toBeLessThan(0.034);

      // Export MP4 and confirm expected frame count without export timing change.
      const outMp4 = await project.exportMp4('ntsc_parity.mp4');
      const streamInfo = execFileSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=nb_frames',
          '-of',
          'json',
          outMp4,
        ],
        { encoding: 'utf8' },
      );
      const parsed = JSON.parse(streamInfo) as {
        streams?: Array<{ nb_frames?: string }>;
      };
      expect(Number(parsed.streams?.[0]?.nb_frames ?? 0)).toBe(72);
    } finally {
      await project.stop();
      fs.rmSync(mediaDir, { recursive: true, force: true });
    }
  });
});
