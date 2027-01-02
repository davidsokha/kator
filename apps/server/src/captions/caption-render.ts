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
  canonicalJson,
  captionEffectiveInk,
  captionPieces,
  fontRuns,
  isKhmerCodePoint,
  measureText,
  splitLetters,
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
/** Card presets keep at least 5% side margin on each side including horizontal card padding. */
const MAX_CARD_WIDTH = 0.9;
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

/**
 * Width of text at 1 px per em, in the caption fonts. The Khmer two-part vowels (`ើ`, `ឿ`, `ៀ`, `ោ`,
 * `ៅ`) carry dotted-circle widths in the fonts' `hmtx`, up to four times what is drawn, so they are
 * measured as the parts HarfBuzz draws: `េ` (U+17C1) and `ា` (U+17B6).
 */
function measure(text: string, fonts: CaptionFonts): number {
  const advance = (code: number, khmer: boolean) => {
    const metrics = khmer ? fonts.khmer.metrics : fonts.latin.metrics;
    return (metrics.advances.get(code) ?? metrics.unitsPerEm) / metrics.unitsPerEm;
  };
  return measureText(text, (code, khmer) => {
    if (khmer && code === 0x17be) return advance(0x17c1, true);
    if (khmer && (code === 0x17bf || code === 0x17c0 || code === 0x17c4 || code === 0x17c5)) {
      return advance(0x17c1, true) + advance(0x17b6, true);
    }
    return advance(code, khmer);
  });
}

/** Breaks a piece that is wider than a line between letters; only used when nothing else fits. */
function splitWidePiece(piece: string, maxEm: number, fonts: CaptionFonts): string[] {
  if (measure(piece.trimEnd(), fonts) <= maxEm) return [piece];
  const out: string[] = [];
  for (const letter of splitLetters(piece)) {
    const last = out.at(-1);
    if (last !== undefined && measure((last + letter).trimEnd(), fonts) <= maxEm) {
      out[out.length - 1] = last + letter;
    } else out.push(letter);
  }
  return out;
}

/**
 * Breaks a line between words into as few lines as fit, of similar length, so that no word is left
 * alone on the last one. In Khmer a space ends a phrase, which makes it the better place to break.
 */
function wrapLine(line: string, maxEm: number, fonts: CaptionFonts, divideWords = false): string[] {
  if (measure(line, fonts) <= maxEm) return [line];
  const pieces = captionPieces(line).flatMap((piece) =>
    divideWords ? splitWidePiece(piece, maxEm, fonts) : [piece],
  );
  const count = pieces.length;
  const widths: number[][] = pieces.map(() => []);
  for (let start = 0; start < count; start += 1) {
    let text = '';
    for (let end = start; end < count; end += 1) {
      text += pieces[end]!;
      const width = measure(text.trimEnd(), fonts);
      // A piece that is too wide on its own still gets a line.
      if (width > maxEm && end > start) break;
      widths[start]![end] = width;
    }
  }
  let needed = 0;
  for (let start = 0; start < count; needed += 1) start += widths[start]!.length - start;

  const even = measure(line, fonts) / needed;
  const khmer = fontRuns(line).some((run) => run.khmer);
  // best[n][end]: the cheapest way to put the first `end` pieces on `n` lines.
  let best = new Array<number>(count + 1).fill(Number.POSITIVE_INFINITY);
  best[0] = 0;
  const from: number[][] = [];
  for (let n = 0; n < needed; n += 1) {
    const next = new Array<number>(count + 1).fill(Number.POSITIVE_INFINITY);
    const origin: number[] = [];
    for (let start = 0; start < count; start += 1) {
      if (best[start] === Number.POSITIVE_INFINITY) continue;
      for (let end = start; end < widths[start]!.length; end += 1) {
        const phrase = khmer && end < count - 1 && /[ \u200B]$/.test(pieces[end]!);
        const price =
          best[start]! + ((widths[start]![end]! - even) / even) ** 2 - (phrase ? 0.06 : 0);
        if (price < next[end + 1]!) {
          next[end + 1] = price;
          origin[end + 1] = start;
        }
      }
    }
    from.push(origin);
    best = next;
  }
  const out: string[] = [];
  for (let n = needed - 1, end = count; n >= 0; n -= 1) {
    const start = from[n]![end]!;
    out.unshift(pieces.slice(start, end).join('').trimEnd());
    end = start;
  }
  return out.filter(Boolean);
}

/** Typed lines as one, so they can be broken again where they fit. Khmer needs no space there. */
function joinTypedLines(lines: readonly string[]): string {
  return lines.reduce((text, line) => {
    const khmer =
      isKhmerCodePoint(text.codePointAt(text.length - 1) ?? 0) &&
      isKhmerCodePoint(line.codePointAt(0) ?? 0);
    return text + (khmer ? '\u200B' : ' ') + line;
  });
}

export interface CaptionLayout {
  readonly lines: readonly string[];
  readonly sizePx: number;
}

/**
 * Lays a caption out in the safe width. Typed line breaks are kept while every line fits; otherwise
 * the whole text is broken again into even lines, at full size where three are enough. Longer text
 * shrinks, never below 60 %. Lines of a dialogue (`- …`) always stay apart.
 */
export function layoutCaption(
  text: string,
  style: CaptionStyle,
  stage: { readonly width: number; readonly height: number },
): CaptionLayout {
  const fonts = captionFonts(style.preset);
  const spec = CAPTION_PRESET_SPECS[style.preset];
  const base = (style.size / 100) * Math.min(stage.width, stage.height);
  const typed = text.split('\n');
  const dialogue = typed.length > 1 && typed.some((line) => /^[-–—]/.test(line));
  const blocks = dialogue ? typed : [joinTypedLines(typed)];
  const maxLines = Math.max(MAX_WRAPPED_LINES, typed.length);
  const maxCardW = spec.card ? Math.floor(stage.width * MAX_CARD_WIDTH) : undefined;
  for (let scale = 1; ; scale -= 0.05) {
    const sizePx = Math.max(8, Math.round(base * scale));
    const maxTextW =
      spec.card && maxCardW !== undefined
        ? Math.max(40, maxCardW - Math.round(sizePx * spec.card.padXEm) * 2)
        : stage.width * MAX_LINE_WIDTH;
    const maxEm = maxTextW / sizePx;
    const inWidth = (line: string) => measure(line, fonts) <= maxEm;
    if (typed.every(inWidth)) return { lines: typed, sizePx };
    const smallest = scale <= MIN_SHRINK;
    const lines = blocks.flatMap((line) => wrapLine(line, maxEm, fonts, smallest));
    if (smallest || (lines.length <= maxLines && lines.every(inWidth))) return { lines, sizePx };
  }
}

/** ASS sizes a font by ascent plus descent; this converts from pixels per em. */
function assFontSize(sizePx: number, metrics: FontMetrics): number {
  return Math.round(((metrics.ascender - metrics.descender) / metrics.unitsPerEm) * sizePx);
}

function assFontTag(loaded: LoadedFont, sizePx: number): string {
  return `{\\b${loaded.font.bold ? '1' : '0'}\\fn${loaded.font.family}\\fs${String(assFontSize(sizePx, loaded.metrics))}}`;
}

/** Distance between Khmer lines in ems: subscripts below one line must clear the marks of the next. */
const KHMER_LINE_GAP = { sans: 1.52, serif: 1.58 } as const;

/** Extra room in ems below Khmer on a libass panel. */
const PANEL_FOOT = 0.14;

function khmerLineGap(preset: CaptionPreset): number {
  const serif = CAPTION_PRESET_SPECS[preset].khmerFont.includes('serif');
  return serif ? KHMER_LINE_GAP.serif : KHMER_LINE_GAP.sans;
}

/** Lines of one event. libass spaces them by the tallest character in each. */
function assText(layout: CaptionLayout, fonts: CaptionFonts, preset: CaptionPreset): string {
  const lines = layout.lines.map((line) => assLineRuns(line, fonts, layout.sizePx));
  const khmer = layout.lines.some((line) => fontRuns(line).some((run) => run.khmer));
  if (!khmer) return lines.join('\\N');
  // A panel drawn by libass ends at the font's descent, which the deepest subscripts reach.
  const foot =
    CAPTION_PRESET_SPECS[preset].borderStyle === 4
      ? `\\N{\\fs${String(Math.max(1, Math.round(PANEL_FOOT * layout.sizePx)))}}\u00A0`
      : '';
  if (lines.length < 2) return lines[0]! + foot;
  // The font's own height lets Khmer lines touch, so every line starts with an invisible, almost
  // zero-width space that is as tall as the distance wanted.
  const { family, bold } = fonts.khmer.font;
  const height = Math.round(khmerLineGap(preset) * layout.sizePx);
  const strut = `{\\b${bold ? '1' : '0'}\\fn${family}\\fs${String(height)}\\fscx1}\u00A0{\\fscx100}`;
  return lines.map((line) => strut + line).join('\\N') + foot;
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

function rgbToBgr(rgb: string): string {
  return `${rgb.slice(4, 6)}${rgb.slice(2, 4)}${rgb.slice(0, 2)}`;
}

/** Formats one line of Khmer + Latin font runs at a specific pixel size. */
function assLineRuns(line: string, fonts: CaptionFonts, sizePx: number): string {
  const khmer = assFontTag(fonts.khmer, sizePx);
  const latin = assFontTag(fonts.latin, sizePx);
  return fontRuns(line)
    .map((run) => `${run.khmer ? khmer : latin}${run.text.replaceAll('​', '')}`)
    .join('');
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
  const primaryRgb = captionEffectiveInk(style);
  const bgr = rgbToBgr(primaryRgb);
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
    const text = assText(layout, fonts, style.preset);
    const start = assTime(boundary(cue.startMs));
    const end = assTime(boundary(cue.endMs));
    const sizePx = layout.sizePx;

    if (spec.card) {
      const card = spec.card;
      const leftAligned = card.align === 'left';
      const padX = Math.round(sizePx * card.padXEm);
      const padY = Math.round(sizePx * card.padYEm);
      const maxCardW = Math.floor(width * MAX_CARD_WIDTH);
      const maxInnerW = Math.max(40, maxCardW - padX * 2);
      const hasKhmerText = (value: string) => /[\u1780-\u17FF\u19E0-\u19FF]/.test(value);
      const rawSpeaker = card.showSpeaker ? cue.speaker?.trim() : undefined;
      const speakerLabel = rawSpeaker && !/[{}\\]/.test(rawSpeaker) ? rawSpeaker : null;
      const textWidth = (line: string, px: number) => measure(line, fonts) * px;
      // Fit long speaker IDs inside safe margins without truncating or inventing text.
      let speakerSize = speakerLabel ? Math.max(10, Math.round(sizePx * 0.68)) : 0;
      let speakerLines: string[] = [];
      if (speakerLabel) {
        const minSpeakerPx = Math.max(8, Math.round(speakerSize * 0.6));
        while (speakerSize > minSpeakerPx && textWidth(speakerLabel, speakerSize) > maxInnerW) {
          speakerSize -= 1;
        }
        speakerLines = wrapLine(speakerLabel, maxInnerW / Math.max(1, speakerSize), fonts);
      }
      const speakerLineGap = Math.round(speakerSize * 1.42);
      const speakerBlockH = speakerLines.length
        ? (speakerLines.length - 1) * speakerLineGap + Math.round(speakerSize * 1.46)
        : 0;
      const anyKhmer = layout.lines.some(hasKhmerText);
      const firstLineH = Math.round(sizePx * (hasKhmerText(layout.lines[0]!) ? 1.4 : 1.06));
      const lineGap = Math.round(sizePx * (anyKhmer ? khmerLineGap(style.preset) : 1.34));
      const maxLineW = Math.min(
        maxInnerW,
        Math.max(
          ...layout.lines.map((line) => textWidth(line, sizePx)),
          ...speakerLines.map((line) => textWidth(line, speakerSize)),
        ),
      );
      const visualTextH =
        speakerBlockH +
        (layout.lines.length === 1 ? firstLineH : (layout.lines.length - 1) * lineGap + firstLineH);
      const cardW = Math.min(maxCardW, Math.round(maxLineW + padX * 2));
      const cardH = Math.round(visualTextH + padY * 2);
      const cardCy = Math.round(bottomY - cardH / 2);
      const radius = sizePx * card.radiusEm;
      const fill = splitAssColour(card.fill);
      const shadowDown = Math.round(sizePx * card.shadowDownEm);
      const shadowBlur = assBlur(sizePx * card.shadowBlurEm);
      const cardLeftX = Math.round(cx - cardW / 2 + padX);
      const anchorX = leftAligned ? cardLeftX : cx;
      const alignment = leftAligned ? '\\an4' : '\\an5';
      const blockTopCy = Math.round(cardCy - visualTextH / 2 + firstLineH / 2);

      // Layer 0: clean soft drop shadow beneath the card silhouette.
      events.push(
        `Dialogue: 0,${start},${end},C,,0,0,0,,{\\an7\\pos(0,0)\\bord0\\shad0\\1c&H000000&\\1a&H${card.shadowAlpha}&\\blur${shadowBlur}}${roundedRectDrawing(cx, cardCy + shadowDown, cardW, cardH, radius)}`,
      );
      // Layer 1: flat rounded card silhouette (no borders, no accent stripes).
      events.push(
        `Dialogue: 1,${start},${end},C,,0,0,0,,{\\an7\\pos(0,0)\\bord0\\shad0\\1c&H${fill.bgr}&\\1a&H${fill.alpha}&}${roundedRectDrawing(cx, cardCy, cardW, cardH, radius)}`,
      );
      // Layer 2: optional subordinate speaker ID (only when `cue.speaker` is supplied).
      speakerLines.forEach((sLine, index) => {
        const speakerCy = Math.round(
          cardCy - visualTextH / 2 + speakerSize * 0.56 + index * speakerLineGap,
        );
        const speakerRuns = assLineRuns(sLine, fonts, speakerSize);
        events.push(
          `Dialogue: 2,${start},${end},C,,0,0,0,,{${alignment}\\pos(${String(anchorX)},${String(speakerCy)})\\bord0\\shad0\\1a&H38&}${speakerRuns}`,
        );
      });
      // Layer 2: crisp foreground caption text, balanced by font metric bounds (no upward skew).
      layout.lines.forEach((line, index) => {
        const lineText = assLineRuns(line, fonts, sizePx);
        const hasKhmer = hasKhmerText(line);
        const nudge = Math.round(
          sizePx * (hasKhmer ? (layout.lines.length === 1 ? 0.1 : 0.03) : 0.06),
        );
        const lineCy = blockTopCy + speakerBlockH + index * lineGap - nudge;
        events.push(
          `Dialogue: 2,${start},${end},C,,0,0,0,,{${alignment}\\pos(${String(anchorX)},${String(lineCy)})\\bord0\\shad0}${lineText}`,
        );
      });
      continue;
    }

    if (spec.softShadow) {
      const ss = spec.softShadow;
      const dropDown = Math.round(sizePx * ss.dropDownEm);
      const ambientBlur = assBlur(sizePx * ss.ambientBlurEm);
      const dropBlur = assBlur(sizePx * ss.dropBlurEm);
      const fineHaloTag =
        ss.strokeBlurEm && outline > 0 ? `\\blur${assBlur(sizePx * ss.strokeBlurEm)}` : '\\bord0';

      if (ss.setupLineScale && layout.lines.length > 1) {
        // Dual-scale typographic hierarchy: smaller crisp setup line(s) above full-size hero line.
        const heroIdx = layout.lines.length - 1;
        const setupSize = Math.max(10, Math.round(sizePx * ss.setupLineScale));
        const heroGap = Math.round(sizePx * 1.48);
        const setupGap = Math.round(setupSize * 1.5);
        layout.lines.forEach((line, index) => {
          const isHero = index === heroIdx;
          const lineY = isHero ? bottomY : bottomY - heroGap - (heroIdx - 1 - index) * setupGap;
          const lineSize = isHero ? sizePx : setupSize;
          const lineRuns = assLineRuns(line, fonts, lineSize);
          const colorTag = isHero ? `\\1c&H${bgr}&` : '\\1c&HE9F2F0&';
          events.push(
            `Dialogue: 0,${start},${end},C,,0,0,0,,{\\an2\\pos(${String(cx)},${String(lineY)})\\bord0\\shad0\\1c&H000000&\\1a&H${ss.ambientAlpha}&\\blur${ambientBlur}}${lineRuns}`,
          );
          events.push(
            `Dialogue: 1,${start},${end},C,,0,0,0,,{\\an2\\pos(${String(cx)},${String(lineY + dropDown)})\\bord0\\shad0\\1c&H000000&\\1a&H${ss.dropAlpha}&\\blur${dropBlur}}${lineRuns}`,
          );
          events.push(
            `Dialogue: 2,${start},${end},C,,0,0,0,,{\\an2\\pos(${String(cx)},${String(lineY)})${colorTag}${fineHaloTag}\\shad0}${lineRuns}`,
          );
        });
        continue;
      }

      // Layer 0: wide diffused ambient shadow behind glyphs.
      events.push(
        `Dialogue: 0,${start},${end},C,,0,0,0,,{\\pos(${String(cx)},${String(bottomY)})\\bord0\\shad0\\1c&H000000&\\1a&H${ss.ambientAlpha}&\\blur${ambientBlur}}${text}`,
      );
      // Layer 1: tighter grounding shadow offset slightly downward.
      events.push(
        `Dialogue: 1,${start},${end},C,,0,0,0,,{\\pos(${String(cx)},${String(bottomY + dropDown)})\\bord0\\shad0\\1c&H000000&\\1a&H${ss.dropAlpha}&\\blur${dropBlur}}${text}`,
      );
      // Layer 2: clean foreground text with optional restrained fine dark halo for bright detail.
      events.push(
        `Dialogue: 2,${start},${end},C,,0,0,0,,{\\pos(${String(cx)},${String(bottomY)})${fineHaloTag}\\shad0}${text}`,
      );
      continue;
    }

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
  readonly speaker?: string | undefined;
}

/** One caption as a transparent PNG of the stage size, for the preview. */
export function captionRasterAss(input: CaptionRasterInput): string {
  return buildCaptionAss({
    cues: [
      {
        clipId: 'preview',
        startMs: 0,
        endMs: 10_000,
        text: input.text,
        ...(input.speaker ? { speaker: input.speaker } : {}),
      },
    ],
    style: input.style,
    width: input.width,
    height: input.height,
    fps: 25,
  });
}

export function captionRasterArgs(input: CaptionRasterInput, outputPath: string): string[] {
  const size = `${String(input.width)}x${String(input.height)}`;
  // Recover straight RGBA via exact black+white Porter-Duff matte instead of `ass=...:alpha=1`,
  // which squares semi-transparent alpha in FFmpeg's `vf_subtitles.c` (e.g. `box` and `noir_strip`).
  const filterComplex = [
    `color=c=black:s=${size}:r=25,format=gbrp,${CAPTION_FILTER},format=gbrp,split=2[b][b2]`,
    `color=c=white:s=${size}:r=25,format=gbrp,${CAPTION_FILTER},format=gbrp[w]`,
    `[w][b]blend=all_expr='255-clip(A-B,0,255)':shortest=1[a3]`,
    `[a3]split=2[a3u][a3m]`,
    `[b2][a3u]blend=all_expr='if(gt(B,0),clip(A*255/B,0,255),0)':shortest=1[rgb]`,
    `[a3m]extractplanes=g[alpha]`,
    `[rgb][alpha]alphamerge,format=rgba[out]`,
  ].join(';');
  return [
    '-hide_banner',
    '-v',
    'error',
    '-nostdin',
    '-y',
    '-filter_complex',
    filterComplex,
    '-map',
    '[out]',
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
  const speaker = spec.card?.showSpeaker && input.speaker ? input.speaker : undefined;
  return createHash('sha256')
    .update(
      canonicalJson({
        renderer: CAPTION_RENDERER_VERSION,
        rasterizer: 'matte-v1',
        fonts: [TITLE_FONTS[spec.latinFont].sha256, TITLE_FONTS[spec.khmerFont].sha256],
        text: input.text,
        ...(speaker ? { speaker } : {}),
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
