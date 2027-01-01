import type { ProjectMetadata } from '@kator/contracts';
import {
  clipSpeed,
  clipTimelineDuration,
  type ParsedClip,
  type ParsedFilmDocument,
} from './film.js';
import { flattenGroups } from './groups.js';
import { clipKeyframes, hasMotion } from './keyframes.js';
import { clipBlend, clipLook, type PixelRect } from './reel.js';
import { clipShape } from './shape.js';
import { rationalTimeToSeconds } from './timing.js';
import { restingBox, type PropsOf } from './title-props.js';

/** Small pictures of a video, `fps` of them for each second. */
export interface SampledFootage {
  readonly fps: number;
  readonly width: number;
  readonly height: number;
  /** Its pixels, picture by picture and row by row: lightness, then the two colour values (YUV). */
  readonly planes: readonly [Uint8Array, Uint8Array, Uint8Array];
  /** In the same order how solid each pixel is; absent for footage without see-through parts. */
  readonly alpha?: Uint8Array;
}
/** The sampled footage of an asset, or undefined where it is not known. */
export type FootageOf = (assetId: string) => SampledFootage | undefined;

/** A subject that covers less or more than this of a title leaves one plain ground for it. */
const MIN_COVERED = 0.06;
const MAX_COVERED = 0.94;
/** How far apart, of 255, the colours of subject and background are when they disturb letters. */
const MIN_STEP = 30;
/** Where no footage is known: black. */
const BLACK = [16, 128, 128] as const;
/** How long it must last, as a subject may pass by. */
const MIN_SECONDS = 0.5;
const STEP_SECONDS = 0.25;
/** Where the middle of a title may be moved to, in % of the height. */
const PLACES = [14, 18, 22, 26, 30, 72, 76, 80, 84, 88];

export interface TitleOverSubject {
  readonly clipId: string;
  readonly start: number;
  /** When in the film the subject is most in the way. */
  readonly at: number;
  /** Changes with what the finding depends on, to tell old ones from new. */
  readonly key: string;
  /** A `y` at which the title is clear of the subject all the time. */
  readonly clearY?: number;
}

interface Layer {
  readonly clip: ParsedClip;
  readonly start: number;
  readonly end: number;
  readonly from: number;
  readonly speed: number;
  readonly footage: SampledFootage;
  readonly box: PixelRect;
}

/** The colour of the layer at a point of the stage, and whether it is solid there. */
function pixel(layer: Layer, seconds: number, x: number, y: number) {
  const { footage, box } = layer;
  const column = Math.floor(((x - box.x) / box.width) * footage.width);
  const row = Math.floor(((y - box.y) / box.height) * footage.height);
  if (column < 0 || row < 0 || column >= footage.width || row >= footage.height) return null;
  const size = footage.width * footage.height;
  const source = layer.from + (seconds - layer.start) * layer.speed;
  const frame = Math.min(
    Math.max(0, Math.floor(source * footage.fps)),
    Math.floor(footage.planes[0].length / size) - 1,
  );
  if (frame < 0) return null;
  const index = frame * size + row * footage.width + column;
  return {
    colour: footage.planes.map((plane) => plane[index]!),
    solid: (footage.alpha?.[index] ?? 255) > 127,
  };
}

/** How much the edge of the subject disturbs text in `box`: 0 when it does not. */
function disturbance(subject: Layer, under: Layer | undefined, box: PixelRect, seconds: number) {
  const on = { count: 0, sum: [0, 0, 0] };
  const off = { count: 0, sum: [0, 0, 0] };
  const [columns, rows] = [24, 8];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const x = box.x + ((column + 0.5) / columns) * box.width;
      const y = box.y + ((row + 0.5) / rows) * box.height;
      const top = pixel(subject, seconds, x, y);
      const side = top?.solid ? on : off;
      side.count += 1;
      const colour = top?.solid
        ? top.colour
        : (under && pixel(under, seconds, x, y)?.colour) || BLACK;
      side.sum = side.sum.map((value, n) => value + colour[n]!);
    }
  }
  const covered = on.count / (columns * rows);
  if (covered < MIN_COVERED || covered > MAX_COVERED) return 0;
  // By colour too: coral on teal of the same lightness is as restless as white on black.
  const step = Math.hypot(...on.sum.map((sum, n) => sum / on.count - off.sum[n]! / off.count));
  return step < MIN_STEP ? 0 : step;
}

/**
 * Titles that the edge of a subject runs through for a while. A title wholly on the subject or
 * beside it has one ground, and so has one on a dark hill in front of a dark sky.
 */
export function titlesOverSubjects(
  film: ParsedFilmDocument,
  metadata: Pick<ProjectMetadata, 'assets'>,
  propsOf: PropsOf,
  footageOf: FootageOf,
): TitleOverSubject[] {
  const tracks = flattenGroups(film).tracks.filter((track) => track.attrs['hidden'] !== true);
  const layers: Layer[] = [];
  const titles: { clip: ParsedClip; start: number; end: number; above: number }[] = [];
  const assets = new Map(metadata.assets.map((asset) => [asset.aliasPath, asset]));
  for (const track of tracks) {
    for (const clip of track.clips) {
      if (clip.disabled || clipShape(clip) || clipBlend(clip)) continue;
      // Where something moves by keyframes is not worked out here.
      if (hasMotion(clipKeyframes(clip))) continue;
      const start = rationalTimeToSeconds(clip.at);
      const end = start + rationalTimeToSeconds(clipTimelineDuration(clip));
      if (clip.attrs['data-kator-template'] === 'free_text') {
        titles.push({ clip, start, end, above: layers.length });
        continue;
      }
      const look = clipLook(clip);
      const asset = clip.tag === 'video' ? assets.get(clip.sourcePath) : undefined;
      const footage = asset && footageOf(asset.assetId);
      if (!footage || look?.rotate || look?.flipX || look?.flipY) continue;
      const box = restingBox(clip, film, asset, undefined);
      if (!box) continue;
      layers.push({
        ...{ clip, start, end, footage, box },
        from: rationalTimeToSeconds(clip.sourceIn),
        speed: clipSpeed(clip),
      });
    }
  }
  const found: TitleOverSubject[] = [];
  for (const { clip, start, end, above } of titles) {
    const props = propsOf(clip);
    const box = props && restingBox(clip, film, undefined, props);
    if (!box) continue;
    const below = layers.slice(0, above).filter((layer) => layer.start < end && layer.end > start);
    if (!below.some((layer) => layer.footage.alpha)) continue;
    const disturbed = (area: PixelRect) => {
      let seconds = 0;
      let worst = { at: start, by: 0 };
      for (let at = start + STEP_SECONDS / 2; at < end; at += STEP_SECONDS) {
        const now = below.filter((layer) => layer.start <= at && layer.end > at);
        const ground = now.findLast((layer) => !layer.footage.alpha);
        const by = Math.max(
          0,
          ...now
            .filter((layer) => layer.footage.alpha)
            .map((subject) => disturbance(subject, ground, area, at)),
        );
        if (by > 0) seconds += STEP_SECONDS;
        if (by > worst.by) worst = { at, by };
      }
      return { seconds, at: worst.at };
    };
    const { seconds, at } = disturbed(box);
    if (seconds < MIN_SECONDS) continue;
    const y = typeof props['y'] === 'number' ? props['y'] : 50;
    const clearY = PLACES.filter((place) => {
      const top = box.y + ((place - y) / 100) * film.height;
      if (top < film.height * 0.05 || top + box.height > film.height * 0.95) return false;
      return disturbed({ ...box, y: top }).seconds === 0;
    }).sort((a, b) => Math.abs(a - y) - Math.abs(b - y))[0];
    found.push({
      ...{ clipId: clip.id, start, at },
      key: [clip.id, y, props['x'], start, ...below.map((layer) => layer.clip.sourcePath)].join(
        '|',
      ),
      ...(clearY === undefined ? {} : { clearY }),
    });
  }
  return found;
}
