import type { SafeScalar } from '@kator/contracts';
import {
  fontRuns,
  isCaptionJoiner,
  isKhmerCodePoint,
  measureText,
  splitLetters,
  splitWords,
} from './text-runs.js';
import { TITLE_FONTS, type TitleFontKey } from './title-fonts.js';
import { CoreValidationError } from './timing.js';

/**
 * Free-text titles: any words, in Khmer or Latin, placed and styled by the person or agent.
 * Core decides where every line goes and what each word is doing at any moment of the entrance.
 * The server draws that with the subtitle renderer (libass, which shapes Khmer), and both the
 * preview and the export show the frames it drew.
 */

export const FREE_TITLE_FONTS = ['sans', 'serif', 'display', 'editorial'] as const;
export const FREE_TITLE_WEIGHTS = ['regular', 'bold', 'heavy'] as const;
type FreeTitleFont = (typeof FREE_TITLE_FONTS)[number];
type FreeTitleWeight = (typeof FREE_TITLE_WEIGHTS)[number];

/** The weights a font has. The headline fonts, display and editorial, have one. */
export function freeTitleWeights(font: FreeTitleFont): readonly FreeTitleWeight[] {
  if (font === 'sans') return FREE_TITLE_WEIGHTS;
  return font === 'serif' ? ['regular', 'bold'] : ['regular'];
}

/** The heaviest weight a font has that is not heavier than the one asked for. */
export function nearestFreeTitleWeight(
  font: FreeTitleFont,
  weight: FreeTitleWeight,
): FreeTitleWeight {
  const weights = freeTitleWeights(font);
  return weights.includes(weight) ? weight : weights.at(-1)!;
}

export const FREE_TITLE_ALIGNS = ['left', 'center', 'right'] as const;

/** Entrances that bring the text in piece by piece, instead of moving the whole title. */
export const TITLE_TEXT_MOTIONS = ['words_fade', 'words_rise', 'lines_rise', 'typewriter'] as const;
export type TitleTextMotion = (typeof TITLE_TEXT_MOTIONS)[number];

export function isTitleTextMotion(motion: string | undefined): motion is TitleTextMotion {
  return (TITLE_TEXT_MOTIONS as readonly (string | undefined)[]).includes(motion);
}

export interface FreeTitleProps {
  readonly font: (typeof FREE_TITLE_FONTS)[number];
  readonly weight: (typeof FREE_TITLE_WEIGHTS)[number];
  /** Letter size, as a percentage of the stage's short side. */
  readonly size: number;
  /** Where the text is anchored across the stage, in percent: its left, middle or right by `align`. */
  readonly x: number;
  /** Middle of the text down the stage, in percent. */
  readonly y: number;
  readonly align: (typeof FREE_TITLE_ALIGNS)[number];
  /** RRGGBB */
  readonly color: string;
  /** Extra space between Latin letters, in percent of the letter size. */
  readonly letterSpacing: number;
  /** Distance between lines, in percent of the letter size. */
  readonly lineHeight: number;
  /** A soft shadow, for reading over bright pictures. */
  readonly shadow: boolean;
}

export const FREE_TITLE_DEFAULTS: FreeTitleProps = {
  font: 'sans',
  weight: 'bold',
  size: 9,
  x: 50,
  y: 50,
  align: 'center',
  color: 'FFFFFF',
  letterSpacing: 0,
  lineHeight: 125,
  shadow: false,
};

export const FREE_TITLE_LIMITS = {
  size: [2, 40],
  x: [0, 100],
  y: [0, 100],
  letterSpacing: [-10, 100],
  lineHeight: [80, 300],
} as const;

export const MAX_FREE_TITLE_CHARS = 200;
const MAX_LINES = 10;

function invalid(message: string): never {
  throw new CoreValidationError('TEMPLATE_PROPS_INVALID', message);
}

/** The bundled fonts a title uses, for its Latin and its Khmer text. */
function fontKeys(style: Pick<FreeTitleProps, 'font' | 'weight'>): {
  readonly latin: TitleFontKey;
  readonly khmer: TitleFontKey;
} {
  // Khmer has no such faces; the nearest in character stand in.
  if (style.font === 'display') return { latin: 'display', khmer: 'khmer-sans-bold' };
  if (style.font === 'editorial') return { latin: 'editorial', khmer: 'khmer-serif-regular' };
  const regular = style.weight === 'regular';
  if (style.font === 'serif') {
    return regular
      ? { latin: 'serif-regular', khmer: 'khmer-serif-regular' }
      : { latin: 'serif-bold', khmer: 'khmer-serif-bold' };
  }
  return {
    latin: regular ? 'sans-regular' : style.weight === 'heavy' ? 'sans-heavy' : 'sans-bold',
    khmer: regular ? 'khmer-sans-regular' : 'khmer-sans-bold',
  };
}

/** Explains why a free-text title cannot draw this text, or returns null when it can. */
export function freeTitleTextProblem(text: string, font: FreeTitleFont = 'sans'): string | null {
  const { latin } = fontKeys({ font, weight: nearestFreeTitleWeight(font, 'bold') });
  // These three characters are styling syntax in the renderer.
  if (/[{}\\]/.test(text)) return 'A title cannot contain {, } or \\';
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (char === '\n' || isCaptionJoiner(code) || isKhmerCodePoint(code)) continue;
    if (!TITLE_FONTS['sans-bold'].advances.has(code)) {
      return `The title fonts cannot draw "${char}" (U+${code.toString(16).toUpperCase().padStart(4, '0')}). Titles support Khmer and Latin text`;
    }
    if (!TITLE_FONTS[latin].advances.has(code)) {
      return `The ${font} font cannot draw "${char}"; use the sans or serif font for this title`;
    }
  }
  return null;
}

/** Trims lines and joins runs of spaces; line breaks are kept, because they are part of the design. */
export function normalizeFreeTitleText(
  raw: SafeScalar | undefined,
  font: FreeTitleFont = 'sans',
): string {
  if (typeof raw !== 'string')
    invalid('Template "free_text" requires non-empty string prop "text"');
  const text = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
  if (!text) invalid('Template "free_text" requires non-empty string prop "text"');
  if ([...text].length > MAX_FREE_TITLE_CHARS) {
    invalid(`Template prop "text" is longer than ${String(MAX_FREE_TITLE_CHARS)} characters`);
  }
  const problem = freeTitleTextProblem(text, font);
  if (problem) invalid(problem);
  return text;
}

function choice<T extends string>(
  props: Readonly<Record<string, SafeScalar>>,
  key: string,
  values: readonly T[],
  fallback: T,
): T {
  const value = props[key];
  if (value === undefined) return fallback;
  if (!(values as readonly unknown[]).includes(value)) {
    invalid(`Template prop "${key}" must be one of ${values.join(', ')}`);
  }
  return value as T;
}

function percent(
  props: Readonly<Record<string, SafeScalar>>,
  key: keyof typeof FREE_TITLE_LIMITS,
): number {
  const value = props[key];
  if (value === undefined) return FREE_TITLE_DEFAULTS[key];
  const [min, max] = FREE_TITLE_LIMITS[key];
  if (typeof value !== 'number' || !(value >= min && value <= max)) {
    invalid(`Template prop "${key}" must be a number from ${String(min)} to ${String(max)}`);
  }
  return Math.round(value * 10) / 10;
}

/** Reads the style of a free-text title. What is left out gets its default, and is stored. */
export function normalizeFreeTitleStyle(
  props: Readonly<Record<string, SafeScalar>>,
): FreeTitleProps {
  const font = choice(props, 'font', FREE_TITLE_FONTS, FREE_TITLE_DEFAULTS.font);
  const weight = choice(props, 'weight', FREE_TITLE_WEIGHTS, FREE_TITLE_DEFAULTS.weight);
  if (font === 'serif' && weight === 'heavy') {
    invalid('The serif font has no heavy weight; use "bold", or the sans font');
  }
  const color = props['color'] ?? FREE_TITLE_DEFAULTS.color;
  if (typeof color !== 'string' || !/^#?[0-9A-Fa-f]{6}$/.test(color)) {
    invalid('Template prop "color" must be six hexadecimal digits');
  }
  const shadow = props['shadow'] ?? FREE_TITLE_DEFAULTS.shadow;
  if (typeof shadow !== 'boolean') invalid('Template prop "shadow" must be true or false');
  return {
    font,
    weight: nearestFreeTitleWeight(font, weight),
    size: percent(props, 'size'),
    x: percent(props, 'x'),
    y: percent(props, 'y'),
    align: choice(props, 'align', FREE_TITLE_ALIGNS, FREE_TITLE_DEFAULTS.align),
    color: color.replace('#', '').toUpperCase(),
    letterSpacing: percent(props, 'letterSpacing'),
    lineHeight: percent(props, 'lineHeight'),
    shadow,
  };
}

// ---------------------------------------------------------------------------------------------
// Layout

export interface FreeTitleLine {
  readonly text: string;
  /** Where the letters stand, in stage pixels from the top. */
  readonly baseline: number;
  /** About how wide the line is drawn; the renderer places it by its own exact width. */
  readonly width: number;
  /** Letter spacing the renderer adds after the last letter, which placing the line takes back. */
  readonly trailing: number;
}

export interface FreeTitleLayout {
  readonly size: number;
  readonly align: FreeTitleProps['align'];
  /** Left, middle or right of every line, by `align`. */
  readonly x: number;
  readonly lines: readonly FreeTitleLine[];
  /** Pixels added after each Latin letter. */
  readonly spacing: number;
  readonly color: string;
  readonly shadow: boolean;
  readonly fonts: { readonly latin: TitleFontKey; readonly khmer: TitleFontKey };
  /** The space the text takes up, in whole stage pixels. */
  readonly box: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

/** Text keeps this share of the stage's width and height free at every edge. */
const MARGIN = 0.03;

/**
 * Breaks the text into lines and places them. Lines break where the text says so and where the
 * stage ends; a title near an edge is moved in just enough to stay on the picture. Text that
 * cannot fit at its size is refused, never shrunk, because the size is the author's choice.
 */
export function layoutFreeTitle(
  text: string,
  style: FreeTitleProps,
  stage: { readonly width: number; readonly height: number },
): FreeTitleLayout {
  const { width: W, height: H } = stage;
  const size = Math.max(1, Math.round((style.size / 100) * Math.min(W, H)));
  const spacing = Math.round(style.letterSpacing * size) / 100;
  const fonts = fontKeys(style);
  // Only Latin letters are spaced out: Khmer marks and subscripts belong right at their letter.
  const trailing = (line: string) => (fontRuns(line).at(-1)?.khmer === false ? spacing : 0);
  const measure = (line: string) => {
    const latin = fontRuns(line).reduce((sum, run) => sum + (run.khmer ? 0 : run.text.length), 0);
    const ems = measureText(line, (code, khmer) =>
      TITLE_FONTS[khmer ? fonts.khmer : fonts.latin].advance(code),
    );
    return ems * size + latin * spacing - trailing(line);
  };

  const x = (style.x / 100) * W;
  const mx = W * MARGIN;
  const room =
    style.align === 'left'
      ? W - mx - Math.max(mx, x)
      : style.align === 'right'
        ? Math.min(W - mx, x) - mx
        : W - 2 * mx;
  const lines: string[] = [];
  for (const typed of text.split('\n')) {
    let current = '';
    for (const piece of splitWords(typed)) {
      if (measure(piece.trimEnd()) > room) {
        invalid('This title does not fit across the picture; make it smaller or move it');
      }
      if (current && measure((current + piece).trimEnd()) > room) {
        lines.push(current.trimEnd());
        current = piece;
      } else {
        current += piece;
      }
    }
    lines.push(current.trimEnd());
  }
  const lineHeight = Math.round((size * style.lineHeight) / 100);
  // Khmer marks and subscripts reach further than Latin letters.
  const khmer = [...text].some((char) => isKhmerCodePoint(char.codePointAt(0)!));
  const above = Math.round(size * (khmer ? 1.2 : 0.85));
  const below = Math.round(size * (khmer ? 0.6 : 0.28));
  const height = above + (lines.length - 1) * lineHeight + below;
  const my = Math.round(H * MARGIN);
  if (lines.length > MAX_LINES || height > H - 2 * my) {
    invalid('This title is too tall for the picture; make it smaller or shorten it');
  }
  // Centred on capital letters, like the other titles, then kept on the picture.
  const middle = (style.y / 100) * H;
  const firstBaseline = middle - ((lines.length - 1) * lineHeight) / 2 + size * 0.36;
  const top = Math.min(H - my - height, Math.max(my, Math.round(firstBaseline - above)));

  const widths = lines.map(measure);
  const w = Math.ceil(Math.max(...widths));
  const ax =
    style.align === 'left'
      ? Math.max(mx, x)
      : style.align === 'right'
        ? Math.min(W - mx, x)
        : Math.min(W - mx - w / 2, Math.max(mx + w / 2, x));
  const left = style.align === 'left' ? ax : style.align === 'right' ? ax - w : ax - w / 2;
  return {
    size,
    align: style.align,
    x: Math.round(ax),
    lines: lines.map((line, index) => ({
      text: line,
      baseline: top + above + index * lineHeight,
      width: widths[index]!,
      trailing: trailing(line),
    })),
    spacing,
    color: style.color,
    shadow: style.shadow,
    fonts,
    box: { x: Math.max(0, Math.round(left)), y: top, w, h: height },
  };
}

/**
 * Text without a stage: every line as it was typed, centred in a box of its own size. The middle
 * of the box is the middle of the capital letters.
 */
export function layoutFreeText(
  text: string,
  style: Pick<FreeTitleProps, 'font' | 'weight'>,
  size: number,
): FreeTitleLayout {
  const fonts = fontKeys(style);
  const typed = text.split('\n');
  const widths = typed.map(
    (line) =>
      measureText(line, (code, khmer) =>
        TITLE_FONTS[khmer ? fonts.khmer : fonts.latin].advance(code),
      ) * size,
  );
  const khmer = [...text].some((char) => isKhmerCodePoint(char.codePointAt(0)!));
  // Khmer letters stacked under a line would reach into the next one.
  const lineHeight = (size * (khmer ? 150 : FREE_TITLE_DEFAULTS.lineHeight)) / 100;
  const block = ((typed.length - 1) * lineHeight) / 2;
  const half = Math.ceil(block + size * (khmer ? 0.96 : 0.64));
  // Letters can reach a little past their own width.
  const w = Math.ceil(Math.max(...widths) + size * 0.3);
  return {
    size,
    align: 'center',
    x: w / 2,
    lines: typed.map((line, index) => ({
      text: line,
      baseline: half - block + size * 0.36 + index * lineHeight,
      width: widths[index]!,
      trailing: 0,
    })),
    spacing: 0,
    color: 'FFFFFF',
    shadow: false,
    fonts,
    box: { x: 0, y: 0, w, h: half * 2 },
  };
}

// ---------------------------------------------------------------------------------------------
// Entrance

/** One word, line or letter during the entrance. */
export interface TitlePieceState {
  readonly text: string;
  /** 0 to 1. */
  readonly opacity: number;
  /** Stage pixels below its place. */
  readonly drop: number;
}

export interface TitleEntrance {
  /** Frames before every piece is in place. The frame after them shows the finished title. */
  readonly frames: number;
  /** What each line's pieces are doing in a frame. Their texts join into the line. */
  readonly at: (frame: number) => readonly (readonly TitlePieceState[])[];
}

/** Seconds between one piece and the next, and that one piece takes to arrive. */
const PACE: Readonly<Record<TitleTextMotion, { readonly step: number; readonly take: number }>> = {
  words_fade: { step: 0.12, take: 0.35 },
  words_rise: { step: 0.09, take: 0.45 },
  lines_rise: { step: 0.18, take: 0.55 },
  typewriter: { step: 0.05, take: 0 },
};
/** A long text comes in faster rather than taking longer than this, or than half its own time. */
const MAX_ENTRANCE_SECONDS = 3;

export function titleEntrance(
  layout: FreeTitleLayout,
  motion: TitleTextMotion,
  durationSeconds: number,
  fps: number,
): TitleEntrance {
  const split =
    motion === 'typewriter'
      ? splitLetters
      : motion === 'lines_rise'
        ? (line: string) => [line]
        : splitWords;
  const lines = layout.lines.map((line) => (line.text ? split(line.text) : []));
  const count = lines.reduce((sum, line) => sum + line.length, 0);
  const pace = PACE[motion];
  const natural = (count - 1) * pace.step + pace.take;
  const seconds = Math.min(natural, MAX_ENTRANCE_SECONDS, durationSeconds / 2);
  const scale = natural > 0 ? seconds / natural : 1;
  const step = pace.step * scale;
  const take = pace.take * scale;
  const rise = motion === 'words_rise' || motion === 'lines_rise' ? layout.size * 0.55 : 0;
  return {
    frames: Math.ceil(seconds * fps - 1e-6),
    at: (frame) => {
      const time = frame / fps + 1e-6;
      let index = 0;
      return lines.map((line) =>
        line.map((text) => {
          const since = time - step * index;
          index += 1;
          const progress = since < 0 ? 0 : take > 0 ? Math.min(1, since / take) : 1;
          return {
            text,
            opacity: rise ? Math.min(1, progress * 2) : progress,
            // Slows down as it arrives, like the slides of the other titles.
            drop: rise * (1 - progress) ** 3,
          };
        }),
      );
    },
  };
}

/** The entrance's frames side by side in one image, which the preview steps through. */
export interface TitleEntranceSheet {
  readonly frames: number;
  readonly fps: number;
  readonly columns: number;
  readonly rows: number;
  /** Size of one frame in the image. */
  readonly cell: { readonly w: number; readonly h: number };
  /** The part of the stage each frame shows, in stage pixels. */
  readonly box: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

const MAX_SHEET_PIXELS = 8_000_000;

export function titleEntranceSheet(
  layout: FreeTitleLayout,
  entrance: TitleEntrance,
  fps: number,
  stage: { readonly width: number; readonly height: number },
): TitleEntranceSheet {
  // Room for pieces on their way up, the shadow, and widths the renderer sees differently.
  const pad = layout.size;
  const x = Math.max(0, Math.floor((layout.box.x - pad) / 2) * 2);
  const y = Math.max(0, Math.floor((layout.box.y - pad / 2) / 2) * 2);
  const right = Math.min(stage.width, layout.box.x + layout.box.w + pad);
  const bottom = Math.min(stage.height, layout.box.y + layout.box.h + pad);
  const box = { x, y, w: Math.floor((right - x) / 2) * 2, h: Math.floor((bottom - y) / 2) * 2 };
  const frames = Math.max(1, entrance.frames);
  const scale = Math.min(1, Math.sqrt(MAX_SHEET_PIXELS / (frames * box.w * box.h)));
  const cell = {
    w: Math.max(2, Math.floor(box.w * scale)),
    h: Math.max(2, Math.floor(box.h * scale)),
  };
  // About as wide as it is tall, because browsers limit how long one side may be.
  const columns = Math.min(frames, Math.max(1, Math.round(Math.sqrt((frames * cell.h) / cell.w))));
  return { frames, fps, columns, rows: Math.ceil(frames / columns), cell, box };
}
