import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CaptionCue, CaptionStyle } from '@kator/contracts';
import {
  CAPTION_RENDERER_VERSION,
  TEMPLATE_FONT,
  canonicalJson,
  isCaptionJoiner,
  isKhmerCodePoint,
} from '@kator/core';
import { resolveRuntimeTool } from '../runtime-tools.js';
import { readFontMetrics, verifyTemplateFont, type FontMetrics } from '../templates/font-file.js';

/**
 * Draws timed captions with FFmpeg's `ass` filter (libass and HarfBuzz). Khmer needs real text
 * shaping: FFmpeg's `drawtext`, which templates use, always shapes as Latin and leaves Khmer
 * subscripts broken. One ASS builder feeds both the preview PNG and the export, with the same
 * pinned fonts, so a caption cannot look different in the finished video.
 */

/** Noto Sans Khmer Bold 2.001, unmodified (see THIRD_PARTY_NOTICES.md). */
export const KHMER_FONT = {
  path: fileURLToPath(new URL('../../assets/fonts/NotoSansKhmer-Bold.ttf', import.meta.url)),
  sha256: 'cc74e7ac685da9a84e18b773ec8d80d06765aa1754bb14acc390c3620023c4dc',
  family: 'Noto Sans Khmer',
} as const;
const LATIN_FAMILY = 'Inter SemiBold';

/** File and folder names the filter refers to, relative to FFmpeg's working directory. */
export const CAPTION_ASS_FILENAME = 'captions.ass';
export const CAPTION_FONTS_DIRNAME = 'fonts';
export const CAPTION_FILTER = `ass=filename=${CAPTION_ASS_FILENAME}:fontsdir=${CAPTION_FONTS_DIRNAME}`;

/** Caption lines stay inside this share of the stage width. */
const MAX_LINE_WIDTH = 0.86;
const MIN_SHRINK = 0.6;
const MAX_WRAPPED_LINES = 3;

interface CaptionFonts {
  readonly latin: Buffer;
  readonly khmer: Buffer;
  readonly latinMetrics: FontMetrics;
  readonly khmerMetrics: FontMetrics;
}

let cachedFonts: CaptionFonts | null = null;

/** Reads both bundled fonts and refuses any file that is not the pinned one. */
export function captionFonts(): CaptionFonts {
  if (cachedFonts) return cachedFonts;
  const latin = verifyTemplateFont();
  let khmer: Buffer;
  try {
    khmer = fs.readFileSync(KHMER_FONT.path);
  } catch {
    throw new Error('CAPTION_FONT_MISSING');
  }
  if (createHash('sha256').update(khmer).digest('hex') !== KHMER_FONT.sha256) {
    throw new Error('CAPTION_FONT_MISMATCH');
  }
  cachedFonts = {
    latin,
    khmer,
    latinMetrics: readFontMetrics(latin),
    khmerMetrics: readFontMetrics(khmer),
  };
  return cachedFonts;
}

interface Run {
  readonly khmer: boolean;
  readonly text: string;
}

/** Splits text into stretches drawn with one font. Spaces and joiners stay with their stretch. */
function fontRuns(text: string): Run[] {
  const runs: { khmer: boolean; text: string }[] = [];
  for (const char of text) {
    const code = char.codePointAt(0)!;
    const last = runs.at(-1);
    const neutral = char === ' ' || isCaptionJoiner(code);
    const khmer = neutral ? (last?.khmer ?? false) : isKhmerCodePoint(code);
    if (last && last.khmer === khmer) last.text += char;
    else runs.push({ khmer, text: char });
  }
  return runs;
}

const COENG = 0x17d2;

/**
 * Width of text at 1 px per em. Khmer subscripts (a coeng sign and the consonant after it) sit
 * below the base letter, so they add no width, except subscript ro, which stands in front.
 */
function measure(text: string, fonts: CaptionFonts): number {
  let width = 0;
  let afterCoeng = false;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (isCaptionJoiner(code)) continue;
    const khmer = isKhmerCodePoint(code);
    const metrics = khmer ? fonts.khmerMetrics : fonts.latinMetrics;
    if (code === COENG) {
      afterCoeng = true;
      continue;
    }
    if (afterCoeng) width += code === 0x179a ? 0.3 : 0;
    else width += (metrics.advances.get(code) ?? metrics.unitsPerEm) / metrics.unitsPerEm;
    afterCoeng = false;
  }
  return width;
}

const khmerWords = new Intl.Segmenter('km', { granularity: 'word' });

/** Pieces a line may break between: Khmer words (it is written without spaces) and spaces. */
function breakPieces(line: string): string[] {
  const pieces: string[] = [];
  for (const { segment } of khmerWords.segment(line)) {
    const first = segment.codePointAt(0)!;
    // Closing punctuation never starts a line.
    if (pieces.length && /^[\p{Pe}\p{Pf}\p{Po}]/u.test(segment) && !/["'“‘]/.test(segment[0]!)) {
      pieces[pieces.length - 1] += segment;
    } else if (pieces.length && (segment === ' ' || isCaptionJoiner(first))) {
      pieces[pieces.length - 1] += segment;
    } else {
      pieces.push(segment);
    }
  }
  return pieces;
}

function wrapLine(line: string, maxEm: number, fonts: CaptionFonts): string[] {
  if (measure(line, fonts) <= maxEm) return [line];
  const out: string[] = [];
  let current = '';
  for (const piece of breakPieces(line)) {
    if (current && measure((current + piece).trimEnd(), fonts) > maxEm) {
      out.push(current.trimEnd());
      current = piece;
    } else {
      current += piece;
    }
  }
  if (current.trim()) out.push(current.trimEnd());
  return out;
}

export interface CaptionLayout {
  readonly lines: readonly string[];
  readonly sizePx: number;
}

/** Wraps a caption, shrinking long text (never below 60 %) until it fits the safe width. */
export function layoutCaption(
  text: string,
  style: CaptionStyle,
  stage: { readonly width: number; readonly height: number },
): CaptionLayout {
  const fonts = captionFonts();
  const base = (style.size / 100) * Math.min(stage.width, stage.height);
  const typed = text.split('\n');
  const maxLines = Math.max(MAX_WRAPPED_LINES, typed.length);
  for (let scale = 1; ; scale -= 0.05) {
    const sizePx = Math.max(8, Math.round(base * scale));
    const maxEm = (stage.width * MAX_LINE_WIDTH) / sizePx;
    const lines = typed.flatMap((line) => wrapLine(line, maxEm, fonts));
    const fits = lines.length <= maxLines && lines.every((l) => measure(l, fonts) <= maxEm);
    if (fits || scale <= MIN_SHRINK) return { lines, sizePx };
  }
}

/** ASS sizes a font by ascent plus descent; this converts from pixels per em. */
function assFontSize(sizePx: number, metrics: FontMetrics): number {
  return Math.round(((metrics.ascender - metrics.descender) / metrics.unitsPerEm) * sizePx);
}

function assText(layout: CaptionLayout, fonts: CaptionFonts): string {
  const khmer = `{\\b1\\fn${KHMER_FONT.family}\\fs${String(assFontSize(layout.sizePx, fonts.khmerMetrics))}}`;
  const latin = `{\\b0\\fn${LATIN_FAMILY}\\fs${String(assFontSize(layout.sizePx, fonts.latinMetrics))}}`;
  return layout.lines
    .map((line) =>
      fontRuns(line)
        // The zero-width space has done its work once lines are broken.
        .map((run) => `${run.khmer ? khmer : latin}${run.text.replaceAll('​', '')}`)
        .join(''),
    )
    .join('\\N');
}

function assTime(centiseconds: number): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const cs = Math.max(0, centiseconds);
  return `${String(Math.floor(cs / 360_000))}:${pad(Math.floor(cs / 6000) % 60)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
}

export interface CaptionScript {
  readonly cues: readonly CaptionCue[];
  readonly style: CaptionStyle;
  readonly width: number;
  readonly height: number;
  /** Frame rate, so each cue starts and ends on exactly the frames the preview shows. */
  readonly fps: number;
}

/** Builds the ASS script. Cue text was validated by core and cannot contain ASS syntax. */
export function buildCaptionAss(input: CaptionScript): string {
  const { width, height, style, fps } = input;
  const fonts = captionFonts();
  const short = Math.min(width, height);
  const em = (style.size / 100) * short;
  const bgr = `${style.color.slice(4, 6)}${style.color.slice(2, 4)}${style.color.slice(0, 2)}`;
  const box = style.preset === 'box';
  const outline = Math.max(1, Math.round(em * (box ? 0.22 : 0.075)));
  // ASS times are centiseconds. Frame n is drawn when start <= n/fps < end, so a time just at or
  // below the first frame inside (or after) the cue selects exactly the half-open [start, end).
  const boundary = (ms: number) => {
    const frame = Math.ceil((ms / 1000) * fps - 1e-6);
    return Math.floor((frame / fps) * 100 + 1e-6);
  };
  const y = Math.round(height * (1 - style.bottom / 100));
  const events = input.cues.map((cue) => {
    const text = assText(layoutCaption(cue.text, style, input), fonts);
    return `Dialogue: 0,${assTime(boundary(cue.startMs))},${assTime(boundary(cue.endMs))},C,,0,0,0,,{\\pos(${String(Math.round(width / 2))},${String(y)})}${text}`;
  });
  return `${[
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${String(width)}`,
    `PlayResY: ${String(height)}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: None',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    // Box: one translucent panel behind all lines, padded by an invisible outline.
    `Style: C,${KHMER_FONT.family},${String(assFontSize(em, fonts.khmerMetrics))},&H00${bgr},&H00${bgr},${box ? '&HFF000000' : '&H00000000'},&H40000000,1,0,0,0,100,100,0,0,${box ? '4' : '1'},${String(outline)},0,2,0,0,0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
  ].join('\n')}\n`;
}

/** Writes the script and the two verified fonts where the filter looks for them. */
export function writeCaptionScratch(dir: string, ass: string): void {
  const fonts = captionFonts();
  const fontsDir = path.join(dir, CAPTION_FONTS_DIRNAME);
  fs.mkdirSync(fontsDir, { recursive: true });
  fs.writeFileSync(path.join(fontsDir, 'Inter-SemiBold.ttf'), fonts.latin);
  fs.writeFileSync(path.join(fontsDir, 'NotoSansKhmer-Bold.ttf'), fonts.khmer);
  fs.writeFileSync(path.join(dir, CAPTION_ASS_FILENAME), ass, 'utf8');
}

export interface CaptionRasterInput {
  readonly text: string;
  readonly style: CaptionStyle;
  readonly width: number;
  readonly height: number;
}

/** One caption as a transparent PNG of the stage size, for the preview. */
export function captionRasterAss(input: CaptionRasterInput): string {
  return buildCaptionAss({
    cues: [{ clipId: 'preview', startMs: 0, endMs: 10_000, text: input.text }],
    style: input.style,
    width: input.width,
    height: input.height,
    fps: 25,
  });
}

export function captionRasterArgs(input: CaptionRasterInput, outputPath: string): string[] {
  return [
    '-hide_banner',
    '-v',
    'error',
    '-nostdin',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=black@0:s=${String(input.width)}x${String(input.height)},format=rgba`,
    '-vf',
    `${CAPTION_FILTER}:alpha=1`,
    '-frames:v',
    '1',
    '-update',
    '1',
    '-c:v',
    'png',
    '-pix_fmt',
    'rgba',
    outputPath,
  ];
}

export function captionRasterFingerprint(input: CaptionRasterInput): string {
  return createHash('sha256')
    .update(
      canonicalJson({
        renderer: CAPTION_RENDERER_VERSION,
        fonts: [TEMPLATE_FONT.sha256, KHMER_FONT.sha256],
        text: input.text,
        style: input.style,
        stage: [input.width, input.height],
      }),
    )
    .digest('hex');
}

const assChecks = new Map<string, Promise<void>>();

/** Confirms this FFmpeg can shape captions before one is drawn. Checked once per binary. */
export function assertCaptionFilterAvailable(
  ffmpegBin = resolveRuntimeTool('ffmpeg'),
): Promise<void> {
  let check = assChecks.get(ffmpegBin);
  if (!check) {
    check = new Promise<void>((resolve, reject) => {
      execFile(
        ffmpegBin,
        ['-hide_banner', '-h', 'filter=ass'],
        { timeout: 10_000, maxBuffer: 1024 * 1024 },
        (err, stdout) => {
          const help = String(stdout);
          if (err || !/Filter ass/.test(help) || !/\bfontsdir\b/.test(help)) {
            reject(new Error('CAPTION_RENDERER_UNAVAILABLE'));
          } else {
            resolve();
          }
        },
      );
    });
    check.catch(() => assChecks.delete(ffmpegBin));
    assChecks.set(ffmpegBin, check);
  }
  return check;
}
