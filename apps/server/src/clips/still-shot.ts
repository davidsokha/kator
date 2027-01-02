import { execFile } from 'node:child_process';
import { setImmediate as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import { resolveRuntimeTool } from '../runtime-tools.js';

const run = promisify(execFile);
/** Pictures are compared this small, where grain and dust are gone. */
const LONG_SIDE = 96;
/** Shorter shots may rest. */
export const MIN_STILL_SECONDS = 3;
/** Something should happen within this time. */
const WITHIN_SECONDS = 2;
/**
 * Something happens when a small spot changes strongly (a figure that walks) or a larger part
 * clearly (lines that grow, light that spreads): the `share` of the picture that differs by at
 * least `change`, of 255. Set on the shots of three real films and the examples of the guide, so
 * that shots that only drift are named and growing lines are not: an agent that gets false alarms
 * stops reading them.
 */
const HAPPENS = [
  { share: 0.002, change: 90 },
  { share: 0.01, change: 67 },
] as const;
/** How far a camera may go between two pictures: zoom, and shift in pixels of the small picture. */
const MAX_ZOOM = 0.12;
const MAX_SHIFT = 6;

export interface SmallPicture {
  readonly width: number;
  readonly height: number;
  /** Red, green and blue, row by row. */
  readonly rgb: Uint8Array;
}

/** The largest colour difference at every `step`th pixel, after moving the camera in `from`. */
function differences(
  from: SmallPicture,
  to: SmallPicture,
  [zoom, dx, dy]: readonly [number, number, number],
  step: number,
): number[] {
  const { width, height, rgb } = from;
  const found: number[] = [];
  for (let y = 0; y < height; y += step) {
    const sy = (y - height / 2) / zoom + height / 2 - dy;
    const y0 = Math.floor(sy);
    if (y0 < 0 || y0 + 1 >= height) continue;
    for (let x = 0; x < width; x += step) {
      const sx = (x - width / 2) / zoom + width / 2 - dx;
      const x0 = Math.floor(sx);
      if (x0 < 0 || x0 + 1 >= width) continue;
      const [fx, fy] = [sx - x0, sy - y0];
      const at = (y0 * width + x0) * 3;
      const below = at + width * 3;
      const target = (y * width + x) * 3;
      let most = 0;
      for (let c = 0; c < 3; c += 1) {
        const upper = rgb[at + c]! * (1 - fx) + rgb[at + 3 + c]! * fx;
        const lower = rgb[below + c]! * (1 - fx) + rgb[below + 3 + c]! * fx;
        const value = upper * (1 - fy) + lower * fy;
        most = Math.max(most, Math.abs(value - to.rgb[target + c]!));
      }
      found.push(most);
    }
  }
  return found;
}

/**
 * How much changed between two pictures that a camera which moves or zooms does not explain. From
 * 1 on, something happens.
 */
export function changeBeyondCamera(from: SmallPicture, to: SmallPicture): number {
  let best: readonly [number, number, number] = [1, 0, 0];
  let least = Infinity;
  const attempt = (camera: readonly [number, number, number], step: number) => {
    const all = differences(from, to, camera, step);
    const mean = all.reduce((sum, value) => sum + value, 0) / Math.max(1, all.length);
    if (mean < least) [best, least] = [camera, mean];
  };
  for (let zoom = -MAX_ZOOM; zoom <= MAX_ZOOM + 0.001; zoom += 0.02) {
    for (let dx = -MAX_SHIFT; dx <= MAX_SHIFT; dx += 2) {
      for (let dy = -MAX_SHIFT; dy <= MAX_SHIFT; dy += 2) attempt([1 + zoom, dx, dy], 3);
    }
  }
  least = Infinity;
  for (const size of [1, 0.5, 0.25]) {
    const [zoom, x, y] = best;
    for (const a of [0, -1, 1]) {
      for (const b of [0, -1, 1]) {
        for (const c of [0, -1, 1]) {
          attempt([zoom + a * size * 0.01, x + b * size, y + c * size], 1);
        }
      }
    }
  }
  const sorted = differences(from, to, best, 1).sort((a, b) => b - a);
  return Math.max(
    ...HAPPENS.map(
      ({ share, change }) => (sorted[Math.floor(sorted.length * share)] ?? 0) / change,
    ),
  );
}

/** Small copies of numbered PNG files (`%02d.png`) of one size. */
export async function smallPictures(
  pattern: string,
  size: { readonly width: number; readonly height: number },
  signal: AbortSignal,
): Promise<SmallPicture[]> {
  const scale = LONG_SIDE / Math.max(size.width, size.height);
  const width = Math.max(2, Math.round(size.width * scale));
  const height = Math.max(2, Math.round(size.height * scale));
  const { stdout } = await run(
    resolveRuntimeTool('ffmpeg'),
    [
      ...['-v', 'error', '-nostdin', '-framerate', '1', '-i', pattern, '-fps_mode', 'passthrough'],
      ...['-vf', `scale=${String(width)}:${String(height)}:flags=area,format=rgb24`],
      ...['-f', 'rawvideo', 'pipe:1'],
    ],
    { encoding: 'buffer', signal, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
  );
  const bytes = width * height * 3;
  return Array.from({ length: Math.floor(stdout.length / bytes) }, (_, index) => ({
    ...{ width, height },
    rgb: Uint8Array.from(stdout.subarray(index * bytes, (index + 1) * bytes)),
  }));
}

/**
 * Whether nothing happens in a shot but a slow camera and small drifting things. `times` are the
 * seconds of the pictures. False when they are too near each other to tell.
 */
export async function isStillShot(
  pictures: readonly SmallPicture[],
  times: readonly number[],
): Promise<boolean> {
  if (pictures.length !== times.length || pictures.length < 2) return false;
  const last = times.length - 1;
  if (times[last]! - times[0]! < WITHIN_SECONDS) return false;
  for (let index = 0; index < last; index += 1) {
    const later = times.findIndex((time) => time >= times[index]! + WITHIN_SECONDS - 0.05);
    if (later < 0) break;
    if (changeBeyondCamera(pictures[index]!, pictures[later]!) >= 1) return false;
    // Other work of Kator goes on in between.
    await pause();
  }
  return changeBeyondCamera(pictures[0]!, pictures[last]!) < 1;
}

export const STILL_SHOT_NOTE =
  'Nothing happens in this shot: between these moments only the camera and small things drift. Let the subject do something you can see, about every 2s (it turns, arrives, opens, goes out), or make the shot shorter than 3s. Leave it only when it is meant to rest or is a background for something else';
