import type { ClipFraming, ClipKeyframe, KeyframeEase, KeyframeValues } from '@kator/contracts';
import { clipSpeed, type ParsedClip } from './film.js';
import {
  DEFAULT_FRAMING,
  FRAMING_OFFSET_MAX,
  FRAMING_ZOOM_MAX,
  FRAMING_ZOOM_MIN,
  VOLUME_MAX,
} from './reel.js';
import { SHAPE_POSITION_RANGE, SHAPE_SIZE_MAX } from './shape.js';
import { CoreValidationError, rationalTimeToSeconds } from './timing.js';

/**
 * Settings that change over time. A keyframe says what some settings are at one moment of the
 * clip's source, so cutting, trimming or slipping a clip leaves the movement on the same footage,
 * and changing its speed changes the movement with it. A setting that no keyframe names keeps the
 * clip's own value. The curve here is used by the preview, and `keyframeExpression` writes the same
 * one for the exporter.
 */
export const KEYFRAMES_ATTR = 'data-kator-keyframes';
export const MAX_KEYFRAMES = 60;
/** Ten full turns either way. */
export const KEYFRAME_ANGLE_MAX = 3600;
/** Keyframes are kept in whole milliseconds, so a jump can be this far after its frame. */
const HALF_MS = 0.5;
const MAX_AT_MS = 1000 * 60 * 60 * 1000;

export type KeyframeProperty = keyof KeyframeValues;

const EASES: readonly KeyframeEase[] = ['linear', 'smooth', 'in', 'out', 'hold'];
const RANGES: Readonly<Record<KeyframeProperty, readonly [number, number, number]>> = {
  zoom: [FRAMING_ZOOM_MIN, FRAMING_ZOOM_MAX, 10_000],
  x: [-FRAMING_OFFSET_MAX, FRAMING_OFFSET_MAX, 10_000],
  y: [-FRAMING_OFFSET_MAX, FRAMING_OFFSET_MAX, 10_000],
  angle: [-KEYFRAME_ANGLE_MAX, KEYFRAME_ANGLE_MAX, 10],
  opacity: [0, 100, 1],
  volume: [0, VOLUME_MAX, 1],
  shapeX: [...SHAPE_POSITION_RANGE, 10_000],
  shapeY: [...SHAPE_POSITION_RANGE, 10_000],
  shapeWidth: [0, SHAPE_SIZE_MAX, 10_000],
  shapeHeight: [0, SHAPE_SIZE_MAX, 10_000],
  shapeAngle: [-KEYFRAME_ANGLE_MAX, KEYFRAME_ANGLE_MAX, 10],
  shapeOpen: [0, 100, 1],
};
export const KEYFRAME_PROPERTIES = Object.keys(RANGES) as KeyframeProperty[];
/** The settings that place a picture. */
export const MOTION_PROPERTIES = ['zoom', 'x', 'y', 'angle'] as const;
/** The settings that place a clip's shape and open it. */
export const SHAPE_PROPERTIES = [
  'shapeX',
  'shapeY',
  'shapeWidth',
  'shapeHeight',
  'shapeAngle',
  'shapeOpen',
] as const;

function reject(message: string): never {
  throw new CoreValidationError('UNSUPPORTED_MUTATION', message);
}

function numberIn(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    reject(`${label} must be a number from ${String(min)} to ${String(max)}`);
  }
  return value;
}

/**
 * Valid keyframes in time order. An empty list means the clip has none. Timed from the clip's start,
 * those in a part that was trimmed away are before zero.
 */
export function validateKeyframes(raw: unknown, fromClipStart = false): ClipKeyframe[] {
  if (!Array.isArray(raw) || raw.length > MAX_KEYFRAMES) {
    reject(`keyframes must be a list of at most ${String(MAX_KEYFRAMES)}`);
  }
  const keyframes = raw.map((item: unknown): ClipKeyframe => {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      reject('keyframe must be an object');
    const value = item as Readonly<Record<string, unknown>>;
    for (const key of Object.keys(value)) {
      if (key !== 'atMs' && key !== 'ease' && !Object.hasOwn(RANGES, key)) {
        reject(`Unexpected property "${key}" in keyframe`);
      }
    }
    const ease = value['ease'];
    if (ease !== undefined && !EASES.includes(ease as KeyframeEase)) {
      reject(`keyframe.ease must be one of ${EASES.join(', ')}`);
    }
    const values: { -readonly [K in KeyframeProperty]?: number } = {};
    for (const key of KEYFRAME_PROPERTIES) {
      if (value[key] === undefined) continue;
      const [min, max, steps] = RANGES[key];
      values[key] =
        Math.round(numberIn(value[key], min, max, `keyframe.${key}`) * steps) / steps || 0;
    }
    if (!Object.keys(values).length) reject('A keyframe must set at least one property');
    return {
      atMs: Math.round(
        numberIn(value['atMs'], fromClipStart ? -MAX_AT_MS : 0, MAX_AT_MS, 'keyframe.atMs'),
      ),
      ...values,
      ...(ease === undefined || ease === 'smooth' ? {} : { ease: ease as KeyframeEase }),
    };
  });
  keyframes.sort((a, b) => a.atMs - b.atMs);
  keyframes.forEach((keyframe, i) => {
    if (keyframe.atMs === keyframes[i - 1]?.atMs) {
      reject(`Two keyframes are at ${String(keyframe.atMs)} ms; put their settings in one`);
    }
  });
  return keyframes;
}

export function clipKeyframes(clip: Pick<ParsedClip, 'id' | 'attrs'>): ClipKeyframe[] {
  const raw = clip.attrs[KEYFRAMES_ATTR];
  if (typeof raw !== 'string') return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    reject(`Clip "${clip.id}" has an unreadable ${KEYFRAMES_ATTR} attribute`);
  }
  return validateKeyframes(value);
}

/** Moves keyframes timed from the clip's start on the timeline to the clip's source, and back. */
export function keyframesFromClipStart(
  keyframes: readonly ClipKeyframe[],
  clip: Pick<ParsedClip, 'attrs' | 'sourceIn'>,
): ClipKeyframe[] {
  const startMs = rationalTimeToSeconds(clip.sourceIn) * 1000;
  const speed = clipSpeed(clip);
  return validateKeyframes(
    keyframes.map((keyframe) => ({ ...keyframe, atMs: startMs + keyframe.atMs * speed })),
  );
}

export function keyframesToClipStart(
  keyframes: readonly ClipKeyframe[],
  clip: Pick<ParsedClip, 'attrs' | 'sourceIn'>,
): ClipKeyframe[] {
  const startMs = rationalTimeToSeconds(clip.sourceIn) * 1000;
  const speed = clipSpeed(clip);
  return keyframes.map((keyframe) => ({
    ...keyframe,
    atMs: Math.round((keyframe.atMs - startMs) / speed),
  }));
}

interface Step {
  readonly atMs: number;
  readonly value: number;
  readonly ease: KeyframeEase;
}

function stepsOf(keyframes: readonly ClipKeyframe[], property: KeyframeProperty): Step[] {
  return keyframes.flatMap((keyframe) => {
    const value = keyframe[property];
    return value === undefined
      ? []
      : [{ atMs: keyframe.atMs, value, ease: keyframe.ease ?? 'smooth' }];
  });
}

/** How far along a change is, 0-1, after the part `u` of its time. */
function eased(ease: Exclude<KeyframeEase, 'hold'>, u: number): number {
  if (ease === 'in') return u ** 3;
  if (ease === 'out') return 1 - (1 - u) ** 3;
  if (ease === 'smooth') return u < 0.5 ? 4 * u ** 3 : 1 - 4 * (1 - u) ** 3;
  return u;
}

/** One setting at a source time, or undefined when no keyframe names it. */
export function keyframeValueAt(
  keyframes: readonly ClipKeyframe[],
  property: KeyframeProperty,
  sourceMs: number,
): number | undefined {
  const steps = stepsOf(keyframes, property);
  const next = steps.findIndex((step) => step.atMs > sourceMs);
  if (next === -1) return steps.at(-1)?.value;
  const to = steps[next]!;
  const from = steps[next - 1];
  if (!from) return to.value;
  if (from.ease === 'hold') return sourceMs + HALF_MS >= to.atMs ? to.value : from.value;
  const along = eased(from.ease, (sourceMs - from.atMs) / (to.atMs - from.atMs));
  return from.value + (to.value - from.value) * along;
}

/** Every keyframed setting at a source time. */
export function keyframeValuesAt(
  keyframes: readonly ClipKeyframe[],
  sourceMs: number,
): KeyframeValues {
  const values: { -readonly [K in KeyframeProperty]?: number } = {};
  for (const property of KEYFRAME_PROPERTIES) {
    const value = keyframeValueAt(keyframes, property, sourceMs);
    if (value !== undefined) values[property] = value;
  }
  return values;
}

export function hasMotion(keyframes: readonly ClipKeyframe[]): boolean {
  return keyframes.some((keyframe) => MOTION_PROPERTIES.some((key) => keyframe[key] !== undefined));
}

export function hasShapeMotion(keyframes: readonly ClipKeyframe[]): boolean {
  return keyframes.some((keyframe) => SHAPE_PROPERTIES.some((key) => keyframe[key] !== undefined));
}

/** The framing with what the keyframes say at one moment. */
export function framingWith(framing: ClipFraming | null, values: KeyframeValues): ClipFraming {
  const base = framing ?? DEFAULT_FRAMING;
  return {
    ...base,
    zoom: values.zoom ?? base.zoom,
    x: values.x ?? base.x,
    y: values.y ?? base.y,
    ...(values.angle === undefined ? {} : { angle: values.angle }),
  };
}

/**
 * The curve of `keyframeValueAt` as an FFmpeg expression, or null when no keyframe names the
 * setting. `time` is an expression for the source time in seconds. Changes that lie wholly before
 * or after `[fromSec, toSec]` are worked out here, to keep the expression short.
 */
export function keyframeExpression(
  keyframes: readonly ClipKeyframe[],
  property: KeyframeProperty,
  time: string,
  fromSec: number,
  toSec: number,
): string | null {
  const steps = stepsOf(keyframes, property);
  const first = steps[0];
  if (!first) return null;
  let start = first.value;
  const changes: string[] = [];
  steps.slice(1).forEach((to, i) => {
    const from = steps[i]!;
    const change = to.value - from.value;
    if (!change || from.atMs / 1000 > toSec + 0.001) return;
    if (to.atMs / 1000 <= fromSec) {
      start += change;
      return;
    }
    const seconds = (ms: number) => (ms / 1000).toFixed(3);
    const part = `clip((${time}-${seconds(from.atMs)})/${seconds(to.atMs - from.atMs)},0,1)`;
    const along =
      from.ease === 'hold'
        ? `gte(${time}+${String(HALF_MS / 1000)},${seconds(to.atMs)})`
        : from.ease === 'in'
          ? `pow(${part},3)`
          : from.ease === 'out'
            ? `(1-pow(1-${part},3))`
            : from.ease === 'smooth'
              ? `(st(0,${part});if(lt(ld(0),0.5),4*pow(ld(0),3),1-4*pow(1-ld(0),3)))`
              : part;
    changes.push(`${Number(change.toFixed(6)).toString()}*${along}`);
  });
  const number = String(Number(start.toFixed(6)));
  return changes.length
    ? `(${[number, ...changes].join('+').replaceAll('+-', '-')})`
    : `(${number})`;
}
