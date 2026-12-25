import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { TemplateId } from '@kator/contracts';
import {
  TEMPLATE_FONT,
  TEMPLATE_RENDERER_VERSION,
  canonicalJson,
  type TemplateLayout,
  type TemplateProps,
} from '@kator/core';
import { resolveRuntimeTool } from '../runtime-tools.js';

/**
 * Rasterizes a core template layout with FFmpeg into a transparent PNG of the stage size. Text
 * reaches FFmpeg only as file contents (`textfile`, `expansion=none`), never inside a filter
 * expression; the font, the text files and the filter refer to each other by fixed relative
 * names inside a private scratch directory, so no project or user path is ever parsed as
 * filter syntax.
 */

export const TEMPLATE_FONT_FILENAME = 'font.ttf';

export interface TemplateRasterJob {
  readonly args: readonly string[];
  /** Scratch files the arguments name, written to FFmpeg's working directory. */
  readonly files: Readonly<Record<string, string>>;
}

function color(hex: string, opacity: number): string {
  if (!/^[0-9A-Fa-f]{6}$/.test(hex)) throw new Error('TEMPLATE_LAYOUT_INVALID');
  return `0x${hex}@${opacity.toFixed(3)}`;
}

function int(value: number): string {
  if (!Number.isInteger(value)) throw new Error('TEMPLATE_LAYOUT_INVALID');
  return String(value);
}

export function buildTemplateRasterJob(
  layout: TemplateLayout,
  outputPath: string,
): TemplateRasterJob {
  const files: Record<string, string> = {};
  const filters: string[] = [];
  for (const box of layout.boxes) {
    filters.push(
      `drawbox=x=${int(box.x)}:y=${int(box.y)}:w=${int(box.w)}:h=${int(box.h)}:color=${color(box.color, box.opacity)}:t=fill:replace=1`,
    );
  }
  layout.lines.forEach((line, index) => {
    const name = `line${String(index)}.txt`;
    files[name] = line.text;
    const x = line.align === 'center' ? `${int(line.x)}-text_w/2` : int(line.x);
    filters.push(
      `drawtext=fontfile=${TEMPLATE_FONT_FILENAME}:textfile=${name}:expansion=none:fontsize=${int(line.size)}:fontcolor=${color(line.color, 1)}:x=${x}:y=${int(line.baseline)}:y_align=baseline`,
    );
  });
  return {
    files,
    args: [
      '-hide_banner',
      '-v',
      'error',
      '-nostdin',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=black@0:s=${int(layout.width)}x${int(layout.height)},format=rgba`,
      '-vf',
      filters.length ? filters.join(',') : 'null',
      '-frames:v',
      '1',
      '-update',
      '1',
      '-c:v',
      'png',
      '-pix_fmt',
      'rgba',
      outputPath,
    ],
  };
}

/** Cache fingerprint: template, version, normalized props, stage and font. Motion moves the PNG. */
export function templateRasterFingerprint(input: {
  readonly templateId: TemplateId;
  readonly version: number;
  readonly props: TemplateProps;
  readonly width: number;
  readonly height: number;
}): string {
  const { motion: _motion, ...drawn } = input.props;
  return createHash('sha256')
    .update(
      canonicalJson({
        renderer: TEMPLATE_RENDERER_VERSION,
        font: TEMPLATE_FONT.sha256,
        templateId: input.templateId,
        version: input.version,
        props: drawn,
        stage: [input.width, input.height],
      }),
    )
    .digest('hex');
}

/** Reads a PNG's IHDR: size and whether it is 8-bit RGBA. */
export function readPngHeader(
  filePath: string,
): { width: number; height: number; rgba: boolean } | null {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(26);
    if (fs.readSync(fd, header, 0, 26, 0) < 26) return null;
    if (header.readUInt32BE(0) !== 0x89504e47 || header.toString('latin1', 12, 16) !== 'IHDR') {
      return null;
    }
    return {
      width: header.readUInt32BE(16),
      height: header.readUInt32BE(20),
      rgba: header[24] === 8 && header[25] === 6,
    };
  } finally {
    fs.closeSync(fd);
  }
}

const drawtextChecks = new Map<string, Promise<void>>();

/**
 * Confirms this FFmpeg has `drawtext` with the options templates rely on (`textfile`,
 * `expansion`, `y_align`) before any template is drawn. Checked once per binary.
 */
export function assertDrawtextAvailable(ffmpegBin = resolveRuntimeTool('ffmpeg')): Promise<void> {
  let check = drawtextChecks.get(ffmpegBin);
  if (!check) {
    check = new Promise<void>((resolve, reject) => {
      execFile(
        ffmpegBin,
        ['-hide_banner', '-h', 'filter=drawtext'],
        { timeout: 10_000, maxBuffer: 1024 * 1024 },
        (err, stdout) => {
          const help = String(stdout);
          if (
            err ||
            !/Filter drawtext/.test(help) ||
            !/\btextfile\b/.test(help) ||
            !/\bexpansion\b/.test(help) ||
            !/\by_align\b/.test(help)
          ) {
            reject(new Error('TEMPLATE_RENDERER_UNAVAILABLE'));
          } else {
            resolve();
          }
        },
      );
    });
    check.catch(() => drawtextChecks.delete(ffmpegBin));
    drawtextChecks.set(ffmpegBin, check);
  }
  return check;
}

/** Writes the job's scratch files and the verified font bytes into `dir`. */
export function writeTemplateScratch(dir: string, job: TemplateRasterJob, font: Buffer): void {
  fs.writeFileSync(path.join(dir, TEMPLATE_FONT_FILENAME), font);
  for (const [name, text] of Object.entries(job.files)) {
    fs.writeFileSync(path.join(dir, name), text, 'utf8');
  }
}
