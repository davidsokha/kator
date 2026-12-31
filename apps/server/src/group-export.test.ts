import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditCommand, ProjectMetadata, SafeScalar } from '@kator/contracts';
import {
  createRationalTime,
  layoutTemplate,
  normalizeTemplateProps,
  parseFilmComposition,
  parseTemplateShot,
  renderTemplateShot,
  titleBox,
  validateAndCompileEditBatch,
  type TemplateShot,
} from '@kator/core';
import {
  buildCompositionFfmpegArgs,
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
const [W, H] = [640, 360];
const sec = (seconds: number) => createRationalTime(Math.round(seconds * FPS), FPS, 1);
let dir: string;
let media: MediaProxyManager;
let metadata: ProjectMetadata;

const ffmpeg = (...args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);

beforeAll(() => {
  if (!hasFfmpeg()) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-group-export-'));
  media = new MediaProxyManager({ cacheDir: path.join(dir, 'cache') });
  const file = (name: string) => path.join(dir, name);
  const tagged = (space: string) =>
    `scale=out_color_matrix=${space === 'smpte170m' ? 'bt601' : 'bt709'},format=yuv420p,setparams=colorspace=${space}`;
  for (const [name, space] of [
    ['hd.mp4', 'bt709'],
    ['sd.mp4', 'smpte170m'],
    ['plain.mp4', 'unknown'],
  ] as const) {
    ffmpeg(
      ...['-f', 'lavfi', '-i', `testsrc2=s=1280x720:r=${String(FPS)}:d=3`],
      ...['-f', 'lavfi', '-i', 'sine=f=440:d=3', '-vf', tagged(space)],
      ...['-c:v', 'libx264', '-crf', '12', '-c:a', 'aac', file(name)],
    );
  }
  ffmpeg(
    ...['-f', 'lavfi', '-i', 'color=c=0x20a0ff:s=400x400,format=rgb24', '-frames:v', '1'],
    file('photo.png'),
  );
  const asset = (
    name: string,
    codec: string,
    width: number,
    height: number,
    hasAudio: boolean,
  ) => ({
    assetId: name,
    aliasPath: `assets/originals/${name}`,
    locator: file(name),
    sha256: name.padEnd(64, '0'),
    duration: createRationalTime(3 * FPS, FPS, 1),
    ...{ codec, width, height, hasAudio, readOnly: true },
  });
  metadata = {
    schemaVersion: 1,
    projectId: 'p',
    name: 'Test',
    defaultTimebase: { rateNumerator: FPS, rateDenominator: 1 },
    activeRevision: 'rev',
    locks: [],
    assets: [
      asset('hd.mp4', 'h264', 1280, 720, true),
      asset('sd.mp4', 'h264', 1280, 720, true),
      asset('plain.mp4', 'h264', 1280, 720, true),
      asset('photo.png', 'png', 400, 400, false),
    ],
  } as unknown as ProjectMetadata;
}, 60_000);
afterAll(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

const EMPTY = `<!doctype html><html><head><meta name="viewport" content="width=${String(W)}, height=${String(H)}"></head><body>${['v1', 'v2', 't1', 't2', 'a1'].map((id) => `<section id="${id}"></section>`).join('\n')}</body></html>`;

interface Film {
  readonly html: string;
  readonly shots: Readonly<Record<string, string>>;
}
function edit(film: Film, commands: readonly EditCommand[]): Film {
  const next = validateAndCompileEditBatch({
    html: film.html,
    metadata,
    currentRevision: 'rev',
    request: {
      ...{ projectId: 'p', baseRevision: 'rev', requestId: 'r', actor: 'human' },
      commands,
    },
  });
  return { html: next.nextHtml, shots: { ...film.shots, ...next.shotFiles } };
}
const insert = (mediaId: string, trackId: string, at = 0, length = 2): EditCommand => ({
  ...{ kind: 'insertClip', clipId: mediaId.replace('.', '-'), mediaId, trackId },
  ...{ at: sec(at), sourceIn: sec(0), sourceOut: sec(length) },
});
const box = (clipId: string, trackId: string, props: Record<string, SafeScalar>): EditCommand => ({
  ...{ kind: 'applyTemplate', clipId, trackId, at: sec(0), duration: sec(2) },
  ...{ templateId: 'shape', version: 1 },
  props: { shape: 'rectangle', ...props },
});
const words = (clipId: string, trackId: string, props: Record<string, SafeScalar> = {}) =>
  ({
    ...{ kind: 'applyTemplate', clipId, trackId, at: sec(0), duration: sec(2) },
    ...{ templateId: 'free_text', version: 1 },
    props: { text: 'Cut.', size: 20, ...props },
  }) as const satisfies EditCommand;
/** Settings a title needs to have no fades of its own. */
const solid = (clipId: string): EditCommand => ({
  kind: 'setKeyframes',
  clipId,
  keyframes: [{ atMs: 0, opacity: 100 }],
});
const group = (...clipIds: string[]): EditCommand => ({ kind: 'makeGroup', groupId: 'g', clipIds });
const start = (commands: readonly EditCommand[]) => edit({ html: EMPTY, shots: {} }, commands);

const planOf = (film: Film, range?: { startSec: number; endSec: number }) =>
  buildCompositionRenderPlan(film.html, metadata, {
    templates: {
      shots: captureTemplateShots(film.html, metadata, (clip): TemplateShot =>
        parseTemplateShot(film.shots[clip.sourcePath]!),
      ),
      ensureRaster: (input) => media.ensureTemplateRaster(input),
      ensureEntrance: (input) => media.ensureTitleEntrance(input),
    },
    ...(range ? { range } : {}),
  });

async function exported(film: Film, range?: { startSec: number; endSec: number }) {
  const out = path.join(dir, `out-${String(Math.random()).slice(2)}.mp4`);
  await renderComposition(
    await planOf(film, range),
    out,
    { videoEncoder: 'libx264' },
    { signal: new AbortController().signal, onProgress: () => {} },
  );
  return out;
}

/** The exported frames as RGB, read with the matrix the footage was made with. */
function decodeFrames(out: string, matrix = 'bt601') {
  const raw = execFileSync(
    'ffmpeg',
    [
      ...['-v', 'error', '-i', out, '-vf', `scale=in_color_matrix=${matrix}`],
      ...['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    ],
    { maxBuffer: 1 << 29 },
  );
  const size = W * H * 3;
  return Array.from({ length: raw.length / size }, (_, i) =>
    raw.subarray(i * size, (i + 1) * size),
  );
}

/** The exported frames as RGB, read with the matrix the footage was made with. */
async function render(film: Film, range?: { startSec: number; endSec: number }, matrix = 'bt601') {
  return decodeFrames(await exported(film, range), matrix);
}

/** The mean difference of two frames, in levels. */
function difference(a: Buffer, b: Buffer): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length;
}
const pixel = (frame: Buffer, x: number, y: number) => {
  const at = (Math.round(y) * W + Math.round(x)) * 3;
  return [frame[at]!, frame[at + 1]!, frame[at + 2]!];
};
const expectPixel = (got: readonly number[], want: readonly number[], room = 6) =>
  want.forEach((value, i) => expect(Math.abs(got[i]! - value), String(got)).toBeLessThan(room));

describe.skipIf(!hasFfmpeg())('groups in an export', { timeout: 60_000 }, () => {
  it('without settings are drawn exactly as their pieces are', async () => {
    const flat = start([
      insert('hd.mp4', 'v1'),
      insert('photo.png', 'v2'),
      words('w', 't1'),
      insert('sd.mp4', 'a1'),
    ]);
    const args = async (film: Film) => buildCompositionFfmpegArgs(await planOf(film), 'out.mp4');
    expect(await args(edit(flat, [group('photo-png', 'w', 'sd-mp4')]))).toEqual(await args(flat));
    // A video that a group cuts short is not copied whole.
    const cut = edit(start([insert('hd.mp4', 'v1')]), [
      group('hd-mp4'),
      { kind: 'trim', clipId: 'g', sourceIn: sec(0), sourceOut: sec(1) },
    ]);
    expect(await tryBuildStreamCopyArgs(await planOf(cut), 'out.mp4')).toBeNull();
    expect((await planOf(cut)).totalDurationSec).toBe(1);
  });

  it.each([
    ['hd.mp4', 'bt709'],
    ['sd.mp4', 'bt601'],
    ['plain.mp4', 'bt709'],
  ])('keep the colours of %s when they have a picture of their own', async (name, matrix) => {
    const clip = name.replace('.', '-');
    const flat = start([insert(name, 'v1'), insert('photo.png', 'v2'), words('w', 't1')]);
    const [want, got] = await Promise.all([
      render(flat, { startSec: 0.5, endSec: 1 }, matrix),
      render(
        edit(flat, [group(clip, 'photo-png', 'w'), solid('g')]),
        { startSec: 0.5, endSec: 1 },
        matrix,
      ),
    ]);
    expect(got).toHaveLength(want.length);
    got.forEach((frame, i) => expect(difference(frame, want[i]!)).toBeLessThan(1.5));
  });

  it('move, grow and turn as a title with the same settings does', async () => {
    const props = normalizeTemplateProps('free_text', 1, words('w', 't1').props);
    const { x, y, width, height } = titleBox(
      layoutTemplate('free_text', props, { width: W, height: H }),
    );
    const middle = { x: (x + width / 2) / W, y: (y + height / 2) / H };
    const move = (clipId: string): EditCommand => ({
      kind: 'setKeyframes',
      clipId,
      keyframes: [
        { atMs: 0, zoom: 1, x: 0, angle: 0, opacity: 100 },
        { atMs: 2000, zoom: 2.4, x: 0.1, angle: 40, opacity: 100 },
      ],
    });
    const film = start([words('w', 't1'), solid('w')]);
    const [want, got] = await Promise.all([
      render(edit(film, [move('w')])),
      render(edit(film, [{ kind: 'makeGroup', groupId: 'g', clipIds: ['w'], middle }, move('g')])),
    ]);
    got.forEach((frame, i) =>
      expect(difference(frame, want[i]!), `frame ${String(i)}`).toBeLessThan(0.6),
    );
  });

  it('fade as one picture, so what is covered stays covered', async () => {
    const film = start([
      box('red', 't1', { color: '#FF0000', width: 60, height: 60 }),
      solid('red'),
      box('blue', 't2', { color: '#0000FF', width: 30, height: 30 }),
      solid('blue'),
      group('red', 'blue'),
      {
        kind: 'setClipLook',
        clipId: 'g',
        look: {
          ...{ rotate: 0, flipX: false, flipY: false, opacity: 50 },
          ...{ brightness: 0, contrast: 0, saturation: 0 },
        },
      },
      { kind: 'setClipFades', clipId: 'g', fades: { inMs: 1000, outMs: 0 } },
    ]);
    const frames = await render(film);
    expectPixel(pixel(frames[45]!, W / 2, H / 2), [0, 0, 127]);
    expectPixel(pixel(frames[45]!, W / 2, H * 0.27), [127, 0, 0]);
    expectPixel(pixel(frames[15]!, W / 2, H / 2), [0, 0, 64]);
    // A range that starts in the fade goes on with it.
    const later = await render(film, { startSec: 0.5, endSec: 1 });
    later.forEach((frame, i) => expect(difference(frame, frames[15 + i]!)).toBeLessThan(0.5));
  });

  it('are seen through one mask', async () => {
    const film = start([
      box('red', 't1', { color: '#FF0000', width: 80, height: 80 }),
      solid('red'),
      group('red'),
      {
        kind: 'setShape',
        clipId: 'g',
        shape: { kind: 'ellipse', x: 0.5, y: 0.5, width: 0.2 },
      },
      { kind: 'setFraming', clipId: 'g', framing: { mode: 'fit', zoom: 2, x: 0.1, y: 0 } },
    ]);
    const [frame] = await render(film, { startSec: 1, endSec: 1.1 });
    // A circle 0.2 stages wide, twice as large and moved: from 0.4 to 0.8 of the stage.
    for (const [x, seen] of [
      [0.38, 0],
      [0.42, 255],
      [0.78, 255],
      [0.82, 0],
    ] as const) {
      expectPixel(pixel(frame!, x * W, H / 2), [seen, 0, 0], 12);
    }
  });

  it('show only the part they are trimmed to, in picture and sound', async () => {
    const film = start([
      box('red', 't1', { color: '#FF0000' }),
      solid('red'),
      words('w', 't2'),
      insert('sd.mp4', 'a1'),
      group('red', 'w', 'sd-mp4'),
      { kind: 'trim', clipId: 'g', sourceIn: sec(0.5), sourceOut: sec(1.5) },
      { kind: 'move', clipId: 'g', trackId: 't2', at: sec(0.5) },
      box('tail', 'v1', { color: '#00FF00', width: 5, height: 5 }),
    ]);
    const filmOut = await exported(film);
    const checkTrim = (frames: Buffer[]) => {
      const lit = frames.map((frame) => pixel(frame, W * 0.4, H * 0.42)[0]! > 100);
      expect([lit.indexOf(true), lit.lastIndexOf(true)]).toEqual([15, 44]);
    };
    checkTrim(decodeFrames(filmOut));
    checkTrim(await render(edit(film, [solid('g')])));
    const levels = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      filmOut,
      '-ac',
      '1',
      '-ar',
      '1000',
      '-f',
      's16le',
      '-',
    ]);
    const loud = (from: number, to: number) => {
      let peak = 0;
      for (let i = Math.round(from * 1000); i < to * 1000; i += 1) {
        peak = Math.max(peak, Math.abs(levels.readInt16LE(i * 2)));
      }
      return peak;
    };
    expect(loud(0, 0.45)).toBeLessThan(50);
    expect(loud(0.6, 1.4)).toBeGreaterThan(1000);
    expect(loud(1.6, 1.9)).toBeLessThan(50);
  });

  it('are not drawn on a hidden track, and their sound is not heard on a muted one', async () => {
    const film = start([insert('hd.mp4', 'v1'), group('hd-mp4'), solid('g')]);
    const { track } = parseFilmComposition(film.html, metadata.defaultTimebase)
      .tracks.map((item) => ({ track: item }))
      .find((item) => item.track.clips.some((clip) => clip.id === 'g'))!;
    const off = edit(film, [
      { kind: 'setTrack', trackId: track.id, hidden: true, muted: true },
      box('tail', 't1', { color: '#00FF00' }),
    ]);
    const plan = await planOf(off);
    expect(
      plan.clips
        .filter((clip) => clip.clip.id !== 'tail')
        .every((clip) => clip.hidden && clip.muted),
    ).toBe(true);
    const [frame] = await render(off, { startSec: 0.5, endSec: 0.6 });
    expectPixel(pixel(frame!, 4, 4), [0, 0, 0]);
  });
});
