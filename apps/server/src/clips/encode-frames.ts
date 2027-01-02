import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { ProjectMetadata } from '@kator/contracts';
import { ServerOperationError } from '../project/project-manager.js';
import { resolveRuntimeTool } from '../runtime-tools.js';

export interface Encoder {
  /** Takes the next PNG, and waits while the encoder is busy. */
  write(png: Buffer): Promise<void>;
  /** Waits for the finished file. */
  finish(): Promise<void>;
  /** Ends it, whether or not it finished. */
  stop(): void;
}

/**
 * The pictures of a subject alone, worked out from three of each frame: the whole scene, the scene
 * without the subject, and the subject on nothing. What the subject adds to the scene is the
 * difference, so its glow, its shadow and the film look over it are kept, and put back over the same
 * background it gives the whole scene again. Colours go on a little past the edge, on grey, because
 * video stores colour for blocks of four pixels; without that a dark line would surround it. The
 * three pictures of a frame are given one time.
 *
 * `blend` divides the colour by the transparency, because `unpremultiply` leaves it as it is in
 * FFmpeg 9.1 unless the picture is marked, and FFmpeg 8.0 cannot mark it.
 */
const CUT_OUT = [
  '[0:v]scale,format=gbrap,split=3[a][b][c]',
  "[a]select='eq(mod(n,3),0)',setpts=N,format=gbrp[film]",
  "[b]select='eq(mod(n,3),1)',setpts=N,format=gbrp,split[under][under2]",
  "[c]select='eq(mod(n,3),2)',setpts=N,alphaextract,format=gray,split[alpha][alpha2]",
  '[alpha2]format=gbrp,split=3[cover][cover2][cover3]',
  '[under2]lutrgb=r=0:g=0:b=0[black]',
  '[under][black][cover]maskedmerge[behind]',
  '[film][behind]blend=all_mode=subtract,format=gbrp,split[added][added2]',
  '[alpha]split[alpha1][alpha3]',
  '[added][cover2]blend=all_mode=divide,split[sharp][size]',
  '[sharp][alpha1]alphamerge[subject]',
  '[added2]gblur=sigma=3:steps=2[soft]',
  '[cover3]gblur=sigma=3:steps=2,split[softcover][softcover2]',
  '[soft][softcover]blend=all_mode=divide[spread]',
  "[softcover2]extractplanes=g,lut=y='min(maxval,val*12)'[reach]",
  '[spread][reach]alphamerge[edge]',
  '[size]lutrgb=r=128:g=128:b=128[grey]',
  '[grey][edge]overlay=format=gbrp[wide]',
  '[wide][subject]overlay=format=gbrp,format=gbrp[colour]',
  '[colour][alpha3]alphamerge',
].join(';');

/**
 * Writes PNG frames into a video with the same colours the exporter works in: H.264, or VP9 with
 * transparency for a `subject`, whose frames come as three pictures each (see `CUT_OUT`). A
 * `preview` is H.264 too, made fast and small.
 */
export function openEncoder(
  target: string,
  timebase: ProjectMetadata['defaultTimebase'],
  size: { readonly width: number; readonly height: number },
  kind: 'scene' | 'subject' | 'preview' = 'scene',
): Encoder {
  const subject = kind === 'subject';
  const colour = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];
  const rate = `${String(timebase.rateNumerator)}/${String(timebase.rateDenominator)}`;
  const second = Math.max(1, Math.round(timebase.rateNumerator / timebase.rateDenominator));
  const scale = `scale=${String(size.width)}:${String(size.height)}:out_color_matrix=bt709:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int`;
  const child = spawn(
    resolveRuntimeTool('ffmpeg'),
    [
      // Chrome leaves the alpha channel out of an opaque picture. The `scale` in front of `CUT_OUT`
      // takes both kinds; by default FFmpeg would begin anew at each change.
      ...[
        '-v',
        'error',
        '-y',
        ...(subject ? ['-reinit_filter', '0'] : []),
        '-f',
        'image2pipe',
        '-framerate',
        rate,
        '-c:v',
        'png',
      ],
      ...['-i', 'pipe:0', '-an', '-map_metadata', '-1', '-fflags', '+bitexact'],
      ...(subject
        ? [
            '-filter_complex',
            `${CUT_OUT},${scale},format=yuva420p[out]`,
            ...['-map', '[out]', '-r', rate, '-flags:v', '+bitexact'],
            ...['-c:v', 'libvpx-vp9', '-crf', '16', '-b:v', '0', '-deadline', 'realtime'],
            // Alternate reference frames and transparency do not go together.
            ...['-cpu-used', '7', '-row-mt', '1', '-tile-columns', '2', '-auto-alt-ref', '0'],
            // A player decodes two pictures for each frame, so jumps need a near key frame.
            ...['-g', String(Math.max(1, Math.round(second / 2)))],
          ]
        : [
            ...['-vf', `${scale},format=yuv420p`, '-c:v', 'libx264'],
            ...['-preset', kind === 'preview' ? 'veryfast' : 'medium'],
            ...['-crf', kind === 'preview' ? '24' : '14', '-g', String(second), '-bf', '0'],
          ]),
      ...[...colour, '-color_range', 'tv'],
      ...(subject ? ['-f', 'webm'] : ['-movflags', '+faststart', '-f', 'mp4']),
      target,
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
  return {
    write: async (png) => {
      if (!input.write(png)) await Promise.race([once(input, 'drain'), done]);
    },
    finish: async () => {
      input.end();
      await done;
    },
    stop: () => {
      if (child.exitCode === null) child.kill('SIGKILL');
    },
  };
}

/** Writes the PNG frames that `frames` hands over into an H.264 file. */
export async function encodeFrames(
  target: string,
  timebase: ProjectMetadata['defaultTimebase'],
  size: { readonly width: number; readonly height: number },
  frames: (write: (png: Buffer) => Promise<void>) => Promise<void>,
): Promise<void> {
  const encoder = openEncoder(target, timebase, size);
  try {
    await frames((png) => encoder.write(png));
    await encoder.finish();
  } finally {
    encoder.stop();
  }
}
