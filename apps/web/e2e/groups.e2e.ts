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

const shape = (clipId: string, trackId: string, start: number, props: object, length = 60) => ({
  kind: 'applyTemplate',
  ...{ clipId, trackId, at: at(start), duration: at(length) },
  ...{ templateId: 'shape', version: 1, props },
});

const LOOK = {
  ...{ rotate: 0, flipX: false, flipY: false, brightness: 0, contrast: 0, saturation: 0 },
};
const FOOTAGE = { mode: 'fit', zoom: 0.5, x: 0.2, y: -0.15 };

/** A card with a moving dot on it, and footage too if asked, as one group over a plain background. */
async function card(project: KatorProject, settings: readonly object[], withFootage = false) {
  const { document } = await project.snapshot();
  const footage = document.tracks
    .flatMap((track) => track.clips)
    .find(({ tag }) => tag === 'video');
  const commands = [
    ...document.tracks.flatMap((track) =>
      track.clips
        .filter((clip) => !withFootage || clip.id !== footage?.id)
        .map((clip) => ({ kind: 'removeClip', clipId: clip.id })),
    ),
    { kind: 'setStage', width: W, height: H },
    ...['v11', 'v14'].map((trackId) => ({ kind: 'addTrack', trackId, trackKind: 'video' })),
    ...['t12', 't13'].map((trackId) => ({
      kind: 'addTrack',
      trackId,
      trackKind: 'overlay',
    })),
    shape(
      ...(['back', 'v11', 0] as const),
      { shape: 'rectangle', width: 1000, height: 1000, color: '5C7C8A' },
      130,
    ),
    // Without its fades, which FFmpeg rounds to whole frames.
    { kind: 'setKeyframes', clipId: 'back', keyframes: [{ atMs: 0, opacity: 100 }] },
    shape('card', 't12', 0, {
      ...{ shape: 'rectangle', x: 35, y: 45, width: 60, height: 50, round: 30 },
      ...{ color: 'D3EF8D', outline: 3, outlineColor: '171916' },
    }),
    shape('dot', 't13', 10, {
      ...{ shape: 'ellipse', x: 50, y: 60, width: 20, height: 20, color: 'FF5533' },
    }),
    {
      kind: 'setKeyframes',
      clipId: 'dot',
      keyframes: [
        { atMs: 0, x: 0, ease: 'linear' },
        { atMs: 1500, x: -0.2 },
      ],
    },
    ...(withFootage
      ? [
          { kind: 'move', clipId: footage!.id, trackId: 'v14', at: at(0) },
          { kind: 'setFraming', clipId: footage!.id, framing: FOOTAGE },
          { kind: 'trim', clipId: footage!.id, sourceIn: at(0), sourceOut: at(60) },
        ]
      : []),
    {
      kind: 'makeGroup',
      groupId: 'grouped',
      clipIds: ['card', 'dot', ...(withFootage ? [footage!.id] : [])],
      name: 'Card',
      middle: { x: 0.35, y: 0.45 },
    },
    ...settings,
  ];
  expect(await project.postEdit(await project.revision(), commands)).toBe(200);
}

async function compare(
  page: Page,
  project: KatorProject,
  frames: readonly number[],
  limit = { mean: 2.5, far: 0.003 },
) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openEditor(page, { expectProject: false });
  const exported = await project.exportMp4('groups.mp4');
  for (const frame of frames) {
    await goToFrame(page, frame);
    await expect(page.locator('svg[data-template-clip="card"]')).toHaveCount(1);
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
    expect.soft(sum / made.length, label).toBeLessThan(limit.mean);
    expect.soft(far / made.length, label).toBeLessThan(limit.far);
  }
}

/** The card grows, turns, fades and is seen through a mask, all as one picture. */
test('draws a group in the preview as in the export', async ({ page, project }) => {
  test.setTimeout(90_000);
  await card(project, [
    {
      kind: 'setShape',
      clipId: 'grouped',
      shape: { kind: 'ellipse', x: 0.35, y: 0.45, width: 0.3, height: 0.45, feather: 20 },
    },
    {
      kind: 'setKeyframes',
      clipId: 'grouped',
      keyframes: [
        { atMs: 0, zoom: 0.8, x: 0, y: 0, angle: 0, opacity: 30, ease: 'linear' },
        { atMs: 1500, zoom: 1.6, x: 0.15, y: 0.05, angle: 20, opacity: 100 },
      ],
    },
  ]);
  await compare(page, project, [12, 30, 50]);
});

test('draws a group without settings of its own as its pieces', async ({ page, project }) => {
  test.setTimeout(90_000);
  await card(project, []);
  await compare(page, project, [5, 40]);
});

test('draws footage in a turned group as in the export', async ({ page, project }) => {
  test.setTimeout(90_000);
  await card(
    project,
    [
      {
        kind: 'setFraming',
        clipId: 'grouped',
        framing: { mode: 'fit', zoom: 1.3, x: 0.1, y: 0.05, angle: -12 },
      },
      { kind: 'setClipLook', clipId: 'grouped', look: { ...LOOK, opacity: 80 } },
    ],
    true,
  );
  // Colours of decoded video differ a little more between the browser and FFmpeg.
  await compare(page, project, [12, 40], { mean: 6, far: 0.03 });
});

const TRANSITIONS = [
  { type: 'dissolve' },
  { type: 'slide', from: 'right' },
  { type: 'push', from: 'bottom' },
  { type: 'wipe', from: 'left' },
  { type: 'circle' },
  { type: 'zoom' },
];

/** A group with footage and one that is see-through around its card, turned and enlarged. */
for (const { type, ...rest } of TRANSITIONS) {
  test(`draws a ${type} between groups as in the export`, async ({ page, project }) => {
    test.setTimeout(90_000);
    await card(
      project,
      [
        shape('next', 't13', 70, {
          ...{ shape: 'ellipse', x: 60, y: 50, width: 70, height: 60, color: 'F2C14E' },
        }),
        {
          ...{ kind: 'makeGroup', groupId: 'second', clipIds: ['next'] },
          ...{ name: 'Next', middle: { x: 0.6, y: 0.5 } },
        },
        {
          kind: 'setFraming',
          clipId: 'second',
          framing: { mode: 'fit', zoom: 1.4, x: 0.05, y: 0, angle: 15 },
        },
        {
          ...{ kind: 'setTransition', clipId: 'second' },
          transition: { type, durationMs: 1000, ...rest },
        },
      ],
      true,
    );
    await compare(page, project, [50, 58], { mean: 6, far: 0.03 });
  });
}

/** Real input: two shapes become one clip that is opened, changed and taken apart. */
test('makes a group, opens it, moves a piece and ungroups', async ({ page, project }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openEditor(page);
  await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
  const revision = async () => revisionNumber(await project.revision());
  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Home');
  for (let step = 0; step < 12; step += 1) await page.keyboard.press('ArrowRight');
  await page.getByRole('button', { name: 'Shapes', exact: true }).click();
  const start = await revision();
  await page.getByRole('option', { name: 'Box', exact: true }).click();
  await page.getByRole('button', { name: 'Add shape' }).click();
  await expect.poll(revision).toBe(start + 1);
  await page.getByRole('option', { name: 'Arrow', exact: true }).click();
  await page.getByRole('button', { name: 'Add shape' }).click();
  await expect.poll(revision).toBe(start + 2);
  const clips = page.locator('[data-clip-id]');
  const [box, arrow] = [clips.filter({ hasText: 'Box' }), clips.filter({ hasText: 'Arrow' })];
  await box.click();
  await arrow.click({ modifiers: ['Control'] });
  await page.keyboard.press('Control+g');
  await expect.poll(revision).toBe(start + 3);
  const group = clips.filter({ hasText: 'Group 1' });
  await expect(group).toHaveAttribute('aria-selected', 'true');
  await expect(box).toHaveCount(0);
  for (let step = 0; step < 15; step += 1) await page.keyboard.press('ArrowRight');
  await page.screenshot({ path: test.info().outputPath('grouped.png') });

  // Dragged on the picture, both move together.
  const drawn = page.locator('svg[data-template-clip]');
  await expect(drawn).toHaveCount(2);
  const stage = (await page.locator('.kator-preview-stage').first().boundingBox())!;
  const [x, y] = [stage.x + stage.width / 2, stage.y + stage.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 40, { steps: 6 });
  await page.mouse.up();
  await expect.poll(revision).toBe(start + 4);
  await expect(page.locator('.kator-preview-group--boxed')).toHaveCSS(
    'transform',
    /matrix\(1, 0, 0, 1, /,
  );

  // A double click on the picture opens it. The film stays in view, and a piece moves alone.
  await page.mouse.dblclick(x + 60, y + 40);
  const strip = page.getByRole('group', { name: 'The group that is open' });
  await expect(strip).toContainText('Group 1');
  await expect(clips).toHaveCount(2);
  await expect(page.locator('.kator-preview-stage video').first()).toBeVisible();
  await box.click();
  const boxed = drawn.first();
  const before = (await boxed.locator('path').first().boundingBox())!;
  await page.mouse.move(before.x + 12, before.y + before.height - 12);
  await page.mouse.down();
  await page.mouse.move(before.x - 38, before.y + before.height - 12, { steps: 6 });
  await page.mouse.up();
  await expect.poll(revision).toBe(start + 5);
  await page.screenshot({ path: test.info().outputPath('open.png') });
  // It follows the pointer, also inside a group that was moved.
  await expect
    .poll(async () => (await boxed.locator('path').first().boundingBox())!.x)
    .toBeLessThan(before.x - 44);

  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(strip).toHaveCount(0);
  await expect(group).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+Shift+g');
  await page.screenshot({ path: test.info().outputPath('ungroup.png') });
  await page.getByRole('dialog').getByRole('button', { name: 'Ungroup' }).click();
  await expect.poll(revision).toBe(start + 6);
  await expect(box).toHaveCount(1);
  await expect(arrow).toHaveCount(1);

  await page.locator('.kator-timeline-toolbar__summary').click();
  await page.keyboard.press('Control+z');
  await expect(group).toHaveCount(1);
  await expect(page.locator('.kator-preview-group--boxed')).toHaveCount(1);
});
