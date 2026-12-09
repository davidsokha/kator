import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Synthetic, deterministic test media generated with ffmpeg's lavfi sources. Nothing here is
 * private footage, and nothing is written into the Git worktree: the files go to a temp folder
 * chosen by the caller. Re-running the same ffmpeg build produces byte-identical files
 * (single-threaded encode, bitexact flags, no metadata).
 *
 * The exact command lines are listed in apps/web/e2e/README.md and printed by
 * `describeSyntheticMediaCommands()`.
 */
const BITEXACT = ['-fflags', '+bitexact', '-flags', '+bitexact', '-map_metadata', '-1'];
const H264 = [
  '-c:v',
  'libx264',
  '-preset',
  'ultrafast',
  '-pix_fmt',
  'yuv420p',
  '-threads',
  '1',
  '-g',
  '30',
];
const AAC = ['-c:a', 'aac', '-b:a', '64k'];

export interface SyntheticMediaFile {
  readonly name: string;
  readonly args: readonly string[];
}

/** Three short clips, a sine tone and a still: enough to populate video and image clips. */
export const SYNTHETIC_MEDIA: readonly SyntheticMediaFile[] = [
  {
    // Test card with a running frame counter, plus a 440 Hz tone so the clip has a waveform.
    name: 'bars_a.mp4',
    args: [
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=640x360:rate=30:duration=4',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=4',
      '-map',
      '0:v',
      '-map',
      '1:a',
      ...H264,
      ...AAC,
      '-shortest',
      ...BITEXACT,
      '-movflags',
      '+faststart',
    ],
  },
  {
    name: 'bars_b.mp4',
    args: [
      '-f',
      'lavfi',
      '-i',
      'smptebars=size=640x360:rate=30:duration=3',
      ...H264,
      ...BITEXACT,
      '-movflags',
      '+faststart',
    ],
  },
  {
    // Moving pattern with a frame counter.
    name: 'pattern_c.mp4',
    args: [
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=30:duration=3',
      ...H264,
      ...BITEXACT,
      '-movflags',
      '+faststart',
    ],
  },
  {
    name: 'tone_440.wav',
    args: [
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=3',
      '-c:a',
      'pcm_s16le',
      ...BITEXACT,
    ],
  },
  {
    name: 'still_card.png',
    args: ['-f', 'lavfi', '-i', 'smptehdbars=size=640x360', '-frames:v', '1', ...BITEXACT],
  },
];

export function describeSyntheticMediaCommands(): string[] {
  return SYNTHETIC_MEDIA.map(
    (file) => `ffmpeg -hide_banner -v error -y ${file.args.join(' ')} <dir>/${file.name}`,
  );
}

/** Writes the synthetic media into `dir` (created if needed). Returns the file paths. */
export function generateSyntheticMedia(
  dir: string,
  files: readonly SyntheticMediaFile[] = SYNTHETIC_MEDIA,
): string[] {
  fs.mkdirSync(dir, { recursive: true });
  return files.map((file) => {
    const target = path.join(dir, file.name);
    execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...file.args, target], {
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    return target;
  });
}
