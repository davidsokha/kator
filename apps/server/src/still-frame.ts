import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ProjectMetadata } from '@kator/contracts';
import { rationalTimeToSeconds } from '@kator/core';
import { videoColorMatrix } from './color-matrix.js';
import { sha256FileContents } from './media-import.js';
import { resolveRuntimeTool } from './runtime-tools.js';

const run = promisify(execFile);
const TIMEOUT_MS = 60_000;

/** Folder in the project's runtime directory that keeps frames taken for freeze frames. */
export const STILL_FRAMES_DIR = 'still-frames';

/**
 * Saves the frame a video shows at `atSeconds` of its own time as a full-size PNG and returns its
 * path. The original is only read. The same frame is stored once, under its content hash.
 */
export async function saveStillFrame(input: {
  readonly asset: ProjectMetadata['assets'][number];
  readonly atSeconds: number;
  readonly runtimeDir: string;
  readonly ffmpegBin?: string;
}): Promise<string> {
  const { asset } = input;
  const dir = path.join(input.runtimeDir, STILL_FRAMES_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const work = fs.mkdtempSync(path.join(dir, '.taking-'));
  try {
    const target = path.join(work, 'frame.png');
    const { rateNumerator, rateDenominator } = asset.duration;
    const frame = rateDenominator / rateNumerator;
    const lastFrame = Math.max(0, rationalTimeToSeconds(asset.duration) - frame);
    const at = Math.min(Math.max(0, input.atSeconds), lastFrame);
    const matrix = await videoColorMatrix(asset.locator, Math.min(asset.width, asset.height));
    // Seeking gives the first frame at or after a time; the frame on screen started up to one
    // source frame earlier. The fallback covers files with fewer pictures than their length says.
    const attempts = [
      { from: at - frame + Math.min(0.002, frame / 4), only: ['-frames:v', '1'] },
      { from: at - 2, only: ['-t', '2.001', '-update', '1'] },
    ];
    for (const { from, only } of attempts) {
      const args = [
        ...['-v', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file'],
        ...(from > 0 ? ['-ss', from.toFixed(6)] : []),
        ...['-i', asset.locator, '-map', '0:v:0', '-an', '-sn', '-dn', ...only],
        ...[
          '-vf',
          `scale=in_color_matrix=${matrix.name}`,
          '-c:v',
          'png',
          '-pix_fmt',
          'rgb24',
          '-f',
          'image2',
          target,
        ],
      ];
      await run(input.ffmpegBin ?? resolveRuntimeTool('ffmpeg'), args, { timeout: TIMEOUT_MS });
      if (fs.existsSync(target)) break;
    }
    const kept = path.join(dir, `${sha256FileContents(target)}.png`);
    if (!fs.existsSync(kept)) fs.renameSync(target, kept);
    return kept;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
