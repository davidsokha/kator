import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, newProject, openEditor, runDir, test, waitForMediaSettled } from './harness.js';

/**
 * Validates #116 (per-shot split + pan reframing on a 1920x1080 2.39:1 letterboxed reverse-shot
 * source): distinct framing across cuts, zoom threshold for bar-free 9:16 fill, undo/redo, and
 * persistence + UI hydration across page reload (not a full server project close/reopen).
 */
let mediaDir: string;

async function waitForSeekedFrame(page: Page, targetSeconds: number): Promise<void> {
  await expect
    .poll(async () =>
      page.evaluate((target) => {
        const video = document.querySelector('video');
        if (!video) return false;
        return (
          video.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - target) < 0.1
        );
      }, targetSeconds),
    )
    .toBe(true);
}

test.beforeAll(() => {
  mediaDir = path.join(runDir(), 'reframe-116-media');
  fs.mkdirSync(mediaDir, { recursive: true });
  // 0..2s: left cyan speaker marker (x=220..540); 2..4s: right amber speaker marker (x=1380..1700).
  // 2.39:1 active picture is 1920x804 centered inside 1920x1080 (138px black bars top and bottom).
  const filter = [
    'color=c=#334155:s=1920x804:r=30:d=4[bg]',
    '[bg]drawbox=x=220:y=160:w=320:h=480:color=#00e5ff@1:t=fill:enable=lt(t\\,2)[s1]',
    '[s1]drawbox=x=1380:y=160:w=320:h=480:color=#ffcc00@1:t=fill:enable=gte(t\\,2)[s2]',
    '[s2]pad=1920:1080:0:138:color=black[v]',
  ].join(';');
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-v',
    'error',
    '-y',
    '-filter_complex',
    filter,
    '-map',
    '[v]',
    '-t',
    '4',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-threads',
    '1',
    '-g',
    '30',
    '-fflags',
    '+bitexact',
    '-flags',
    '+bitexact',
    '-map_metadata',
    '-1',
    '-movflags',
    '+faststart',
    path.join(mediaDir, 'reverse_shot.mp4'),
  ]);
});

test('splits reverse-shot clip, applies distinct per-shot pan/zoom, undoes, redoes, and survives page reload', async ({
  page,
}) => {
  const project = newProject(mediaDir);
  await project.start();
  const shots = process.env['KATOR_E2E_SHOTS'];
  if (shots) fs.mkdirSync(shots, { recursive: true });
  try {
    // Configure vertical 9:16 (1080x1920) stage through the authoritative edit command path.
    const initialSnap = await project.snapshot();
    expect(
      await project.postEdit(initialSnap.metadata.activeRevision, [
        { kind: 'setStage', width: 1080, height: 1920 },
      ]),
    ).toBe(200);

    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page, { expectProject: false });
    await expect(page.getByRole('button', { name: /^reverse shot on v1/i })).toBeVisible();
    await waitForMediaSettled(page);

    const initialClip = page.getByRole('button', { name: /^reverse shot on v1/i });
    await initialClip.click();
    await page.getByRole('button', { name: 'Fill frame' }).click();

    const zoomInput = page.getByLabel('Zoom, exact value');
    const xInput = page.getByLabel('Left–right, exact value');

    const framingOf = (attrs: Record<string, string | true> | undefined) =>
      String(attrs?.['data-kator-framing'] ?? '');
    const parsedFraming = (attrs: Record<string, string | true> | undefined) => {
      const raw = framingOf(attrs);
      return raw ? (JSON.parse(raw) as { x: number; zoom: number }) : null;
    };
    const videoClipsSorted = async () =>
      (await project.snapshot()).document.tracks
        .flatMap((t) => t.clips)
        .filter((c) => c.tag === 'video')
        .sort((a, b) => Number(a.at.ticks) - Number(b.at.ticks));
    const clipById = async (id: string) =>
      (await project.snapshot()).document.tracks.flatMap((t) => t.clips).find((c) => c.id === id);

    // Set 128% zoom (expected to still leave narrow letterbox bars on 2.39:1 inside 1080x1920).
    await zoomInput.fill('128');
    await zoomInput.press('Enter');
    await expect
      .poll(async () => parsedFraming((await videoClipsSorted())[0]?.attrs)?.zoom ?? 0)
      .toBeCloseTo(1.28, 2);
    if (shots) {
      await waitForSeekedFrame(page, 0);
      await page.screenshot({ path: path.join(shots, 'reframe-128pct.png') });
    }

    // Set 135% zoom for bar-free 2.39:1 fill inside 1080x1920.
    await zoomInput.fill('135');
    await zoomInput.press('Enter');
    await expect
      .poll(async () => parsedFraming((await videoClipsSorted())[0]?.attrs)?.zoom ?? 0)
      .toBeCloseTo(1.35, 2);

    // Seek to 0:02.000 (frame 60) via the native setter on the playhead slider, then split with S.
    const seek = page.getByRole('slider', { name: 'Scrub playhead' });
    await seek.evaluate((el) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(el, '2');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    // Blur the slider so `S` reaches the global editor shortcut (INPUT tags suppress shortcuts).
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(page.getByLabel('Playhead timecode')).toHaveText('00:00:02.000');
    await page.keyboard.press('s');
    await expect(page.getByRole('button', { name: /reverse shot on v1/i })).toHaveCount(2);

    const clipsAfterSplit = await videoClipsSorted();
    expect(clipsAfterSplit).toHaveLength(2);
    const shot1Id = clipsAfterSplit[0]!.id;
    const shot2Id = clipsAfterSplit[1]!.id;

    // Shot 1 (left cyan speaker at source x=380): X = -372 px centers it at stage x=540 (x ~= +1.2889).
    const shot1 = page.getByRole('button', { name: /reverse shot on v1/i }).nth(0);
    await shot1.click();
    await xInput.fill('-372');
    await xInput.press('Enter');
    await expect
      .poll(async () => parsedFraming((await clipById(shot1Id))?.attrs)?.x ?? 0)
      .toBeGreaterThan(1.2);

    // Seek to 0:01.000 and capture Shot 1 after preview finishes seeking.
    await seek.evaluate((el) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(el, '1');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    if (shots) {
      await waitForSeekedFrame(page, 1);
      await page.screenshot({ path: path.join(shots, 'reframe-shot1-cyan.png') });
    }

    // Shot 2 (right amber speaker at source x=1540): X = -3156 px centers it at stage x=540 (x ~= -1.2889).
    const shot2 = page.getByRole('button', { name: /reverse shot on v1/i }).nth(1);
    await shot2.click();
    await xInput.fill('-3156');
    await xInput.press('Enter');
    await expect
      .poll(async () => parsedFraming((await clipById(shot2Id))?.attrs)?.x ?? 0)
      .toBeLessThan(-1.2);

    const bothFramed = await videoClipsSorted();
    const f1 = parsedFraming(bothFramed[0]!.attrs)!;
    const f2 = parsedFraming(bothFramed[1]!.attrs)!;
    expect(f1.zoom).toBeCloseTo(1.35, 2);
    expect(f2.zoom).toBeCloseTo(1.35, 2);
    expect(f1.x).toBeGreaterThan(1.2);
    expect(f2.x).toBeLessThan(-1.2);
    const shot2Raw = framingOf(bothFramed[1]!.attrs);
    const shot1Raw = framingOf(bothFramed[0]!.attrs);
    const shot2Rev = await project.revision();

    // Seek to 0:03.000 and capture Shot 2 after preview finishes seeking.
    await seek.evaluate((el) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(el, '3');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    if (shots) {
      await waitForSeekedFrame(page, 3);
      await page.screenshot({ path: path.join(shots, 'reframe-shot2-amber.png') });
    }

    // Undo reverts Shot 2 framing back to x=0 while keeping Shot 1 framing intact.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Control+z');
    await expect
      .poll(async () => {
        const rev = await project.revision();
        const u1 = parsedFraming((await clipById(shot1Id))?.attrs);
        const u2 = parsedFraming((await clipById(shot2Id))?.attrs);
        return {
          revChanged: rev !== shot2Rev,
          shot1Kept: u1 !== null && Math.abs(u1.x - f1.x) < 0.001,
          shot2Reset: u2 !== null && Math.abs(u2.x) < 0.001,
        };
      })
      .toEqual({ revChanged: true, shot1Kept: true, shot2Reset: true });

    // Redo restores Shot 2 framing exactly.
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(async () => framingOf((await clipById(shot2Id))?.attrs)).toBe(shot2Raw);

    // Page reload (not a server project close/reopen) persists distinct framing AND hydrates Inspector X.
    await page.reload();
    await waitForMediaSettled(page);
    const afterReload = await videoClipsSorted();
    expect(framingOf(afterReload[0]!.attrs)).toBe(shot1Raw);
    expect(framingOf(afterReload[1]!.attrs)).toBe(shot2Raw);

    const reloadedClips = page.getByRole('button', { name: /reverse shot on v1/i });
    await expect(reloadedClips).toHaveCount(2);
    await reloadedClips.nth(0).click();
    await expect(xInput).toHaveValue('-372');
    await reloadedClips.nth(1).click();
    await expect(xInput).toHaveValue('-3156');
  } finally {
    await project.stop();
  }
});
