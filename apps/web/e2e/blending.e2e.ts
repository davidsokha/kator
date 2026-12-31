import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import {
  type KatorProject,
  expect,
  openEditor,
  revisionNumber,
  test,
  waitForMediaSettled,
} from './harness.js';

const [W, H, FPS] = [640, 360, 30];
const at = (frames: number) => ({ ticks: String(frames), rateNumerator: FPS, rateDenominator: 1 });

const rgb = (input: readonly string[], filter: string, data?: Buffer) =>
  execFileSync(
    'ffmpeg',
    [
      ...['-v', 'error', ...input, '-vf', filter, '-frames:v', '1'],
      ...['-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
    ],
    { input: data, maxBuffer: 1 << 24 },
  );

const SMALL = `scale=${String(W / 2)}:${String(H / 2)}:flags=area`;

/** The preview's picture, as the browser really draws it. */
async function seen(page: Page): Promise<Buffer> {
  await page.mouse.move(0, 0);
  const shot = await page.locator('.kator-preview-stage').screenshot();
  return rgb(['-f', 'png_pipe', '-i', 'pipe:0'], SMALL, shot);
}
const difference = (a: Buffer, b: Buffer) => {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length;
};

async function goToFrame(page: Page, frame: number) {
  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Home');
  for (let step = 0; step < Math.floor(frame / FPS); step += 1) {
    await page.keyboard.press('Shift+ArrowRight');
  }
  for (let step = 0; step < frame % FPS; step += 1) await page.keyboard.press('ArrowRight');
  await waitForMediaSettled(page);
  // An upper video stays unseen until the browser shows its frame.
  await expect(page.locator('.kator-preview-stage [data-first-frame]')).toHaveCount(0);
}

/** Test bars, with a moving pattern over them that changes how it blends every half second. */
async function pattern(project: KatorProject, more: readonly object[] = []) {
  const { document, metadata } = await project.snapshot();
  const media = (name: string) => {
    const found = metadata.assets.find(({ aliasPath }) => aliasPath.includes(name));
    if (!found) throw new Error(`No media ${name}`);
    return found.assetId;
  };
  const commands = [
    ...document.tracks.flatMap((track) =>
      track.clips.map((clip) => ({ kind: 'removeClip', clipId: clip.id })),
    ),
    { kind: 'setStage', width: W, height: H },
    ...['v11', 'v12'].map((trackId) => ({ kind: 'addTrack', trackId, trackKind: 'video' })),
    {
      ...{ kind: 'insertClip', clipId: 'below', mediaId: media('bars_a'), trackId: 'v11' },
      ...{ at: at(0), sourceIn: at(0), sourceOut: at(75) },
    },
    ...MODES.flatMap((blend, index) => [
      {
        ...{ kind: 'insertClip', clipId: blend, mediaId: media('pattern_c'), trackId: 'v12' },
        ...{ at: at(index * 15), sourceIn: at(index * 15), sourceOut: at(index * 15 + 15) },
      },
      { kind: 'setClipBlend', clipId: blend, blend },
    ]),
    ...more,
  ];
  expect(await project.postEdit(await project.revision(), commands)).toBe(200);
}
const MODES = ['screen', 'multiply', 'overlay', 'lighten', 'darken'] as const;

const MIDDLES = MODES.map((mode, index) => [mode, index * 15 + 7] as const);

async function compare(
  page: Page,
  project: KatorProject,
  moments: readonly (readonly [name: string, frame: number])[] = MIDDLES,
) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openEditor(page, { expectProject: false });
  const exported = await project.exportMp4('blending.mp4');
  const pictures: Buffer[] = [];
  for (const [mode, frame] of moments) {
    await goToFrame(page, frame);
    const shown = await seen(page);
    await page.screenshot({ path: test.info().outputPath(`${mode}.png`) });
    const made = rgb(['-i', exported], `select=eq(n\\,${String(frame)}),${SMALL}`);
    // Colours of decoded video differ a little between the browser and FFmpeg.
    expect.soft(difference(shown, made), mode).toBeLessThan(6);
    pictures.push(made);
  }
  return pictures;
}

test('draws every way of blending in the preview as in the export', async ({ page, project }) => {
  test.setTimeout(90_000);
  await pattern(project);
  await compare(page, project);
});

test('hands over to a clip that blends in another way while it plays', async ({
  page,
  project,
}) => {
  // Over a box instead of footage, so that the blended clips are the ones that lead playback.
  await pattern(project, [
    { kind: 'removeClip', clipId: 'below' },
    {
      ...{ kind: 'applyTemplate', clipId: 'box', trackId: 'v11', at: at(0), duration: at(75) },
      ...{ templateId: 'shape', version: 1 },
      props: { shape: 'rectangle', width: 1000, height: 1000, color: '5C7C8A' },
    },
  ]);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openEditor(page, { expectProject: false });
  await goToFrame(page, 0);
  const shown = () =>
    page.evaluate(() => {
      const video = [...document.querySelectorAll<HTMLElement>('.kator-preview-video')].find(
        (item) => !item.classList.contains('kator-preview-video--standby'),
      );
      return video ? getComputedStyle(video.parentElement!).mixBlendMode : '';
    });
  expect(await shown()).toBe('screen');
  await page.keyboard.press('Space');
  for (const mode of MODES.slice(1)) await expect.poll(shown, { intervals: [30] }).toBe(mode);
  await page.keyboard.press('Space');
});

test('draws blended clips in a turned group as in the export', async ({ page, project }) => {
  test.setTimeout(90_000);
  await pattern(project, [
    {
      ...{ kind: 'setFraming', clipId: 'below' },
      framing: { mode: 'fit', zoom: 0.7, x: -0.1, y: 0 },
    },
    {
      ...{ kind: 'makeGroup', groupId: 'grouped', clipIds: ['below', ...MODES] },
      ...{ name: 'Lights', middle: { x: 0.5, y: 0.5 } },
    },
    {
      ...{ kind: 'setFraming', clipId: 'grouped' },
      framing: { mode: 'fit', zoom: 0.8, x: 0.05, y: 0, angle: 10 },
    },
  ]);
  await compare(page, project);
});

test('draws blended titles, shapes and groups as in the export', async ({ page, project }) => {
  test.setTimeout(90_000);
  const design = (clipId: string, index: number, templateId: string, props: object) => ({
    ...{ kind: 'applyTemplate', clipId, trackId: 'v13', at: at(index * 15), duration: at(15) },
    ...{ templateId, version: 1, props },
  });
  const box = { shape: 'rectangle', width: 60, height: 60, color: 'E0A050' };
  const blend = (clipId: string, value: string) => ({ kind: 'setClipBlend', clipId, blend: value });
  await pattern(project, [
    { kind: 'addTrack', trackId: 'v13', trackKind: 'video' },
    // The pattern is a piece of a group in two of the parts, and below them it does not blend.
    ...['screen', 'multiply', 'lighten'].map((clipId) => ({ kind: 'removeClip', clipId })),
    ...['overlay', 'darken'].map((clipId) => ({ kind: 'setClipBlend', clipId, blend: null })),
    design('shape', 0, 'shape', box),
    blend('shape', 'screen'),
    design('words', 1, 'free_text', { text: 'BLEND', size: 40, weight: 'heavy', color: '40C0FF' }),
    {
      kind: 'setFraming',
      clipId: 'words',
      framing: { mode: 'fit', zoom: 1.2, x: 0, y: 0, angle: 8 },
    },
    blend('words', 'multiply'),
    design('on-pattern', 2, 'shape', box),
    { kind: 'makeGroup', groupId: 'plain', clipIds: ['overlay', 'on-pattern'], name: 'Plain' },
    blend('plain', 'overlay'),
    design('entering', 3, 'free_text', {
      ...{ text: 'A B', size: 40, weight: 'heavy', color: 'FFC040', motion: 'words_rise' },
    }),
    blend('entering', 'lighten'),
    design('on-turned', 4, 'shape', box),
    { kind: 'makeGroup', groupId: 'turned', clipIds: ['darken', 'on-turned'], name: 'Turned' },
    {
      ...{ kind: 'setFraming', clipId: 'turned' },
      framing: { mode: 'fit', zoom: 0.7, x: 0.05, y: 0, angle: 10 },
    },
    blend('turned', 'darken'),
  ]);
  const pictures = await compare(page, project);
  // Each of them is really there: the same moments without them look different.
  const bare = await project.postEdit(
    await project.revision(),
    ['shape', 'words', 'plain', 'entering', 'turned']
      .map((clipId) => blend(clipId, ''))
      .map((command) => ({ ...command, blend: null })),
  );
  expect(bare).toBe(200);
  const plain = await project.exportMp4('plain.mp4');
  for (const [i, [mode, frame]] of MIDDLES.entries()) {
    const made = rgb(['-i', plain], `select=eq(n\\,${String(frame)}),${SMALL}`);
    expect.soft(difference(pictures[i]!, made), mode).toBeGreaterThan(2);
  }
});

test('draws a dissolve between blended clips as in the export', async ({ page, project }) => {
  test.setTimeout(90_000);
  await pattern(project, [
    ...MODES.slice(2).map((clipId) => ({ kind: 'removeClip', clipId })),
    { kind: 'setClipBlend', clipId: 'multiply', blend: 'lighten' },
    {
      ...{ kind: 'setTransition', clipId: 'multiply' },
      transition: { type: 'dissolve', durationMs: 233 },
    },
  ]);
  await compare(
    page,
    project,
    [12, 15, 18, 21, 22, 24].map((frame) => [`frame ${String(frame)}`, frame] as const),
  );
});

/** A clip above another is not in the picture until its preview is there, which must be said. */
test('says that an upper clip is still being prepared, then draws it as in the export', async ({
  page,
  project,
}) => {
  await pattern(project);
  const { metadata } = await project.snapshot();
  const upper = metadata.assets.find(({ aliasPath }) => aliasPath.includes('pattern_c'))!.assetId;
  await page.addInitScript(() => {
    window.localStorage.setItem('kator.previewProxyMode', 'proxy');
  });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/proxy-prepare', async (route) => {
    if (route.request().postData()?.includes(upper)) await held;
    await route.continue();
  });
  await openEditor(page, { expectProject: false });
  await expect(page.locator('.kator-preview-preparing')).toHaveText(/Preparing preview/);
  await expect(page.locator('.kator-preview-stage video')).toHaveCount(1);
  release();
  await expect(page.locator('.kator-preview-preparing')).toHaveCount(0);
  await expect(page.locator('.kator-preview-stage video[data-preview-layer]')).toHaveCount(1);
  await compare(page, project, [['screen', 7]]);
});

/** Real input: the setting is chosen in the Inspector and undone. */
test('blends a clip from the Inspector', async ({ page, project }) => {
  await pattern(project, [{ kind: 'setClipBlend', clipId: 'screen', blend: null }]);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openEditor(page, { expectProject: false });
  const revision = async () => revisionNumber(await project.revision());
  const start = await revision();
  await goToFrame(page, 5);
  // The left of the pattern is red, that of the bars below it black.
  await expect
    .poll(async () => (await seen(page))[(H / 4) * (W / 2) * 3 + 30])
    .toBeGreaterThan(200);
  const plain = await seen(page);
  await page.locator('.kator-timeline-track-row--video [data-clip-id="screen"]').click();
  await page.getByRole('combobox', { name: 'Blend with what is below' }).click();
  await page.getByRole('option', { name: 'Screen' }).click();
  await expect.poll(revision).toBe(start + 1);
  await expect(page.getByRole('combobox', { name: 'Blend with what is below' })).toContainText(
    'Screen',
  );
  await expect.poll(async () => difference(await seen(page), plain)).toBeGreaterThan(10);
  await page.screenshot({ path: test.info().outputPath('inspector.png') });
  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Control+z');
  await expect.poll(revision).toBe(start + 2);
  // Without the outline of the selected clip, which is drawn over the picture's edges.
  await page.keyboard.press('Escape');
  await expect.poll(async () => difference(await seen(page), plain)).toBeLessThan(1);
});
