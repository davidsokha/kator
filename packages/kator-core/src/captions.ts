import type { CaptionCue, CaptionPreset, CaptionStyle } from '@kator/contracts';
import type { ParsedClip, ParsedFilmDocument, ParsedTrack } from './film.js';
import { templateFontCovers } from './templates.js';
import { isCaptionJoiner, isKhmerCodePoint } from './text-runs.js';
import type { TitleFontKey } from './title-fonts.js';
import { CoreValidationError, createRationalTime, rationalTimeToSeconds } from './timing.js';

/**
 * Timed captions. A cue is an ordinary clip on a caption track: an `iframe` whose text is an
 * attribute in `film.html`, so timing, locks, undo and review work as for any other clip and the
 * composition stays the only copy of the text. The track carries one shared style. The server
 * draws both the preview and the export with the same shaping engine and pinned fonts.
 */
export const CAPTION_TEXT_ATTR = 'data-kator-caption';
export const CAPTION_STYLE_ATTR = 'data-kator-caption-style';
export const CAPTION_SPEAKER_ATTR = 'data-kator-speaker';
export const CAPTION_SOURCE = 'kator:caption';
export const CAPTION_RENDERER_VERSION = 'kator-captions-v1';

export const MAX_CAPTION_CUES = 1000;
export const MAX_CAPTION_CHARS = 240;
export const MAX_CAPTION_LINES = 4;
export const MIN_CAPTION_MS = 100;
export const MAX_SPEAKER_CHARS = 40;
export const MAX_TIMELINE_MS = 24 * 60 * 60 * 1000;
export const MIN_CAPTION_CARD_CONTRAST = 4.5;

/**
 * Original Khmer-first cue-level caption presets, all rendered natively by libass using
 * already-bundled OFL-1.1 fonts (ADR-AL-02). `outline` and `box` retain their original
 * styling for backward compatibility.
 */
export const CAPTION_PRESETS = [
  'outline',
  'box',
  'cinema',
  'cream_pill',
  'amber_pill',
  'glow_hook',
  'noir_strip',
  'cobalt_pill',
] as const satisfies readonly CaptionPreset[];

export interface CaptionCardSpec {
  /** ASS &HAABBGGRR fill colour. */
  readonly fill: string;
  /** Default foreground ink RRGGBB when the track's chosen colour would lack contrast on this card. */
  readonly ink?: string;
  /** Horizontal and vertical padding around the text, in ems. */
  readonly padXEm: number;
  readonly padYEm: number;
  /** Corner radius in ems (clamped to half the card height for pill ends). */
  readonly radiusEm: number;
  /** Soft drop shadow under the card (ASS alpha hex 00=opaque..FF=transparent). */
  readonly shadowAlpha: string;
  readonly shadowBlurEm: number;
  readonly shadowDownEm: number;
  /** Optional text alignment inside the card (defaults to centered). */
  readonly align?: 'center' | 'left';
  /** When true and `cue.speaker` is supplied, render speaker ID above the line (never fabricated). */
  readonly showSpeaker?: boolean;
}

export interface CaptionSoftShadowSpec {
  /** Optional signature hero text RRGGBB used when track colour is default white. */
  readonly heroColor?: string;
  /** Wide ambient diffused shadow behind glyphs. */
  readonly ambientBlurEm: number;
  readonly ambientAlpha: string;
  /** Tighter grounding shadow shifted slightly downward. */
  readonly dropBlurEm: number;
  readonly dropDownEm: number;
  readonly dropAlpha: string;
  /** Optional blur applied to a restrained fine dark halo stroke for bright-footage contrast. */
  readonly strokeBlurEm?: number;
  /** Scale of non-hero setup lines on multi-line cues (e.g. 0.72 for small-over-big hooks). */
  readonly setupLineScale?: number;
}

export interface CaptionPresetSpec {
  readonly id: CaptionPreset;
  readonly khmerFont: TitleFontKey;
  readonly latinFont: TitleFontKey;
  /** libass BorderStyle: 1 = outline + shadow, 4 = unified sharp box (legacy `box` only). */
  readonly borderStyle: 1 | 4;
  /** Outline thickness (BorderStyle 1) or panel padding (BorderStyle 4), in ems. */
  readonly outlineEm: number;
  /** Drop-shadow distance (BorderStyle 1), in ems. */
  readonly shadowEm: number;
  /** ASS &HAABBGGRR outline colour. */
  readonly outlineColour: string;
  /** ASS &HAABBGGRR panel (BorderStyle 4) or shadow (BorderStyle 1) colour. */
  readonly backColour: string;
  /** Optional rounded vector card/pill drawn beneath the text via libass `\p4`. */
  readonly card?: CaptionCardSpec;
  /** Optional layered diffused text shadow for clean cinema & dual-scale hook presets. */
  readonly softShadow?: CaptionSoftShadowSpec;
}

export const CAPTION_PRESET_SPECS: Readonly<Record<CaptionPreset, CaptionPresetSpec>> = {
  outline: {
    id: 'outline',
    khmerFont: 'khmer-sans-bold',
    latinFont: 'sans-bold',
    borderStyle: 1,
    outlineEm: 0.075,
    shadowEm: 0,
    outlineColour: '&H00000000',
    backColour: '&H40000000',
  },
  box: {
    id: 'box',
    khmerFont: 'khmer-sans-bold',
    latinFont: 'sans-bold',
    borderStyle: 4,
    outlineEm: 0.22,
    shadowEm: 0,
    outlineColour: '&HFF000000',
    backColour: '&H40000000',
  },
  cinema: {
    id: 'cinema',
    khmerFont: 'khmer-serif-regular',
    latinFont: 'serif-regular',
    borderStyle: 1,
    outlineEm: 0.028,
    shadowEm: 0,
    outlineColour: '&H58000000',
    backColour: '&HFF000000',
    softShadow: {
      heroColor: 'F6F2E9',
      ambientBlurEm: 0.16,
      ambientAlpha: '42',
      dropBlurEm: 0.05,
      dropDownEm: 0.04,
      dropAlpha: '28',
      strokeBlurEm: 0.015,
    },
  },
  cream_pill: {
    id: 'cream_pill',
    khmerFont: 'khmer-sans-bold',
    latinFont: 'sans-bold',
    borderStyle: 1,
    outlineEm: 0,
    shadowEm: 0,
    outlineColour: '&HFF000000',
    backColour: '&HFF000000',
    card: {
      fill: '&H00EEF5F7',
      ink: '171916',
      padXEm: 0.62,
      padYEm: 0.36,
      radiusEm: 0.48,
      shadowAlpha: '82',
      shadowBlurEm: 0.18,
      shadowDownEm: 0.09,
    },
  },
  amber_pill: {
    id: 'amber_pill',
    khmerFont: 'khmer-sans-bold',
    latinFont: 'sans-heavy',
    borderStyle: 1,
    outlineEm: 0,
    shadowEm: 0,
    outlineColour: '&HFF000000',
    backColour: '&HFF000000',
    card: {
      fill: '&H0023A6F5',
      ink: '1A140C',
      padXEm: 0.54,
      padYEm: 0.38,
      radiusEm: 0.24,
      shadowAlpha: '82',
      shadowBlurEm: 0.18,
      shadowDownEm: 0.09,
      align: 'left',
      showSpeaker: true,
    },
  },
  glow_hook: {
    id: 'glow_hook',
    khmerFont: 'khmer-sans-bold',
    latinFont: 'sans-heavy',
    borderStyle: 1,
    outlineEm: 0.032,
    shadowEm: 0,
    outlineColour: '&H45000000',
    backColour: '&HFF000000',
    softShadow: {
      heroColor: 'FFC857',
      ambientBlurEm: 0.2,
      ambientAlpha: '3C',
      dropBlurEm: 0.06,
      dropDownEm: 0.05,
      dropAlpha: '22',
      strokeBlurEm: 0.016,
      setupLineScale: 0.72,
    },
  },
  noir_strip: {
    id: 'noir_strip',
    khmerFont: 'khmer-serif-bold',
    latinFont: 'serif-bold',
    borderStyle: 1,
    outlineEm: 0,
    shadowEm: 0,
    outlineColour: '&HFF000000',
    backColour: '&HFF000000',
    card: {
      fill: '&H0F0E0F12',
      ink: 'FBF3E4',
      padXEm: 0.58,
      padYEm: 0.46,
      radiusEm: 0.14,
      shadowAlpha: '66',
      shadowBlurEm: 0.16,
      shadowDownEm: 0.08,
    },
  },
  cobalt_pill: {
    id: 'cobalt_pill',
    khmerFont: 'khmer-sans-regular',
    latinFont: 'sans-regular',
    borderStyle: 1,
    outlineEm: 0,
    shadowEm: 0,
    outlineColour: '&HFF000000',
    backColour: '&HFF000000',
    card: {
      fill: '&H00D84E1D',
      padXEm: 0.68,
      padYEm: 0.38,
      radiusEm: 0.9,
      shadowAlpha: '78',
      shadowBlurEm: 0.18,
      shadowDownEm: 0.09,
    },
  },
};

/** Relative luminance (0..1) of an RRGGBB colour per WCAG 2.x. */
export function captionColorLuminance(rgb: string): number {
  const ch = (start: number) => {
    const v = parseInt(rgb.slice(start, start + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(0) + 0.7152 * ch(2) + 0.0722 * ch(4);
}

/** WCAG contrast ratio (>= 1) between two RRGGBB colours. */
export function captionContrastRatio(rgbA: string, rgbB: string): number {
  const la = captionColorLuminance(rgbA);
  const lb = captionColorLuminance(rgbB);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Converts an ASS `&HAABBGGRR` fill colour to uppercase `RRGGBB`. */
export function assFillToRgb(assFill: string): string {
  const body = assFill.replace(/^&H/i, '').replace(/&$/, '').padStart(8, '0');
  const bgr = body.slice(2, 8).toUpperCase();
  return `${bgr.slice(4, 6)}${bgr.slice(2, 4)}${bgr.slice(0, 2)}`;
}

/**
 * Effective foreground `RRGGBB` rendered for a caption style.
 * Light cards (`cream_pill`, `amber_pill`) pair light track swatches with dark ink so text stays
 * legible. Dark/saturated cards never silently override an explicit low-contrast dark colour;
 * `setCaptionStyle` and `CaptionsPanel` surface that explicitly instead.
 */
export function captionEffectiveInk(style: CaptionStyle): string {
  const spec = CAPTION_PRESET_SPECS[style.preset];
  const color = style.color.toUpperCase();
  if (
    spec.card?.ink &&
    (captionColorLuminance(spec.card.ink) < 0.2
      ? captionColorLuminance(color) > 0.45
      : color === 'FFFFFF')
  ) {
    return spec.card.ink;
  }
  if (spec.softShadow?.heroColor && color === 'FFFFFF') {
    return spec.softShadow.heroColor;
  }
  return color;
}

export interface CaptionCardContrast {
  readonly ratio: number;
  readonly cardRgb: string;
  readonly inkRgb: string;
  readonly suggestedInk: string;
}

/** Returns card-vs-ink contrast metrics for card presets, or null for borderless presets. */
export function captionCardContrast(style: CaptionStyle): CaptionCardContrast | null {
  const spec = CAPTION_PRESET_SPECS[style.preset];
  if (!spec.card) return null;
  const cardRgb = assFillToRgb(spec.card.fill);
  const inkRgb = captionEffectiveInk(style);
  const ratio = captionContrastRatio(inkRgb, cardRgb);
  const suggestedInk =
    spec.card.ink ?? (captionColorLuminance(cardRgb) > 0.45 ? '171916' : 'FFFFFF');
  return { ratio, cardRgb, inkRgb, suggestedInk };
}

/** Bottom position clears the Facebook Reels caption and button area. */
export const DEFAULT_CAPTION_STYLE: CaptionStyle = {
  preset: 'outline',
  size: 6.5,
  bottom: 24,
  color: 'FFFFFF',
};

function reject(message: string): never {
  throw new CoreValidationError('UNSUPPORTED_MUTATION', message);
}

/** True when a pinned caption font draws this code point: Khmer, or the Latin template font. */
export function captionFontCovers(codePoint: number): boolean {
  return isKhmerCodePoint(codePoint) || isCaptionJoiner(codePoint) || templateFontCovers(codePoint);
}

/** Returns the first character no caption font can draw, or null. */
export function firstUndrawableCaptionChar(text: string): string | null {
  for (const char of text) {
    if (char !== '\n' && !captionFontCovers(char.codePointAt(0)!)) return char;
  }
  return null;
}

/** Trims lines and drops empty ones. Nothing else in the text is changed. */
export function normalizeCaptionText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[^\S\n]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/** Explains why caption text cannot be used, or returns null when it can. */
export function captionTextProblem(raw: string): string | null {
  const text = normalizeCaptionText(raw);
  if (!text) return 'A caption needs some text';
  if ([...text].length > MAX_CAPTION_CHARS) {
    return `A caption can hold at most ${String(MAX_CAPTION_CHARS)} characters`;
  }
  if (text.split('\n').length > MAX_CAPTION_LINES) {
    return `A caption can hold at most ${String(MAX_CAPTION_LINES)} lines`;
  }
  // These three characters are styling syntax in the caption renderer.
  if (/[{}\\]/.test(text)) return 'A caption cannot contain {, } or \\';
  const char = firstUndrawableCaptionChar(text);
  if (char !== null) {
    const code = char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
    return `The caption fonts cannot draw "${char}" (U+${code}). Captions support Khmer and Latin text`;
  }
  return null;
}

function exactKeys(
  value: unknown,
  keys: readonly string[],
  label: string,
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    reject(`${label} must be an object`);
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!keys.includes(key)) reject(`Unexpected property "${key}" in ${label}`);
  }
  return record;
}

export function validateCaptionStyle(raw: unknown): CaptionStyle {
  const value = exactKeys(raw, ['preset', 'size', 'bottom', 'color'], 'caption style');
  const { preset, size, bottom, color } = value;
  if (!(CAPTION_PRESETS as readonly unknown[]).includes(preset)) {
    reject(`Caption preset must be one of ${CAPTION_PRESETS.join(', ')}`);
  }
  if (typeof size !== 'number' || !(size >= 2 && size <= 15)) {
    reject('Caption size must be from 2 to 15 % of the short side');
  }
  if (typeof bottom !== 'number' || !(bottom >= 2 && bottom <= 90)) {
    reject('Caption position must be from 2 to 90 % above the bottom');
  }
  if (typeof color !== 'string' || !/^[0-9A-Fa-f]{6}$/.test(color)) {
    reject('Caption colour must be six hexadecimal digits');
  }
  return {
    preset: preset as CaptionPreset,
    size: Math.round(size * 10) / 10,
    bottom: Math.round(bottom * 10) / 10,
    color: color.toUpperCase(),
  };
}

/** A speaker's name on one line, or undefined when there is none. */
export function normalizeSpeaker(raw: string): string | undefined {
  return raw.replace(/[\s\p{Cc}]+/gu, ' ').trim() || undefined;
}

const CUE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export function validateCaptionCue(raw: unknown): CaptionCue {
  const value = exactKeys(
    raw,
    ['clipId', 'startMs', 'endMs', 'text', 'speaker', 'originalText', 'translatedText'],
    'caption cue',
  );
  const { clipId, startMs, endMs, text, speaker } = value;
  if (typeof clipId !== 'string' || !CUE_ID_RE.test(clipId)) reject('Invalid caption clip ID');
  if (!Number.isInteger(startMs) || !Number.isInteger(endMs)) {
    reject(`Caption "${clipId}" needs whole-millisecond times`);
  }
  const start = startMs as number;
  const end = endMs as number;
  if (start < 0 || end > MAX_TIMELINE_MS || end - start < MIN_CAPTION_MS) {
    throw new CoreValidationError(
      'SOURCE_RANGE_OUT_OF_BOUNDS',
      `Caption "${clipId}" must last at least ${String(MIN_CAPTION_MS)} ms inside the timeline`,
    );
  }
  if (typeof text !== 'string') reject(`Caption "${clipId}" needs text`);
  const problem = captionTextProblem(text);
  if (problem) reject(`${problem} (caption "${clipId}")`);
  if (speaker !== undefined && typeof speaker !== 'string') {
    reject(`Caption "${clipId}" has an invalid speaker`);
  }
  const { originalText, translatedText } = value;
  if (originalText !== undefined && translatedText !== undefined)
    reject('Only one inactive subtitle version is allowed');
  for (const other of [originalText, translatedText]) {
    if (other !== undefined && (typeof other !== 'string' || captionTextProblem(other)))
      reject('Invalid alternate subtitle text');
  }
  const name = speaker === undefined ? undefined : normalizeSpeaker(speaker);
  if (name && [...name].length > MAX_SPEAKER_CHARS) {
    reject(`A speaker name can hold at most ${String(MAX_SPEAKER_CHARS)} characters`);
  }
  return {
    clipId,
    startMs: start,
    endMs: end,
    text: normalizeCaptionText(text),
    ...(typeof originalText === 'string'
      ? { originalText: normalizeCaptionText(originalText) }
      : {}),
    ...(typeof translatedText === 'string'
      ? { translatedText: normalizeCaptionText(translatedText) }
      : {}),
    ...(name ? { speaker: name } : {}),
  };
}

export function validateCaptionCues(raw: unknown): CaptionCue[] {
  if (!Array.isArray(raw) || raw.length > MAX_CAPTION_CUES) {
    reject(`A caption track can hold at most ${String(MAX_CAPTION_CUES)} captions`);
  }
  const cues = raw.map(validateCaptionCue);
  if (new Set(cues.map((cue) => cue.clipId)).size !== cues.length) {
    reject('Caption clip IDs must be unique');
  }
  return cues;
}

export function isCaptionClip(clip: Pick<ParsedClip, 'tag' | 'attrs'>): boolean {
  return clip.tag === 'iframe' && typeof clip.attrs[CAPTION_TEXT_ATTR] === 'string';
}

export function isCaptionTrack(track: Pick<ParsedTrack, 'attrs'>): boolean {
  return typeof track.attrs[CAPTION_STYLE_ATTR] === 'string';
}

export function captionTrackStyle(track: Pick<ParsedTrack, 'id' | 'attrs'>): CaptionStyle {
  const raw = track.attrs[CAPTION_STYLE_ATTR];
  if (typeof raw !== 'string') return DEFAULT_CAPTION_STYLE;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    reject(`Caption track "${track.id}" has an unreadable style`);
  }
  return validateCaptionStyle(parsed);
}

export function captionCueToClip(cue: CaptionCue): ParsedClip {
  const ms = (value: number) => createRationalTime(value, 1000, 1);
  return {
    id: cue.clipId,
    tag: 'iframe',
    src: CAPTION_SOURCE,
    sourcePath: CAPTION_SOURCE,
    sourceIn: ms(0),
    sourceOut: ms(cue.endMs - cue.startMs),
    at: ms(cue.startMs),
    disabled: false,
    attrs: {
      [CAPTION_TEXT_ATTR]: cue.text,
      ...(cue.originalText ? { 'data-kator-original': cue.originalText } : {}),
      ...(cue.translatedText ? { 'data-kator-translated': cue.translatedText } : {}),
      ...(cue.speaker ? { [CAPTION_SPEAKER_ATTR]: cue.speaker } : {}),
    },
  };
}

export function clipToCaptionCue(clip: ParsedClip): CaptionCue {
  const startMs = Math.round(rationalTimeToSeconds(clip.at) * 1000);
  const duration = rationalTimeToSeconds(clip.sourceOut) - rationalTimeToSeconds(clip.sourceIn);
  const speaker = clip.attrs[CAPTION_SPEAKER_ATTR];
  const originalText = clip.attrs['data-kator-original'];
  const translatedText = clip.attrs['data-kator-translated'];
  return {
    clipId: clip.id,
    startMs,
    endMs: startMs + Math.round(duration * 1000),
    text: String(clip.attrs[CAPTION_TEXT_ATTR] ?? ''),
    ...(typeof originalText === 'string' ? { originalText } : {}),
    ...(typeof translatedText === 'string' ? { translatedText } : {}),
    ...(typeof speaker === 'string' && speaker ? { speaker } : {}),
  };
}

/** Enabled cues of a caption track in time order. */
export function captionTrackCues(track: ParsedTrack): CaptionCue[] {
  return track.clips
    .filter((clip) => !clip.disabled && isCaptionClip(clip))
    .map(clipToCaptionCue)
    .sort((a, b) => a.startMs - b.startMs || a.clipId.localeCompare(b.clipId));
}

export function findCaptionTrack(doc: ParsedFilmDocument): ParsedTrack | null {
  return doc.tracks.find(isCaptionTrack) ?? null;
}

// ---------------------------------------------------------------------------------------------
// SubRip (.srt)

export interface SrtCue {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

export interface SrtParseResult {
  readonly cues: readonly SrtCue[];
  /** Plain-language notes about anything that was changed or left out. */
  readonly warnings: readonly string[];
}

export const SRT_TIME_RE =
  /^\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})\s*-->\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})/;

export function srtMs(h: string | undefined, m: string, s: string, ms: string): number {
  return (
    Number(h ?? 0) * 3_600_000 + Number(m) * 60_000 + Number(s) * 1000 + Number(ms.padEnd(3, '0'))
  );
}

/**
 * Reads SubRip text. Formatting tags are removed, overlapping cues are shortened to end where the
 * next begins, and unreadable blocks are counted in `warnings` rather than silently dropped.
 */
export function parseSrt(source: string): SrtParseResult {
  const lines = source.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const raw: SrtCue[] = [];
  let emptyCues = 0;
  let badTimes = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const match = SRT_TIME_RE.exec(lines[i]!);
    if (!match) {
      if (lines[i]!.includes('-->')) badTimes += 1;
      continue;
    }
    const body: string[] = [];
    while (i + 1 < lines.length && !SRT_TIME_RE.test(lines[i + 1]!)) {
      // A cue number directly above the next time line belongs to the next cue.
      if (/^\s*\d+\s*$/.test(lines[i + 1]!) && SRT_TIME_RE.test(lines[i + 2] ?? '')) break;
      i += 1;
      body.push(lines[i]!);
    }
    const text = normalizeCaptionText(
      body
        .join('\n')
        .replace(/<\/?[a-zA-Z][^>\n]*>/g, '')
        .replace(/\{[^}\n]*\}/g, '')
        .replace(/\\[Nn]/g, '\n'),
    );
    const startMs = srtMs(match[1], match[2]!, match[3]!, match[4]!);
    const endMs = srtMs(match[5], match[6]!, match[7]!, match[8]!);
    if (!text) emptyCues += 1;
    else if (endMs - startMs < MIN_CAPTION_MS) badTimes += 1;
    else raw.push({ startMs, endMs, text });
  }

  raw.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const cues: SrtCue[] = [];
  let shortened = 0;
  let collided = 0;
  raw.forEach((cue, index) => {
    const next = raw[index + 1];
    const endMs = next ? Math.min(cue.endMs, next.startMs) : cue.endMs;
    if (endMs - cue.startMs < MIN_CAPTION_MS) {
      collided += 1;
      return;
    }
    if (endMs !== cue.endMs) shortened += 1;
    cues.push({ ...cue, endMs });
  });

  const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;
  const warnings: string[] = [];
  if (shortened) {
    warnings.push(
      `${plural(shortened, 'caption', 'captions')} overlapped the next and end earlier`,
    );
  }
  if (collided) {
    warnings.push(
      `${plural(collided, 'caption was', 'captions were')} left out: same start time as the next`,
    );
  }
  if (badTimes) {
    warnings.push(`${plural(badTimes, 'caption was', 'captions were')} left out: unusable times`);
  }
  if (emptyCues)
    warnings.push(`${plural(emptyCues, 'empty caption was', 'empty captions were')} left out`);
  return { cues, warnings };
}

function formatSrtTime(ms: number): string {
  const pad = (value: number, size: number) => String(value).padStart(size, '0');
  return `${pad(Math.floor(ms / 3_600_000), 2)}:${pad(Math.floor(ms / 60_000) % 60, 2)}:${pad(Math.floor(ms / 1000) % 60, 2)},${pad(ms % 1000, 3)}`;
}

export function formatSrt(cues: readonly Omit<CaptionCue, 'clipId'>[]): string {
  return cues
    .map(
      (cue, index) =>
        `${String(index + 1)}\n${formatSrtTime(cue.startMs)} --> ${formatSrtTime(cue.endMs)}\n${cue.text}\n`,
    )
    .join('\n');
}
