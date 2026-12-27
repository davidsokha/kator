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

async function goToFrame(page: Page, frame: number) {
  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Home');
  for (let step = 0; step < Math.floor(frame / FPS); step += 1) {
    await page.keyboard.press('Shift+ArrowRight');
  }
  for (let step = 0; step < frame % FPS; step += 1) await page.keyboard.press('ArrowRight');
  await waitForMediaSettled(page);
}

const shape = (clipId: string, trackId: string, props: object) => ({
  kind: 'applyTemplate',
  ...{ clipId, trackId, at: at(0), duration: at(60) },
  ...{ templateId: 'shape', version: 1, props },
});
const BACK = shape('back', 't11', {
  ...{ shape: 'rectangle', width: 1000, height: 1000, color: '5C7C8A' },
});

/** Puts shapes on an empty film and compares frames of the preview with the exported ones. */
async function compare(
  page: Page,
  project: KatorProject,
  shapes: readonly object[],
  frames: readonly number[],
) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { document } = await project.snapshot();
  const commands = [
    ...document.tracks.flatMap((track) =>
      track.clips.map((clip) => ({ kind: 'removeClip', clipId: clip.id })),
    ),
    { kind: 'setStage', width: W, height: H },
    ...['t11', 't12', 't13', 't14'].map((trackId) => ({
      kind: 'addTrack',
      trackId,
      trackKind: 'overlay',
    })),
    BACK,
    // Without its fades, which FFmpeg rounds to whole frames.
    { kind: 'setKeyframes', clipId: 'back', keyframes: [{ atMs: 0, opacity: 100 }] },
    ...shapes,
  ];
  expect(await project.postEdit(await project.revision(), commands)).toBe(200);
  await openEditor(page, { expectProject: false });
  const exported = await project.exportMp4('shapes.mp4');

  for (const frame of frames) {
    await goToFrame(page, frame);
    await expect(page.locator('svg[data-template-clip]')).toHaveCount(4);
    await page.mouse.move(0, 0);
    const shot = await page.locator('.kator-preview-stage').screenshot();
    await page.screenshot({ path: test.info().outputPath(`frame-${String(frame)}.png`) });
    // At half the size, so that an edge between two pixels counts little.
    const small = `scale=${String(W / 2)}:${String(H / 2)}:flags=area`;
    const seen = rgb(['-f', 'png_pipe', '-i', 'pipe:0'], small, shot);
    const made = rgb(['-i', exported], `select=eq(n\\,${String(frame)}),${small}`);
    let [sum, far] = [0, 0];
    for (let i = 0; i < made.length; i += 1) {
      const off = Math.abs(made[i]! - seen[i]!);
      sum += off;
      if (off > 40) far += 1;
    }
    const label = `frame ${String(frame)}`;
    expect.soft(sum / made.length, label).toBeLessThan(2.5);
    expect.soft(far / made.length, label).toBeLessThan(0.003);
  }
}

/** The browser and the exporter draw the same shapes, still and moving. */
test('draws shapes in the preview as in the export', async ({ page, project }) => {
  test.setTimeout(90_000);
  const shapes = [
    shape('card', 't12', {
      ...{ shape: 'rectangle', x: 30, y: 40, width: 70, height: 40, round: 40 },
      ...{ color: 'D3EF8D', outline: 3, outlineColor: '171916', shadow: true, motion: 'slide_up' },
    }),
    shape('ring', 't13', {
      ...{ shape: 'ellipse', x: 75, y: 40, width: 40, height: 40 },
      ...{ filled: false, outline: 5, outlineColor: 'FFFFFF' },
    }),
    {
      kind: 'setKeyframes',
      clipId: 'ring',
      keyframes: [
        { atMs: 0, zoom: 0.5, x: 0, ease: 'linear' },
        { atMs: 1500, zoom: 2, x: -0.2 },
      ],
    },
    shape('arrow', 't14', {
      ...{ shape: 'arrow', x: 20, y: 90, toX: 60, toY: 60, thickness: 4 },
      ...{ color: 'FF5533', shadow: true },
    }),
    {
      kind: 'setFraming',
      clipId: 'arrow',
      framing: { mode: 'fit', zoom: 1.4, x: 0.1, y: 0, angle: 12 },
    },
  ];
  // The first while the card still slides in, but after the fades: FFmpeg rounds those to frames.
  await compare(page, project, shapes, [9, 20, 40]);
});

test('lets shapes draw themselves in the preview as in the export', async ({ page, project }) => {
  test.setTimeout(90_000);
  const shapes = [
    shape('card', 't12', {
      ...{ shape: 'rectangle', x: 30, y: 40, width: 70, height: 40, round: 40 },
      ...{ color: 'D3EF8D', outline: 3, outlineColor: '171916', motion: 'open_right' },
    }),
    shape('ring', 't13', {
      ...{ shape: 'ellipse', x: 75, y: 40, width: 50, height: 50, color: '6C86D9' },
      ...{ outline: 5, outlineColor: 'FFFFFF', shadow: true, motion: 'draw' },
    }),
    shape('arrow', 't14', {
      ...{ shape: 'arrow', x: 20, y: 90, toX: 60, toY: 60, thickness: 4 },
      ...{ color: 'F2C14E', shadow: true, motion: 'draw' },
    }),
    // Drawn larger by the exporter, while it draws itself too.
    {
      kind: 'setKeyframes',
      clipId: 'arrow',
      keyframes: [
        { atMs: 0, zoom: 1, ease: 'linear' },
        { atMs: 1500, zoom: 2 },
      ],
    },
  ];
  await compare(page, project, shapes, [0, 4, 12, 23, 40]);
});

/** Real input: from the library to a changed shape, without a command by hand. */
test('adds a shape from the library, changes it and drags it', async ({ page, project }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openEditor(page);
  await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
  const revision = async () => revisionNumber(await project.revision());
  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Home');
  for (let step = 0; step < 12; step += 1) await page.keyboard.press('ArrowRight');
  const start = await revision();

  await page.getByRole('button', { name: 'Shapes', exact: true }).click();
  await page.screenshot({ path: test.info().outputPath('library.png') });
  await page.getByRole('option', { name: /^Box/ }).click();
  await page.getByRole('button', { name: 'Add shape' }).click();
  await expect.poll(revision).toBe(start + 1);
  const drawn = page.locator('svg[data-template-clip]');
  await expect(drawn).toHaveCount(1);
  for (let step = 0; step < 15; step += 1) await page.keyboard.press('ArrowRight');

  // It is selected, so its settings are open. A drag of a slider shows at once and is one edit.
  const round = page.getByRole('slider', { name: 'Round corners' });
  await round.scrollIntoViewIfNeeded();
  const track = (await round.boundingBox())!;
  const shapeOf = () => drawn.locator('path').first().getAttribute('d');
  const square = await shapeOf();
  await page.mouse.move(track.x + 4, track.y + track.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width * 0.6, track.y + track.height / 2, { steps: 5 });
  await expect.poll(shapeOf).not.toBe(square);
  expect(await revision()).toBe(start + 1);
  await page.mouse.up();
  await expect.poll(revision).toBe(start + 2);
  const rounded = await shapeOf();
  expect(rounded).not.toBe(square);

  await page.getByRole('switch', { name: 'Filled' }).click();
  await expect.poll(revision).toBe(start + 3);
  await page.screenshot({ path: test.info().outputPath('outline.png') });
  await page.getByRole('switch', { name: 'Filled' }).click();
  await expect.poll(revision).toBe(start + 4);

  const stage = (await page.locator('.kator-preview-stage').first().boundingBox())!;
  const middle = [stage.x + stage.width / 2, stage.y + stage.height / 2] as const;
  await page.mouse.move(...middle);
  await page.mouse.down();
  await page.mouse.move(middle[0] + 60, middle[1] + 40, { steps: 6 });
  await page.mouse.up();
  await expect.poll(revision).toBe(start + 5);
  await expect(drawn).toHaveCSS('transform', /matrix\(1, 0, 0, 1, /);
  await page.screenshot({ path: test.info().outputPath('moved.png') });

  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(drawn.locator('path')).toHaveCount(1);
  await expect(page.getByRole('switch', { name: 'Filled' })).not.toBeChecked();
});
