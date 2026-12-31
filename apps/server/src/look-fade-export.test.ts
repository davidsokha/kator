import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ClipFades, ClipLook, ClipTransition, ProjectMetadata } from '@kator/contracts';
import { DEFAULT_LOOK, createRationalTime, validateAndCompileEditBatch } from '@kator/core';
import {
  buildCompositionFfmpegArgs,
  buildCompositionRenderPlan,
  tryBuildStreamCopyArgs,
} from './media-export.js';
import { sha256FileContents } from './media-import.js';

const FPS = 30;
const [W, H] = [128, 72];
let dir: string;
let metadata: ProjectMetadata;

/** Two seconds of a colour, or of four coloured quarters, with a steady tone. */
const SOURCES = {
  white: `color=white:s=${W}x${H}:r=${FPS}:d=2`,
  black: `color=black:s=${W}x${H}:r=${FPS}:d=2`,
  tint: `color=0x907060:s=${W}x${H}:r=${FPS}:d=2`,
  light: `color=0xd0d0d0:s=${W}x${H}:r=${FPS}:d=2`,
} as const;
const quarters = (prefix: string) =>
  `${prefix}color=white:s=${W}x${H}:r=${FPS}:d=2,drawbox=0:0:64:36:red:fill,drawbox=64:0:64:36:lime:fill,drawbox=0:36:64:36:blue:fill`;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-look-export-'));
  const make = (name: string, source: string) => {
    const file = path.join(dir, `${name}.mp4`);
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-y', '-f', 'lavfi', '-i', source],
      ...['-f', 'lavfi', '-i', 'sine=440:r=48000:d=2', '-c:a', 'aac'],
      ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', file],
    ]);
    return file;
  };
  const quiet = path.join(dir, 'quiet.mp4');
  execFileSync('ffmpeg', [
    ...['-v', 'error', '-y', '-f', 'lavfi', '-i', SOURCES.black],
    ...['-f', 'lavfi', '-i', 'anullsrc=r=48000:d=2', '-c:a', 'aac'],
    ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', quiet],
  ]);
  const files = [
    ['quiet', quiet] as const,
    ...Object.entries(SOURCES).map(([name, source]) => [name, make(name, source)] as const),
    ['quarters', make('quarters', quarters(''))] as const,
  ];
  const still = path.join(dir, 'still.png');
  execFileSync('ffmpeg', [
    ...['-v', 'error', '-y', '-f', 'lavfi', '-i', quarters(''), '-frames:v', '1', still],
  ]);
  metadata = {
    schemaVersion: 1,
    projectId: 'p',
    name: 'Test',
    defaultTimebase: { rateNumerator: FPS, rateDenominator: 1 },
    activeRevision: 'rev',
    locks: [],
    assets: [...files, ['still', still] as const].map(([assetId, file]) => ({
      assetId,
      aliasPath: `assets/originals/${path.basename(file)}`,
      locator: file,
      sha256: sha256FileContents(file),
      duration: createRationalTime(60, FPS, 1),
      codec: file.endsWith('.png') ? 'png' : 'h264',
      width: W,
      height: H,
      readOnly: true as const,
    })),
  } as ProjectMetadata;
});
afterEach(() => {
  frameCache.clear();
  audioCache.clear();
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const attr = (name: string, value: object) =>
  `data-kator-${name}="${JSON.stringify(value).replaceAll('"', '&quot;')}"`;
const look = (change: Partial<ClipLook>) => attr('look', { ...DEFAULT_LOOK, ...change });
const fades = (value: ClipFades) => attr('fades', value);
const clip = (file: string, attrs = '', tag = 'video', id = `${tag}-${file}`) =>
  tag === 'img'
    ? `<img id="${id}" src="assets/originals/${file}.png#t=0,2" at="0" ${attrs}>`
    : `<${tag} id="${id}" src="assets/originals/${file}.mp4#t=0,2" at="0" ${attrs}></${tag}>`;
const film = (v1: string, { v2 = '', a1 = '' } = {}) =>
  `<!doctype html><html><head><meta name="viewport" content="width=${W}, height=${H}"></head><body>
<section id="v1">${v1}</section>${v2 ? `<section id="v2">${v2}</section>` : ''}
<section id="a1">${a1}</section>
</body></html>`;

const plan = (html: string, range?: { startSec: number; endSec: number }) =>
  buildCompositionRenderPlan(html, metadata, range ? { range } : {});
async function render(html: string, range?: { startSec: number; endSec: number }) {
  const out = path.join(dir, `out-${String(Math.random()).slice(2)}.mp4`);
  const args = buildCompositionFfmpegArgs(await plan(html, range), out, {
    videoEncoder: 'libx264',
  });
  execFileSync('ffmpeg', args, { stdio: ['ignore', 'ignore', 'inherit'] });
  return out;
}
/** Mean brightness of each exported frame. */
const brightness = (file: string) => [
  ...execFileSync('ffmpeg', [
    ...['-v', 'error', '-i', file, '-vf', 'scale=1:1:flags=area,format=gray'],
    ...['-f', 'rawvideo', '-'],
  ]),
];
const frameCache = new Map<string, Buffer>();
const audioCache = new Map<string, Buffer>();
/** Decoded RGB24 frame one second in (cached per output file so multi-pixel checks decode once). */
const frameAtOneSec = (file: string) => {
  let raw = frameCache.get(file);
  if (!raw) {
    raw = execFileSync('ffmpeg', [
      ...['-v', 'error', '-ss', '1', '-i', file, '-frames:v', '1'],
      ...['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    ]);
    frameCache.set(file, raw);
  }
  return raw;
};
/** RGB of the exported picture one second in, at fractions of its width and height. */
const pixel = (file: string, x: number, y: number) => {
  const raw = frameAtOneSec(file);
  const at = (Math.floor(y * H) * W + Math.floor(x * W)) * 3;
  return [...raw.subarray(at, at + 3)];
};
const named = (rgb: number[]) => {
  const [r, g, b] = rgb.map((value) => value > 128);
  if (r && g && b) return 'white';
  return r ? 'red' : g ? 'green' : b ? 'blue' : 'black';
};
/** Colours of the four quarters: top left, top right, bottom left, bottom right. */
const layout = (file: string) =>
  (
    [
      [0.4, 0.25],
      [0.6, 0.25],
      [0.4, 0.75],
      [0.6, 0.75],
    ] as const
  )
    .map(([x, y]) => named(pixel(file, x, y)))
    .join(' ');
const peak = (file: string, from: number, to: number) => {
  let raw = audioCache.get(file);
  if (!raw) {
    raw = execFileSync('ffmpeg', [
      ...['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', '-'],
    ]);
    audioCache.set(file, raw);
  }
  const start = Math.max(0, Math.round(from * 48_000)) * 2;
  const end = Math.min(raw.length, Math.round(to * 48_000) * 2);
  expect(end, `empty peak window [${String(from)}, ${String(to)}]`).toBeGreaterThan(start);
  let top = 0;
  for (let i = start; i + 1 < end; i += 2) top = Math.max(top, Math.abs(raw.readInt16LE(i)));
  return top;
};
const near = (actual: readonly number[], expected: readonly number[], within: number) =>
  actual.forEach((value, i) => {
    expect(Math.abs(value - expected[i]!), `${String(actual)} vs ${String(expected)}`).toBeLessThan(
      within,
    );
  });

/** What CSS `saturate() brightness() contrast()` makes of a colour. */
function css([r, g, b]: readonly [number, number, number], change: Partial<ClipLook>): number[] {
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const s = 1 + (change.saturation ?? 0) / 100;
  const grey = 0.213 * r + 0.715 * g + 0.072 * b;
  return [r, g, b].map((value) => {
    const lit = clamp(
      clamp((grey + s * (value - grey)) / 255) * (1 + (change.brightness ?? 0) / 100),
    );
    return clamp((lit - 0.5) * (1 + (change.contrast ?? 0) / 100) + 0.5) * 255;
  });
}

// Each test renders and decodes several films.
describe('export of look and fades', { timeout: 20_000 }, () => {
  it('fades a picture in and out evenly', async () => {
    const light = brightness(await render(film(clip('white', fades({ inMs: 1000, outMs: 500 })))));
    expect(light).toHaveLength(60);
    near([light[0]!, light[15]!, light[35]!, light[52]!], [0, 128, 255, 136], 12);
    expect(light[59]).toBeLessThan(30);
  });

  it('continues a fade in a range that starts inside it', async () => {
    const light = brightness(
      await render(film(clip('white', fades({ inMs: 1000, outMs: 0 }))), {
        startSec: 0.5,
        endSec: 1.5,
      }),
    );
    expect(light).toHaveLength(30);
    near([light[0]!, light[8]!, light[20]!], [128, 196, 255], 12);
  });

  it('shows the track below through opacity and fades', async () => {
    const half = await render(film(clip('white'), { v2: clip('black', look({ opacity: 30 })) }));
    near([brightness(half)[30]!], [255 * 0.7], 8);
    const dissolve = brightness(
      await render(film(clip('white'), { v2: clip('black', fades({ inMs: 2000, outMs: 0 })) })),
    );
    near([dissolve[0]!, dissolve[30]!, dissolve[58]!], [255, 128, 8], 12);
  });

  it('exports a transition an agent asked for as long as the film then is', async () => {
    const second = clip('black').replace('at="0"', 'at="2"');
    const transitioned = async (transition: ClipTransition) => {
      const { nextHtml } = validateAndCompileEditBatch({
        html: film(clip('white') + second),
        metadata,
        currentRevision: 'rev',
        request: {
          projectId: 'p',
          baseRevision: 'rev',
          requestId: 'test',
          actor: 'agent',
          commands: [{ kind: 'setTransition', clipId: 'video-black', transition }],
        },
      });
      return brightness(await render(nextHtml));
    };
    // Neither clip has unused footage, so they overlap for the second it takes.
    const dissolve = await transitioned({ type: 'dissolve', durationMs: 1000 });
    expect(dissolve).toHaveLength(90);
    near([dissolve[25]!, dissolve[45]!, dissolve[65]!], [255, 128, 0], 12);
    const throughBlack = await transitioned({ type: 'fade_black', durationMs: 1000 });
    expect(throughBlack).toHaveLength(120);
    // The last frame before the cut is one step from black.
    near([throughBlack[40]!, throughBlack[52]!, throughBlack[59]!], [255, 136, 17], 12);
  });

  it.each<[ClipTransition['type'], boolean]>([
    ['dissolve', false],
    ['dissolve', true],
    ['push', false],
    ['push', true],
  ])('blends the sound across a %s, with linked sound: %s', async (type, linked) => {
    const pair = (file: string, start: number) => {
      const at = (tag: string, attrs: string) =>
        clip(file, attrs, tag).replace('at="0"', `at="${String(start)}"`);
      return linked
        ? {
            picture: at('video', `data-kator-link="${file}" data-kator-audio="off"`),
            sound: at('audio', `data-kator-link="${file}"`),
          }
        : { picture: at('video', ''), sound: '' };
    };
    /** The level of the one tone there is, over the second in which the clips overlap. */
    const levels = async (first: string, second: string) => {
      const [a, b] = [pair(first, 0), pair(second, 2)];
      const { nextHtml } = validateAndCompileEditBatch({
        html: film(a.picture + b.picture, { a1: a.sound + b.sound }),
        metadata,
        currentRevision: 'rev',
        request: {
          ...{ projectId: 'p', baseRevision: 'rev', requestId: 'test', actor: 'agent' },
          commands: [
            {
              ...{ kind: 'setTransition', clipId: `video-${second}` },
              transition: { type, durationMs: 1000 },
            },
          ],
        },
      });
      const out = await render(nextHtml);
      const full = peak(out, first === 'white' ? 0.2 : 2.3, first === 'white' ? 0.8 : 2.7);
      expect(full).toBeGreaterThan(1000);
      return [1.2, 1.45, 1.7].map((at) => peak(out, at, at + 0.1) / full);
    };
    // The peak of a tenth of a second is at its loudest end.
    near(
      (await levels('white', 'quiet')).map((level) => level * 100),
      [80, 55, 30],
      8,
    );
    near(
      (await levels('quiet', 'white')).map((level) => level * 100),
      [30, 55, 80],
      8,
    );
  });

  it.each<Partial<ClipLook>>([
    { brightness: 30 },
    { brightness: -40 },
    { contrast: 50 },
    { contrast: -50 },
    { saturation: -100 },
    { saturation: 60 },
    { brightness: 20, contrast: 30, saturation: -40 },
  ])('colours a picture like the preview: %o', async (change) => {
    const out = await render(film(clip('tint', look(change))));
    near(pixel(out, 0.5, 0.5), css([0x90, 0x70, 0x60], change), 7);
  });

  it('clips highlights between brightness and contrast like the preview', async () => {
    const change = { brightness: 100, contrast: -50 };
    const out = await render(film(clip('light', look(change))));
    near(pixel(out, 0.5, 0.5), css([0xd0, 0xd0, 0xd0], change), 7);
  });

  it.each<[Partial<ClipLook>, string]>([
    [{}, 'red green blue white'],
    [{ flipX: true }, 'green red white blue'],
    [{ flipY: true }, 'blue white red green'],
    [{ rotate: 90 }, 'blue red white green'],
    [{ rotate: 180 }, 'white blue green red'],
    [{ rotate: 270 }, 'green white red blue'],
    [{ rotate: 90, flipX: true }, 'red blue green white'],
  ])('turns a video and a photo by %o', async (change, expected) => {
    // Colours keep the look from being dropped as unchanged in the first case.
    const attrs = look({ ...change, opacity: 99 });
    expect(layout(await render(film(clip('quarters', attrs))))).toBe(expected);
    expect(layout(await render(film(clip('still', attrs, 'img'))))).toBe(expected);
  });

  it('fits a quarter turn to the frame by its turned size', async () => {
    const out = await render(film(clip('white', look({ rotate: 90 }))));
    // 72 × 128 fitted into 128 × 72 is 40.5 wide in the middle.
    expect([0.3, 0.38, 0.62, 0.7].map((x) => named(pixel(out, x, 0.5)))).toEqual([
      'black',
      'white',
      'white',
      'black',
    ]);
  });

  describe('crop and angle', () => {
    const framing = (change: object) =>
      attr('framing', { mode: 'fit', zoom: 1, x: 0, y: 0, ...change });
    const crop = (change: object) => ({ top: 0, right: 0, bottom: 0, left: 0, ...change });
    const both = async (
      attrs: string,
      below: string,
      at: readonly (readonly [number, number])[],
    ) => {
      const seen = async (top: string) => {
        const out = await render(film(clip(below), { v2: top }));
        return at.map(([x, y]) => named(pixel(out, x, y))).join(' ');
      };
      const video = await seen(clip('quarters', attrs));
      expect(await seen(clip('still', attrs, 'img'))).toBe(video);
      return video;
    };

    it('hides edges, keeps the rest in place and shows what is below', async () => {
      const attrs = framing({ crop: crop({ left: 0.25, bottom: 0.25 }) });
      const at = [
        [0.2, 0.25],
        [0.3, 0.25],
        [0.7, 0.25],
        [0.3, 0.7],
        [0.3, 0.8],
      ] as const;
      expect(await both(attrs, 'black', at)).toBe('black red green blue black');
    });

    it('crops the picture as it is shown after a quarter turn', async () => {
      // Turned clockwise, 40 × 72 in the middle: blue, red, white, green. The top half is hidden.
      const attrs = `${framing({ crop: crop({ top: 0.5 }) })} ${look({ rotate: 90 })}`;
      const at = [
        [0.42, 0.25],
        [0.58, 0.25],
        [0.42, 0.75],
        [0.58, 0.75],
      ] as const;
      expect(await both(attrs, 'black', at)).toBe('black black white green');
    });

    it('turns clockwise around the middle and stays clear outside', async () => {
      // A half-size picture of 64 × 36, turned upright: 36 × 64.
      const at = [
        [0.42, 0.25],
        [0.58, 0.25],
        [0.42, 0.75],
        [0.58, 0.75],
        [0.3, 0.5],
      ] as const;
      const seen = await both(framing({ zoom: 0.5, angle: 90 }), 'black', at);
      expect(seen).toBe('blue red white green black');
    });

    it('turns the other way, and blends only where the picture is', async () => {
      const at = [
        [0.42, 0.25],
        [0.58, 0.25],
        [0.42, 0.75],
        [0.58, 0.75],
        [0.3, 0.5],
      ] as const;
      const back = await both(framing({ zoom: 0.5, angle: -90 }), 'black', at);
      expect(back).toBe('green white red blue black');
      // At 45° the corners of its box show the white below.
      const corner = await render(
        film(clip('white'), { v2: clip('black', framing({ zoom: 0.5, angle: 45 })) }),
      );
      expect(named(pixel(corner, 0.5, 0.5))).toBe('black');
      expect(named(pixel(corner, 0.27, 0.1))).toBe('white');
    });

    it('turns a cropped picture around the middle it had whole', async () => {
      // The right half of 64 × 36 ends up below the middle.
      const attrs = framing({ zoom: 0.5, angle: 90, crop: crop({ left: 0.5 }) });
      const at = [
        [0.42, 0.25],
        [0.58, 0.25],
        [0.42, 0.7],
        [0.58, 0.7],
      ] as const;
      expect(await both(attrs, 'black', at)).toBe('black black white green');
    });
  });

  it('fades sound, on its own and from the linked clip of a pair', async () => {
    const own = await render(film(clip('white', fades({ inMs: 1000, outMs: 1000 }))));
    const linked = await render(
      film(clip('white', 'data-kator-link="l" data-kator-audio="off"'), {
        a1: clip('white', `data-kator-link="l" ${fades({ inMs: 1000, outMs: 1000 })}`, 'audio'),
      }),
    );
    for (const out of [own, linked]) {
      const full = peak(out, 0.95, 1.05);
      expect(peak(out, 0, 0.1) / full).toBeLessThan(0.15);
      expect(peak(out, 0.45, 0.5) / full).toBeCloseTo(0.5, 1);
      expect(peak(out, 1.5, 1.55) / full).toBeCloseTo(0.5, 1);
      expect(peak(out, 1.9, 1.98) / full).toBeLessThan(0.15);
    }
    expect(brightness(linked)[0]).toBeGreaterThan(240);
  });

  it('raises a quiet recording to twice its level', async () => {
    const plain = await render(film(clip('white', look({ opacity: 99 }))));
    const loud = await render(
      film(clip('white', `data-kator-volume="200" ${look({ opacity: 99 })}`)),
    );
    expect(peak(loud, 0.5, 1.5) / peak(plain, 0.5, 1.5)).toBeCloseTo(2, 1);
  });

  it('does not copy the streams of a changed clip', async () => {
    const copied = async (attrs: string) =>
      (await tryBuildStreamCopyArgs(
        await plan(film(clip('white', attrs))),
        path.join(dir, 'copy.mp4'),
      )) !== null;
    expect(await copied('')).toBe(true);
    expect(await copied(look({ rotate: 180 }))).toBe(false);
    expect(await copied(fades({ inMs: 100, outMs: 0 }))).toBe(false);
  });
});
