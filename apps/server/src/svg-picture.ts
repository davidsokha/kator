import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveRuntimeTool } from './runtime-tools.js';
import { resolveContainedPath } from './security.js';
import { MAX_SVG_BYTES, readSvg, type SvgRefusal } from './svg-file.js';

/** Folder in the project's own media with the pictures that were drawn from SVG files. */
export const SVG_PICTURES_DIR = 'svg-pictures';
/** Part of a picture's name, so that a change to the drawing makes a new one. */
const DRAWING_VERSION = 'kator-svg-v1';
/** Twice a full HD stage across, so that a logo stays sharp when it fills the picture or grows. */
const MAX_SIDE = 3840;
const MAX_PIXELS = 4_000_000;
const TIMEOUT_MS = 20_000;

export type DrawnSvg =
  { readonly file: string; readonly hasText: boolean } | { readonly refused: SvgRefusal };

/** The size a drawing gets: as large as the limits allow, in its own proportions. */
export function svgPictureSize(svg: { readonly width: number; readonly height: number }) {
  const scale = Math.min(
    MAX_SIDE / Math.max(svg.width, svg.height),
    Math.sqrt(MAX_PIXELS / (svg.width * svg.height)),
  );
  const side = (value: number) => Math.max(1, Math.round(value * scale));
  return { width: side(svg.width), height: side(svg.height) };
}

/**
 * FFmpeg hands out colours that are already darkened by their opacity but calls them plain, and its
 * versions disagree on putting that right. Returns whether anything shows.
 */
function restoreColours(pixels: Buffer): boolean {
  let shows = false;
  let plain = false;
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3]!;
    if (alpha) shows = true;
    // No darkened colour is brighter than its opacity, so this version has done it already.
    if (Math.max(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!) > alpha + 1) plain = true;
  }
  if (plain) return shows;
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3]!;
    if (!alpha || alpha === 255) continue;
    for (let c = i; c < i + 3; c += 1) {
      pixels[c] = Math.min(255, Math.round((pixels[c]! * 255) / alpha));
    }
  }
  return shows;
}

function hasSvgReader(ffmpeg: string): boolean {
  try {
    const decoders = execFileSync(ffmpeg, ['-hide_banner', '-v', 'error', '-decoders'], {
      ...{ encoding: 'utf8', timeout: TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] },
    }) as string;
    return /\blibrsvg\b/.test(decoders);
  } catch {
    return false;
  }
}

/**
 * Draws an SVG once into a sharp, see-through PNG in the project's own media, which is then used
 * like any other picture: the preview and the export show the same pixels, also on a computer with
 * other fonts. The SVG itself is only read.
 */
export function drawSvgPicture(filePath: string, mediaDir: string): DrawnSvg {
  const found = fs.statSync(filePath);
  if (!found.isFile() || found.size > MAX_SVG_BYTES) return { refused: 'unreadable' };
  const bytes = fs.readFileSync(filePath);
  const svg = readSvg(bytes);
  if (typeof svg === 'string') return { refused: svg };
  const { hasText } = svg;
  const name = createHash('sha256').update(DRAWING_VERSION).update(bytes).digest('hex');
  const relative = `${SVG_PICTURES_DIR}/${name}.png`;
  if (fs.existsSync(path.join(mediaDir, relative))) {
    return { file: resolveContainedPath(mediaDir, relative), hasText };
  }

  const { width, height } = svgPictureSize(svg);
  const ffmpeg = resolveRuntimeTool('ffmpeg');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-svg-'));
  try {
    const source = path.join(scratch, 'logo.svg');
    fs.writeFileSync(source, svg.sized(width, height));
    let pixels: Buffer;
    try {
      pixels = execFileSync(
        ffmpeg,
        [
          ...['-hide_banner', '-v', 'error', '-nostdin', '-protocol_whitelist', 'file'],
          ...['-f', 'svg_pipe', '-i', source, '-frames:v', '1'],
          ...['-f', 'rawvideo', '-pix_fmt', 'rgba', '-protocol_whitelist', 'pipe', 'pipe:1'],
        ],
        {
          ...{ timeout: TIMEOUT_MS, maxBuffer: MAX_PIXELS * 5 },
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      );
    } catch {
      return { refused: hasSvgReader(ffmpeg) ? 'unreadable' : 'no_reader' };
    }
    if (pixels.length !== width * height * 4) return { refused: 'unreadable' };
    if (!restoreColours(pixels)) return { refused: 'empty' };

    fs.mkdirSync(path.join(mediaDir, SVG_PICTURES_DIR), { recursive: true });
    const target = resolveContainedPath(mediaDir, relative);
    // Renamed when it is complete, so that a stopped import leaves no half picture behind.
    const partial = `${target}.${randomBytes(4).toString('hex')}.part`;
    try {
      execFileSync(
        ffmpeg,
        [
          ...['-hide_banner', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba'],
          ...['-s', `${String(width)}x${String(height)}`, '-i', 'pipe:0'],
          ...['-frames:v', '1', '-update', '1', '-c:v', 'png', '-f', 'image2', partial],
        ],
        { input: pixels, timeout: TIMEOUT_MS, stdio: ['pipe', 'ignore', 'ignore'] },
      );
      fs.renameSync(partial, target);
    } finally {
      fs.rmSync(partial, { force: true });
    }
    return { file: target, hasText };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
