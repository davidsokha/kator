import type { ClipShape, KeyframeValues } from '@kator/contracts';
import type { ParsedClip } from './film.js';
import {
  FREE_TITLE_FONTS,
  FREE_TITLE_WEIGHTS,
  freeTitleTextProblem,
  layoutFreeText,
  normalizeFreeTitleText,
  type FreeTitleLayout,
} from './free-title.js';
import { CoreValidationError } from './timing.js';

/**
 * The mask of a clip: its picture is seen only inside a shape or the letters of a text. The shape
 * lies on the picture as it is shown (turned and flipped, before its crop), in fractions of it, so
 * it goes along when the picture is moved, zoomed or turned. It is called a shape in the code
 * because `masks` are the areas that cover part of a picture.
 *
 * The geometry here is used by the preview and the exporter, so they cannot disagree.
 */
export const SHAPE_ATTR = 'data-kator-shape';
export const SHAPE_KINDS = ['rectangle', 'ellipse', 'text'] as const;
/** Far enough out that a large, soft shape can come in from outside the picture. */
export const SHAPE_POSITION_RANGE = [-2, 3] as const;
export const SHAPE_SIZE_MAX = 10;
export const MAX_SHAPE_TEXT_CHARS = 100;
const MAX_SHAPE_LINES = 5;

function reject(message: string): never {
  throw new CoreValidationError('UNSUPPORTED_MUTATION', message);
}

function numberIn(value: unknown, min: number, max: number, steps: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    reject(`${label} must be a number from ${String(min)} to ${String(max)}`);
  }
  return Math.round(value * steps) / steps || 0;
}

const COMMON = ['kind', 'x', 'y', 'width', 'angle', 'feather', 'invert', 'open'];
const OWN: Readonly<Record<ClipShape['kind'], readonly string[]>> = {
  rectangle: ['height', 'round'],
  ellipse: ['height'],
  text: ['text', 'font', 'weight'],
};

/** A valid shape without parts that change nothing, or null for none. */
export function validateShape(raw: unknown): ClipShape | null {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) reject('shape must be an object');
  const value = raw as Readonly<Record<string, unknown>>;
  const kind = SHAPE_KINDS.find((item) => item === value['kind']);
  if (!kind) reject(`shape.kind must be one of ${SHAPE_KINDS.join(', ')}`);
  for (const key of Object.keys(value)) {
    if (value[key] !== undefined && !COMMON.includes(key) && !OWN[kind].includes(key)) {
      reject(`A ${kind} shape has no "${key}"`);
    }
  }
  const [min, max] = SHAPE_POSITION_RANGE;
  const percent = (key: string) =>
    value[key] === undefined ? 0 : numberIn(value[key], 0, 100, 1, `shape.${key}`);
  const angle =
    value['angle'] === undefined ? 0 : numberIn(value['angle'], -180, 180, 10, 'shape.angle');
  const { invert } = value;
  if (invert !== undefined && typeof invert !== 'boolean') {
    reject('shape.invert must be true or false');
  }
  const round = percent('round');
  const feather = percent('feather');
  const open = percent('open');
  return {
    kind,
    x: numberIn(value['x'], min, max, 10_000, 'shape.x'),
    y: numberIn(value['y'], min, max, 10_000, 'shape.y'),
    width: numberIn(value['width'], 0, SHAPE_SIZE_MAX, 10_000, 'shape.width'),
    ...(value['height'] === undefined
      ? {}
      : { height: numberIn(value['height'], 0, SHAPE_SIZE_MAX, 10_000, 'shape.height') }),
    ...(angle ? { angle } : {}),
    ...(round ? { round } : {}),
    ...(feather ? { feather } : {}),
    ...(invert ? { invert } : {}),
    ...(open ? { open } : {}),
    ...(kind === 'text' ? shapeText(value) : {}),
  };
}

function shapeText(value: Readonly<Record<string, unknown>>) {
  const { text: raw, font = 'sans', weight = 'heavy' } = value;
  if (typeof raw !== 'string' || !raw.trim()) reject('A text shape needs a "text"');
  if ([...raw].length > MAX_SHAPE_TEXT_CHARS) {
    reject(`shape.text is longer than ${String(MAX_SHAPE_TEXT_CHARS)} characters`);
  }
  const problem = freeTitleTextProblem(raw.replace(/\s/g, ' '));
  if (problem) reject(problem);
  const text = normalizeFreeTitleText(raw);
  if (text.split('\n').length > MAX_SHAPE_LINES) {
    reject(`shape.text can have at most ${String(MAX_SHAPE_LINES)} lines`);
  }
  const knownFont = FREE_TITLE_FONTS.find((item) => item === font);
  if (!knownFont) reject(`shape.font must be one of ${FREE_TITLE_FONTS.join(', ')}`);
  const knownWeight = FREE_TITLE_WEIGHTS.find((item) => item === weight);
  if (!knownWeight) reject(`shape.weight must be one of ${FREE_TITLE_WEIGHTS.join(', ')}`);
  return {
    text,
    font: knownFont,
    // The serif font has no heavy weight.
    weight: knownFont === 'serif' && knownWeight === 'heavy' ? ('bold' as const) : knownWeight,
  };
}

export function clipShape(clip: Pick<ParsedClip, 'id' | 'attrs'>): ClipShape | null {
  const raw = clip.attrs[SHAPE_ATTR];
  if (typeof raw !== 'string') return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    reject(`Clip "${clip.id}" has an unreadable ${SHAPE_ATTR} attribute`);
  }
  return validateShape(value);
}

/** The shape with what the keyframes say at one moment. */
export function shapeWith(shape: ClipShape, values: KeyframeValues): ClipShape {
  const height = shape.kind === 'text' ? undefined : (values.shapeHeight ?? shape.height);
  return {
    ...shape,
    x: values.shapeX ?? shape.x,
    y: values.shapeY ?? shape.y,
    width: values.shapeWidth ?? shape.width,
    ...(height === undefined ? {} : { height }),
    ...(values.shapeAngle === undefined ? {} : { angle: values.shapeAngle }),
    ...(values.shapeOpen === undefined ? {} : { open: values.shapeOpen }),
  };
}

/** The text of a shape with letters `size` pixels large, in a box of its own size. */
export function shapeTextLayout(
  shape: Pick<ClipShape, 'text' | 'font' | 'weight'>,
  size: number,
): FreeTitleLayout {
  return layoutFreeText(
    shape.text ?? '',
    { font: shape.font ?? 'sans', weight: shape.weight ?? 'heavy' },
    size,
  );
}

/** Letters measured at this size are scaled to the one a shape has. */
const MEASURE_SIZE = 100;
const PREVIEW_TEXT_SIDE = 2400;
const PREVIEW_TEXT_SIZE = 480;

/** The text at the size its picture for the preview is drawn, large enough to be enlarged. */
export function shapeTextPreviewLayout(
  shape: Pick<ClipShape, 'text' | 'font' | 'weight'>,
): FreeTitleLayout {
  const { box } = shapeTextLayout(shape, MEASURE_SIZE);
  const fits = (PREVIEW_TEXT_SIDE / Math.max(box.w, box.h)) * MEASURE_SIZE;
  return shapeTextLayout(shape, Math.max(1, Math.floor(Math.min(PREVIEW_TEXT_SIZE, fits))));
}

/** How wide the longest line of a layout is, without the room around it. */
export function freeTextWidth(layout: FreeTitleLayout): number {
  return Math.max(1, ...layout.lines.map((line) => line.width));
}

export interface ShapeGeometry {
  /** Its middle, from the picture's top left corner. */
  readonly cx: number;
  readonly cy: number;
  readonly width: number;
  readonly height: number;
  /** Degrees clockwise around its middle. */
  readonly angle: number;
  /** Of a rectangle's corners. */
  readonly radius: number;
  /** Standard deviation of the blur that softens the edge; 0 leaves it sharp. */
  readonly softness: number;
  /** Letter size of a text. */
  readonly size: number;
}

/** Where a shape lies on a picture of a size, in the same units as that size. */
export function shapeGeometry(
  shape: ClipShape,
  picture: { readonly width: number; readonly height: number },
): ShapeGeometry {
  const width = shape.width * picture.width;
  let height = shape.height === undefined ? width : shape.height * picture.height;
  let size = 0;
  if (shape.kind === 'text') {
    const layout = shapeTextLayout(shape, MEASURE_SIZE);
    const scale = width / freeTextWidth(layout);
    size = MEASURE_SIZE * scale;
    height = layout.box.h * scale;
  }
  return {
    cx: shape.x * picture.width,
    cy: shape.y * picture.height,
    width,
    height,
    angle: shape.angle ?? 0,
    radius: ((shape.round ?? 0) / 100) * (Math.min(width, height) / 2),
    softness: ((shape.feather ?? 0) / 100) * 0.1 * Math.min(picture.width, picture.height),
    size,
  };
}

/**
 * Whether a point of the picture is in what a shape leaves of it. A text counts as its box, and
 * what the shape hides counts once more than half of it shows.
 */
export function isInShape(
  shape: ClipShape,
  picture: { readonly width: number; readonly height: number },
  point: { readonly x: number; readonly y: number },
): boolean {
  if ((shape.open ?? 0) > 50) return true;
  const { cx, cy, width, height, angle } = shapeGeometry(shape, picture);
  const turn = (-angle * Math.PI) / 180;
  const dx = point.x - cx;
  const dy = point.y - cy;
  const x = Math.abs(dx * Math.cos(turn) - dy * Math.sin(turn));
  const y = Math.abs(dx * Math.sin(turn) + dy * Math.cos(turn));
  const inside =
    width > 0 && height > 0 && shape.kind === 'ellipse'
      ? (x / (width / 2)) ** 2 + (y / (height / 2)) ** 2 <= 1
      : x < width / 2 && y < height / 2;
  return inside !== Boolean(shape.invert);
}
