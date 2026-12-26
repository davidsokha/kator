import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type {
  ClipFades,
  ClipFraming,
  ClipKeyframe,
  ClipShape,
  ProjectMetadata,
} from '@kator/contracts';
import {
  createRationalTime,
  framingRect,
  framingWith,
  keyframeValuesAt,
  shapeGeometry,
  shapeTextPreviewLayout,
  shapeWith,
} from '@kator/core';
import { SessionManager } from './agent/session-manager.js';
import { createDefaultServerConfig, startLocalServer } from './index.js';
import {
  buildCompositionRenderPlan,
  renderComposition,
  tryBuildStreamCopyArgs,
} from './media-export.js';
import { sha256FileContents } from './media-import.js';
import { createProjectFromMedia } from './project-launch.js';
import { closeTrackedProjects, trackProject } from './test-support/tracked-projects.js';

const FPS = 30;
const [W, H] = [320, 180];
const SOURCE = { width: 640, height: 360 };
let dir: string;
let metadata: ProjectMetadata;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-shape-export-'));
  const picture = `color=white:s=${String(SOURCE.width)}x${String(SOURCE.height)}:r=${String(FPS)}:d=3`;
  const file = (name: string) => path.join(dir, name);
  const input = ['-v', 'error', '-y', '-f', 'lavfi', '-i', picture];
  execFileSync('ffmpeg', [
    ...input,
    ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', file('white.mp4')],
  ]);
  execFileSync('ffmpeg', [...input, '-frames:v', '1', file('white.png')]);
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
afterEach(closeTrackedProjects);
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

interface Clip {
  readonly shape?: ClipShape;
  readonly keys?: readonly ClipKeyframe[];
  readonly framing?: ClipFraming;
  readonly fades?: ClipFades;
  readonly from?: number;
  readonly to?: number;
  readonly speed?: number;
  readonly image?: boolean;
}
const film = ({ shape, keys, framing, fades, from = 0, to = 2, speed, image }: Clip) => {
  const settings = Object.entries({ shape, keyframes: keys, framing, fades, speed })
    .filter(([, value]) => value !== undefined)
    .map(
      ([name, value]) => `data-kator-${name}="${JSON.stringify(value).replaceAll('"', '&quot;')}"`,
    );
  const attrs = ['id="c"', 'at="0"', ...settings].join(' ');
  const src = (name: string) => `src="assets/originals/${name}#t=${String(from)},${String(to)}"`;
  return `<!doctype html><html><head><meta name="viewport" content="width=${String(W)}, height=${String(H)}"></head><body>
<section id="v1">${image ? `<img ${src('white.png')} ${attrs}>` : `<video ${src('white.mp4')} ${attrs}></video>`}</section></body></html>`;
};

/** The exported frames, in grey. */
async function render(clip: Clip, range?: { startSec: number; endSec: number }) {
  const out = path.join(dir, `out-${String(Math.random()).slice(2)}.mp4`);
  const plan = await buildCompositionRenderPlan(film(clip), metadata, range ? { range } : {});
  expect(await tryBuildStreamCopyArgs(plan, out)).toBeNull();
  await renderComposition(
    plan,
    out,
    { videoEncoder: 'libx264' },
    { signal: new AbortController().signal, onProgress: () => {} },
  );
  const raw = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', out, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
    { maxBuffer: 1 << 28 },
  );
  return Array.from({ length: raw.length / (W * H) }, (_, i) =>
    raw.subarray(i * W * H, (i + 1) * W * H),
  );
}

/** How much light a frame has, where its middle is, and the box around it. */
function measure(frame: Buffer) {
  let [sum, x, y, left, right] = [0, 0, 0, W, 0];
  for (let i = 0; i < W * H; i += 1) {
    const light = frame[i]! < 8 ? 0 : frame[i]! / 255;
    sum += light;
    x += light * ((i % W) + 0.5);
    y += light * (Math.floor(i / W) + 0.5);
    if (light > 0.5) {
      left = Math.min(left, i % W);
      right = Math.max(right, (i % W) + 1);
    }
  }
  return { light: sum, x: x / sum, y: y / sum, left, right };
}

/** Each frame against the geometry the preview draws by, for a shape inside the frame. */
function expectShape(frames: readonly Buffer[], clip: Clip, first = 0) {
  const { shape, keys = [], framing = null, from = 0, speed = 1 } = clip;
  frames.forEach((frame, i) => {
    const values = keyframeValuesAt(keys, (from + ((first + i) / FPS) * speed) * 1000);
    const rect = framingRect(framingWith(framing, values), SOURCE, { width: W, height: H }, true);
    const { cx, cy, width, height } = shapeGeometry(shapeWith(shape!, values), rect);
    const wanted = width * height * (shape!.kind === 'ellipse' ? Math.PI / 4 : 1);
    const got = measure(frame);
    const label = `frame ${String(i)}`;
    expect(Math.abs(got.light - wanted), label).toBeLessThan(0.02 * wanted + 12);
    if (wanted < 100) return;
    expect(Math.abs(got.x - rect.x - cx), label).toBeLessThan(0.3);
    expect(Math.abs(got.y - rect.y - cy), label).toBeLessThan(0.3);
  });
}

describe.skipIf(!hasFfmpeg())('masks in exports', { timeout: 30_000 }, () => {
  const circle: ClipShape = { kind: 'ellipse', x: 0.4, y: 0.6, width: 0.3 };
  const travel: ClipKeyframe[] = [
    { atMs: 0, shapeX: 0.2, shapeY: 0.3, shapeWidth: 0 },
    { atMs: 1000, shapeX: 0.7, shapeWidth: 0.3, ease: 'out' },
    { atMs: 1500, shapeY: 0.6, shapeWidth: 0.2 },
  ];

  it('shows a clip only inside its shape, for videos and pictures', async () => {
    const bar: ClipShape = { kind: 'rectangle', x: 0.5, y: 0.4, width: 0.5, height: 0.3 };
    const [video, picture, turned] = await Promise.all([
      render({ shape: circle }),
      render({ shape: circle, image: true }),
      render({ shape: { ...bar, angle: 30 } }),
    ]);
    expect(video).toHaveLength(60);
    expectShape(video, { shape: circle });
    expectShape(picture, { shape: circle });
    expectShape(turned, { shape: bar });
  });

  it('moves and grows with keyframes where the preview draws it', async () => {
    const [whole, fast, part, still] = await Promise.all([
      render({ shape: circle, keys: travel }),
      render({ shape: circle, keys: travel, from: 0.5, to: 2.5, speed: 2 }),
      render({ shape: circle, keys: travel }, { startSec: 0.5, endSec: 1.5 }),
      render({ shape: circle, keys: travel, image: true }),
    ]);
    expectShape(whole, { shape: circle, keys: travel });
    expectShape(fast, { shape: circle, keys: travel, from: 0.5, speed: 2 });
    expectShape(part, { shape: circle, keys: travel }, 15);
    expectShape(still, { shape: circle, keys: travel });
  });

  it('goes along with a picture that is placed or moves', async () => {
    const framing: ClipFraming = { mode: 'fit', zoom: 0.5, x: 0.2, y: 0.05 };
    const keys: ClipKeyframe[] = [
      { atMs: 0, zoom: 0.5, x: 0 },
      { atMs: 2000, zoom: 0.8, x: 0.1 },
    ];
    const [placed, moving] = await Promise.all([
      render({ shape: circle, framing }),
      render({ shape: circle, keys }),
    ]);
    expectShape(placed, { shape: circle, framing });
    expectShape(moving, { shape: circle, keys });
  });

  it('fills the letters of a text, in Khmer too', async () => {
    const texts = ['KATOR', 'កាត់ត'];
    const all = await Promise.all(
      texts.map((text) =>
        render(
          { shape: { kind: 'text', x: 0.5, y: 0.5, width: 0.8, text } },
          { startSec: 0, endSec: 0.2 },
        ),
      ),
    );
    for (const frames of all) {
      const { light, left, right } = measure(frames.at(-1)!);
      // Less the space beside the first and last letter.
      expect(Math.abs(right - left - 0.8 * W)).toBeLessThan(0.09 * W);
      expect(Math.abs((left + right) / 2 - W / 2)).toBeLessThan(4);
      expect(light).toBeGreaterThan(2000);
      expect(light).toBeLessThan(0.6 * W * H);
    }
  });

  it('softens the edge, rounds corners and hides the inside', async () => {
    const box: ClipShape = { kind: 'rectangle', x: 0.5, y: 0.5, width: 0.5, height: 0.5 };
    const range = { startSec: 0, endSec: 0.2 };
    const [soft, round, inverted, full] = await Promise.all([
      render({ shape: { ...box, feather: 60 } }, range),
      render({ shape: { ...box, round: 100 } }, range),
      render({ shape: { ...box, invert: true } }, range),
      render({ shape: { ...box, width: 1, height: 1, feather: 60 } }, range),
    ]);
    const at = (frames: readonly Buffer[], x: number, y = H / 2) => frames[2]![y * W + x]!;
    // Half as solid on the edge itself, and following the same curve on both sides.
    expect(Math.abs((at(soft, 79) + at(soft, 80)) / 2 - 128)).toBeLessThan(6);
    const sigma = 0.06 * H;
    expect(Math.abs(at(soft, 80 + Math.round(sigma)) - 0.841 * 255)).toBeLessThan(8);
    expect(Math.abs(at(soft, 80 - Math.round(sigma)) - 0.159 * 255)).toBeLessThan(8);
    expect(at(full, 0)).toBeGreaterThan(115);
    expect(at(full, 0)).toBeLessThan(150);
    const corners = (1 - Math.PI / 4) * 90 * 90;
    expect(Math.abs(measure(round[2]!).light - (160 * 90 - corners))).toBeLessThan(80);
    expect(Math.abs(measure(inverted[2]!).light - (W * H - 160 * 90))).toBeLessThan(300);
  });

  it('shows the hidden part as far as the mask is open', async () => {
    const word: ClipShape = { kind: 'text', x: 0.5, y: 0.5, width: 0.8, text: 'KATOR' };
    const keys: ClipKeyframe[] = [
      { atMs: 0, shapeWidth: 0.8, shapeOpen: 0, ease: 'linear' },
      { atMs: 1000, shapeWidth: 3, shapeOpen: 100 },
    ];
    const range = { startSec: 0, endSec: 0.2 };
    const [dim, inverted, soft, grown] = await Promise.all([
      render({ shape: { ...circle, open: 30 } }, range),
      render({ shape: { ...circle, open: 30, invert: true } }, range),
      render({ shape: { ...circle, width: 0, open: 30, feather: 100 } }, range),
      render({ shape: word, keys }),
    ]);
    const at = (frame: Buffer, x: number, y: number) => frame[y * W + x]!;
    const [inside, outside] = [
      [0.4 * W, 0.6 * H],
      [5, 5],
    ] as const;
    const near = (value: number, wanted: number) =>
      expect(Math.abs(value - wanted)).toBeLessThanOrEqual(3);
    near(at(dim[2]!, ...inside), 255);
    near(at(dim[2]!, ...outside), 0.3 * 255);
    near(at(inverted[2]!, ...inside), 0.3 * 255);
    near(at(inverted[2]!, ...outside), 255);
    near(at(soft[2]!, ...outside), 0.3 * 255);
    // A place that stays outside the word, which is gone in the end.
    for (const frame of [0, 9, 15, 27]) near(at(grown[frame]!, 2, H - 10), (255 * frame) / 30);
    expect(Math.min(...grown[31]!)).toBeGreaterThanOrEqual(253);
  });

  it('keeps opacity and mask keyframes in time when part of a fading clip is exported', async () => {
    const clip: Clip = {
      shape: circle,
      keys: [
        { atMs: 0, shapeWidth: 0.1, opacity: 20, ease: 'linear' },
        { atMs: 2000, shapeWidth: 0.3, opacity: 100 },
      ],
      fades: { inMs: 300, outMs: 300 },
    };
    const [whole, part] = await Promise.all([
      render(clip),
      render(clip, { startSec: 1, endSec: 2 }),
    ]);
    part.forEach((frame, i) => {
      const wanted = measure(whole[30 + i]!).light;
      const difference = Math.abs(measure(frame).light - wanted);
      expect(difference, `frame ${String(i)}`).toBeLessThan(0.03 * wanted + 15);
    });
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

describe.skipIf(!hasFfmpeg())('the letters of a mask for the preview', () => {
  it('are drawn in a box of their own size, and refused when they cannot be', async () => {
    const root = fs.mkdtempSync(path.join(dir, 'route-'));
    const mediaDir = path.join(root, 'media');
    fs.mkdirSync(mediaDir);
    fs.copyFileSync(path.join(dir, 'white.mp4'), path.join(mediaDir, 'white.mp4'));
    const { manager } = createProjectFromMedia({
      projectDir: path.join(root, 'project'),
      mediaDir,
      stateDir: path.join(root, 'state'),
    });
    trackProject(manager);
    const { projectId } = manager.readState().metadata;
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, {
      projectManager: manager,
      sessionManager: new SessionManager(manager, { adapters: [] }),
    });
    try {
      const ask = (body: object, token = config.capabilityToken) =>
        fetch(`${server.url}/api/projects/${projectId}/shapes/text`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      const letters = { text: 'ខ្មែរ\nKator', font: 'sans', weight: 'heavy' } as const;
      const drawn = await ask(letters);
      expect(drawn.status).toBe(200);
      expect(drawn.headers.get('content-type')).toBe('image/png');
      const png = Buffer.from(await drawn.arrayBuffer());
      const { box } = shapeTextPreviewLayout(letters);
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([box.w, box.h]);
      expect((await ask({ text: '{\\b1}' })).status).toBe(422);
      expect((await ask({ text: 'x'.repeat(101) })).status).toBe(422);
      expect((await ask(letters, 'wrong')).status).toBe(401);
    } finally {
      await server.close();
    }
  }, 30_000);
});
