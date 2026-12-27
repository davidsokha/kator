import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ClipBlend, EditCommand, ProjectMetadata } from '@kator/contracts';
import {
  CLIP_BLENDS,
  DEFAULT_LOOK,
  createRationalTime,
  parseTemplateShot,
  validateAndCompileEditBatch,
} from '@kator/core';
import {
  buildCompositionRenderPlan,
  captureTemplateShots,
  renderComposition,
  tryBuildStreamCopyArgs,
} from './media-export.js';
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
const [W, H] = [320, 180];
type Rgb = readonly [number, number, number];
const GROUND: Rgb = [200, 120, 40];
const LIGHT: Rgb = [90, 180, 220];
const sec = (seconds: number) => createRationalTime(Math.round(seconds * FPS), FPS, 1);
const hex = (color: Rgb) => `0x${color.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
let dir: string;
let metadata: ProjectMetadata;
let media: MediaProxyManager;
/** The files of the titles in the film of the current test. */
const shots: Record<string, string> = {};

const ffmpeg = (...args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);

beforeAll(() => {
  if (!hasFfmpeg()) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-blend-export-'));
  media = new MediaProxyManager({ cacheDir: path.join(dir, 'cache') });
  const file = (name: string) => path.join(dir, name);
  const video = (name: string, color: Rgb, size: string, matrix: string, tag: string) =>
    ffmpeg(
      ...['-f', 'lavfi', '-i', `color=${hex(color)}:s=${size}:r=${String(FPS)}:d=4,format=gbrp`],
      ...['-vf', `scale=out_color_matrix=${matrix}:out_range=tv,format=yuv420p,setparams=${tag}`],
      ...['-c:v', 'libx264', '-crf', '4', file(name)],
    );
  video('ground.mp4', GROUND, '320x180', 'bt601', 'colorspace=unknown');
  video('light.mp4', LIGHT, '320x180', 'bt601', 'colorspace=unknown');
  video('square.mp4', LIGHT, '180x180', 'bt601', 'colorspace=unknown');
  // Large footage without a stated matrix is taken for BT.709, and some footage states it.
  video('ground-hd.mp4', GROUND, '1280x720', 'bt709', 'colorspace=unknown');
  video('light-hd.mp4', LIGHT, '1280x720', 'bt709', 'colorspace=unknown');
  video('ground-709.mp4', GROUND, '320x180', 'bt709', 'colorspace=bt709');
  video('light-709.mp4', LIGHT, '320x180', 'bt709', 'colorspace=bt709');
  ffmpeg(
    ...['-f', 'lavfi', '-i', `testsrc2=s=320x180:r=${String(FPS)}:d=4`],
    ...['-c:v', 'libx264', '-crf', '4', '-pix_fmt', 'yuv420p', file('moving.mp4')],
  );
  // The left half is solid, the right half half see-through.
  ffmpeg(
    ...['-f', 'lavfi', '-i', `color=${hex(LIGHT)}:s=320x180,format=rgba`],
    ...['-vf', "geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(X,160),255,128)'"],
    ...['-frames:v', '1', file('photo.png')],
  );
  const asset = (name: string, width: number, height: number) => ({
    assetId: name,
    aliasPath: `assets/originals/${name}`,
    locator: file(name),
    sha256: name.padEnd(64, '0'),
    duration: createRationalTime(4 * FPS, FPS, 1),
    codec: name.endsWith('.png') ? 'png' : 'h264',
    ...{ width, height, hasAudio: false, readOnly: true },
  });
  metadata = {
    schemaVersion: 1,
    projectId: 'p',
    name: 'Test',
    defaultTimebase: { rateNumerator: FPS, rateDenominator: 1 },
    activeRevision: 'rev',
    locks: [],
    assets: [
      ...[
        'ground.mp4',
        'light.mp4',
        'ground-709.mp4',
        'light-709.mp4',
        'moving.mp4',
        'photo.png',
      ].map((name) => asset(name, 320, 180)),
      asset('square.mp4', 180, 180),
      asset('ground-hd.mp4', 1280, 720),
      asset('light-hd.mp4', 1280, 720),
    ],
  } as unknown as ProjectMetadata;
}, 60_000);
afterAll(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

const EMPTY = `<!doctype html><html><head><meta name="viewport" content="width=${String(W)}, height=${String(H)}"></head><body>${['v1', 'v2', 'v3'].map((id) => `<section id="${id}"></section>`).join('\n')}</body></html>`;

const edit = (html: string, ...commands: EditCommand[]) => {
  const next = validateAndCompileEditBatch({
    html,
    metadata,
    currentRevision: 'rev',
    request: {
      ...{ projectId: 'p', baseRevision: 'rev', requestId: 'r', actor: 'human' },
      commands,
    },
  });
  Object.assign(shots, next.shotFiles);
  return next.nextHtml;
};
const insert = (mediaId: string, trackId: string, at = 0, length = 1): EditCommand => ({
  ...{ kind: 'insertClip', clipId: mediaId.replace('.', '-'), mediaId, trackId },
  ...{ at: sec(at), sourceIn: sec(0), sourceOut: sec(length) },
});
const blend = (clipId: string, value: ClipBlend | null): EditCommand => ({
  kind: 'setClipBlend',
  clipId,
  blend: value,
});
const opacity = (clipId: string, value: number): EditCommand => ({
  kind: 'setClipLook',
  clipId,
  look: { ...DEFAULT_LOOK, opacity: value },
});

type Range = { readonly startSec: number; readonly endSec: number };
const planOf = (html: string, range?: Range) =>
  buildCompositionRenderPlan(html, metadata, {
    templates: {
      shots: captureTemplateShots(html, metadata, (clip) =>
        parseTemplateShot(shots[clip.sourcePath]!),
      ),
      ensureRaster: (input) => media.ensureTemplateRaster(input),
      ensureEntrance: (input) => media.ensureTitleEntrance(input),
    },
    ...(range ? { range } : {}),
  });

async function render(
  html: string,
  { range, matrix = 'bt601' }: { range?: Range; matrix?: string } = {},
) {
  const out = path.join(dir, `out-${String(Math.random()).slice(2)}.mp4`);
  await renderComposition(
    await planOf(html, range),
    out,
    { videoEncoder: 'libx264' },
    { signal: new AbortController().signal, onProgress: () => {} },
  );
  const raw = execFileSync(
    'ffmpeg',
    [
      ...['-v', 'error', '-i', out, '-vf', `scale=in_color_matrix=${matrix}`],
      ...['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    ],
    { maxBuffer: 1 << 28 },
  );
  const size = W * H * 3;
  return Array.from({ length: raw.length / size }, (_, i) =>
    raw.subarray(i * size, (i + 1) * size),
  );
}

const pixel = (frame: Buffer, x: number, y = 0.5): Rgb => {
  const at = (Math.round(y * H) * W + Math.round(x * W)) * 3;
  return [frame[at]!, frame[at + 1]!, frame[at + 2]!];
};
const expectPixel = (got: Rgb, want: readonly number[], name = '') =>
  want.forEach((value, i) =>
    expect(
      Math.abs(got[i]! - value),
      `${name}: ${String(got)}, not ${want.map(Math.round).join()}`,
    ).toBeLessThan(6),
  );

/** The formulas of the W3C compositing standard, which browsers draw by. */
const FORMULAS: Readonly<Record<ClipBlend, (below: number, own: number) => number>> = {
  screen: (b, s) => b + s - b * s,
  multiply: (b, s) => b * s,
  overlay: (b, s) => (b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s)),
  lighten: Math.max,
  darken: Math.min,
};
const mixed = (mode: ClipBlend, below: Rgb, own: Rgb, solid = 1) =>
  below.map(
    (b, i) => 255 * (b / 255) * (1 - solid) + 255 * solid * FORMULAS[mode](b / 255, own[i]! / 255),
  );

describe.skipIf(!hasFfmpeg())('blended clips in an export', { timeout: 60_000 }, () => {
  it('mix as browsers mix them, also where the clip is see-through', async () => {
    const film = edit(EMPTY, insert('ground.mp4', 'v1'), insert('photo.png', 'v2'));
    await Promise.all(
      CLIP_BLENDS.map(async (mode) => {
        const frame = (await render(edit(film, blend('photo-png', mode))))[10]!;
        expectPixel(pixel(frame, 0.25), mixed(mode, GROUND, LIGHT), mode);
        expectPixel(pixel(frame, 0.75), mixed(mode, GROUND, LIGHT, 0.5), `${mode}, half`);
      }),
    );
  });

  it.each([
    ['that does not state its colours', 'ground-hd.mp4', 'light-hd.mp4'],
    ['that states its colours', 'ground-709.mp4', 'light-709.mp4'],
  ])('mix footage %s', async (_name, ground, light) => {
    const id = light.replace('.', '-');
    const film = edit(EMPTY, insert(ground, 'v1'), insert(light, 'v2'), blend(id, 'screen'));
    const [whole, half] = await Promise.all([
      render(film, { matrix: 'bt709' }),
      render(edit(film, opacity(id, 50)), { matrix: 'bt709' }),
    ]);
    expectPixel(pixel(whole[10]!, 0.5), mixed('screen', GROUND, LIGHT));
    expectPixel(pixel(half[10]!, 0.5), mixed('screen', GROUND, LIGHT, 0.5));
  });

  it('leave out the bars beside a picture of another shape', async () => {
    const film = edit(
      EMPTY,
      insert('ground.mp4', 'v1'),
      insert('square.mp4', 'v2'),
      blend('square-mp4', 'multiply'),
    );
    const frame = (await render(film))[10]!;
    expectPixel(pixel(frame, 0.5), mixed('multiply', GROUND, LIGHT));
    expectPixel(pixel(frame, 0.1), GROUND);
    expectPixel(pixel(frame, 0.9), GROUND);
  });

  it('change only the frames in which the clip is seen', async () => {
    const plain = edit(EMPTY, insert('moving.mp4', 'v1', 0, 4));
    const film = edit(plain, insert('light.mp4', 'v2', 1.5), blend('light-mp4', 'multiply'));
    const [want, got, part] = await Promise.all([
      render(plain),
      render(film),
      render(film, { range: { startSec: 2, endSec: 3 } }),
    ]);
    const far = (a: Buffer, b: Buffer) => {
      let sum = 0;
      for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i]! - b[i]!);
      return sum / a.length;
    };
    expect(got).toHaveLength(want.length);
    got.forEach((frame, i) => {
      const off = far(frame, want[i]!);
      if (i >= 45 && i < 75) expect(off, `frame ${String(i)}`).toBeGreaterThan(20);
      else expect(off, `frame ${String(i)}`).toBeLessThan(2);
    });
    part.forEach((frame, i) => expect(far(frame, got[60 + i]!)).toBeLessThan(2));
  });

  it('go with a moving, fading and masked picture', async () => {
    const film = edit(
      EMPTY,
      insert('ground.mp4', 'v1'),
      insert('light.mp4', 'v2'),
      blend('light-mp4', 'screen'),
      {
        kind: 'setKeyframes',
        clipId: 'light-mp4',
        keyframes: [
          { atMs: 0, zoom: 0.5, x: -0.25, opacity: 0, ease: 'linear' },
          { atMs: 500, zoom: 0.5, x: 0.25, opacity: 100 },
        ],
      },
      {
        kind: 'setShape',
        clipId: 'light-mp4',
        shape: { kind: 'rectangle', x: 0.75, y: 0.5, width: 0.5, height: 1 },
      },
    );
    const frame = (await render(film))[20]!;
    // Half as large at the right, of which the mask leaves the right half.
    expectPixel(pixel(frame, 0.875), mixed('screen', GROUND, LIGHT));
    for (const x of [0.1, 0.4, 0.6]) expectPixel(pixel(frame, x), GROUND);
  });

  it('mix in a group only with the pieces of the group', async () => {
    const commands = [
      insert('moving.mp4', 'v1'),
      insert('ground.mp4', 'v2'),
      // The left half of the group is filled, the right half is empty.
      {
        kind: 'setShape',
        clipId: 'ground-mp4',
        shape: { kind: 'rectangle', x: 0.25, y: 0.5, width: 0.5, height: 1 },
      },
      insert('light.mp4', 'v3'),
      blend('light-mp4', 'multiply'),
      { kind: 'makeGroup', groupId: 'g', clipIds: ['ground-mp4', 'light-mp4'] },
    ] satisfies EditCommand[];
    const film = edit(EMPTY, ...commands);
    const [whole, half] = await Promise.all([render(film), render(edit(film, opacity('g', 50)))]);
    expectPixel(pixel(whole[10]!, 0.25), mixed('multiply', GROUND, LIGHT));
    expectPixel(pixel(whole[10]!, 0.75), LIGHT);
    const [ground] = [await render(edit(EMPTY, commands[0]!))];
    const under = pixel(ground[10]!, 0.75);
    expectPixel(
      pixel(half[10]!, 0.75),
      under.map((value, i) => (value + LIGHT[i]!) / 2),
    );
  });

  const box = (clipId: string, trackId: string, props: Readonly<Record<string, unknown>>) =>
    [
      {
        ...{ kind: 'applyTemplate', clipId, trackId, at: sec(0), duration: sec(1) },
        ...{ templateId: 'shape', version: 1 },
        props: { shape: 'rectangle', color: hex(LIGHT).slice(2).toUpperCase(), ...props },
      },
      // Otherwise a shape fades in and out by itself.
      { kind: 'setKeyframes', clipId, keyframes: [{ atMs: 0, opacity: 100 }] },
    ] as unknown as EditCommand[];

  it('can be titles and shapes, also moved and see-through', async () => {
    const film = edit(
      EMPTY,
      insert('ground.mp4', 'v1'),
      ...box('box', 'v2', { width: 50, height: 1000 }),
    );
    const moved: EditCommand = {
      kind: 'setFraming',
      clipId: 'box',
      framing: { mode: 'fit', zoom: 0.5, x: 0.25, y: 0 },
    };
    await Promise.all(
      CLIP_BLENDS.map(async (mode) => {
        const [plain, half] = await Promise.all([
          render(edit(film, blend('box', mode))),
          render(edit(film, blend('box', mode), moved, opacity('box', 50))),
        ]);
        expectPixel(pixel(plain[10]!, 0.5), mixed(mode, GROUND, LIGHT), mode);
        for (const x of [0.1, 0.9]) expectPixel(pixel(plain[10]!, x), GROUND, mode);
        expectPixel(pixel(half[10]!, 0.75), mixed(mode, GROUND, LIGHT, 0.5), `${mode}, half`);
        for (const x of [0.5, 0.95]) expectPixel(pixel(half[10]!, x), GROUND, mode);
      }),
    );
  });

  it('can be a title without other settings, with its own fades', async () => {
    const [shape] = box('box', 'v2', { width: 50, height: 1000 });
    const film = edit(EMPTY, insert('ground.mp4', 'v1'), shape!, blend('box', 'screen'));
    const frames = await render(film);
    expectPixel(pixel(frames[0]!, 0.5), GROUND);
    expectPixel(pixel(frames[15]!, 0.5), mixed('screen', GROUND, LIGHT));
    expectPixel(pixel(frames[15]!, 0.1), GROUND);
  });

  it('can be a whole group, with or without other settings', async () => {
    const film = edit(
      EMPTY,
      insert('ground.mp4', 'v1'),
      insert('light.mp4', 'v2'),
      {
        kind: 'setShape',
        clipId: 'light-mp4',
        shape: { kind: 'rectangle', x: 0.25, y: 0.5, width: 0.5, height: 1 },
      },
      ...box('box', 'v3', { width: 25, height: 1000, color: '6496FA' }),
      { kind: 'makeGroup', groupId: 'g', clipIds: ['light-mp4', 'box'] },
      blend('g', 'multiply'),
    );
    const turned: EditCommand = {
      kind: 'setFraming',
      clipId: 'g',
      framing: { mode: 'fit', zoom: 1, x: 0, y: 0, angle: 180 },
    };
    const [whole, half] = await Promise.all([
      render(film),
      render(edit(film, turned, opacity('g', 50))),
    ]);
    const own: Rgb = [0x64, 0x96, 0xfa];
    // The pieces cover each other as usual; only the group mixes with the film.
    expectPixel(pixel(whole[10]!, 0.2), mixed('multiply', GROUND, LIGHT));
    expectPixel(pixel(whole[10]!, 0.5), mixed('multiply', GROUND, own));
    expectPixel(pixel(whole[10]!, 0.8), GROUND);
    expectPixel(pixel(half[10]!, 0.8), mixed('multiply', GROUND, LIGHT, 0.5));
    expectPixel(pixel(half[10]!, 0.2), GROUND);
  });

  it('can be titles in a group, on the pieces below them', async () => {
    const film = edit(
      EMPTY,
      insert('moving.mp4', 'v1'),
      insert('ground.mp4', 'v2'),
      ...box('box', 'v3', { width: 50, height: 1000 }),
      blend('box', 'multiply'),
      { kind: 'makeGroup', groupId: 'g', clipIds: ['ground-mp4', 'box'] },
    );
    const frame = (await render(film))[10]!;
    expectPixel(pixel(frame, 0.5), mixed('multiply', GROUND, LIGHT));
    expectPixel(pixel(frame, 0.1), GROUND);
  });

  it('dissolve into each other without a jump at the end', async () => {
    const film = edit(
      EMPTY,
      insert('ground.mp4', 'v1', 0, 4),
      insert('light.mp4', 'v2', 0, 2),
      { ...insert('photo.png', 'v2', 2, 2), clipId: 'next' } as EditCommand,
      blend('light-mp4', 'screen'),
      blend('next', 'screen'),
      { kind: 'setTransition', clipId: 'next', transition: { type: 'dissolve', durationMs: 1000 } },
    );
    const frames = await render(film);
    const own = mixed('screen', GROUND, LIGHT);
    // The two are the same colour here, so that it hardly changes while one follows the other. If
    // the first one just ended, blue would drop by 25 levels in one frame.
    for (let i = 1; i < frames.length; i += 1) {
      const [a, b] = [pixel(frames[i - 1]!, 0.25), pixel(frames[i]!, 0.25)];
      const step = Math.max(...a.map((value, part) => Math.abs(value - b[part]!)));
      expect(step, `frame ${String(i)}`).toBeLessThan(12);
    }
    for (const at of [20, 100]) expectPixel(pixel(frames[at]!, 0.25), own);
    const least = pixel(frames[60]!, 0.25);
    own.forEach((value, i) => expect(Math.abs(least[i]! - value)).toBeLessThan(25));
  });

  it('are never copied without drawing them', async () => {
    const film = edit(EMPTY, insert('ground.mp4', 'v1', 0, 4), blend('ground-mp4', 'screen'));
    expect(await tryBuildStreamCopyArgs(await planOf(film), 'out.mp4')).toBeNull();
    expectPixel(pixel((await render(film))[10]!, 0.5), GROUND);
  });
});
