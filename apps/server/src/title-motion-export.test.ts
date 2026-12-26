import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ClipFraming,
  ClipKeyframe,
  ClipLook,
  ClipShape,
  ProjectMetadata,
  SafeScalar,
} from '@kator/contracts';
import {
  framingWith,
  keyframeValuesAt,
  layoutTemplate,
  normalizeTemplateProps,
  parseTemplateShot,
  renderTemplateShot,
  templateOffset,
  templateSlide,
  titleBox,
} from '@kator/core';
import { buildCompositionRenderPlan, renderComposition } from './media-export.js';
import { MediaProxyManager } from './media-proxy.js';

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const FPS = 30;
const [W, H] = [640, 360];
const SECONDS = 2;
let dir: string;
let media: MediaProxyManager;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-title-motion-'));
  media = new MediaProxyManager({ cacheDir: path.join(dir, 'cache') });
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const metadata = {
  schemaVersion: 1,
  projectId: 'p',
  name: 'Test',
  defaultTimebase: { rateNumerator: FPS, rateDenominator: 1 },
  activeRevision: 'rev',
  locks: [],
  assets: [],
} as ProjectMetadata;

interface Title {
  readonly props?: Readonly<Record<string, SafeScalar>>;
  readonly keyframes?: readonly ClipKeyframe[];
  readonly shape?: ClipShape;
  readonly framing?: ClipFraming;
  readonly look?: ClipLook;
}
const WORD = { text: 'Cut.', size: 20 };
/** Without the fades every title has. */
const SOLID: ClipKeyframe = { atMs: 0, opacity: 100 };
const propsOf = (title: Title) =>
  normalizeTemplateProps('free_text', 1, { ...WORD, ...title.props });

/** The exported frames as RGB. */
async function render(titles: readonly Title[], range?: { startSec: number; endSec: number }) {
  const shots = new Map(
    titles.map((title, i) => [
      `shots/t${String(i)}.html`,
      parseTemplateShot(renderTemplateShot('free_text', 1, propsOf(title))),
    ]),
  );
  const clips = titles.map(({ props: _props, ...settings }, i) => {
    const attrs = Object.entries(settings).map(
      ([name, value]) => `data-kator-${name}="${JSON.stringify(value).replaceAll('"', '&quot;')}"`,
    );
    return `<section id="t${String(i + 1)}"><iframe src="shots/t${String(i)}.html#t=0,${String(SECONDS)}" id="c${String(i)}" at="0" data-kator-template="free_text" data-kator-template-version="1" data-kator-template-duration="${String(SECONDS)}" ${attrs.join(' ')}></iframe></section>`;
  });
  const film = `<!doctype html><html><head><meta name="viewport" content="width=${String(W)}, height=${String(H)}"></head><body>${clips.join('\n')}</body></html>`;
  const plan = await buildCompositionRenderPlan(film, metadata, {
    templates: {
      shots,
      ensureRaster: (input) => media.ensureTemplateRaster(input),
      ensureEntrance: (input) => media.ensureTitleEntrance(input),
    },
    ...(range ? { range } : {}),
  });
  const out = path.join(dir, `out-${String(Math.random()).slice(2)}.mp4`);
  await renderComposition(
    plan,
    out,
    { videoEncoder: 'libx264' },
    { signal: new AbortController().signal, onProgress: () => {} },
  );
  const raw = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', out, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { maxBuffer: 1 << 28 },
  );
  const size = W * H * 3;
  return Array.from({ length: raw.length / size }, (_, i) =>
    raw.subarray(i * size, (i + 1) * size),
  );
}

/** How much light a frame has and where its middle is. */
function measure(frame: Buffer) {
  let [light, x, y] = [0, 0, 0];
  for (let i = 0; i < W * H; i += 1) {
    const value = frame[i * 3 + 1]! < 10 ? 0 : frame[i * 3 + 1]! / 255;
    light += value;
    x += value * ((i % W) + 0.5);
    y += value * (Math.floor(i / W) + 0.5);
  }
  return { light, x: x / light, y: y / light };
}

/** The mean difference of two frames, in levels, over the pixels that either lights. */
function difference(a: Buffer, b: Buffer): number {
  let [sum, count] = [0, 0];
  for (let i = 1; i < a.length; i += 3) {
    if (a[i]! < 10 && b[i]! < 10) continue;
    sum += Math.abs(a[i]! - b[i]!);
    count += 1;
  }
  return sum / Math.max(1, count);
}

/** Each frame against the still title, moved by the rule the preview uses. */
function expectMoved(
  frames: readonly Buffer[],
  title: Title,
  still: ReturnType<typeof measure>,
  first = 0,
) {
  const props = propsOf(title);
  const box = titleBox(layoutTemplate('free_text', props, { width: W, height: H }));
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  const slide = templateSlide(props.motion, SECONDS, { width: W, height: H });
  frames.forEach((frame, i) => {
    const seconds = (first + i) / FPS;
    const {
      zoom,
      x,
      y,
      angle = 0,
    } = framingWith(title.framing ?? null, keyframeValuesAt(title.keyframes ?? [], seconds * 1000));
    const offset = templateOffset(slide, seconds);
    const turn = (angle * Math.PI) / 180;
    const [dx, dy] = [(still.x - cx) * zoom, (still.y - cy) * zoom];
    const got = measure(frame);
    const label = `frame ${String(i)}`;
    expect(got.light / still.light / zoom ** 2, label).toBeCloseTo(1, 1);
    // The still title's slide goes in steps of two pixels.
    const near = slide ? 1.3 : 0.4;
    const wantX = cx + dx * Math.cos(turn) - dy * Math.sin(turn) + x * W + offset.x;
    const wantY = cy + dx * Math.sin(turn) + dy * Math.cos(turn) + y * H + offset.y;
    expect(Math.abs(got.x - wantX), `${label} x`).toBeLessThan(near);
    expect(Math.abs(got.y - wantY), `${label} y`).toBeLessThan(near);
  });
}

describe.skipIf(!hasFfmpeg())('titles that move and have masks', { timeout: 60_000 }, () => {
  const still = async (props = {}) =>
    measure((await render([{ props, keyframes: [SOLID] }], { startSec: 0, endSec: 0.1 }))[0]!);

  it('moves, grows and turns around the middle of the title, wherever it is', async () => {
    const props = { x: 30, y: 65, size: 12 };
    const title: Title = {
      props,
      keyframes: [
        { atMs: 0, opacity: 100, zoom: 0.5, x: -0.1, y: 0, angle: 0, ease: 'linear' },
        { atMs: 1000, zoom: 2, x: 0.15, y: -0.2, angle: 120, ease: 'out' },
        { atMs: 1800, zoom: 1, x: 0, y: 0, angle: 0 },
      ],
    };
    const from = await still(props);
    const [all, part] = await Promise.all([
      render([title]),
      render([title], { startSec: 0.8, endSec: 1.2 }),
    ]);
    expect(all).toHaveLength(SECONDS * FPS);
    expectMoved(all, title, from);
    // An export that starts partway through goes on with the same movement.
    expectMoved(part, title, from, 24);
  });

  it('adds the movement of a design to its own, and holds a place without keyframes', async () => {
    const sliding: Title = {
      props: { motion: 'slide_left' },
      keyframes: [
        { ...SOLID, x: 0.1, ease: 'linear' },
        { atMs: 600, x: -0.1 },
      ],
    };
    const placed: Title = {
      framing: { mode: 'fit', zoom: 1.5, x: 0.1, y: 0.1, angle: -30 },
      keyframes: [SOLID],
    };
    const [from, slid, put] = await Promise.all([still(), render([sliding]), render([placed])]);
    expectMoved(slid.slice(0, 24), sliding, from);
    expectMoved(put.slice(0, 2), placed, from);
  });

  it('draws a title that grows as sharp as a large one', async () => {
    const [grown, large] = await Promise.all(
      [
        { props: { size: 10 }, keyframes: [{ ...SOLID, zoom: 3 }] },
        { props: { size: 30 }, keyframes: [SOLID] },
      ].map(async (title) => (await render([title], { startSec: 0, endSec: 0.1 }))[0]!),
    );
    expect(difference(grown!, large!)).toBeLessThan(6);
  });

  it('keeps the colour of the letters at their edges', async () => {
    const props = { color: 'FF0000' };
    const edges = async (title: Title) => {
      const [frame] = await render([title], { startSec: 0, endSec: 0.1 });
      let [red, other] = [0, 0];
      for (let i = 0; i < frame!.length; i += 3) {
        red = Math.max(red, frame![i]!);
        other = Math.max(other, frame![i + 1]!, frame![i + 2]!);
      }
      expect(red).toBeGreaterThan(240);
      return other;
    };
    // The video itself holds colours at half its size, which already blurs them a little.
    const own = await edges({ props, keyframes: [SOLID] });
    const moved = await edges({ props, keyframes: [{ ...SOLID, zoom: 1.3, angle: 20 }] });
    expect(moved).toBeLessThan(own + 10);
  });

  it('loses no part of a title that spins, grows and slides at once', async () => {
    const paths: ClipKeyframe[][] = [
      [
        { ...SOLID, angle: 0, x: -0.15, zoom: 0.8, ease: 'linear' },
        { atMs: 1900, angle: 400, x: 0.15, zoom: 1.5 },
      ],
      [
        { ...SOLID, angle: -30, y: -0.1, ease: 'linear' },
        { atMs: 1900, angle: 60, y: 0.1 },
      ],
    ];
    const still = measure((await render([{ keyframes: [SOLID] }]))[5]!);
    const films = await Promise.all(
      paths.map((keyframes) => render([{ keyframes, props: { motion: 'slide_left' } }])),
    );
    films.forEach((frames, which) => {
      for (const i of [0, 7, 14, 21, 28, 35, 42, 49, 56]) {
        const { zoom = 1 } = keyframeValuesAt(paths[which]!, (i / FPS) * 1000);
        const got = measure(frames[i]!).light / (still.light * zoom ** 2);
        expect(Math.abs(got - 1), `path ${String(which)}, frame ${String(i)}`).toBeLessThan(0.03);
      }
    });
  });

  it('cuts a word in two halves that slip apart along the cut', async () => {
    // Everything on one side of a line through the middle, 62 degrees steep.
    const turn = (28 * Math.PI) / 180;
    const side = 2;
    const half: ClipShape = {
      kind: 'rectangle',
      x: 0.5 - (side / 2) * Math.cos(turn),
      y: 0.5 - (side / 2) * Math.sin(turn) * (W / H),
      width: side,
      height: side,
      angle: 28,
    };
    const slip = (by: number): ClipKeyframe[] => [
      { ...SOLID, x: 0, y: 0, ease: 'hold' },
      { atMs: 500, x: 0, y: 0, ease: 'out' },
      {
        atMs: 1000,
        x: (-by * Math.sin(turn)) / 1,
        y: by * Math.cos(turn) * (W / H),
      },
    ];
    // A hair larger, so that no line shows between the soft edges of the two.
    const rest: ClipShape = { ...half, width: side - 0.004, height: side, invert: true };
    const [whole, left, right, both] = await Promise.all([
      render([{ keyframes: [SOLID] }]),
      render([{ shape: half, keyframes: slip(0.1) }]),
      render([{ shape: rest, keyframes: slip(-0.1) }]),
      render([
        { shape: half, keyframes: slip(0.1) },
        { shape: rest, keyframes: slip(-0.1) },
      ]),
    ]);
    // Together they are the word, until they part.
    expect(difference(both[5]!, whole[5]!)).toBeLessThan(3);
    const worst = both[5]!.reduce((most, value, i) => Math.max(most, whole[5]![i]! - value), 0);
    expect(worst).toBeLessThan(25);
    const [a, b, all] = [left, right, whole].map((frames) => measure(frames[5]!));
    expect(a!.light + b!.light).toBeGreaterThan(0.97 * all!.light);
    expect(a!.light + b!.light).toBeLessThan(1.03 * all!.light);
    expect(a!.light).toBeGreaterThan(0.2 * all!.light);
    expect(b!.light).toBeGreaterThan(0.2 * all!.light);
    const [a2, b2] = [measure(left[40]!), measure(right[40]!)];
    expect(a2.light).toBeCloseTo(a!.light, -2);
    expect(a2.y - a!.y).toBeCloseTo(0.1 * Math.cos(turn) * W, 0);
    expect(b2.y - b!.y).toBeCloseTo(-0.1 * Math.cos(turn) * W, 0);
  });

  it('fades as its design does until keyframes say how solid it is', async () => {
    const lights = async (title: Title) => (await render([title])).map((f) => measure(f).light);
    const [faded, solid, dim, entering] = await Promise.all([
      lights({ keyframes: [{ atMs: 0, zoom: 1 }] }),
      lights({ keyframes: [SOLID] }),
      lights({
        look: {
          rotate: 0,
          flipX: false,
          flipY: false,
          opacity: 50,
          brightness: 0,
          contrast: 0,
          saturation: 0,
        },
      }),
      lights({
        props: { text: 'Cut and join', size: 12, motion: 'words_fade' },
        keyframes: [{ atMs: 0, zoom: 1.2 }],
      }),
    ]);
    const full = solid[30]!;
    expect(faded[2]! / full).toBeLessThan(0.4);
    expect(faded[30]! / full).toBeCloseTo(1, 1);
    expect(faded[58]! / full).toBeLessThan(0.4);
    for (const i of [0, 58]) expect(solid[i]! / full).toBeCloseTo(1, 1);
    expect(dim[30]! / full).toBeCloseTo(0.5, 1);
    expect(entering[3]!).toBeLessThan(0.5 * entering[30]!);
  });
});
