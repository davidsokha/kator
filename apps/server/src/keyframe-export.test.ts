import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ClipFraming, ClipKeyframe, ProjectMetadata } from '@kator/contracts';
import {
  createRationalTime,
  framingRect,
  framingWith,
  keyframeValueAt,
  keyframeValuesAt,
} from '@kator/core';
import {
  buildCompositionFfmpegArgs,
  buildCompositionRenderPlan,
  runExportFfmpeg,
  tryBuildStreamCopyArgs,
} from './media-export.js';
import { sha256FileContents } from './media-import.js';

const FPS = 30;
const [W, H] = [320, 180];
const SOURCE = { width: 160, height: 120 };
let dir: string;
let metadata: ProjectMetadata;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-keyframe-export-'));
  const size = `${String(SOURCE.width)}x${String(SOURCE.height)}`;
  const picture = `color=white:s=${size}:r=${String(FPS)}:d=3`;
  const file = (name: string) => path.join(dir, name);
  execFileSync('ffmpeg', [
    ...['-v', 'error', '-y', '-f', 'lavfi', '-i', picture],
    ...['-f', 'lavfi', '-i', 'sine=440:r=48000:d=3', '-c:a', 'aac'],
    ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', file('white.mp4')],
  ]);
  execFileSync('ffmpeg', [
    ...['-v', 'error', '-y', '-f', 'lavfi', '-i', picture, '-frames:v', '1', file('white.png')],
  ]);
  metadata = {
    schemaVersion: 1,
    projectId: 'p',
    name: 'Test',
    defaultTimebase: { rateNumerator: FPS, rateDenominator: 1 },
    activeRevision: 'rev',
    locks: [],
    assets: ['white.mp4', 'white.png'].map((name) => ({
      assetId: name,
      aliasPath: `assets/originals/${name}`,
      locator: file(name),
      sha256: sha256FileContents(file(name)),
      duration: createRationalTime(90, FPS, 1),
      codec: name.endsWith('.png') ? 'png' : 'h264',
      ...SOURCE,
      readOnly: true as const,
    })),
  } as ProjectMetadata;
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const attr = (name: string, value: unknown) =>
  `data-kator-${name}="${JSON.stringify(value).replaceAll('"', '&quot;')}"`;
interface Clip {
  readonly keys: readonly ClipKeyframe[];
  readonly framing?: ClipFraming;
  /** In and out points in the source, and the place on the timeline, in seconds. */
  readonly from?: number;
  readonly to?: number;
  readonly at?: number;
  readonly speed?: number;
  readonly image?: boolean;
}
const film = ({ keys, framing, from = 0, to = 2, at = 0, speed = 1, image }: Clip) => {
  const attrs = [
    `id="c" at="${String(at)}" ${attr('keyframes', keys)}`,
    ...(framing ? [attr('framing', framing)] : []),
    ...(speed === 1 ? [] : [`data-kator-speed="${String(speed)}"`]),
  ].join(' ');
  const src = (name: string) => `src="assets/originals/${name}#t=${String(from)},${String(to)}"`;
  return `<!doctype html><html><head><meta name="viewport" content="width=${String(W)}, height=${String(H)}"></head><body>
<section id="v1">${image ? `<img ${src('white.png')} ${attrs}>` : `<video ${src('white.mp4')} ${attrs}></video>`}</section></body></html>`;
};

async function render(clip: Clip, range?: { startSec: number; endSec: number }) {
  const out = path.join(dir, `out-${String(Math.random()).slice(2)}.mp4`);
  const plan = await buildCompositionRenderPlan(film(clip), metadata, range ? { range } : {});
  expect(await tryBuildStreamCopyArgs(plan, out)).toBeNull();
  const args = buildCompositionFfmpegArgs(plan, out, { videoEncoder: 'libx264' });
  execFileSync('ffmpeg', args, { stdio: ['ignore', 'ignore', 'inherit'] });
  return out;
}

/** How much light each exported frame has, and where its middle, width and height are. */
function measure(file: string) {
  const raw = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
    { maxBuffer: 1 << 28 },
  );
  return Array.from({ length: raw.length / (W * H) }, (_, frame) => {
    let [sum, x, y] = [0, 0, 0];
    for (let i = 0; i < W * H; i += 1) {
      // Compression leaves a little light in the black.
      const value = raw[frame * W * H + i]!;
      const light = value < 8 ? 0 : value / 255;
      sum += light;
      x += light * ((i % W) + 0.5);
      y += light * (Math.floor(i / W) + 0.5);
    }
    return { light: sum, x: x / sum, y: y / sum };
  });
}

/** Each frame against the rule the preview draws by. */
function expectPlaced(
  frames: ReturnType<typeof measure>,
  clip: Clip,
  { first = 0, within = 0.15 } = {},
) {
  const { keys, framing = null, from = 0, speed = 1 } = clip;
  frames.forEach((frame, i) => {
    const values = keyframeValuesAt(keys, (from + ((first + i) / FPS) * speed) * 1000);
    const rect = framingRect(framingWith(framing, values), SOURCE, { width: W, height: H }, true);
    const label = `frame ${String(i)}`;
    expect(Math.abs(frame.x - (rect.x + rect.width / 2)), label).toBeLessThan(within);
    expect(Math.abs(frame.y - (rect.y + rect.height / 2)), label).toBeLessThan(within);
    const wanted = rect.width * rect.height;
    expect(Math.abs(frame.light - wanted) / wanted, label).toBeLessThan(0.03);
  });
}

describe.skipIf(!hasFfmpeg())('keyframes in exports', { timeout: 30_000 }, () => {
  const travel: ClipKeyframe[] = [
    { atMs: 0, zoom: 0.3, x: -0.2, y: 0.1 },
    { atMs: 1000, zoom: 0.7, ease: 'out' },
    { atMs: 1500, x: 0.1, y: -0.1, zoom: 0.5 },
  ];

  it('places the picture where the preview does on every frame', async () => {
    const clip = { keys: travel };
    const frames = measure(await render(clip));
    expect(frames).toHaveLength(60);
    expectPlaced(frames, clip);
  });

  it('continues in a trimmed, faster clip, in part of the timeline, and in a still', async () => {
    const [fast, part, still] = await Promise.all([
      render({ keys: travel, from: 0.5, to: 2.5, speed: 2 }),
      render({ keys: travel }, { startSec: 0.5, endSec: 1.5 }),
      render({ keys: travel, image: true }),
    ]);
    expectPlaced(measure(fast), { keys: travel, from: 0.5, speed: 2 });
    expectPlaced(measure(part), { keys: travel }, { first: 15 });
    expectPlaced(measure(still), { keys: travel });
  });

  it('renders many keyframes, whose graph is too long for a command line', async () => {
    const keys = Array.from({ length: 60 }, (_, i): ClipKeyframe => ({
      atMs: i * 33,
      zoom: 0.4 + (i % 2) * 0.1,
      x: (i % 3) * 0.05,
      y: 0,
      angle: i % 4,
    }));
    const out = path.join(dir, 'long.mp4');
    const plan = await buildCompositionRenderPlan(film({ keys }), metadata, {});
    const args = buildCompositionFfmpegArgs(plan, out, { videoEncoder: 'libx264' });
    expect(args[args.indexOf('-filter_complex') + 1]!.length).toBeGreaterThan(100_000);
    await runExportFfmpeg(args, plan.totalDurationSec, {
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    expectPlaced(measure(out), { keys }, { within: 0.3 });
  });

  it('moves slowly without shaking', async () => {
    const keys: ClipKeyframe[] = [
      { atMs: 0, zoom: 0.5, x: 0, ease: 'linear' },
      { atMs: 2000, x: 0.02 },
    ];
    const frames = measure(await render({ keys }));
    const steps = frames.slice(1).map((frame, i) => frame.x - frames[i]!.x);
    // 6.4 pixels over 60 frames: whole pixels would stand still for most of them.
    expect(Math.max(...steps)).toBeLessThan(0.25);
    expect(Math.min(...steps)).toBeGreaterThan(0);
  });

  it('turns around the middle, and crops with the picture', async () => {
    const keys: ClipKeyframe[] = [
      { atMs: 0, angle: 0, ease: 'linear' },
      { atMs: 2000, angle: 180 },
    ];
    const framing: ClipFraming = {
      ...{ mode: 'fit', zoom: 0.5, x: 0, y: 0 },
      crop: { top: 0, right: 0.5, bottom: 0, left: 0 },
    };
    const frames = measure(await render({ keys, framing }));
    // The left half is shown: its middle is 30 pixels left of the centre, and goes round clockwise.
    for (const [i, x, y] of [
      [0, -30, 0],
      [15, -21.2, -21.2],
      [30, 0, -30],
      [45, 21.2, -21.2],
    ] as const) {
      expect(Math.abs(frames[i]!.x - (W / 2 + x)), `x at ${String(i)}`).toBeLessThan(0.5);
      expect(Math.abs(frames[i]!.y - (H / 2 + y)), `y at ${String(i)}`).toBeLessThan(0.5);
      expect(Math.abs(frames[i]!.light - 60 * 90) / 5400).toBeLessThan(0.04);
    }
  });

  it('changes how solid the picture is, with and without a move', async () => {
    const keys: ClipKeyframe[] = [
      { atMs: 0, opacity: 0, ease: 'linear' },
      { atMs: 1000, opacity: 100, ease: 'hold' },
      { atMs: 1500, opacity: 40 },
    ];
    const moving = keys.map((key) => ({ ...key, zoom: 1 }));
    const files = await Promise.all([
      render({ keys }),
      render({ keys: moving }),
      render({ keys, image: true }),
    ]);
    for (const file of files) {
      const frames = measure(file);
      const full = Math.max(...frames.map((frame) => frame.light));
      frames.forEach((frame, i) => {
        const wanted = keyframeValueAt(keys, 'opacity', (i / FPS) * 1000)! / 100;
        expect(Math.abs(frame.light / full - wanted), `frame ${String(i)}`).toBeLessThan(0.03);
      });
    }
  });

  it('changes the volume', async () => {
    const file = await render({
      keys: [
        { atMs: 0, volume: 100, ease: 'hold' },
        { atMs: 500, volume: 0, ease: 'linear' },
        { atMs: 1500, volume: 200 },
      ],
    });
    const raw = execFileSync('ffmpeg', [
      ...['-v', 'error', '-i', file, '-ac', '1', '-ar', '48000', '-f', 's16le', '-'],
    ]);
    const peak = (sec: number) => {
      let top = 0;
      for (let i = Math.round((sec - 0.01) * 48000); i < (sec + 0.01) * 48000; i += 1)
        top = Math.max(top, Math.abs(raw.readInt16LE(i * 2)));
      return top;
    };
    const full = peak(0.25);
    // FFmpeg changes the volume once per block of 1024 samples, so a jump can be 21 ms late.
    expect(peak(0.54) / full).toBeLessThan(0.12);
    expect(Math.abs(peak(1) / full - 1)).toBeLessThan(0.05);
    expect(Math.abs(peak(1.7) / full - 2)).toBeLessThan(0.08);
  });
});

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
