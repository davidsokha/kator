import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  TITLE_FONTS,
  canonicalJson,
  fontRuns,
  type FreeTitleLayout,
  type TitleEntrance,
  type TitleEntranceSheet,
  type TitleFont,
  type TitleFontKey,
  type TitlePieceState,
} from '@kator/core';
import {
  CAPTION_ASS_FILENAME,
  CAPTION_FILTER,
  CAPTION_FONTS_DIRNAME,
} from '../captions/caption-render.js';

/**
 * Draws free-text titles with FFmpeg's `ass` filter, like subtitles, because it shapes Khmer.
 * Each word that is somewhere else than its neighbours is drawn by writing the whole line with
 * every other word invisible: the renderer then puts it exactly where it stands in the finished
 * line, and nothing here has to measure letters.
 */
export const FREE_TITLE_RENDERER_VERSION = 'kator-free-title-v1';

/** Frame rate inside the drawing job, whose times are centiseconds; frames are retimed on use. */
export const DRAW_FPS = 25;
const FRAME_CS = 100 / DRAW_FPS;

const verified = new Map<TitleFontKey, Buffer>();

/** Path of a bundled title font. There is no system-font fallback. */
export function titleFontPath(key: TitleFontKey): string {
  const { file } = TITLE_FONTS[key];
  return path.join(import.meta.dirname, '../../assets/fonts', file);
}

/** The file a drawing job checks before it starts: here the title's Latin font. */
export function titleFontSource(layout: FreeTitleLayout): {
  readonly sourcePath: string;
  readonly fingerprint: string;
} {
  const key = layout.fonts.latin;
  return { sourcePath: titleFontPath(key), fingerprint: TITLE_FONTS[key].sha256 };
}

/** A bundled font, refused unless it is the pinned file. */
export function titleFontBytes(key: TitleFontKey): Buffer {
  const cached = verified.get(key);
  if (cached) return cached;
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(titleFontPath(key));
  } catch {
    throw new Error('TEMPLATE_FONT_MISSING');
  }
  if (createHash('sha256').update(bytes).digest('hex') !== TITLE_FONTS[key].sha256) {
    throw new Error('TEMPLATE_FONT_MISMATCH');
  }
  verified.set(key, bytes);
  return bytes;
}

const alphaTag = (opacity: number) =>
  `\\1a&H${Math.round((1 - opacity) * 255)
    .toString(16)
    .toUpperCase()
    .padStart(2, '0')}&`;

/** Time of a frame of the drawing job. */
export const drawTime = (frame: number) => assTime(frame * FRAME_CS);

const assTime = (cs: number) => {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${String(Math.floor(cs / 360_000))}:${pad(Math.floor(cs / 6000) % 60)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
};

/** Font tags for the Latin and the Khmer parts of a text whose letters are `size` pixels large. */
export function titleFontTags(fonts: FreeTitleLayout['fonts'], size: number, spacing = 0) {
  const tag = (font: TitleFont, space: number) =>
    `\\fsp${space.toFixed(2)}\\fn${font.family}\\b${font.bold ? '1' : '0'}\\fs${((font.ascent + font.descent) * size).toFixed(2)}`;
  return { latin: tag(TITLE_FONTS[fonts.latin], spacing), khmer: tag(TITLE_FONTS[fonts.khmer], 0) };
}

/** How far a line's letters reach below its baseline for the renderer, in ems. */
export function titleLineDescent(fonts: FreeTitleLayout['fonts'], line: string): number {
  const scripts = new Set(fontRuns(line).map((run) => (run.khmer ? 'khmer' : 'latin')));
  return Math.max(0, ...[...scripts].map((script) => TITLE_FONTS[fonts[script]].descent));
}

/** The script around the drawing lines. Its default style draws in white. */
export function assScript(
  stage: { readonly width: number; readonly height: number },
  style: string,
  events: readonly string[],
): string {
  return `${[
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${String(stage.width)}`,
    `PlayResY: ${String(stage.height)}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: None',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    style,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
  ].join('\n')}\n`;
}

/** The ASS script: one frame for the finished title, or every frame of its entrance and then it. */
export function freeTitleAss(
  layout: FreeTitleLayout,
  stage: { readonly width: number; readonly height: number },
  entrance?: TitleEntrance,
): string {
  const { size, spacing } = layout;
  const tags = titleFontTags(layout.fonts, size, spacing);
  const bgr = `${layout.color.slice(4, 6)}${layout.color.slice(2, 4)}${layout.color.slice(0, 2)}`;
  const alignment = { left: 1, center: 2, right: 3 }[layout.align];
  const events: string[] = [];

  const draw = (frame: number, states: readonly (readonly TitlePieceState[])[]) => {
    const time = `${assTime(frame * FRAME_CS)},${assTime((frame + 1) * FRAME_CS)}`;
    states.forEach((pieces, index) => {
      const line = layout.lines[index]!;
      const x = layout.x + line.trailing * { left: 0, center: 0.5, right: 1 }[layout.align];
      const descent = titleLineDescent(layout.fonts, line.text);
      for (const drop of new Set(pieces.map((piece) => piece.drop))) {
        const shown = pieces.map((piece) => (piece.drop === drop ? piece.opacity : 0));
        if (shown.every((opacity) => opacity <= 0)) continue;
        const y = line.baseline + descent * size + drop;
        const text = (strength: number) =>
          pieces
            .map((piece, i) =>
              fontRuns(piece.text)
                // The zero-width space has done its work once lines are broken.
                .map(
                  (run) =>
                    `{${run.khmer ? tags.khmer : tags.latin}${alphaTag(shown[i]! * strength)}}${run.text.replaceAll('\u200b', '')}`,
                )
                .join(''),
            )
            .join('');
        const at = (down: number) =>
          `\\an${String(alignment)}\\pos(${x.toFixed(2)},${(y + down).toFixed(2)})`;
        if (layout.shadow) {
          events.push(
            `Dialogue: 0,${time},T,,0,0,0,,{${at(size * 0.04)}\\1c&H000000&\\blur${(size * 0.07).toFixed(1)}}${text(0.65)}`,
          );
        }
        events.push(`Dialogue: 1,${time},T,,0,0,0,,{${at(0)}}${text(1)}`);
      }
    });
  };
  const settled = layout.lines.map(({ text }) => [{ text, opacity: 1, drop: 0 }]);
  const frames = entrance?.frames ?? 0;
  for (let frame = 0; frame < frames; frame += 1) draw(frame, entrance!.at(frame));
  draw(frames, settled);

  return assScript(
    stage,
    `Style: T,${TITLE_FONTS[layout.fonts.latin].family},${String(size)},&H00${bgr},&H00${bgr},&HFF000000,&HFF000000,0,0,0,0,100,100,0,0,1,0,0,2,0,0,0,1`,
    events,
  );
}

/** Copies bundled fonts to a folder, for a filter that may use no others. */
export function writeTitleFonts(fontsDir: string, keys: readonly TitleFontKey[]): void {
  fs.mkdirSync(fontsDir, { recursive: true });
  for (const key of new Set(keys)) {
    fs.writeFileSync(path.join(fontsDir, TITLE_FONTS[key].file), titleFontBytes(key));
  }
}

/** Writes a script and the fonts it uses where the filter looks for them. */
export function writeTitleScratch(
  dir: string,
  script: { readonly ass: string; readonly fonts: readonly TitleFontKey[] },
): void {
  writeTitleFonts(path.join(dir, CAPTION_FONTS_DIRNAME), script.fonts);
  fs.writeFileSync(path.join(dir, CAPTION_ASS_FILENAME), script.ass, 'utf8');
}

const QUIET = ['-hide_banner', '-v', 'error', '-nostdin', '-y'];

/**
 * Draws `frames` transparent frames of the script: a PNG for one, a lossless movie for more.
 *
 * The text is drawn over black and over white instead of over nothing, because FFmpeg versions
 * disagree on half-transparent text there: 8.0 applies its opacity twice, and 9.1 stores colours
 * differently. How much the background shows through is the difference between the two pictures,
 * and what is left on black, divided by that opacity, is the text's own colour.
 */
export function freeTitleDrawArgs(
  stage: { readonly width: number; readonly height: number },
  frames: number,
  outputPath: string,
): string[] {
  const over = (background: string) =>
    `color=c=${background}:s=${String(stage.width)}x${String(stage.height)}:r=${String(DRAW_FPS)},format=rgb24,${CAPTION_FILTER},format=gbrp`;
  return [
    ...QUIET,
    '-filter_complex',
    [
      `${over('black')},split[black][ink]`,
      `${over('white')}[white]`,
      '[white][black]blend=all_mode=difference,negate,split[opacity][plane]',
      '[ink][opacity]blend=all_mode=divide,format=gbrap[color]',
      '[plane]extractplanes=g[alpha]',
      '[color][alpha]alphamerge,format=rgba[out]',
    ].join(';'),
    ...['-map', '[out]', '-frames:v', String(frames)],
    ...(outputPath.endsWith('.png') ? ['-update', '1'] : []),
    ...['-c:v', 'png', '-pix_fmt', 'rgba', outputPath],
  ];
}

/** Lays the entrance's frames out in one image for the preview. */
export function entranceSheetArgs(
  moviePath: string,
  sheet: TitleEntranceSheet,
  outputPath: string,
): string[] {
  const { box, cell } = sheet;
  return [
    ...QUIET,
    ...['-i', moviePath],
    '-vf',
    [
      `trim=end_frame=${String(sheet.frames)}`,
      `crop=${String(box.w)}:${String(box.h)}:${String(box.x)}:${String(box.y)}`,
      // Scaled with colour weighted by opacity, so edges do not pick up the black around them.
      // 16 bits, or faint letters would be rounded to another colour.
      'format=gbrap16le,premultiply=inplace=1',
      `scale=${String(cell.w)}:${String(cell.h)}:flags=area`,
      'unpremultiply=inplace=1,format=rgba',
      `tile=${String(sheet.columns)}x${String(sheet.rows)}`,
    ].join(','),
    ...['-frames:v', '1', '-update', '1', '-c:v', 'png', '-pix_fmt', 'rgba', outputPath],
  ];
}

/** Names what a drawing depends on, for the cache. */
export function freeTitleFingerprint(
  layout: FreeTitleLayout,
  stage: { readonly width: number; readonly height: number },
  extra: Readonly<Record<string, unknown>> = {},
): string {
  return createHash('sha256')
    .update(
      canonicalJson({
        renderer: FREE_TITLE_RENDERER_VERSION,
        fonts: Object.values(layout.fonts).map((key) => TITLE_FONTS[key].sha256),
        layout: { ...layout, fonts: [layout.fonts.latin, layout.fonts.khmer] },
        stage: [stage.width, stage.height],
        ...extra,
      }),
    )
    .digest('hex');
}
