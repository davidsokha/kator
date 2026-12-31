import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import { DEFAULT_LOOK } from '@kator/core';
import { expect, openEditor, revisionNumber, test, waitForMediaSettled } from './harness.js';

const [W, H, FPS] = [640, 360, 30];
const at = (frames: number) => ({ ticks: String(frames), rateNumerator: FPS, rateDenominator: 1 });

/** One picture in grey, W by H. */
const grey = (input: readonly string[], filter: string, data?: Buffer) =>
  execFileSync(
    'ffmpeg',
    [
      ...['-v', 'error', ...input, '-vf', filter, '-frames:v', '1'],
      ...['-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'],
    ],
    { input: data, maxBuffer: 1 << 24 },
  );

/** How much light a part of a picture has, and where its middle is. Leaves the edges out. */
function light(picture: Buffer, from = 0, to = H) {
  let [sum, x, y] = [0, 0, 0];
  for (let i = from * W; i < to * W; i += 1) {
    if (i % W < 4 || i % W >= W - 4) continue;
    const value = picture[i]! / 255;
    sum += value;
    x += value * (i % W);
    y += value * Math.floor(i / W);
  }
  return { sum, x: x / sum, y: y / sum };
}

async function goToFrame(page: Page, frame: number) {
  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Home');
  for (let step = 0; step < Math.floor(frame / FPS); step += 1) {
    await page.keyboard.press('Shift+ArrowRight');
  }
  for (let step = 0; step < frame % FPS; step += 1) await page.keyboard.press('ArrowRight');
  await waitForMediaSettled(page);
}

/** The whole path: two halves of an editable word, as the browser and the exporter draw them. */
test('cuts a title in two halves that move apart, in the preview as in the export', async ({
  page,
  project,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { document } = await project.snapshot();
  const angle = 8;
  const turn = (angle * Math.PI) / 180;
  const half = (clipId: string, direction: 1 | -1) => [
    {
      kind: 'applyTemplate',
      clipId,
      trackId: direction === 1 ? 'v2' : 'v3',
      at: at(0),
      duration: at(60),
      templateId: 'free_text',
      version: 1,
      props: { text: 'Cut.', size: 40, weight: 'heavy' },
    },
    {
      kind: 'setShape',
      clipId,
      shape: {
        kind: 'rectangle',
        width: 4,
        // The lower half is a hair larger, so that no line shows until they part.
        height: direction === 1 ? 1.996 : 2,
        angle,
        x: 0.5 + (Math.sin(turn) * H) / W,
        y: 0.5 - Math.cos(turn),
        invert: direction === 1,
      },
    },
    { kind: 'setClipLook', clipId, look: { ...DEFAULT_LOOK, opacity: 90 } },
    {
      kind: 'setKeyframes',
      clipId,
      keyframes: [
        { atMs: 0, x: 0, y: 0, zoom: 1, angle: 0, ease: 'hold' },
        { atMs: 500, x: 0, y: 0, zoom: 1, angle: 0, ease: 'linear' },
        { atMs: 1500, x: 0.06 * direction, y: 0.12 * direction, zoom: 1.2, angle: 4 * direction },
      ],
    },
  ];
  const commands = [
    ...document.tracks.flatMap((track) =>
      track.clips.map((clip) => ({ kind: 'removeClip', clipId: clip.id })),
    ),
    { kind: 'setStage', width: W, height: H },
    { kind: 'addTrack', trackId: 'v2', trackKind: 'video' },
    { kind: 'addTrack', trackId: 'v3', trackKind: 'video' },
    ...half('low', 1),
    ...half('high', -1),
  ];
  expect(await project.postEdit(await project.revision(), commands)).toBe(200);
  await openEditor(page, { expectProject: false });
  const titles = page.locator('img[data-template-clip]');
  const exported = await project.exportMp4('title-cut.mp4');

  for (const frame of [12, 30, 45]) {
    await goToFrame(page, frame);
    await expect(titles).toHaveCount(2);
    await page.mouse.move(0, 0);
    const shot = await page.locator('.kator-preview-stage').screenshot();
    if (frame === 45) await page.screenshot({ path: test.info().outputPath('apart.png') });
    const seen = grey(
      ['-f', 'png_pipe', '-i', 'pipe:0'],
      `scale=${String(W)}:${String(H)}:flags=area`,
      shot,
    );
    const made = grey(['-i', exported], `select=eq(n\\,${String(frame)})`);
    for (const [name, from, to] of [
      ['all', 0, H],
      ['upper', 0, H / 2],
      ['lower', H / 2, H],
    ] as const) {
      const [a, b] = [light(seen, from, to), light(made, from, to)];
      const label = `frame ${String(frame)}, ${name}`;
      expect(Math.abs(a.sum - b.sum) / b.sum, label).toBeLessThan(0.03);
      expect(Math.abs(a.x - b.x), label).toBeLessThan(1);
      expect(Math.abs(a.y - b.y), label).toBeLessThan(1);
    }
  }
});

/** Real input on a title: the handles, the Inspector and copying. */
test('moves, turns and masks a title on the preview', async ({ page, project }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openEditor(page);
  await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
  const revision = async () => revisionNumber(await project.revision());
  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Home');
  const { document } = await project.snapshot();
  const start = await revision();
  expect(
    await project.postEdit(await project.revision(), [
      { kind: 'addTrack', trackId: 'v9', trackKind: 'video' },
      {
        kind: 'applyTemplate',
        clipId: 'word',
        trackId: 'v9',
        at: at(0),
        duration: at(60),
        templateId: 'free_text',
        version: 1,
        props: { text: 'Kator', size: 24, weight: 'heavy' },
      },
    ]),
  ).toBe(200);
  expect(document.tracks.length).toBeGreaterThan(0);
  await page.reload();
  const title = page.locator('img[data-template-clip="word"]');
  await expect(title).toBeAttached();
  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Home');
  for (let step = 0; step < 12; step += 1) await page.keyboard.press('ArrowRight');
  const stage = (await page.locator('.kator-preview-stage').first().boundingBox())!;
  const point = (x: number, y: number) =>
    [stage.x + stage.width * x, stage.y + stage.height * y] as const;
  const drag = async (from: readonly [number, number], to: readonly [number, number]) => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 });
    await page.mouse.move(...to, { steps: 4 });
    await page.mouse.up();
  };

  // One drag selects it and moves it.
  await drag(point(0.5, 0.5), point(0.6, 0.7));
  await expect.poll(revision).toBe(start + 2);
  await expect(title).toHaveCSS('transform', /matrix\(1, 0, 0, 1, /);
  await expect(page.getByRole('button', { name: 'Update title' })).toBeAttached();

  // Just outside a corner turns it.
  const corner = (await page.locator('[data-picture-corner="sw"]').boundingBox())!;
  await drag([corner.x - 12, corner.y + corner.height + 12], point(0.2, 0.3));
  await expect.poll(revision).toBe(start + 3);

  const mask = page.getByRole('button', { name: 'Mask', exact: true });
  await mask.scrollIntoViewIfNeeded();
  await mask.click();
  await page
    .getByRole('group', { name: 'Mask shape' })
    .getByRole('button', { name: 'Box' })
    .click();
  await expect.poll(revision).toBe(start + 4);
  await expect(page.locator('mask[data-shape-kind="rectangle"]')).toBeAttached();
  await page.screenshot({ path: test.info().outputPath('masked-title.png') });
  const grip = (await page.locator('.kator-transform__grip').boundingBox())!;
  const middle = [grip.x + grip.width / 2, grip.y + grip.height / 2] as const;
  await drag(middle, [middle[0] + 60, middle[1] + 20]);
  await expect.poll(revision).toBe(start + 5);
  await page.screenshot({ path: test.info().outputPath('mask-moved.png') });
});
