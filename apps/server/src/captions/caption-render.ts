import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CaptionCue, CaptionPreset, CaptionStyle } from '@kator/contracts';
import {
  CAPTION_PRESET_SPECS,
  CAPTION_RENDERER_VERSION,
  TITLE_FONTS,
  areaOutline,
  breakPieces,
  canonicalJson,
  fontRuns,
  measureText,
  type TitleFont,
  type TitleFontKey,
} from '@kator/core';
import { resolveRuntimeTool } from '../runtime-tools.js';
import { readFontMetrics, type FontMetrics } from '../templates/font-file.js';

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

/** File and folder names the filter refers to, relative to FFmpeg's working directory. */
export const CAPTION_ASS_FILENAME = 'captions.ass';
export const CAPTION_FONTS_DIRNAME = 'fonts';
export const CAPTION_FILTER = `ass=filename=${CAPTION_ASS_FILENAME}:fontsdir=${CAPTION_FONTS_DIRNAME}`;

/** Caption lines stay inside this share of the stage width. */
const MAX_LINE_WIDTH = 0.86;
const MIN_SHRINK = 0.6;
const MAX_WRAPPED_LINES = 3;

interface LoadedFont {
  readonly font: TitleFont;
  readonly bytes: Buffer;
  readonly metrics: FontMetrics;
}

interface CaptionFonts {
  readonly latin: LoadedFont;
  readonly khmer: LoadedFont;
}

const loadedFontCache = new Map<TitleFontKey, LoadedFont>();

function fontPathFor(key: TitleFontKey): string {
  return fileURLToPath(new URL(`../../assets/fonts/${TITLE_FONTS[key].file}`, import.meta.url));
}

function loadVerifiedFont(key: TitleFontKey): LoadedFont {
  const cached = loadedFontCache.get(key);
  if (cached) return cached;
  const font = TITLE_FONTS[key];
  const isKhmer = key.startsWith('khmer-');
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(fontPathFor(key));
  } catch {
    throw new Error(isKhmer ? 'CAPTION_FONT_MISSING' : 'TEMPLATE_FONT_MISSING');
  }
  if (createHash('sha256').update(bytes).digest('hex') !== font.sha256) {
    throw new Error(isKhmer ? 'CAPTION_FONT_MISMATCH' : 'TEMPLATE_FONT_MISMATCH');
  }
  const loaded: LoadedFont = { font, bytes, metrics: readFontMetrics(bytes) };
  loadedFontCache.set(key, loaded);
  return loaded;
}

/** Source path and pinned SHA-256 of a caption preset's Khmer font (for cache job checks). */
export function captionFontSource(preset: CaptionPreset): {
  readonly sourcePath: string;
  readonly fingerprint: string;
} {
  const key = CAPTION_PRESET_SPECS[preset].khmerFont;
  return { sourcePath: fontPathFor(key), fingerprint: TITLE_FONTS[key].sha256 };
}

/** Reads both bundled fonts for a caption preset and refuses any file that is not pinned. */
export function captionFonts(preset: CaptionPreset): CaptionFonts {
  const spec = CAPTION_PRESET_SPECS[preset];
  return {
    latin: loadVerifiedFont(spec.latinFont),
    khmer: loadVerifiedFont(spec.khmerFont),
  };
}

/** Width of text at 1 px per em, in the caption fonts. */
function measure(text: string, fonts: CaptionFonts): number {
  return measureText(text, (code, khmer) => {
    const metrics = khmer ? fonts.khmer.metrics : fonts.latin.metrics;
    return (metrics.advances.get(code) ?? metrics.unitsPerEm) / metrics.unitsPerEm;
  });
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
  const fonts = captionFonts(style.preset);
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

function assFontTag(loaded: LoadedFont, sizePx: number): string {
  return `{\\b${loaded.font.bold ? '1' : '0'}\\fn${loaded.font.family}\\fs${String(assFontSize(sizePx, loaded.metrics))}}`;
}

function assText(layout: CaptionLayout, fonts: CaptionFonts): string {
  const khmer = assFontTag(fonts.khmer, layout.sizePx);
  const latin = assFontTag(fonts.latin, layout.sizePx);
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

/** libass blur standard deviation per unit of `\blur`. */
const BLUR_SIGMA = 2 / Math.sqrt(Math.log(256));

function assBlur(sigmaPx: number): string {
  return (Math.max(0, sigmaPx) / BLUR_SIGMA).toFixed(2);
}

/** Splits `&HAABBGGRR` into `{ alpha, bgr }` for ASS override tags. */
function splitAssColour(hex: string): { readonly alpha: string; readonly bgr: string } {
  const body = hex.startsWith('&H') ? hex.slice(2) : hex;
  return { alpha: body.slice(0, 2), bgr: body.slice(2, 8) };
}

/** Closed rounded rectangle ASS `\p4` drawing centred at `(cx, cy)`. */
function roundedRectDrawing(
  cx: number,
  cy: number,
  width: number,
  height: number,
  radius: number,
): string {
  const clampedRadius = Math.max(0, Math.min(radius, width / 2, height / 2));
  const points = areaOutline('rectangle', { width, height, radius: clampedRadius }, 1);
  const at = ([x, y]: readonly [number, number]) =>
    `${String(Math.round((cx + x) * 8))} ${String(Math.round((cy + y) * 8))}`;
  return `{\\p4}m ${at(points[0]!)} l ${points.slice(1).map(at).join(' ')}{\\p0}`;
}

/** Builds the ASS script. Cue text was validated by core and cannot contain ASS syntax. */
export function buildCaptionAss(input: CaptionScript): string {
  const { width, height, style, fps } = input;
  const spec = CAPTION_PRESET_SPECS[style.preset];
  const fonts = captionFonts(style.preset);
  const short = Math.min(width, height);
  const em = (style.size / 100) * short;
  const bgr = `${style.color.slice(4, 6)}${style.color.slice(2, 4)}${style.color.slice(0, 2)}`;
  const outline = spec.outlineEm > 0 ? Math.max(1, Math.round(em * spec.outlineEm)) : 0;
  const shadow = spec.shadowEm > 0 ? Math.max(1, Math.round(em * spec.shadowEm)) : 0;
  // ASS times are centiseconds. Frame n is drawn when start <= n/fps < end, so a time just at or
  // below the first frame inside (or after) the cue selects exactly the half-open [start, end).
  const boundary = (ms: number) => {
    const frame = Math.ceil((ms / 1000) * fps - 1e-6);
    return Math.floor((frame / fps) * 100 + 1e-6);
  };
  const cx = Math.round(width / 2);
  const bottomY = Math.round(height * (1 - style.bottom / 100));
  const events: string[] = [];

  for (const cue of input.cues) {
    const layout = layoutCaption(cue.text, style, input);
    const text = assText(layout, fonts);
    const start = assTime(boundary(cue.startMs));
    const end = assTime(boundary(cue.endMs));
    const sizePx = layout.sizePx;

    if (spec.card) {
      const card = spec.card;
      const isSerif = spec.khmerFont.includes('serif');
      const lineGap = Math.round(sizePx * (isSerif ? 1.76 : 1.62));
      const maxLineW = Math.max(
        ...layout.lines.map((line) => measure(line.replaceAll('​', ''), fonts) * sizePx),
      );
      const accentW = card.accentBar ? Math.max(3, Math.round(sizePx * 0.12)) : 0;
      const accentGap = card.accentBar ? Math.round(sizePx * 0.3) : 0;
      const padX = Math.round(sizePx * card.padXEm);
      const padY = Math.round(sizePx * card.padYEm);
      const visualTextH =
        layout.lines.length === 1
          ? Math.round(sizePx * 1.18)
          : (layout.lines.length - 1) * lineGap + Math.round(sizePx * 1.24);
      const cardW = Math.round(maxLineW + padX * 2 + accentW + accentGap);
      const cardH = Math.round(visualTextH + padY * 2);
      const cardCy = Math.round(bottomY - cardH / 2);
      const radius = sizePx * card.radiusEm;
      const fill = splitAssColour(card.fill);
      const border = card.border ? splitAssColour(card.border) : null;
      const borderW =
        border && card.borderWidthEm ? Math.max(1, Math.round(sizePx * card.borderWidthEm)) : 0;
      const shadowDown = Math.round(sizePx * card.shadowDownEm);
      const shadowBlur = assBlur(sizePx * card.shadowBlurEm);
      const textCx = cx + Math.round((accentW + accentGap) / 2);
      const firstLineCy = Math.round(cardCy - ((layout.lines.length - 1) * lineGap) / 2);

      // Layer 0: soft diffused drop shadow beneath the card.
      events.push(
        `Dialogue: 0,${start},${end},C,,0,0,0,,{\\an7\\pos(0,0)\\bord0\\shad0\\1c&H000000&\\1a&H${card.shadowAlpha}&\\blur${shadowBlur}}${roundedRectDrawing(cx, cardCy + shadowDown, cardW, cardH, radius)}`,
      );
      // Layer 1: rounded card fill with optional subtle hairline border.
      const borderTags =
        border && borderW > 0
          ? `\\bord${String(borderW)}\\3c&H${border.bgr}&\\3a&H${border.alpha}&`
          : '\\bord0';
      events.push(
        `Dialogue: 1,${start},${end},C,,0,0,0,,{\\an7\\pos(0,0)${borderTags}\\shad0\\1c&H${fill.bgr}&\\1a&H${fill.alpha}&}${roundedRectDrawing(cx, cardCy, cardW, cardH, radius)}`,
      );
      // Layer 2: optional left-edge vertical accent pill (Kator Lime).
      if (card.accentBar) {
        const bar = splitAssColour(card.accentBar);
        const barH = Math.max(8, cardH - Math.round(padY * 1.45));
        const barCx = Math.round(cx - cardW / 2 + padX * 0.72 + accentW / 2);
        events.push(
          `Dialogue: 2,${start},${end},C,,0,0,0,,{\\an7\\pos(0,0)\\bord0\\shad0\\1c&H${bar.bgr}&\\1a&H${bar.alpha}&}${roundedRectDrawing(barCx, cardCy, accentW, barH, accentW / 2)}`,
        );
      }
      // Layer 3: crisp foreground caption text, optically centred line by line inside the card.
      layout.lines.forEach((line, index) => {
        const lineText = fontRuns(line)
          .map((run) => {
            const tag = assFontTag(run.khmer ? fonts.khmer : fonts.latin, sizePx);
            return `${tag}${run.text.replaceAll('​', '')}`;
          })
          .join('');
        // Slight upward optical nudge keeps Khmer subscripts balanced inside the pill.
        const lineCy = firstLineCy + index * lineGap - Math.round(sizePx * 0.08);
        events.push(
          `Dialogue: 3,${start},${end},C,,0,0,0,,{\\an5\\pos(${String(textCx)},${String(lineCy)})\\bord0\\shad0}${lineText}`,
        );
      });
      continue;
    }

    if (spec.softShadow) {
      const ss = spec.softShadow;
      const dropDown = Math.round(sizePx * ss.dropDownEm);
      const ambientBlur = assBlur(sizePx * ss.ambientBlurEm);
      const dropBlur = assBlur(sizePx * ss.dropBlurEm);
      const strokeBlur = ss.strokeBlurEm ? `\\blur${assBlur(sizePx * ss.strokeBlurEm)}` : '';
      // Layer 0: wide diffused ambient dark halo for effortless legibility on bright footage.
      events.push(
        `Dialogue: 0,${start},${end},C,,0,0,0,,{\\pos(${String(cx)},${String(bottomY)})\\bord0\\shad0\\1c&H000000&\\1a&H${ss.ambientAlpha}&\\blur${ambientBlur}}${text}`,
      );
      // Layer 1: tighter grounding shadow offset slightly downward.
      events.push(
        `Dialogue: 1,${start},${end},C,,0,0,0,,{\\pos(${String(cx)},${String(bottomY + dropDown)})\\bord0\\shad0\\1c&H000000&\\1a&H${ss.dropAlpha}&\\blur${dropBlur}}${text}`,
      );
      // Layer 2: clean crisp foreground text (optional tight softened core stroke for bold hooks).
      events.push(
        `Dialogue: 2,${start},${end},C,,0,0,0,,{\\pos(${String(cx)},${String(bottomY)})${strokeBlur}}${text}`,
      );
      continue;
    }

    // Legacy `outline` and `box`: byte-for-byte unchanged output.
    events.push(
      `Dialogue: 0,${start},${end},C,,0,0,0,,{\\pos(${String(cx)},${String(bottomY)})}${text}`,
    );
  }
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
    // BorderStyle 4 draws one unified panel behind all lines, padded by an invisible outline.
    `Style: C,${fonts.khmer.font.family},${String(assFontSize(em, fonts.khmer.metrics))},&H00${bgr},&H00${bgr},${spec.outlineColour},${spec.backColour},${fonts.khmer.font.bold ? '1' : '0'},0,0,0,100,100,0,0,${String(spec.borderStyle)},${String(outline)},${String(shadow)},2,0,0,0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
  ].join('\n')}\n`;
}

/** Writes the script and the two verified fonts where the filter looks for them. */
export function writeCaptionScratch(dir: string, ass: string, preset: CaptionPreset): void {
  const fonts = captionFonts(preset);
  const fontsDir = path.join(dir, CAPTION_FONTS_DIRNAME);
  fs.mkdirSync(fontsDir, { recursive: true });
  fs.writeFileSync(path.join(fontsDir, fonts.latin.font.file), fonts.latin.bytes);
  fs.writeFileSync(path.join(fontsDir, fonts.khmer.font.file), fonts.khmer.bytes);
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
  const spec = CAPTION_PRESET_SPECS[input.style.preset];
  return createHash('sha256')
    .update(
      canonicalJson({
        renderer: CAPTION_RENDERER_VERSION,
        fonts: [TITLE_FONTS[spec.latinFont].sha256, TITLE_FONTS[spec.khmerFont].sha256],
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
