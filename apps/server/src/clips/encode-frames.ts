import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { ProjectMetadata } from '@kator/contracts';
import { ServerOperationError } from '../project/project-manager.js';
import { resolveRuntimeTool } from '../runtime-tools.js';

/** Writes PNG frames into an H.264 file with the same colours the exporter works in. */
export async function encodeFrames(
  target: string,
  timebase: ProjectMetadata['defaultTimebase'],
  size: { readonly width: number; readonly height: number },
  frames: (write: (png: Buffer) => Promise<void>) => Promise<void>,
): Promise<void> {
  const colour = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];
  const rate = `${String(timebase.rateNumerator)}/${String(timebase.rateDenominator)}`;
  const gop = String(Math.max(1, Math.round(timebase.rateNumerator / timebase.rateDenominator)));
  const child = spawn(
    resolveRuntimeTool('ffmpeg'),
    [
      ...['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', rate, '-c:v', 'png'],
      ...['-i', 'pipe:0', '-an', '-map_metadata', '-1', '-fflags', '+bitexact'],
      '-vf',
      `scale=${String(size.width)}:${String(size.height)}:out_color_matrix=bt709:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int,format=yuv420p`,
      ...[
        '-c:v',
        'libx264',
        '-preset',
        'medium',
        '-crf',
        '14',
        '-g',
        gop,
        '-bf',
        '0',
        ...colour,
        '-color_range',
        'tv',
      ],
      ...['-movflags', '+faststart', '-f', 'mp4', target],
    ],
    { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true },
  );
  const input = child.stdin;
  const failed = new ServerOperationError('PROVIDER_UNAVAILABLE', 'The clip was not saved', 503);
  const done = new Promise<void>((resolve, reject) => {
    child.once('error', () => reject(failed));
    child.once('close', (code) => (code === 0 ? resolve() : reject(failed)));
  });
  done.catch(() => undefined);
  input.on('error', () => undefined);
  try {
    await frames(async (png) => {
      if (!input.write(png)) await Promise.race([once(input, 'drain'), done]);
    });
    input.end();
    await done;
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}
