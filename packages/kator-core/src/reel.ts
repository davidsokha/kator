import type {
  ClipBlend,
  ClipCrop,
  ClipFades,
  ClipFraming,
  ClipFramingEdit,
  ClipLook,
  ClipMask,
} from '@kator/contracts';
import {
  clipTimelineDuration,
  type ParsedClip,
  type ParsedFilmDocument,
  type ParsedTrack,
} from './film.js';
import { filmGroups, placedContents } from './groups.js';
import { clipPlaysEmbeddedAudio } from './links.js';
import { CoreValidationError, rationalTimeToSeconds } from './timing.js';

/**
 * Reframing, source masks and the audio mix for short vertical edits. Each is an optional
 * attribute on an existing clip; a clip without it behaves exactly as before. The geometry and
 * gain functions here are used by both the preview and the exporter, so they cannot disagree.
 */
export const FRAMING_ATTR = 'data-kator-framing';
export const MASKS_ATTR = 'data-kator-masks';
export const VOLUME_ATTR = 'data-kator-volume';
export const DUCK_ATTR = 'data-kator-duck';
export const LOOK_ATTR = 'data-kator-look';
export const FADES_ATTR = 'data-kator-fades';
export const BLEND_ATTR = 'data-kator-blend';

export const CLIP_BLENDS = [
  'screen',
  'multiply',
  'overlay',
  'lighten',
  'darken',
] as const satisfies readonly ClipBlend[];

/** Clip volume can be raised to twice the recorded level, for quiet recordings. */
export const VOLUME_MAX = 200;
export const FADE_MAX_MS = 10_000;
export const DEFAULT_LOOK: ClipLook = {
  rotate: 0,
  flipX: false,
  flipY: false,
  opacity: 100,
  brightness: 0,
  contrast: 0,
  saturation: 0,
};

export const FRAMING_ZOOM_MIN = 0.05;
export const FRAMING_ZOOM_MAX = 8;
export const FRAMING_OFFSET_MAX = 4;
/** At least this much of the picture stays between two cropped edges. */
export const CROP_KEEP_MIN = 0.05;
export const NO_CROP: ClipCrop = { top: 0, right: 0, bottom: 0, left: 0 };
export const MAX_CLIP_MASKS = 4;
export const MASK_MIN_SIDE = 0.01;
/** Solid masks are black, as a subtitle bar is. */
export const MASK_COLOR = '000000';

export const DEFAULT_FRAMING: ClipFraming = { mode: 'fit', zoom: 1, x: 0, y: 0 };

function reject(message: string): never {
  throw new CoreValidationError('UNSUPPORTED_MUTATION', message);
}

function record(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    reject(`${label} must be an object`);
  }
  const found = value as Record<string, unknown>;
  for (const key of Object.keys(found)) {
    if (!keys.includes(key)) reject(`Unexpected property "${key}" in ${label}`);
  }
  return found;
}

function bounded(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    reject(`${label} must be a number from ${String(min)} to ${String(max)}`);
  }
  // Four decimals is finer than a pixel at 8K and keeps the saved document short and stable.
  return Math.round(value * 10_000) / 10_000;
}

export function validateFraming(raw: unknown): ClipFraming {
  const value = record(raw, ['mode', 'zoom', 'x', 'y', 'angle', 'crop'], 'framing');
  const mode = value['mode'];
  if (mode !== 'fit' && mode !== 'fill') reject('framing.mode must be "fit" or "fill"');
  const angle =
    value['angle'] === undefined
      ? 0
      : Math.round(bounded(value['angle'], -180, 180, 'framing.angle') * 10) / 10;
  const crop = value['crop'] === undefined ? null : validateCrop(value['crop']);
  return {
    mode,
    zoom: bounded(value['zoom'], FRAMING_ZOOM_MIN, FRAMING_ZOOM_MAX, 'framing.zoom'),
    x: bounded(value['x'], -FRAMING_OFFSET_MAX, FRAMING_OFFSET_MAX, 'framing.x'),
    y: bounded(value['y'], -FRAMING_OFFSET_MAX, FRAMING_OFFSET_MAX, 'framing.y'),
    ...(angle ? { angle } : {}),
    ...(crop ? { crop } : {}),
  };
}

/** Like `validateFraming`, but an edit that removes the crop or the angle still says so. */
export function validateFramingEdit(raw: unknown): ClipFramingEdit {
  const { crop, angle } = (raw ?? {}) as Readonly<Record<string, unknown>>;
  const framing = validateFraming(crop === null ? { ...(raw as object), crop: undefined } : raw);
  return {
    ...framing,
    ...(angle === undefined ? {} : { angle: framing.angle ?? 0 }),
    ...(crop === undefined ? {} : { crop: framing.crop ?? null }),
  };
}

/** The framing to save. What the edit leaves out stays as it is in `kept`. */
export function applyFramingEdit(edit: ClipFramingEdit, kept: ClipFraming | null): ClipFraming {
  const { crop = kept?.crop, angle = kept?.angle, ...rest } = edit;
  return { ...rest, ...(angle ? { angle } : {}), ...(crop ? { crop } : {}) };
}

/** A valid crop, or null when it hides nothing. */
function validateCrop(raw: unknown): ClipCrop | null {
  const value = record(raw, Object.keys(NO_CROP), 'framing.crop');
  const side = (key: keyof ClipCrop) =>
    bounded(value[key], 0, 1 - CROP_KEEP_MIN, `framing.crop.${key}`);
  const crop = {
    top: side('top'),
    right: side('right'),
    bottom: side('bottom'),
    left: side('left'),
  };
  const most = 1 - CROP_KEEP_MIN + 1e-6;
  if (crop.left + crop.right > most || crop.top + crop.bottom > most) {
    reject('framing.crop must leave part of the picture');
  }
  return crop.top || crop.right || crop.bottom || crop.left ? crop : null;
}

/** A valid look, or null when it changes nothing. */
export function validateLook(raw: unknown): ClipLook | null {
  if (raw === null) return null;
  const value = record(raw, Object.keys(DEFAULT_LOOK), 'look');
  const { rotate, flipX, flipY } = value;
  if (rotate !== 0 && rotate !== 90 && rotate !== 180 && rotate !== 270) {
    reject('look.rotate must be 0, 90, 180 or 270');
  }
  if (typeof flipX !== 'boolean' || typeof flipY !== 'boolean') {
    reject('look.flipX and look.flipY must be true or false');
  }
  const amount = (key: string) => Math.round(bounded(value[key], -100, 100, `look.${key}`)) || 0;
  const look: ClipLook = {
    rotate,
    flipX,
    flipY,
    opacity: validatePercent(value['opacity'], 'look.opacity'),
    brightness: amount('brightness'),
    contrast: amount('contrast'),
    saturation: amount('saturation'),
  };
  const same = (Object.keys(DEFAULT_LOOK) as (keyof ClipLook)[]).every(
    (key) => look[key] === DEFAULT_LOOK[key],
  );
  return same ? null : look;
}

/** A valid way to blend, or null for a picture that is drawn as usual. */
export function validateBlend(raw: unknown): ClipBlend | null {
  if (raw === null) return null;
  return (
    CLIP_BLENDS.find((blend) => blend === raw) ??
    reject(`blend must be ${CLIP_BLENDS.join(', ')} or null`)
  );
}

/** Valid fades, or null when there are none. */
export function validateFades(raw: unknown): ClipFades | null {
  if (raw === null) return null;
  const value = record(raw, ['inMs', 'outMs'], 'fades');
  const inMs = Math.round(bounded(value['inMs'], 0, FADE_MAX_MS, 'fades.inMs'));
  const outMs = Math.round(bounded(value['outMs'], 0, FADE_MAX_MS, 'fades.outMs'));
  return inMs || outMs ? { inMs, outMs } : null;
}

export function validateMasks(raw: unknown): ClipMask[] {
  if (!Array.isArray(raw) || raw.length > MAX_CLIP_MASKS) {
    reject(`masks must be a list of at most ${String(MAX_CLIP_MASKS)}`);
  }
  return raw.map((item: unknown): ClipMask => {
    const value = record(item, ['x', 'y', 'width', 'height', 'mode'], 'mask');
    const mode = value['mode'];
    if (mode !== 'blur' && mode !== 'solid') reject('mask.mode must be "blur" or "solid"');
    const x = bounded(value['x'], 0, 1 - MASK_MIN_SIDE, 'mask.x');
    const y = bounded(value['y'], 0, 1 - MASK_MIN_SIDE, 'mask.y');
    const width = bounded(value['width'], MASK_MIN_SIDE, 1, 'mask.width');
    const height = bounded(value['height'], MASK_MIN_SIDE, 1, 'mask.height');
    if (x + width > 1.0001 || y + height > 1.0001) reject('mask must lie inside the picture');
    return { x, y, width, height, mode };
  });
}

export function validatePercent(value: unknown, label: string, max = 100): number {
  return Math.round(bounded(value, 0, max, label));
}

function readJson(clip: Pick<ParsedClip, 'id' | 'attrs'>, attr: string): unknown {
  const raw = clip.attrs[attr];
  if (typeof raw !== 'string') return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return reject(`Clip "${clip.id}" has an unreadable ${attr} attribute`);
  }
}

/** The clip's framing, or null when it uses the default (whole picture, centred). */
export function clipFraming(clip: Pick<ParsedClip, 'id' | 'attrs'>): ClipFraming | null {
  const raw = readJson(clip, FRAMING_ATTR);
  return raw === undefined ? null : validateFraming(raw);
}

export function clipMasks(clip: Pick<ParsedClip, 'id' | 'attrs'>): ClipMask[] {
  const raw = readJson(clip, MASKS_ATTR);
  return raw === undefined ? [] : validateMasks(raw);
}

export function clipLook(clip: Pick<ParsedClip, 'id' | 'attrs'>): ClipLook | null {
  return validateLook(readJson(clip, LOOK_ATTR) ?? null);
}

export function clipBlend(clip: Pick<ParsedClip, 'attrs'>): ClipBlend | null {
  return validateBlend(clip.attrs[BLEND_ATTR] ?? null);
}

export function clipFades(clip: Pick<ParsedClip, 'id' | 'attrs'>): ClipFades | null {
  return validateFades(readJson(clip, FADES_ATTR) ?? null);
}

/** Fade lengths in seconds, none longer than the clip itself (it may have been trimmed since). */
export function fadeSeconds(
  fades: ClipFades | null | undefined,
  durationSec: number,
): { readonly in: number; readonly out: number } {
  return {
    in: Math.min(durationSec, (fades?.inMs ?? 0) / 1000),
    out: Math.min(durationSec, (fades?.outMs ?? 0) / 1000),
  };
}

/** 0-1 strength of a clip `localSec` after its start. Both ramps are linear. */
export function fadeGainAt(
  fades: ClipFades | null | undefined,
  localSec: number,
  durationSec: number,
): number {
  if (!fades) return 1;
  const ramp = fadeSeconds(fades, durationSec);
  const part = (value: number, length: number) =>
    length > 0 ? Math.min(1, Math.max(0, value / length)) : 1;
  return part(localSec, ramp.in) * part(durationSec - localSec, ramp.out);
}

/**
 * The colour factors of a look, applied in the order of CSS `saturate() brightness() contrast()`,
 * each clipped to the valid range before the next. Null when colours stay as they are.
 */
export function lookColor(look: ClipLook): {
  readonly saturation: number;
  readonly brightness: number;
  readonly contrast: number;
} | null {
  if (!look.brightness && !look.contrast && !look.saturation) return null;
  return {
    saturation: 1 + look.saturation / 100,
    brightness: 1 + look.brightness / 100,
    contrast: 1 + look.contrast / 100,
  };
}

/** The picture's size once turned: a quarter turn swaps width and height. */
export function turnedSize<T extends { readonly width: number; readonly height: number }>(
  size: T,
  look: ClipLook | null | undefined,
): { readonly width: number; readonly height: number } {
  return look && look.rotate % 180 !== 0 ? { width: size.height, height: size.width } : size;
}

export function clipVolume(clip: Pick<ParsedClip, 'attrs'>): number {
  const raw = clip.attrs[VOLUME_ATTR];
  return typeof raw === 'string' ? validatePercent(Number(raw), VOLUME_ATTR, VOLUME_MAX) : 100;
}

export function clipDuckOthers(clip: Pick<ParsedClip, 'attrs'>): number | null {
  const raw = clip.attrs[DUCK_ATTR];
  return typeof raw === 'string' ? validatePercent(Number(raw), DUCK_ATTR) : null;
}

export interface PixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Where a source picture lands in the stage, in whole even-sized stage pixels. A moving picture is
 * placed `exact`ly instead: whole pixels would make a slow move shake.
 */
export function framingRect(
  framing: ClipFraming | null,
  source: { readonly width: number; readonly height: number },
  stage: { readonly width: number; readonly height: number },
  exact = false,
): PixelRect {
  const { mode, zoom, x, y } = framing ?? DEFAULT_FRAMING;
  const sx = stage.width / source.width;
  const sy = stage.height / source.height;
  const scale = (mode === 'fill' ? Math.max(sx, sy) : Math.min(sx, sy)) * zoom;
  const even = (value: number) => (exact ? value : Math.max(2, Math.round(value / 2) * 2));
  const whole = (value: number) => (exact ? value : Math.round(value));
  const width = even(source.width * scale);
  const height = even(source.height * scale);
  return {
    x: whole((stage.width - width) / 2 + x * stage.width),
    y: whole((stage.height - height) / 2 + y * stage.height),
    width,
    height,
  };
}

export interface ShownPicture {
  /** What the crop leaves, in stage pixels from the picture's own corner; null without a crop. */
  readonly crop: PixelRect | null;
  readonly angle: number;
  /** The upright box around what is shown, in stage pixels. Not rounded. */
  readonly bounds: PixelRect;
}

/** What is left of a picture lying at `rect` after its crop and angle. */
export function shownPicture(
  framing: ClipFraming | null,
  rect: PixelRect,
  exact = false,
): ShownPicture {
  const angle = framing?.angle ?? 0;
  const sides = framing?.crop;
  const even = (value: number) => (exact ? value : Math.round(value / 2) * 2);
  const from = (part: number, size: number) => Math.min(size - 2, even(part * size));
  let crop: PixelRect | null = null;
  if (sides) {
    const x = from(sides.left, rect.width);
    const y = from(sides.top, rect.height);
    crop = {
      x,
      y,
      width: Math.max(2, rect.width - x - even(sides.right * rect.width)),
      height: Math.max(2, rect.height - y - even(sides.bottom * rect.height)),
    };
  }
  const { x, y, width, height } = crop ?? { x: 0, y: 0, width: rect.width, height: rect.height };
  const turn = (angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const dx = x + width / 2 - rect.width / 2;
  const dy = y + height / 2 - rect.height / 2;
  const boundsWidth = Math.abs(width * cos) + Math.abs(height * sin);
  const boundsHeight = Math.abs(width * sin) + Math.abs(height * cos);
  return {
    crop,
    angle,
    bounds: {
      x: rect.x + rect.width / 2 + dx * cos - dy * sin - boundsWidth / 2,
      y: rect.y + rect.height / 2 + dx * sin + dy * cos - boundsHeight / 2,
      width: boundsWidth,
      height: boundsHeight,
    },
  };
}

/** Mask rectangles in source pixels, on even positions so chroma stays aligned. */
export function maskPixelRect(
  mask: ClipMask,
  source: { readonly width: number; readonly height: number },
): PixelRect {
  const snap = (value: number, limit: number) =>
    Math.min(limit, Math.max(0, Math.round(value / 2) * 2));
  const maxW = Math.floor(source.width / 2) * 2;
  const maxH = Math.floor(source.height / 2) * 2;
  const x = snap(mask.x * source.width, maxW - 2);
  const y = snap(mask.y * source.height, maxH - 2);
  return {
    x,
    y,
    width: Math.max(2, snap((mask.x + mask.width) * source.width, maxW) - x),
    height: Math.max(2, snap((mask.y + mask.height) * source.height, maxH) - y),
  };
}

/** Blur strength in source pixels: strong enough that subtitle-sized text cannot be read. */
export function maskBlurSigma(source: { readonly width: number; readonly height: number }): number {
  return Math.max(4, Math.round(Math.min(source.width, source.height) * 0.03));
}

// ---------------------------------------------------------------------------------------------
// Ducking

/** Time taken to lower and to restore the other tracks, inside the ducking clip's own span. */
export const DUCK_RAMP_SECONDS = 0.2;
/** Ducked spans closer than this are joined, so music does not pump between phrases. */
const DUCK_JOIN_SECONDS = 0.6;

export interface DuckSpan {
  readonly trackId: string;
  readonly startSec: number;
  readonly endSec: number;
  /** 0-1 gain applied to other tracks. */
  readonly level: number;
}

/** Every span that lowers other tracks, in time order, with near-touching spans joined. */
export function duckSpans(doc: ParsedFilmDocument): DuckSpan[] {
  const contents = new Map<string, ParsedTrack[]>();
  for (const group of filmGroups(doc).values()) {
    const { id } = group.track;
    contents.set(id, [...(contents.get(id) ?? []), ...placedContents(group, doc.timebase)]);
  }
  const spans: DuckSpan[] = [];
  for (const track of doc.tracks.flatMap((own) => [own, ...(contents.get(own.id) ?? [])])) {
    if (track.attrs['muted'] === true || track.attrs['muted'] === 'true') continue;
    const own: DuckSpan[] = [];
    for (const clip of track.clips) {
      const duck = clipDuckOthers(clip);
      if (clip.disabled || duck === null || !clipPlaysEmbeddedAudio(clip)) continue;
      const startSec = rationalTimeToSeconds(clip.at);
      own.push({
        trackId: track.id,
        startSec,
        endSec: startSec + rationalTimeToSeconds(clipTimelineDuration(clip)),
        level: duck / 100,
      });
    }
    own.sort((a, b) => a.startSec - b.startSec);
    for (const span of own) {
      const last = spans.at(-1);
      if (
        last &&
        last.trackId === span.trackId &&
        last.level === span.level &&
        span.startSec - last.endSec <= DUCK_JOIN_SECONDS
      ) {
        spans[spans.length - 1] = { ...last, endSec: Math.max(last.endSec, span.endSec) };
      } else {
        spans.push(span);
      }
    }
  }
  return spans;
}

/** Spans that affect a clip on `trackId` during [startSec, endSec). */
export function duckSpansFor(
  spans: readonly DuckSpan[],
  trackId: string,
  startSec: number,
  endSec: number,
): DuckSpan[] {
  return spans.filter((s) => s.trackId !== trackId && s.startSec < endSec && s.endSec > startSec);
}

/** Gain from ducking at a timeline time: the lowest level any span asks for, with linear ramps. */
export function duckGainAt(spans: readonly DuckSpan[], timeSec: number): number {
  let gain = 1;
  for (const { startSec, endSec, level } of spans) {
    const ramp = Math.min(DUCK_RAMP_SECONDS, (endSec - startSec) / 2);
    const depth = Math.min((timeSec - startSec) / ramp, (endSec - timeSec) / ramp, 1);
    if (depth > 0) gain = Math.min(gain, 1 - (1 - level) * depth);
  }
  return gain;
}
