import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ClipShape, ProjectMetadata, TemplateId } from '@kator/contracts';
import {
  TEMPLATE_FONT,
  CAPTION_RENDERER_VERSION,
  TEMPLATE_RENDERER_VERSION,
  canonicalJson,
  layoutTemplate,
  shapeTextPreviewLayout,
  templateEntrance,
  scaleDrawnShape,
  shapeEntrance,
  titleDetail,
  type FreeTitleLayout,
  type PixelRect,
  type TitleEntrance,
  type TitleFontKey,
  type TemplateProps,
} from '@kator/core';
import {
  resolveMediaCacheConfig,
  type MediaCacheProfile,
  STANDARD_CACHE_BUDGET_BYTES,
  type MediaCacheConfig,
} from './media-cache-config.js';
import { type MediaGrantSigner, parseByteRange } from './media-access.js';
import { withSharedMediaJobSlot, type MediaJobKind } from './media-job-slot.js';
import { audioKeySuffix, type PlaybackAudio } from './playback-audio.js';
import { resolveRuntimeTool } from './runtime-tools.js';
import { drawnShapeAss, drawnShapeFingerprint } from './templates/drawn-shape-render.js';
import {
  entranceSheetArgs,
  freeTitleAss,
  freeTitleDrawArgs,
  freeTitleFingerprint,
  FREE_TITLE_RENDERER_VERSION,
  titleFontSource,
  writeTitleScratch,
} from './templates/free-title-render.js';
import { TEMPLATE_FONT_PATH, verifyTemplateFont } from './templates/font-file.js';
import {
  captionFontSource,
  assertCaptionFilterAvailable,
  captionRasterArgs,
  captionRasterAss,
  captionRasterFingerprint,
  writeCaptionScratch,
  type CaptionRasterInput,
} from './captions/caption-render.js';
import {
  assertDrawtextAvailable,
  buildTemplateRasterJob,
  readPngHeader,
  templateRasterFingerprint,
  writeTemplateScratch,
} from './templates/template-raster.js';

/**
 * Gate 6 / Track C (PERF-03 / PERF-04) — Lightweight 540p short-GOP H.264 proxy & contact-sheet
 * pipeline with verified hardware-encoder probing, atomic publication, and bounded disk cache.
 *
 * All derived files live inside an explicit Kator-owned cache directory and are keyed by
 * `fingerprint + profile + algorithmVersion`. Originals are strictly read-only and never modified.
 */

/** v3 sizes upright footage by its width, so a phone-shaped source is 540x960, not 304x540. */
export const PROXY_ALGORITHM_VERSION = 'kator-proxy-v3';
export const CONTACT_SHEET_ALGORITHM_VERSION = 'kator-sheet-v1';
/** Scrub sheet sampled by one accurate seek per tile in the verified preview proxy. */
export const PROXY_SCRUB_SHEET_VERSION = 'kator-scrub-seek-v1';
/**
 * Sources longer than this get their editor scrub sheet from the preview proxy. Shorter ones keep
 * the full-decode sheet, whose minimum 0.5 s interval keeps its sampling offset under 0.25 s.
 */
export const PROXY_SCRUB_SHEET_MIN_DURATION_SECONDS = 30;
/**
 * Fixed limits for one proxy scrub sheet, sized from the 65-minute Trial 1A episode (60 seeks in
 * 10.5 to 11.8 s under load). They do not grow with the footage: the work is 60 short seeks.
 */
export const PROXY_SCRUB_TILE_TIMEOUT_MS = 5_000;
export const PROXY_SCRUB_SHEET_TIMEOUT_MS = 60_000;

/**
 * Tile layout of the editor's scrub sheet: at most 60 tiles, 10 per row, every `intervalSeconds`.
 * With a `frameRate`, a tile is planned only where a frame starts at or after its time: 840 frames
 * at 23.976 fps last 35.035 s, but the last one starts at 34.993 s, so there is no tile at 35 s.
 */
export function scrubSheetLayout(
  durationSeconds: number,
  frameRate?: number,
): {
  readonly durationSeconds: number;
  readonly intervalSeconds: number;
  readonly frameCount: number;
  readonly cols: number;
  readonly rows: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
} {
  const duration = Math.max(0.5, durationSeconds);
  const maxFrames = 60;
  const intervalSeconds = Math.max(0.5, Math.ceil((duration / maxFrames) * 2) / 2);
  const lastFrameStart = frameRate && frameRate > 0 ? duration - 1 / frameRate : duration;
  const frameCount = Math.min(
    maxFrames,
    Math.max(1, Math.ceil(duration / intervalSeconds)),
    Math.max(1, Math.floor(lastFrameStart / intervalSeconds + 1e-6) + 1),
  );
  const cols = Math.min(10, frameCount);
  return {
    durationSeconds: duration,
    intervalSeconds,
    frameCount,
    cols,
    rows: Math.ceil(frameCount / cols),
    tileWidth: 160,
    tileHeight: 90,
  };
}

/**
 * One scrub tile: the first proxy frame at or after `seconds` (accurate input seek), with its
 * decoded time logged against the proxy's own clock (`-copyts`), scaled into the tile box.
 */
export function buildProxyScrubTileArgs(input: {
  readonly proxyPath: string;
  readonly seconds: number;
  readonly outputPath: string;
  readonly tileWidth: number;
  readonly tileHeight: number;
}): string[] {
  const w = String(input.tileWidth);
  const h = String(input.tileHeight);
  return [
    '-hide_banner',
    '-nostats',
    '-v',
    'info',
    '-nostdin',
    '-y',
    '-protocol_whitelist',
    'file',
    '-ss',
    input.seconds.toFixed(3),
    '-i',
    input.proxyPath,
    '-copyts',
    '-map',
    '0:v:0',
    '-vf',
    `showinfo,scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`,
    '-frames:v',
    '1',
    input.outputPath,
  ];
}

/** The decoded time of the first frame FFmpeg's `showinfo` logged, or null when none was. */
export function firstShowinfoTime(stderr: string): number | null {
  const match =
    /\[Parsed_showinfo_\d+ @ [^\]]+\] n:\s*\d+ pts:\s*-?\d+ pts_time:(-?[0-9.]+(?:e[-+]?\d+)?)/.exec(
      stderr,
    );
  return match?.[1] !== undefined ? Number(match[1]) : null;
}

/** All decoded frame times logged by FFmpeg's `showinfo`, in order. */
export function allShowinfoTimes(stderr: string): number[] {
  const re =
    /\[Parsed_showinfo_\d+ @ [^\]]+\] n:\s*\d+ pts:\s*-?\d+ pts_time:(-?[0-9.]+(?:e[-+]?\d+)?)/g;
  const times: number[] = [];
  for (let match = re.exec(stderr); match !== null; match = re.exec(stderr)) {
    if (match[1] !== undefined) times.push(Number(match[1]));
  }
  return times;
}

/**
 * True when a tile meant for `targetSeconds` shows the right frame: the first frame at or after
 * the target, so it lies less than one frame period after it.
 */
export function scrubTileTimeMatches(
  decodedSeconds: number | null,
  targetSeconds: number,
  frameRate: number,
): boolean {
  if (decodedSeconds === null || !Number.isFinite(decodedSeconds)) return false;
  const framePeriod = 1 / (frameRate > 0 ? frameRate : 30);
  return decodedSeconds >= targetSeconds - 0.0005 && decodedSeconds - targetSeconds < framePeriod;
}
const MAX_PROBE_OUTPUT_BYTES = 16 * 1024 * 1024;
/** Agent frame sheets; v2 verifies decoded frame timestamps, so v1 sheets are never reused. */
export const FRAME_SHEET_VERSION = 'frames-v2';
export const DEFAULT_PROXY_MAX_HEIGHT = 540;
export const DEFAULT_GOP_SECONDS = 0.5;
export const DEFAULT_CACHE_BUDGET_BYTES = STANDARD_CACHE_BUDGET_BYTES; // 512 MiB
export const DEFAULT_MIN_DISK_HEADROOM_BYTES = 128 * 1024 * 1024; // 128 MiB

/**
 * Conservative size estimate for the 540p short-GOP proxy, used to refuse early when a source is
 * very unlikely to fit. It is a heuristic: the one full-length drama episode measured produced
 * 265,602 bytes per second of source, and this is that figure plus 25 percent. It never replaces
 * the real output limit, which stays enforced while FFmpeg writes.
 */
export const PROXY_ESTIMATED_BYTES_PER_SECOND = 332_000;

export function estimateProxyBytes(durationSeconds: number): number {
  return Math.ceil(Math.max(0, durationSeconds) * PROXY_ESTIMATED_BYTES_PER_SECOND);
}

/** The stages a proxy build reports, in order. `ready` and failures are the manager's to add. */
export type ProxyBuildPhase = 'queued' | 'preparing' | 'generating' | 'verifying';
export const DEFAULT_LOW_PROFILE_CONCURRENCY = 1;
export const DEFAULT_MAX_QUEUED_JOBS = 8;

export const MEDIA_PROXY_ROUTE =
  /^\/api\/projects\/([A-Za-z0-9._-]{1,128})\/media\/([A-Za-z0-9._-]{1,128})\/proxy$/;
export const MEDIA_CONTACT_SHEET_ROUTE =
  /^\/api\/projects\/([A-Za-z0-9._-]{1,128})\/media\/([A-Za-z0-9._-]{1,128})\/contact-sheet$/;

export type VideoEncoderBackend =
  'h264_qsv' | 'h264_amf' | 'h264_nvenc' | 'h264_videotoolbox' | 'libx264';

export interface EncoderProbeResult {
  readonly encoder: VideoEncoderBackend;
  readonly hardware: boolean;
  readonly testedCandidates: readonly VideoEncoderBackend[];
}

export interface ProxyCacheKeyInput {
  readonly fingerprint: string;
  readonly profile: string;
  readonly algorithmVersion: string;
}

export interface ContactSheetMetadata {
  readonly key: string;
  readonly fingerprint: string;
  readonly intervalSeconds: number;
  readonly cols: number;
  readonly rows: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly frameCount: number;
  readonly durationSeconds: number;
  readonly imagePath: string;
}

/** Deterministic hex cache key from asset fingerprint, profile, and algorithm version. */
export function buildDerivedCacheKey(input: ProxyCacheKeyInput): string {
  return createHash('sha256')
    .update(`${input.algorithmVersion}\0${input.profile}\0${input.fingerprint}`)
    .digest('hex')
    .slice(0, 32);
}

/** Computes a ~0.5s GOP length in frames for the given frame rate (minimum 1). */
export function computeShortGopFrames(fps: number, gopSeconds = DEFAULT_GOP_SECONDS): number {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  return Math.max(1, Math.round(safeFps * gopSeconds));
}

function proxyVideoEncoderArgs(encoder: VideoEncoderBackend): string[] {
  switch (encoder) {
    case 'h264_nvenc':
      return [
        '-c:v',
        'h264_nvenc',
        '-preset',
        'p1',
        '-tune',
        'ull',
        '-rc',
        'constqp',
        '-qp',
        '26',
        '-bf',
        '0',
      ];
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '26', '-bf', '0'];
    case 'h264_amf':
      return [
        '-c:v',
        'h264_amf',
        '-quality',
        'speed',
        '-rc',
        'cqp',
        '-qp_i',
        '26',
        '-qp_p',
        '26',
        '-bf',
        '0',
      ];
    case 'h264_videotoolbox':
      return ['-c:v', 'h264_videotoolbox', '-q:v', '55', '-bf', '0'];
    case 'libx264':
      return [
        '-c:v',
        'libx264',
        '-preset',
        'superfast',
        '-tune',
        'fastdecode',
        '-crf',
        '24',
        '-bf',
        '0',
      ];
    default:
      return ['-c:v', encoder, '-bf', '0'];
  }
}

/** Computes even-dimension 540p short-side proxy target dimensions. */
function computeProxyDimensions(
  width: number,
  height: number,
  maxShortSide = DEFAULT_PROXY_MAX_HEIGHT,
): { readonly width: number; readonly height: number } {
  if (height > width) {
    const outW = Math.max(2, Math.floor(Math.min(maxShortSide, width) / 2) * 2);
    const outH = Math.max(2, Math.round((height * outW) / width / 2) * 2);
    return { width: outW, height: outH };
  }
  const outH = Math.max(2, Math.floor(Math.min(maxShortSide, height) / 2) * 2);
  const outW = Math.max(2, Math.round((width * outH) / height / 2) * 2);
  return { width: outW, height: outH };
}

/** Builds FFmpeg arguments for a 540p short-GOP H.264 editing proxy. */
export function buildProxyFfmpegArgs(input: {
  readonly sourcePath: string;
  readonly outputPath: string;
  readonly encoder: VideoEncoderBackend;
  readonly fps?: number | undefined;
  readonly maxHeight?: number | undefined;
  /**
   * Playback audio (ADR-M1-02). Absent or `legacy` keeps FFmpeg's default selection. A stream or
   * `none` maps only the first video stream and that audio stream, and turns off subtitle, data
   * and attachment streams, so a bitmap subtitle track can never fail the build.
   */
  readonly audio?: PlaybackAudio | undefined;
  /** Ask FFmpeg for machine-readable progress on stdout (`-progress pipe:1`). Off by default. */
  readonly progress?: boolean | undefined;
  /** Stream-copy audio when the source audio stream is already AAC. */
  readonly copyAudio?: boolean | undefined;
  /** Stream subset for parallel chunked proxy builds. */
  readonly mode?: 'both' | 'video' | 'audio' | undefined;
  /** Input-side seek and frame/duration bounds for chunked builds. */
  readonly seekSec?: number | undefined;
  readonly durationSec?: number | undefined;
  readonly maxFrames?: number | undefined;
  readonly videoTrackTimescale?: number | undefined;
  readonly threads?: number | undefined;
  /** When set with `h264_nvenc`, decodes and scales directly in CUDA VRAM (zero-copy). */
  readonly cudaZeroCopy?: { readonly width: number; readonly height: number } | undefined;
}): string[] {
  const mode = input.mode ?? 'both';
  const includeVideo = mode !== 'audio';
  const includeAudio = mode !== 'video';
  const useCudaZeroCopy =
    includeVideo && input.encoder === 'h264_nvenc' && input.cudaZeroCopy !== undefined;
  const gop = computeShortGopFrames(input.fps ?? 30);
  const maxHeight = input.maxHeight ?? DEFAULT_PROXY_MAX_HEIGHT;
  // "540p" is the short side, so upright and wide footage keep the same number of pixels.
  const side = String(maxHeight);
  const scaleFilter = useCudaZeroCopy
    ? `scale_cuda=${String(input.cudaZeroCopy!.width)}:${String(input.cudaZeroCopy!.height)}:interp_algo=bilinear:format=nv12`
    : `scale='if(gt(ih,iw),trunc(min(${side},iw)/2)*2,-2)':'if(gt(ih,iw),-2,min(${side},ih))'`;

  const encoderArgs = proxyVideoEncoderArgs(input.encoder);

  const audio = input.audio ?? { kind: 'legacy' as const };
  // Matroska stores AAC priming as a negative audio start (about -23 ms). FFmpeg then moves every
  // stream of the input forward by that much, and the encoder's frame-rate clock rounds the
  // video's first frame to the next frame, a whole frame late against the source and the sound.
  // Restarting the video clock at its own first frame keeps each frame on the source's timestamp.
  // The audio is left exactly as decoded, so it is never padded or stretched.
  const videoFilter = audio.kind === 'legacy' ? scaleFilter : `setpts=PTS-STARTPTS,${scaleFilter}`;

  const mapping: string[] = [];
  if (mode === 'video') {
    mapping.push('-map', '0:v:0', '-an', '-sn', '-dn', '-map_chapters', '-1');
  } else if (mode === 'audio') {
    if (audio.kind === 'stream') {
      mapping.push('-map', `0:${String(audio.streamIndex)}`);
    } else if (audio.kind === 'legacy') {
      mapping.push('-map', '0:a:0');
    }
    mapping.push('-vn', '-sn', '-dn', '-map_chapters', '-1');
  } else if (audio.kind !== 'legacy') {
    mapping.push(
      '-map',
      '0:v:0',
      ...(audio.kind === 'stream' ? ['-map', `0:${String(audio.streamIndex)}`] : ['-an']),
      '-sn',
      '-dn',
      '-map_chapters',
      '-1',
    );
  }

  const inputOpts: string[] = ['-protocol_whitelist', 'file'];
  if (useCudaZeroCopy) {
    inputOpts.push('-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda');
  }
  if (!includeVideo) inputOpts.push('-discard:v', 'all');
  if (!includeAudio) inputOpts.push('-discard:a', 'all');
  if (input.threads !== undefined && !useCudaZeroCopy) {
    inputOpts.push('-threads', String(input.threads));
  }
  if (input.seekSec !== undefined && input.seekSec > 0) {
    inputOpts.push('-ss', input.seekSec.toFixed(6));
  }
  if (input.durationSec !== undefined && input.durationSec > 0) {
    inputOpts.push('-t', input.durationSec.toFixed(6));
  }

  const outputOpts: string[] = [];
  if (input.threads !== undefined) outputOpts.push('-threads', String(input.threads));
  if (includeVideo) {
    if (!useCudaZeroCopy) {
      outputOpts.push('-sws_flags', 'fast_bilinear');
    }
    outputOpts.push('-vf', videoFilter);
    if (!useCudaZeroCopy) {
      outputOpts.push('-pix_fmt', 'yuv420p');
    }
    outputOpts.push(
      ...encoderArgs,
      '-g',
      String(gop),
      '-keyint_min',
      String(gop),
      '-sc_threshold',
      '0',
    );
    if (input.maxFrames !== undefined && input.maxFrames > 0) {
      outputOpts.push('-frames:v', String(input.maxFrames));
    }
    if (input.videoTrackTimescale !== undefined && input.videoTrackTimescale > 0) {
      outputOpts.push('-video_track_timescale', String(input.videoTrackTimescale));
    }
  }
  if (includeAudio && audio.kind !== 'none') {
    if (input.copyAudio) {
      outputOpts.push('-c:a', 'copy');
    } else {
      outputOpts.push('-c:a', 'aac', '-b:a', '128k');
    }
  }
  if (mode === 'both') {
    outputOpts.push('-movflags', '+faststart');
  }

  return [
    '-v',
    'error',
    '-nostdin',
    ...(input.progress ? ['-progress', 'pipe:1', '-nostats'] : []),
    '-y',
    ...inputOpts,
    '-i',
    input.sourcePath,
    ...mapping,
    ...outputOpts,
    '-f',
    'mp4',
    input.outputPath,
  ];
}

/**
 * Builds FFmpeg arguments for a low-resolution JPEG contact sheet. Tiles are either one frame
 * every `intervalSeconds` (editor scrubbing) or exactly the listed frame indices, in order
 * (agent shot candidates).
 */
export function buildContactSheetFfmpegArgs(input: {
  readonly sourcePath: string;
  readonly outputPath: string;
  readonly intervalSeconds?: number;
  readonly frameNumbers?: readonly number[];
  /** Log each selected frame's timestamp (FFmpeg `showinfo`) before it is scaled and tiled. */
  readonly logSelectedFrames?: boolean;
  readonly cols: number;
  readonly rows: number;
  readonly tileWidth?: number;
  readonly tileHeight?: number;
}): string[] {
  const tileWidth = input.tileWidth ?? 160;
  const tileHeight = input.tileHeight ?? 90;
  const sample = input.frameNumbers
    ? `select=${input.frameNumbers.map((n) => `eq(n\\,${String(Math.trunc(n))})`).join('+')}`
    : `fps=1/${String(Math.max(0.25, input.intervalSeconds ?? 1))}`;
  const filter = `${sample}${input.logSelectedFrames ? ',showinfo' : ''},scale=${String(tileWidth)}:${String(tileHeight)}:force_original_aspect_ratio=decrease,pad=${String(tileWidth)}:${String(tileHeight)}:(ow-iw)/2:(oh-ih)/2,tile=${String(input.cols)}x${String(input.rows)}`;

  return [
    // `showinfo` logs at info level; the banner and progress lines are left out.
    ...(input.logSelectedFrames ? ['-hide_banner', '-nostats', '-v', 'info'] : ['-v', 'error']),
    '-nostdin',
    '-y',
    '-i',
    input.sourcePath,
    '-vf',
    filter,
    // Selected frames keep their own timestamps instead of being duplicated to a constant rate.
    ...(input.frameNumbers ? ['-fps_mode', 'passthrough'] : []),
    '-frames:v',
    '1',
    '-q:v',
    '6',
    input.outputPath,
  ];
}

const SHOWINFO_FRAME_RE =
  /\[Parsed_showinfo_\d+ @ [^\]]+\] n:\s*\d+ pts:\s*-?\d+ pts_time:(-?[0-9.]+(?:e[-+]?\d+)?)/g;

/**
 * Checks FFmpeg `showinfo` output for a frame sheet: exactly one logged frame per requested
 * index, in order, each decoded within half a frame period of `index / rate`. Half a frame is
 * the rounding tolerance: any larger offset means a different frame than the legend states.
 * Throws `FRAME_TIME_MISMATCH` otherwise.
 */
export function assertSelectedFrameTimes(
  stderr: string,
  frameNumbers: readonly number[],
  rate: { readonly rateNumerator: number; readonly rateDenominator: number },
): void {
  const times = [...stderr.matchAll(SHOWINFO_FRAME_RE)].map((match) => Number(match[1]));
  const period = rate.rateDenominator / rate.rateNumerator;
  if (
    times.length !== frameNumbers.length ||
    times.some(
      (time, i) =>
        !Number.isFinite(time) || Math.abs(time - frameNumbers[i]! * period) >= period / 2,
    )
  ) {
    throw new Error('FRAME_TIME_MISMATCH');
  }
}

function runFfmpeg(
  args: readonly string[],
  options: {
    readonly ffmpegBin?: string | undefined;
    readonly timeoutMs?: number | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly maxOutputPath?: string | undefined;
    readonly maxOutputBytes?: number | undefined;
    /** Keep up to this many bytes of stderr and resolve with them (for `showinfo` output). */
    readonly captureStderrBytes?: number | undefined;
    /** Working directory, so filter arguments can name scratch files by relative name. */
    readonly cwd?: string | undefined;
    /** Called with the encoded duration in seconds from `-progress pipe:1` output. */
    readonly onProgressSeconds?: ((seconds: number) => void) | undefined;
  } = {},
): Promise<string> {
  const bin = options.ffmpegBin ?? resolveRuntimeTool('ffmpeg');
  const timeoutMs = options.timeoutMs ?? 120_000;
  return new Promise<string>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('FFmpeg job aborted'));
      return;
    }
    const child = spawn(bin, [...args], {
      stdio: ['ignore', options.onProgressSeconds ? 'pipe' : 'ignore', 'pipe'],
      ...(options.cwd ? { cwd: options.cwd } : {}),
    });
    if (options.onProgressSeconds) {
      const report = options.onProgressSeconds;
      let carry = '';
      child.stdout?.on('data', (chunk: Buffer) => {
        const lines = (carry + chunk.toString('utf8')).split('\n');
        carry = lines.pop() ?? '';
        for (const line of lines) {
          const match = /^out_time_us=(\d+)$/.exec(line.trim());
          if (match) report(Number(match[1]) / 1_000_000);
        }
      });
    }
    const stderrChunks: Buffer[] = [];
    const captured: Buffer[] = [];
    let capturedBytes = 0;
    let settled = false;
    let pendingError: Error | null = null;

    const cleanup = () => {
      clearTimeout(timer);
      if (sizeMonitor) clearInterval(sizeMonitor);
      options.signal?.removeEventListener('abort', onAbort);
    };

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve(Buffer.concat(captured).toString('utf8'));
    };

    const killAndWait = (err: Error) => {
      if (pendingError) return;
      pendingError = err;
      try {
        child.kill('SIGKILL');
      } catch {
        // Process may already have exited.
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        finish(err);
      }
    };

    const onAbort = () => killAndWait(new Error('FFmpeg job aborted'));
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => killAndWait(new Error('FFmpeg job timed out')), timeoutMs);

    const sizeMonitor =
      options.maxOutputPath && options.maxOutputBytes && options.maxOutputBytes > 0
        ? setInterval(() => {
            try {
              const stat = fs.statSync(options.maxOutputPath!);
              if (stat.size > options.maxOutputBytes!) {
                killAndWait(new Error('DERIVED_ARTIFACT_TOO_LARGE'));
              }
            } catch {
              // File may not exist yet.
            }
          }, 250)
        : null;

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrChunks.length < 16) stderrChunks.push(chunk);
      const room = (options.captureStderrBytes ?? 0) - capturedBytes;
      if (room > 0) {
        const kept = chunk.subarray(0, room);
        captured.push(kept);
        capturedBytes += kept.length;
      }
    });
    child.on('error', (err) => finish(pendingError ?? err));
    child.on('close', (code) => {
      if (pendingError) {
        finish(pendingError);
      } else if (code === 0) {
        finish();
      } else {
        const msg = Buffer.concat(stderrChunks).toString('utf8').trim();
        finish(new Error(`ffmpeg exited with code ${String(code)}${msg ? `: ${msg}` : ''}`));
      }
    });
  });
}

/**
 * Probes hardware H.264 encoders using a real short synthetic encode rather than capability lists.
 * Falls back deterministically to `libx264` when no hardware encoder succeeds.
 */
export async function probeH264Encoder(
  options: {
    readonly ffmpegBin?: string;
    readonly candidates?: readonly VideoEncoderBackend[];
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal | undefined;
  } = {},
): Promise<EncoderProbeResult> {
  const candidates: readonly VideoEncoderBackend[] =
    options.candidates ??
    (process.platform === 'darwin'
      ? ['h264_videotoolbox']
      : ['h264_nvenc', 'h264_qsv', 'h264_amf']);

  const tested: VideoEncoderBackend[] = [];
  for (const candidate of candidates) {
    if (options.signal?.aborted) {
      throw new Error('FFmpeg job aborted');
    }
    tested.push(candidate);
    try {
      await runFfmpeg(
        [
          '-v',
          'error',
          '-nostdin',
          '-f',
          'lavfi',
          '-i',
          'color=c=black:s=256x256:r=30:d=0.1',
          '-frames:v',
          '1',
          '-pix_fmt',
          'yuv420p',
          ...proxyVideoEncoderArgs(candidate),
          '-f',
          'null',
          '-',
        ],
        {
          ffmpegBin: options.ffmpegBin,
          timeoutMs: options.timeoutMs ?? 5000,
          signal: options.signal,
        },
      );
      return { encoder: candidate, hardware: candidate !== 'libx264', testedCandidates: tested };
    } catch (err) {
      if (options.signal?.aborted) throw err;
      // Candidate unsupported or failed; try next.
    }
  }

  return { encoder: 'libx264', hardware: false, testedCandidates: tested };
}

/**
 * Verifies that `filePath` matches `expectedSha256` (streaming, cancellable, fail-closed).
 * Malformed non-64-hex SHA-256 strings fail closed and return `false`.
 */
export async function verifyFileSha256(
  filePath: string,
  expectedSha256: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const normalized = expectedSha256.replace(/^sha256:/i, '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) return false;
  if (signal?.aborted) return false;
  return new Promise<boolean>((resolve) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 });
    const onAbort = () => {
      stream.destroy();
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', () => {
      signal?.removeEventListener('abort', onAbort);
      resolve(false);
    });
    stream.on('end', () => {
      signal?.removeEventListener('abort', onAbort);
      resolve(hash.digest('hex') === normalized);
    });
  });
}

/** Parses an ffprobe rational string like `"30000/1001"` into a positive number, or `null`. */
export function parseFpsRational(value: string | undefined): number | null {
  if (!value) return null;
  const parts = value.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && num > 0 && den > 0) return num / den;
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Asynchronously probes source video timing via ffprobe and applies an initial Phase 0
 * CFR screening heuristic (refuses >2% divergence between `r_frame_rate` and `avg_frame_rate`).
 * Cancellable via `signal` so it never blocks the Node.js event loop or server shutdown.
 */
export function assertSupportedSourceTiming(
  sourcePath: string,
  options: {
    readonly ffprobeBin?: string;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
  } = {},
): Promise<{
  readonly fps: number;
  readonly durationSeconds: number | null;
  readonly width?: number;
  readonly height?: number;
  readonly audioStreams?: readonly { readonly index: number; readonly codecName: string }[];
}> {
  const bin = options.ffprobeBin ?? resolveRuntimeTool('ffprobe');
  const timeoutMs = options.timeoutMs ?? 10_000;
  return new Promise<{
    readonly fps: number;
    readonly durationSeconds: number | null;
    readonly width?: number;
    readonly height?: number;
    readonly audioStreams?: readonly { readonly index: number; readonly codecName: string }[];
  }>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('FFprobe job aborted'));
      return;
    }
    const child = spawn(
      bin,
      [
        '-v',
        'error',
        '-show_entries',
        'stream=index,codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,start_time,duration',
        '-of',
        'json',
        sourcePath,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let settled = false;
    let pendingError: Error | null = null;

    const finish = (
      err?: Error,
      value?: {
        readonly fps: number;
        readonly durationSeconds: number | null;
        readonly width?: number;
        readonly height?: number;
        readonly audioStreams?: readonly { readonly index: number; readonly codecName: string }[];
      },
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(value!);
    };

    const killAndWait = (err: Error) => {
      if (pendingError) return;
      pendingError = err;
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited.
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        finish(err);
      }
    };

    const onAbort = () => killAndWait(new Error('FFprobe job aborted'));
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => killAndWait(new Error('SOURCE_TIMING_PROBE_FAILED')), timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_PROBE_OUTPUT_BYTES) {
        killAndWait(new Error('SOURCE_TIMING_PROBE_FAILED'));
        return;
      }
      stdoutChunks.push(chunk);
    });
    child.on('error', () => finish(pendingError ?? new Error('SOURCE_TIMING_PROBE_FAILED')));
    child.on('close', (code) => {
      if (pendingError) {
        finish(pendingError);
        return;
      }
      if (code !== 0) {
        finish(new Error('SOURCE_TIMING_PROBE_FAILED'));
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(stdoutChunks).toString('utf8')) as {
          streams?: {
            index?: number;
            codec_type?: string;
            codec_name?: string;
            width?: number;
            height?: number;
            r_frame_rate?: string;
            avg_frame_rate?: string;
            start_time?: string;
            duration?: string;
          }[];
        };
        const streams = parsed.streams ?? [];
        const stream = streams.find((s) => s.codec_type === 'video');
        const audioStreams = streams
          .filter((s) => s.codec_type === 'audio' && typeof s.index === 'number')
          .map((s) => ({ index: s.index!, codecName: s.codec_name ?? '' }));
        const rFps = parseFpsRational(stream?.r_frame_rate);
        const avgFps = parseFpsRational(stream?.avg_frame_rate);
        const startTime = stream?.start_time !== undefined ? Number(stream.start_time) : 0;
        const duration = stream?.duration !== undefined ? Number(stream.duration) : NaN;
        if (!rFps) {
          finish(new Error('SOURCE_TIMING_PROBE_FAILED'));
          return;
        }
        if (Number.isFinite(startTime) && Math.abs(startTime) > 0.05) {
          finish(new Error('UNSUPPORTED_NONZERO_START_TIME'));
          return;
        }
        if (avgFps && Math.abs(rFps - avgFps) / rFps > 0.02) {
          finish(new Error('UNSUPPORTED_VFR_TIMING'));
          return;
        }
        finish(undefined, {
          fps: avgFps ?? rFps,
          durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : null,
          ...(typeof stream?.width === 'number' && stream.width > 0 ? { width: stream.width } : {}),
          ...(typeof stream?.height === 'number' && stream.height > 0
            ? { height: stream.height }
            : {}),
          audioStreams,
        });
      } catch {
        finish(new Error('SOURCE_TIMING_PROBE_FAILED'));
      }
    });
  });
}

/**
 * A time limit that grows with the footage. A fixed limit refuses long or hard-to-decode sources
 * (a 96 s 1080x1920 HEVC episode takes 15-33 s to decode), which left them without any preview.
 * An unknown duration is treated as ten minutes.
 */
export function mediaJobTimeoutMs(baseMs: number, durationSeconds: number | null): number {
  const seconds = durationSeconds !== null && durationSeconds > 0 ? durationSeconds : 600;
  return baseMs + Math.ceil(seconds * 4000);
}

/**
 * Extracts video presentation timestamps (`pts_time`) asynchronously via ffprobe: from decoded
 * frames, or (`packets`) from the container alone, sorted into display order, without decoding.
 */
function probeVideoFramePts(
  filePath: string,
  options: {
    readonly ffprobeBin?: string;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
    readonly packets?: boolean;
  } = {},
): Promise<number[]> {
  const bin = options.ffprobeBin ?? resolveRuntimeTool('ffprobe');
  const timeoutMs = options.timeoutMs ?? 15_000;
  return new Promise<number[]>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('FFprobe job aborted'));
      return;
    }
    const child = spawn(
      bin,
      [
        '-v',
        'error',
        '-threads',
        '0',
        '-select_streams',
        'v:0',
        '-show_entries',
        options.packets ? 'packet=pts_time' : 'frame=pts_time',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let settled = false;
    let pendingError: Error | null = null;

    const finish = (err?: Error, values?: number[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(values!);
    };

    const killAndWait = (err: Error) => {
      if (pendingError) return;
      pendingError = err;
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited.
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        finish(err);
      }
    };

    const onAbort = () => killAndWait(new Error('FFprobe job aborted'));
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => killAndWait(new Error('PROXY_PTS_PROBE_FAILED')), timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_PROBE_OUTPUT_BYTES) {
        killAndWait(new Error('PROXY_PTS_PROBE_FAILED'));
        return;
      }
      stdoutChunks.push(chunk);
    });
    child.on('error', () => finish(pendingError ?? new Error('PROXY_PTS_PROBE_FAILED')));
    child.on('close', (code) => {
      if (pendingError) {
        finish(pendingError);
        return;
      }
      if (code !== 0) {
        finish(new Error('PROXY_PTS_PROBE_FAILED'));
        return;
      }
      const raw = Buffer.concat(stdoutChunks).toString('utf8').trim();
      if (!raw) {
        finish(new Error('PROXY_PTS_PROBE_FAILED'));
        return;
      }
      try {
        const pts = parseFramePtsOutput(raw);
        // Packets come in decode order; B-frames make that differ from display order.
        finish(undefined, options.packets ? pts.sort((a, b) => a - b) : pts);
      } catch (parseErr) {
        finish(parseErr instanceof Error ? parseErr : new Error('PROXY_PTS_PROBE_FAILED'));
      }
    });
  });
}

/**
 * Parses `ffprobe -show_entries frame=pts_time` output strictly, rejecting empty,
 * missing (`N/A`), or non-finite timestamps rather than silently filtering them.
 */
export function parseFramePtsOutput(raw: string): number[] {
  const trimmedRaw = raw.trim();
  if (!trimmedRaw) {
    throw new Error('PROXY_PTS_PROBE_FAILED');
  }
  const lines = trimmedRaw.split(/\r?\n/);
  const pts: number[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed === 'N/A') {
      throw new Error('PROXY_PTS_PROBE_FAILED');
    }
    const value = Number(trimmed);
    if (!Number.isFinite(value)) {
      throw new Error('PROXY_PTS_PROBE_FAILED');
    }
    pts.push(value);
  }
  return pts;
}

/** Compares two timestamp lists frame by frame; throws on a count mismatch or excess drift. */
function comparePts(
  sourcePts: readonly number[],
  proxyPts: readonly number[],
  maxAllowed: number,
): { readonly frameCount: number; readonly maxDriftSeconds: number } {
  if (sourcePts.length === 0 || proxyPts.length === 0) {
    throw new Error('PROXY_PTS_PROBE_FAILED');
  }
  if (sourcePts.length !== proxyPts.length) {
    throw new Error('PROXY_PTS_FRAME_COUNT_MISMATCH');
  }
  let maxDrift = 0;
  for (let i = 0; i < sourcePts.length; i += 1) {
    const drift = Math.abs(proxyPts[i]! - sourcePts[i]!);
    if (drift > maxDrift) maxDrift = drift;
    if (drift > maxAllowed) {
      throw new Error('PROXY_PTS_DRIFT');
    }
  }
  return { frameCount: sourcePts.length, maxDriftSeconds: maxDrift };
}

/**
 * Validates exact per-frame source-to-proxy presentation timestamp (PTS) equivalence.
 * Probes proxy and source sequentially (so no subprocess outlives a failure), requires
 * exact frame-count equality, and checks every frame's PTS drift (<= `maxDriftSeconds`,
 * default 0.025 s) before publishing a proxy.
 *
 * The proxy is always decoded. The source's container timestamps are tried first, because they
 * need no second decode of the original; unless they match every decoded proxy frame, the source
 * is decoded too and that comparison decides.
 */
export async function verifyFramePtsEquivalence(
  sourcePath: string,
  proxyPath: string,
  options: {
    readonly ffprobeBin?: string;
    readonly signal?: AbortSignal;
    readonly maxDriftSeconds?: number;
    readonly timeoutMs?: number;
  } = {},
): Promise<{ readonly frameCount: number; readonly maxDriftSeconds: number }> {
  const maxAllowed = options.maxDriftSeconds ?? 0.025;
  // Fast path: proxies are encoded with `-bf 0` (no B-frames), so container packet timestamps
  // match decoded frame timestamps 1:1 without decoding every frame of a long proxy.
  try {
    const [sourcePacketPts, proxyPacketPts] = await Promise.all([
      probeVideoFramePts(sourcePath, { ...options, packets: true }),
      probeVideoFramePts(proxyPath, { ...options, packets: true }),
    ]);
    return comparePts(sourcePacketPts, proxyPacketPts, maxAllowed);
  } catch (err) {
    if (options.signal?.aborted) throw err;
  }
  // Fallback: full decoded frame verification decides before rejecting.
  const proxyPts = await probeVideoFramePts(proxyPath, options);
  try {
    const containerPts = await probeVideoFramePts(sourcePath, { ...options, packets: true });
    return comparePts(containerPts, proxyPts, maxAllowed);
  } catch (err) {
    if (options.signal?.aborted) throw err;
  }
  return comparePts(await probeVideoFramePts(sourcePath, options), proxyPts, maxAllowed);
}

/** Checks that `dir` has at least `minBytes` of available disk headroom. */
export function assertDiskHeadroom(dir: string, minBytes: number): void {
  if (minBytes <= 0 || typeof fs.statfsSync !== 'function') return;
  try {
    const stat = fs.statfsSync(dir);
    const available = stat.bavail * stat.bsize;
    if (Number.isFinite(available) && available < minBytes) {
      throw new Error('INSUFFICIENT_DISK_SPACE');
    }
  } catch (err) {
    if (err instanceof Error && err.message === 'INSUFFICIENT_DISK_SPACE') throw err;
    // Ignore statfs errors on virtual filesystems.
  }
}

/**
 * Enforces a bounded disk budget inside an owned derived-media directory.
 * Deletes oldest files (by mtime) not in `activePaths` until total size <= `maxBytes`.
 */
export function enforceCacheBudget(
  cacheDir: string,
  maxBytes: number,
  activePaths: ReadonlySet<string> = new Set(),
): { readonly removedFiles: number; readonly remainingBytes: number } {
  if (!fs.existsSync(cacheDir)) return { removedFiles: 0, remainingBytes: 0 };
  const entries: { fullPath: string; size: number; mtimeMs: number }[] = [];
  let totalBytes = 0;

  for (const name of fs.readdirSync(cacheDir)) {
    // Only manage Kator-owned derived artifacts; skip subdirectories.
    if (!name.startsWith('kator-')) continue;
    const fullPath = path.join(cacheDir, name);
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
      totalBytes += stat.size;
      entries.push({ fullPath, size: stat.size, mtimeMs: stat.mtimeMs });
    } catch {
      // Ignore vanished files.
    }
  }

  if (totalBytes <= maxBytes) return { removedFiles: 0, remainingBytes: totalBytes };

  entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let removedFiles = 0;
  for (const entry of entries) {
    if (totalBytes <= maxBytes) break;
    if (activePaths.has(entry.fullPath)) continue;
    try {
      fs.unlinkSync(entry.fullPath);
      totalBytes -= entry.size;
      removedFiles += 1;
    } catch {
      // Ignore locked files.
    }
  }

  return { removedFiles, remainingBytes: totalBytes };
}

export interface TitleEntranceInput {
  readonly templateId: TemplateId;
  readonly props: TemplateProps;
  readonly width: number;
  readonly height: number;
  /** The title's own duration, which limits how long its entrance may take. */
  readonly durationSeconds: number;
  readonly fps: number;
  /** A shape that is placed or grows: only this part of the stage, drawn larger. */
  readonly detail?: { readonly window: PixelRect; readonly scale: number };
  readonly signal?: AbortSignal;
}

function titleEntranceKey(layout: FreeTitleLayout, input: TitleEntranceInput): string {
  return buildDerivedCacheKey({
    fingerprint: freeTitleFingerprint(layout, input, {
      motion: input.props.motion,
      durationSeconds: input.durationSeconds,
      fps: input.fps,
    }),
    profile: `title-${String(input.width)}x${String(input.height)}`,
    algorithmVersion: FREE_TITLE_RENDERER_VERSION,
  });
}

export class MediaProxyManager {
  /** The cache profile in effect and, if the extended one was refused, why. */
  readonly cacheConfig: MediaCacheConfig;
  readonly #cacheDir: string;
  readonly #earlyEstimate: boolean;
  readonly #maxBudgetBytes: number;
  readonly #minHeadroomBytes: number;
  readonly #maxConcurrentJobs: number;
  readonly #maxQueuedJobs: number;
  readonly #ffmpegBin: string;

  #running = 0;
  readonly #waiting: {
    readonly resolve: () => void;
    readonly reject: (err: Error) => void;
    readonly cleanup: () => void;
  }[] = [];
  readonly #inflight = new Map<
    string,
    {
      readonly promise: Promise<string>;
      readonly aborter: AbortController;
      activeConsumers: number;
    }
  >();
  readonly #leaseCounts = new Map<string, number>();
  readonly #activeControllers = new Set<AbortController>();
  readonly #activeJobPromises = new Set<Promise<unknown>>();
  #probePromise: Promise<EncoderProbeResult> | null = null;

  constructor(options: {
    readonly cacheDir: string;
    readonly maxBudgetBytes?: number;
    readonly minHeadroomBytes?: number;
    readonly maxConcurrentJobs?: number;
    readonly maxQueuedJobs?: number;
    readonly ffmpegBin?: string;
    /** How the cache was chosen, for reporting. Defaults to the standard profile. */
    readonly cacheConfig?: MediaCacheConfig;
    /**
     * Refuse early on the size estimate (default). Turning it off leaves only the real output
     * limit, which is how that limit is exercised in tests; production keeps it on.
     */
    readonly earlyCapacityEstimate?: boolean;
  }) {
    this.#earlyEstimate = options.earlyCapacityEstimate ?? true;
    this.cacheConfig = options.cacheConfig ?? {
      requestedProfile: 'standard',
      profile: 'standard',
      cacheDir: options.cacheDir,
      maxBudgetBytes: options.maxBudgetBytes ?? DEFAULT_CACHE_BUDGET_BYTES,
    };
    this.#cacheDir = options.cacheDir;
    this.#maxBudgetBytes = options.maxBudgetBytes ?? DEFAULT_CACHE_BUDGET_BYTES;
    this.#minHeadroomBytes = options.minHeadroomBytes ?? DEFAULT_MIN_DISK_HEADROOM_BYTES;
    this.#maxConcurrentJobs = Math.max(
      1,
      options.maxConcurrentJobs ?? DEFAULT_LOW_PROFILE_CONCURRENCY,
    );
    this.#maxQueuedJobs = Math.max(1, options.maxQueuedJobs ?? DEFAULT_MAX_QUEUED_JOBS);
    this.#ffmpegBin = options.ffmpegBin ?? resolveRuntimeTool('ffmpeg');
    fs.mkdirSync(this.#cacheDir, { recursive: true });
  }

  /** Acquires a reference-counted lease protecting an in-use derived file from cache eviction. */
  acquireLease(filePath: string): () => void {
    this.#leaseCounts.set(filePath, (this.#leaseCounts.get(filePath) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = (this.#leaseCounts.get(filePath) ?? 1) - 1;
      if (next <= 0) {
        this.#leaseCounts.delete(filePath);
        // Reconcile cache budget once the last lease on a file is released.
        enforceCacheBudget(this.#cacheDir, this.#maxBudgetBytes, this.#leasedPathSet());
      } else {
        this.#leaseCounts.set(filePath, next);
      }
    };
  }

  #leasedPathSet(): ReadonlySet<string> {
    return new Set(this.#leaseCounts.keys());
  }

  leasedPaths(): ReadonlySet<string> {
    return this.#leasedPathSet();
  }

  /** Returns the current active lease count for `filePath` (used by lifecycle/eviction tests). */
  activeLeaseCount(filePath: string): number {
    return this.#leaseCounts.get(filePath) ?? 0;
  }

  /** Cancels all active and queued background media jobs (e.g. on server shutdown). */
  cancelAll(): void {
    for (const ac of this.#activeControllers) {
      ac.abort();
    }
    this.#activeControllers.clear();
    while (this.#waiting.length > 0) {
      this.#waiting.shift()?.reject(new Error('FFmpeg job cancelled'));
    }
  }

  /** Cancels all active/queued jobs and awaits confirmed subprocess termination. */
  async cancelAllAndWait(): Promise<void> {
    const pending = [...this.#activeJobPromises];
    this.cancelAll();
    if (pending.length > 0) {
      await Promise.allSettled(pending);
    }
  }

  getEncoder(signal?: AbortSignal): Promise<EncoderProbeResult> {
    if (!this.#probePromise) {
      this.#probePromise = probeH264Encoder({ ffmpegBin: this.#ffmpegBin, signal }).catch((err) => {
        this.#probePromise = null;
        throw err;
      });
    }
    return this.#probePromise;
  }

  async #withSlot<T>(
    task: (signal: AbortSignal) => Promise<T>,
    externalSignal: AbortSignal | undefined,
    kind: MediaJobKind,
  ): Promise<T> {
    if (externalSignal?.aborted) {
      throw new Error('FFmpeg job aborted');
    }
    if (this.#running >= this.#maxConcurrentJobs) {
      if (this.#waiting.length >= this.#maxQueuedJobs) {
        throw new Error('MEDIA_JOB_QUEUE_FULL');
      }
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const idx = this.#waiting.indexOf(waiter);
          if (idx >= 0) this.#waiting.splice(idx, 1);
          waiter.cleanup();
          reject(new Error('FFmpeg job aborted'));
        };
        const waiter = {
          resolve: () => {
            waiter.cleanup();
            resolve();
          },
          reject: (err: Error) => {
            waiter.cleanup();
            reject(err);
          },
          cleanup: () => {
            externalSignal?.removeEventListener('abort', onAbort);
          },
        };
        externalSignal?.addEventListener('abort', onAbort, { once: true });
        this.#waiting.push(waiter);
      });
    }
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    this.#activeControllers.add(controller);
    this.#running += 1;
    const jobPromise = withSharedMediaJobSlot(() => task(controller.signal), {
      maxQueued: this.#maxQueuedJobs,
      signal: controller.signal,
      kind,
    });
    this.#activeJobPromises.add(jobPromise);
    try {
      return await jobPromise;
    } finally {
      this.#activeJobPromises.delete(jobPromise);
      this.#activeControllers.delete(controller);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      this.#running -= 1;
      this.#waiting.shift()?.resolve();
    }
  }

  #interactiveTail: Promise<unknown> = Promise.resolve();

  /** Runs interactive jobs one at a time, beside the background slot rather than in its queue. */
  async #withInteractiveSlot<T>(
    task: (signal: AbortSignal) => Promise<T>,
    externalSignal?: AbortSignal,
  ): Promise<T> {
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (externalSignal?.aborted) controller.abort();
    else externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    this.#activeControllers.add(controller);
    const run = () => {
      if (controller.signal.aborted) throw new Error('FFmpeg job aborted');
      return task(controller.signal);
    };
    const job = this.#interactiveTail.then(run, run);
    this.#interactiveTail = job.catch(() => undefined);
    this.#activeJobPromises.add(job);
    try {
      return await job;
    } finally {
      this.#activeJobPromises.delete(job);
      this.#activeControllers.delete(controller);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  #leasedBytes(): number {
    let total = 0;
    for (const filePath of this.#leaseCounts.keys()) {
      try {
        const stat = fs.statSync(filePath);
        if (stat.isFile()) total += stat.size;
      } catch {
        // Ignore non-existent leased target paths.
      }
    }
    return total;
  }

  async #waitForSettledOrAbort(
    promise: Promise<unknown>,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    if (!signal) {
      await promise.catch(() => undefined);
      return;
    }
    if (signal.aborted) throw new Error('FFmpeg job aborted');
    await new Promise<void>((resolve, reject) => {
      let done = false;
      const onAbort = () => {
        if (done) return;
        done = true;
        reject(new Error('FFmpeg job aborted'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      const settle = () => {
        if (done) return;
        done = true;
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      promise.then(settle, settle);
    });
  }

  #awaitInflight(
    flight: {
      readonly promise: Promise<string>;
      readonly aborter: AbortController;
      activeConsumers: number;
    },
    signal: AbortSignal | undefined,
  ): Promise<string> {
    flight.activeConsumers += 1;
    if (!signal) {
      return flight.promise.finally(() => {
        flight.activeConsumers = Math.max(0, flight.activeConsumers - 1);
      });
    }
    if (signal.aborted) {
      flight.activeConsumers -= 1;
      if (flight.activeConsumers === 0) {
        flight.aborter.abort();
      }
      return Promise.reject(new Error('FFmpeg job aborted'));
    }
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      let abortedByCaller = false;
      const onAbort = () => {
        if (settled || abortedByCaller) return;
        abortedByCaller = true;
        flight.activeConsumers = Math.max(0, flight.activeConsumers - 1);
        if (flight.activeConsumers === 0) {
          // Last consumer: abort the shared build and wait for FFmpeg/temp/slot cleanup before settling.
          flight.aborter.abort();
          return;
        }
        settled = true;
        reject(new Error('FFmpeg job aborted'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      flight.promise.then(
        (result) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          if (!abortedByCaller) {
            flight.activeConsumers = Math.max(0, flight.activeConsumers - 1);
            resolve(result);
          } else {
            reject(new Error('FFmpeg job aborted'));
          }
        },
        (err) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          if (!abortedByCaller) {
            flight.activeConsumers = Math.max(0, flight.activeConsumers - 1);
          }
          reject(err);
        },
      );
    });
  }

  /**
   * Shared derived-media generation lifecycle for both proxies and contact sheets:
   * 1. Check disk headroom and remaining aggregate cache budget (after leased files)
   * 2. Verify original SHA-256 (fail-closed, cancellable)
   * 3. Run generator into a `.tmp` file with active size monitoring & cancellation
   * 4. Validate output size <= remaining aggregate capacity
   * 5. Publish atomically via `renameSync` and reconcile cache budget
   */
  async #generateDerivedAtomically(input: {
    readonly finalPath: string;
    readonly tmpPrefix: string;
    readonly ext: string;
    readonly sourcePath: string;
    readonly fingerprint: string;
    readonly signal?: AbortSignal | undefined;
    /** What the job is for, so a queued preview can say what it is waiting behind. */
    readonly kind: MediaJobKind;
    /**
     * `source` (default) re-checks the original's SHA-256 before generating. `leased-proxy` is for
     * work read only from a verified preview proxy the caller holds a lease on: the proxy was
     * checked against the original's timing and frames when it was published, so the original is
     * not hashed again.
     */
    readonly integrity?: 'source' | 'leased-proxy';
    /** Quick work a person is waiting for; it must not queue behind a long proxy job. */
    readonly interactive?: boolean;
    /** `queued` before a job slot is held, `preparing` once it is (disk, capacity and original checks). */
    readonly onPhase?: ((phase: ProxyBuildPhase) => void) | undefined;
    readonly produce: (
      tmpPath: string,
      jobSignal: AbortSignal,
      remainingCapacityBytes: number,
    ) => Promise<void>;
  }): Promise<string> {
    if (fs.existsSync(input.finalPath)) return input.finalPath;
    if (input.signal?.aborted) throw new Error('FFmpeg job aborted');
    const existing = this.#inflight.get(input.finalPath);
    if (existing) {
      if (existing.aborter.signal.aborted) {
        // The previous build's last consumer already abandoned it; wait for cleanup before retrying.
        await this.#waitForSettledOrAbort(existing.promise, input.signal);
        return this.#generateDerivedAtomically(input);
      }
      return this.#awaitInflight(existing, input.signal);
    }

    const aborter = new AbortController();
    const produce = async (jobSignal: AbortSignal): Promise<string> => {
      if (fs.existsSync(input.finalPath)) return input.finalPath;
      input.onPhase?.('preparing');
      assertDiskHeadroom(this.#cacheDir, this.#minHeadroomBytes);
      const remainingCapacity = this.#maxBudgetBytes - this.#leasedBytes();
      if (remainingCapacity <= 0) {
        throw new Error('INSUFFICIENT_CACHE_BUDGET');
      }
      if (input.integrity === 'leased-proxy') {
        if (!fs.existsSync(input.sourcePath)) throw new Error('PREVIEW_PROXY_NOT_READY');
      } else {
        const intact = await verifyFileSha256(input.sourcePath, input.fingerprint, jobSignal);
        if (jobSignal.aborted) throw new Error('FFmpeg job aborted');
        if (!intact) throw new Error('ORIGINAL_MEDIA_CHANGED');
      }

      const tmpPath = path.join(
        this.#cacheDir,
        `${input.tmpPrefix}.tmp.${String(process.pid)}.${randomBytes(4).toString('hex')}.${input.ext}`,
      );
      const releaseFinal = this.acquireLease(input.finalPath);
      const releaseTmp = this.acquireLease(tmpPath);
      try {
        await input.produce(tmpPath, jobSignal, remainingCapacity);
        const outSize = fs.statSync(tmpPath).size;
        if (outSize > remainingCapacity) {
          throw new Error('DERIVED_ARTIFACT_TOO_LARGE');
        }
        fs.renameSync(tmpPath, input.finalPath);
        enforceCacheBudget(this.#cacheDir, this.#maxBudgetBytes, this.#leasedPathSet());
        return input.finalPath;
      } catch (err) {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // Ignore cleanup errors.
        }
        throw err;
      } finally {
        releaseTmp();
        releaseFinal();
      }
    };
    input.onPhase?.('queued');
    const promise = (
      input.interactive
        ? this.#withInteractiveSlot(produce, aborter.signal)
        : this.#withSlot(produce, aborter.signal, input.kind)
    ).finally(() => {
      this.#inflight.delete(input.finalPath);
    });

    const flight = { promise, aborter, activeConsumers: 0 };
    this.#inflight.set(input.finalPath, flight);
    return this.#awaitInflight(flight, input.signal);
  }

  /** The cache path of this proxy, whether or not it has been built yet. */
  proxyPath(input: {
    readonly fingerprint: string;
    readonly fps?: number | undefined;
    readonly audio?: PlaybackAudio | undefined;
  }): string {
    const gop = computeShortGopFrames(input.fps ?? 30);
    const key = buildDerivedCacheKey({
      fingerprint: input.fingerprint,
      profile: `540p-h264-g${String(gop)}${audioKeySuffix(input.audio ?? { kind: 'legacy' })}`,
      algorithmVersion: PROXY_ALGORITHM_VERSION,
    });
    return path.join(this.#cacheDir, `kator-proxy-${key}.mp4`);
  }

  /** The built proxy's path, or null while it does not exist. Never starts a build. */
  peekProxy(input: Parameters<MediaProxyManager['proxyPath']>[0]): string | null {
    const filePath = this.proxyPath(input);
    return fs.existsSync(filePath) ? filePath : null;
  }

  /**
   * Leases a proxy that is already built, or returns null when it is not (or no longer) on disk.
   * It never builds. The lease is taken before the existence check, so the file cannot be evicted
   * between the check and serving it.
   */
  leaseReadyProxy(
    input: Parameters<MediaProxyManager['proxyPath']>[0],
  ): { readonly filePath: string; readonly releaseLease: () => void } | null {
    const filePath = this.proxyPath(input);
    const releaseLease = this.acquireLease(filePath);
    if (fs.existsSync(filePath)) return { filePath, releaseLease };
    releaseLease();
    return null;
  }

  /** What this manager's cache can hold: the budget, and where it lives. */
  get cacheBudgetBytes(): number {
    return this.#maxBudgetBytes;
  }

  /**
   * Refuses early when a proxy of this source is likely not to fit the cache budget or the free
   * disk space. The estimate is a conservative heuristic; the real limit is still enforced while
   * FFmpeg writes.
   */
  #assertEstimateFits(
    durationSeconds: number,
    capacityBytes: number = this.#maxBudgetBytes - this.#leasedBytes(),
  ): void {
    if (!this.#earlyEstimate) return;
    const estimate = estimateProxyBytes(durationSeconds);
    if (estimate > capacityBytes) throw new Error('PROXY_ESTIMATE_EXCEEDS_CAPACITY');
    assertDiskHeadroom(this.#cacheDir, this.#minHeadroomBytes + estimate);
  }

  /**
   * Returns the path to a 540p short-GOP proxy, generating it atomically if not yet cached.
   * Cancelled or failed jobs wait for FFmpeg termination, clean up temp files, and never publish partial output.
   */
  async ensureProxy(input: {
    readonly sourcePath: string;
    readonly fingerprint: string;
    readonly fps?: number | undefined;
    readonly forceSoftware?: boolean;
    readonly signal?: AbortSignal;
    /** The audio the proxy carries; part of the cache key so another choice builds another file. */
    readonly audio?: PlaybackAudio | undefined;
    /** The source's recorded duration, for refusing early before anything is queued. */
    readonly durationHintSeconds?: number | undefined;
    /** Build stages as they happen. Only the caller that starts a build is told. */
    readonly onPhase?: ((phase: ProxyBuildPhase) => void) | undefined;
    /** Fraction of the source encoded so far, from FFmpeg's own progress output. */
    readonly onProgress?: ((fraction: number) => void) | undefined;
  }): Promise<string> {
    const finalPath = this.proxyPath(input);
    if (!fs.existsSync(finalPath) && input.durationHintSeconds !== undefined) {
      this.#assertEstimateFits(input.durationHintSeconds);
    }
    const key = path.basename(finalPath, '.mp4').replace('kator-proxy-', '');
    return this.#generateDerivedAtomically({
      finalPath,
      tmpPrefix: `kator-proxy-${key}`,
      ext: 'mp4',
      kind: 'preview',
      sourcePath: input.sourcePath,
      fingerprint: input.fingerprint,
      signal: input.signal,
      onPhase: input.onPhase,
      produce: async (tmpPath, jobSignal, remainingCapacityBytes) => {
        const [timing, probedEncoder] = await Promise.all([
          assertSupportedSourceTiming(input.sourcePath, { signal: jobSignal }),
          input.forceSoftware
            ? Promise.resolve<EncoderProbeResult>({
                encoder: 'libx264',
                hardware: false,
                testedCandidates: [],
              })
            : this.getEncoder(jobSignal),
        ]);
        // A Matroska video stream states no duration of its own, so the recorded one stands in for
        // the estimate, the time limit and the progress fraction.
        const duration = timing.durationSeconds ?? input.durationHintSeconds ?? null;
        if (duration !== null) {
          // Refuse before spending minutes on an artifact that cannot fit.
          this.#assertEstimateFits(duration, remainingCapacityBytes);
        }
        const encodeTimeoutMs = mediaJobTimeoutMs(120_000, duration);
        const onProgressSeconds =
          input.onProgress && duration !== null && duration > 0
            ? (seconds: number) =>
                input.onProgress?.(Math.min(0.999, Math.max(0, seconds / duration)))
            : undefined;
        input.onPhase?.('generating');
        const effectiveFps = input.fps ?? timing.fps;
        const encoder: VideoEncoderBackend = probedEncoder.encoder;
        const audioStreams = timing.audioStreams ?? [];
        const audioChoice = input.audio;
        const selectedAudio =
          audioChoice?.kind === 'none'
            ? undefined
            : audioChoice?.kind === 'stream'
              ? audioStreams.find((s) => s.index === audioChoice.streamIndex)
              : audioStreams[0];
        const hasAudio = selectedAudio !== undefined;
        const copyAudio = selectedAudio?.codecName === 'aac';

        const cudaZeroCopy =
          encoder === 'h264_nvenc' && timing.width && timing.height
            ? computeProxyDimensions(timing.width, timing.height)
            : undefined;

        const runSinglePass = async (
          enc: VideoEncoderBackend,
          cuda?: { readonly width: number; readonly height: number },
        ) => {
          const args = buildProxyFfmpegArgs({
            sourcePath: input.sourcePath,
            outputPath: tmpPath,
            encoder: enc,
            fps: effectiveFps,
            audio: input.audio,
            copyAudio,
            progress: onProgressSeconds !== undefined,
            cudaZeroCopy: cuda,
          });
          await runFfmpeg(args, {
            ffmpegBin: this.#ffmpegBin,
            signal: jobSignal,
            timeoutMs: encodeTimeoutMs,
            maxOutputPath: tmpPath,
            maxOutputBytes: remainingCapacityBytes,
            onProgressSeconds,
          });
        };

        const resolveProxyChunks = (): number => {
          const raw = (process.env['KATOR_PROXY_CHUNKS'] ?? 'auto').trim().toLowerCase();
          if (raw === '1' || raw === 'off' || raw === 'false') return 1;
          if (duration === null || duration < 20) return 1;
          if (Math.abs(effectiveFps - Math.round(effectiveFps)) > 1e-3) return 1;
          const cores = os.availableParallelism();
          if (cores < 4) return 1;
          if (raw !== 'auto') {
            const parsed = Number.parseInt(raw, 10);
            if (Number.isInteger(parsed) && parsed >= 2) return Math.min(6, parsed);
            return 1;
          }
          // Zero-copy CUDA saturates NVDEC + scale_cuda + NVENC fastest in a single uncontended
          // pipeline; CPU libx264 scales across cores with 2-4 parallel chunks.
          if (cudaZeroCopy) return 1;
          return encoder === 'libx264' ? Math.min(4, Math.max(2, Math.floor((cores - 2) / 2))) : 2;
        };

        const runChunkedProxy = async (
          enc: VideoEncoderBackend,
          chunkCount: number,
          cuda?: { readonly width: number; readonly height: number },
        ) => {
          const intFps = Math.round(effectiveFps);
          const totalFrames = Math.round((duration ?? 0) * intFps);
          if (totalFrames < chunkCount * 4) {
            await runSinglePass(enc, cuda);
            return;
          }
          const chunkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-proxy-chunks-'));
          try {
            const framesPerChunk = Math.floor(totalFrames / chunkCount);
            const timescale = intFps < 1000 ? intFps * 1000 : intFps;
            const perChunkThreads = Math.max(
              2,
              Math.floor((os.availableParallelism() - 2) / chunkCount),
            );
            const chunkSecDone = new Array<number>(chunkCount).fill(0);
            const chunkPaths: string[] = [];
            const tasks: Promise<unknown>[] = [];

            for (let k = 0; k < chunkCount; k += 1) {
              const f0 = k * framesPerChunk;
              const f1 = k === chunkCount - 1 ? totalFrames : (k + 1) * framesPerChunk;
              const chunkFrames = f1 - f0;
              const offsetSec = f0 / intFps;
              const chunkDurSec = chunkFrames / intFps;
              const chunkPath = path.join(chunkDir, `chunk-${String(k)}.mp4`);
              chunkPaths.push(chunkPath);
              const idx = k;
              const chunkArgs = buildProxyFfmpegArgs({
                sourcePath: input.sourcePath,
                outputPath: chunkPath,
                encoder: enc,
                fps: intFps,
                audio: input.audio,
                mode: 'video',
                seekSec: offsetSec,
                durationSec: chunkDurSec + 0.2,
                maxFrames: chunkFrames,
                videoTrackTimescale: timescale,
                threads: perChunkThreads,
                progress: onProgressSeconds !== undefined,
                cudaZeroCopy: cuda,
              });
              tasks.push(
                runFfmpeg(chunkArgs, {
                  ffmpegBin: this.#ffmpegBin,
                  signal: jobSignal,
                  timeoutMs: encodeTimeoutMs,
                  onProgressSeconds: onProgressSeconds
                    ? (s) => {
                        chunkSecDone[idx] = Math.min(chunkDurSec, s);
                        const sum = chunkSecDone.reduce((a, b) => a + b, 0);
                        onProgressSeconds(sum);
                      }
                    : undefined,
                }),
              );
            }

            const audioPath = path.join(chunkDir, 'audio.m4a');
            if (hasAudio) {
              const audioArgs = buildProxyFfmpegArgs({
                sourcePath: input.sourcePath,
                outputPath: audioPath,
                encoder: enc,
                fps: intFps,
                audio: input.audio,
                copyAudio,
                mode: 'audio',
                threads: 2,
              });
              tasks.push(
                runFfmpeg(audioArgs, {
                  ffmpegBin: this.#ffmpegBin,
                  signal: jobSignal,
                  timeoutMs: encodeTimeoutMs,
                }),
              );
            }

            await Promise.all(tasks);

            const listPath = path.join(chunkDir, 'concat.txt');
            const listContent = chunkPaths
              .map((p) => `file '${p.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`)
              .join('\n');
            fs.writeFileSync(listPath, `${listContent}\n`, 'utf8');

            // FFmpeg restarts each input at zero, so a late sound needs its delay put back.
            const delayMs = input.audio?.kind === 'stream' ? (input.audio.delayMs ?? 0) : 0;
            const audioOffset = delayMs > 0 ? ['-itsoffset', (delayMs / 1000).toFixed(3)] : [];
            const stitchArgs = [
              '-v',
              'error',
              '-nostdin',
              '-y',
              '-f',
              'concat',
              '-safe',
              '0',
              '-i',
              listPath,
              ...(hasAudio
                ? [...audioOffset, '-i', audioPath, '-map', '0:v:0', '-map', '1:a:0']
                : ['-map', '0:v:0']),
              '-c',
              'copy',
              '-movflags',
              '+faststart',
              '-f',
              'mp4',
              tmpPath,
            ];
            await runFfmpeg(stitchArgs, {
              ffmpegBin: this.#ffmpegBin,
              signal: jobSignal,
              timeoutMs: encodeTimeoutMs,
              maxOutputPath: tmpPath,
              maxOutputBytes: remainingCapacityBytes,
            });
          } finally {
            fs.rmSync(chunkDir, { recursive: true, force: true });
          }
        };

        const proxyChunks = resolveProxyChunks();
        const runPreferred = async (
          enc: VideoEncoderBackend,
          chunks: number,
          cuda?: { readonly width: number; readonly height: number },
        ) => {
          if (chunks > 1) {
            await runChunkedProxy(enc, chunks, cuda);
          } else {
            await runSinglePass(enc, cuda);
          }
        };
        try {
          await runPreferred(encoder, proxyChunks, cudaZeroCopy);
        } catch (err) {
          if (jobSignal.aborted) throw err;
          try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
          } catch {
            // Ignore cleanup errors before fallback.
          }
          if (cudaZeroCopy) {
            // CUDA decode/scale_cuda failed (e.g. unsupported pixel format/codec): fall back to
            // CPU-decode hardware encode before software libx264.
            try {
              await runPreferred(encoder, proxyChunks, undefined);
            } catch (hwErr) {
              if (jobSignal.aborted) throw hwErr;
              try {
                if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
              } catch {
                // Ignore cleanup errors before fallback.
              }
              await runSinglePass('libx264');
            }
          } else if (encoder !== 'libx264' || proxyChunks > 1) {
            await runSinglePass('libx264');
          } else {
            throw err;
          }
        }
        // Validate output proxy timing and per-frame PTS equivalence in parallel before publish.
        input.onPhase?.('verifying');
        const [proxyTiming] = await Promise.all([
          assertSupportedSourceTiming(tmpPath, { signal: jobSignal }),
          verifyFramePtsEquivalence(input.sourcePath, tmpPath, {
            signal: jobSignal,
            timeoutMs: mediaJobTimeoutMs(15_000, timing.durationSeconds),
          }),
        ]);
        if (
          timing.durationSeconds !== null &&
          proxyTiming.durationSeconds !== null &&
          Math.abs(proxyTiming.durationSeconds - timing.durationSeconds) > 0.1
        ) {
          throw new Error('PROXY_TIMING_MISMATCH');
        }
      },
    });
  }

  /**
   * Generates or reuses a 540p proxy and atomically transfers a caller lease before the
   * generation lease is released, preventing cache eviction before HTTP streaming starts.
   */
  async ensureProxyWithLease(input: {
    readonly sourcePath: string;
    readonly fingerprint: string;
    readonly fps?: number;
    readonly forceSoftware?: boolean;
    readonly signal?: AbortSignal;
    readonly audio?: PlaybackAudio;
  }): Promise<{ readonly filePath: string; readonly releaseLease: () => void }> {
    const gop = computeShortGopFrames(input.fps ?? 30);
    const key = buildDerivedCacheKey({
      fingerprint: input.fingerprint,
      profile: `540p-h264-g${String(gop)}${audioKeySuffix(input.audio ?? { kind: 'legacy' })}`,
      algorithmVersion: PROXY_ALGORITHM_VERSION,
    });
    const expectedPath = path.join(this.#cacheDir, `kator-proxy-${key}.mp4`);
    // Acquire caller lease BEFORE generation finishes so there is zero eviction window.
    const releaseLease = this.acquireLease(expectedPath);
    try {
      const filePath = await this.ensureProxy(input);
      return { filePath, releaseLease };
    } catch (err) {
      releaseLease();
      throw err;
    }
  }

  /**
   * Generates or returns a cached low-resolution JPEG contact sheet for fast-drag scrubbing.
   */
  async ensureContactSheet(input: {
    readonly sourcePath: string;
    readonly fingerprint: string;
    readonly durationSeconds: number;
    readonly signal?: AbortSignal;
  }): Promise<ContactSheetMetadata> {
    const {
      durationSeconds: duration,
      intervalSeconds,
      frameCount,
      cols,
      rows,
      tileWidth,
      tileHeight,
    } = scrubSheetLayout(input.durationSeconds);
    const { key, imagePath } = await this.#ensureSheet({
      ...input,
      kind: 'contact-sheet',
      profile: `sheet-${String(tileWidth)}x${String(tileHeight)}-${String(cols)}x${String(rows)}-${String(intervalSeconds)}s`,
      sampling: { intervalSeconds },
      cols,
      rows,
      tileWidth,
      tileHeight,
    });
    return {
      key,
      fingerprint: input.fingerprint,
      intervalSeconds,
      cols,
      rows,
      tileWidth,
      tileHeight,
      frameCount,
      durationSeconds: duration,
      imagePath,
    };
  }

  /**
   * The editor's scrub sheet for a long source, read from its verified preview proxy: one
   * accurate seek per tile, at exactly `k * intervalSeconds`, in the shared job slot.
   *
   * - The cache key is the proxy's own identity (its file name carries the source fingerprint,
   *   proxy profile and audio choice), the layout and `PROXY_SCRUB_SHEET_VERSION`.
   * - The proxy is leased for the whole build. A proxy that is missing or evicted refuses with
   *   `PREVIEW_PROXY_NOT_READY`; the original is never decoded instead, and not hashed again.
   * - Each tile's decoded time is checked to be the first frame at or after its target
   *   (`SCRUB_TILE_TIME_MISMATCH` otherwise). Fixed limits: `PROXY_SCRUB_TILE_TIMEOUT_MS` per
   *   FFmpeg run and `PROXY_SCRUB_SHEET_TIMEOUT_MS` for the sheet (`SCRUB_SHEET_TIMED_OUT`).
   * - Cancellation kills the running FFmpeg and is checked between tiles. Tiles are written to a
   *   private scratch folder that is always removed; the sheet is published atomically.
   */
  async ensureProxyScrubSheet(input: {
    readonly proxyPath: string;
    readonly durationSeconds: number;
    readonly frameRate: number;
    readonly signal?: AbortSignal | undefined;
    readonly tileTimeoutMs?: number | undefined;
    readonly sheetTimeoutMs?: number | undefined;
  }): Promise<ContactSheetMetadata> {
    const layout = scrubSheetLayout(input.durationSeconds, input.frameRate);
    const proxyIdentity = path.basename(input.proxyPath);
    const key = buildDerivedCacheKey({
      fingerprint: proxyIdentity,
      profile: `scrub-${String(layout.tileWidth)}x${String(layout.tileHeight)}-${String(layout.cols)}x${String(layout.rows)}-${String(layout.intervalSeconds)}s`,
      algorithmVersion: PROXY_SCRUB_SHEET_VERSION,
    });
    const finalPath = path.join(this.#cacheDir, `kator-sheet-${key}.jpg`);
    const metadata: ContactSheetMetadata = {
      key,
      fingerprint: proxyIdentity,
      intervalSeconds: layout.intervalSeconds,
      cols: layout.cols,
      rows: layout.rows,
      tileWidth: layout.tileWidth,
      tileHeight: layout.tileHeight,
      frameCount: layout.frameCount,
      durationSeconds: layout.durationSeconds,
      imagePath: finalPath,
    };
    if (fs.existsSync(finalPath)) return metadata;
    if (input.signal?.aborted) throw new Error('FFmpeg job aborted');

    const releaseProxy = this.acquireLease(input.proxyPath);
    try {
      if (!fs.existsSync(input.proxyPath)) throw new Error('PREVIEW_PROXY_NOT_READY');
      const tileTimeoutMs = input.tileTimeoutMs ?? PROXY_SCRUB_TILE_TIMEOUT_MS;
      const sheetTimeoutMs = input.sheetTimeoutMs ?? PROXY_SCRUB_SHEET_TIMEOUT_MS;
      await this.#generateDerivedAtomically({
        finalPath,
        tmpPrefix: `kator-sheet-${key}`,
        ext: 'jpg',
        kind: 'contact-sheet',
        integrity: 'leased-proxy',
        sourcePath: input.proxyPath,
        fingerprint: proxyIdentity,
        signal: input.signal,
        produce: async (tmpPath, jobSignal, remainingCapacityBytes) => {
          const limit = new AbortController();
          let timedOut = false;
          const onJobAbort = () => limit.abort();
          jobSignal.addEventListener('abort', onJobAbort, { once: true });
          const timer = setTimeout(() => {
            timedOut = true;
            limit.abort();
          }, sheetTimeoutMs);
          const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-scrub-'));
          const fail = (error: unknown): never => {
            if (jobSignal.aborted) throw new Error('FFmpeg job aborted');
            if (timedOut) throw new Error('SCRUB_SHEET_TIMED_OUT');
            throw error;
          };
          try {
            // Fast path: single-process keyframe-only scrub sheet (`-skip_frame nokey`).
            // On Kator's 0.5s-GOP proxies, every tile target aligns with an I-frame; all decoded
            // `showinfo` timestamps are still verified against `scrubTileTimeMatches` before use.
            let singlePassOk = false;
            try {
              const w = String(layout.tileWidth);
              const h = String(layout.tileHeight);
              const step = Math.max(0.001, layout.intervalSeconds - 0.0005).toFixed(6);
              const fastStderr = await runFfmpeg(
                [
                  '-hide_banner',
                  '-nostats',
                  '-v',
                  'info',
                  '-nostdin',
                  '-y',
                  '-protocol_whitelist',
                  'file',
                  '-skip_frame',
                  'nokey',
                  '-i',
                  input.proxyPath,
                  '-map',
                  '0:v:0',
                  '-sws_flags',
                  'fast_bilinear',
                  '-vf',
                  `select='eq(n,0)+gte(t-prev_selected_t,${step})',showinfo,scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,tile=${String(layout.cols)}x${String(layout.rows)}`,
                  '-vsync',
                  '0',
                  '-frames:v',
                  '1',
                  '-q:v',
                  '6',
                  tmpPath,
                ],
                {
                  ffmpegBin: this.#ffmpegBin,
                  signal: limit.signal,
                  timeoutMs: sheetTimeoutMs,
                  maxOutputPath: tmpPath,
                  maxOutputBytes: remainingCapacityBytes,
                  captureStderrBytes: 256 * 1024,
                },
              );
              const times = allShowinfoTimes(fastStderr);
              if (
                times.length === layout.frameCount &&
                times.every((t, k) =>
                  scrubTileTimeMatches(t, k * layout.intervalSeconds, input.frameRate),
                ) &&
                fs.existsSync(tmpPath)
              ) {
                singlePassOk = true;
              } else if (fs.existsSync(tmpPath)) {
                fs.unlinkSync(tmpPath);
              }
            } catch (fastErr) {
              if (jobSignal.aborted || timedOut) fail(fastErr);
              try {
                if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
              } catch {
                // Ignore cleanup errors before fallback.
              }
            }
            if (singlePassOk) return;

            const workerCount = Math.min(
              layout.frameCount,
              Math.max(2, Math.min(6, os.availableParallelism() - 2)),
            );
            let nextTile = 0;
            let firstError: unknown = null;
            const runWorker = async () => {
              while (!firstError) {
                const k = nextTile++;
                if (k >= layout.frameCount) return;
                if (limit.signal.aborted) return;
                const target = k * layout.intervalSeconds;
                try {
                  const stderr = await runFfmpeg(
                    buildProxyScrubTileArgs({
                      proxyPath: input.proxyPath,
                      seconds: target,
                      outputPath: path.join(scratch, `tile-${String(k).padStart(2, '0')}.png`),
                      tileWidth: layout.tileWidth,
                      tileHeight: layout.tileHeight,
                    }),
                    {
                      ffmpegBin: this.#ffmpegBin,
                      signal: limit.signal,
                      timeoutMs: tileTimeoutMs,
                      captureStderrBytes: 64 * 1024,
                    },
                  );
                  if (!scrubTileTimeMatches(firstShowinfoTime(stderr), target, input.frameRate)) {
                    throw new Error('SCRUB_TILE_TIME_MISMATCH');
                  }
                } catch (err) {
                  if (!firstError) {
                    firstError = err;
                    limit.abort();
                  }
                  return;
                }
              }
            };
            await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
            if (firstError) fail(firstError);
            if (limit.signal.aborted) fail(new Error('FFmpeg job aborted'));
            await runFfmpeg(
              [
                '-v',
                'error',
                '-nostdin',
                '-y',
                '-framerate',
                '1',
                '-i',
                path.join(scratch, 'tile-%02d.png'),
                '-vf',
                `tile=${String(layout.cols)}x${String(layout.rows)}`,
                '-frames:v',
                '1',
                '-q:v',
                '6',
                tmpPath,
              ],
              {
                ffmpegBin: this.#ffmpegBin,
                signal: limit.signal,
                timeoutMs: tileTimeoutMs,
                maxOutputPath: tmpPath,
                maxOutputBytes: remainingCapacityBytes,
              },
            ).catch(fail);
          } finally {
            clearTimeout(timer);
            jobSignal.removeEventListener('abort', onJobAbort);
            fs.rmSync(scratch, { recursive: true, force: true });
          }
        },
      });
      return metadata;
    } finally {
      releaseProxy();
    }
  }

  /**
   * Generates or returns a cached JPEG sheet of exactly `frameNumbers` (source frame indices),
   * tiled in row-major order. Same cache, verification and atomic publication as the
   * scrubbing sheet; the frame list is part of the cache key.
   *
   * With `videoRate`, frame index `n` is meant to show source time `n / rate`. Before a sheet is
   * made, the source must pass the proxy timing screen (constant rate, zero start), its frame
   * rate must equal `videoRate`, and every index must lie inside the video stream's own
   * duration, which can be shorter than the container's. That screen is only a cheap first
   * check: the same FFmpeg run then logs every selected frame's decoded timestamp, and the sheet
   * is published only if exactly the requested frames arrived, each within half a frame of its
   * stated time (`assertSelectedFrameTimes`). Otherwise it fails with the screen's error,
   * `FRAME_RATE_MISMATCH`, `FRAME_OUTSIDE_VIDEO_STREAM` or `FRAME_TIME_MISMATCH`, and nothing
   * is published.
   */
  ensureFrameSheet(input: {
    readonly sourcePath: string;
    readonly fingerprint: string;
    readonly frameNumbers: readonly number[];
    readonly cols: number;
    readonly tileWidth: number;
    readonly tileHeight: number;
    readonly videoRate?: { readonly rateNumerator: number; readonly rateDenominator: number };
    readonly signal?: AbortSignal;
  }): Promise<{ readonly key: string; readonly imagePath: string }> {
    const cols = Math.max(1, Math.min(input.cols, input.frameNumbers.length));
    const rows = Math.max(1, Math.ceil(input.frameNumbers.length / cols));
    const rate = input.videoRate;
    return this.#ensureSheet({
      ...input,
      kind: 'frame-sheet',
      profile: `${FRAME_SHEET_VERSION}-${String(input.tileWidth)}x${String(input.tileHeight)}-${String(cols)}x${String(rows)}-${input.frameNumbers.join('.')}${rate ? `-r${String(rate.rateNumerator)}/${String(rate.rateDenominator)}` : ''}`,
      sampling: { frameNumbers: input.frameNumbers, logSelectedFrames: Boolean(rate) },
      cols,
      rows,
      ...(rate
        ? {
            checkFrames: (stderr: string) =>
              assertSelectedFrameTimes(stderr, input.frameNumbers, rate),
            verify: async (signal: AbortSignal) => {
              const timing = await assertSupportedSourceTiming(input.sourcePath, { signal });
              const expected = rate.rateNumerator / rate.rateDenominator;
              if (Math.abs(timing.fps - expected) / expected > 0.001) {
                throw new Error('FRAME_RATE_MISMATCH');
              }
              const streamFrames =
                timing.durationSeconds === null
                  ? 0
                  : Math.floor(timing.durationSeconds * expected + 1e-6);
              if (input.frameNumbers.some((n) => n < 0 || n >= streamFrames)) {
                throw new Error('FRAME_OUTSIDE_VIDEO_STREAM');
              }
            },
          }
        : {}),
    });
  }

  /**
   * Draws a template for a stage into a transparent PNG of the stage size, or returns the
   * cached one. Layout comes from `@kator/core`; FFmpeg only rasterizes it. Generation goes
   * through the same job slot, budget, cancellation and atomic publication as other derived
   * media; the "original" verified before each run is the bundled font, against its pinned
   * SHA-256. The key covers template, version, normalized props, stage, font and renderer.
   * `detail` draws only a part of the stage, larger, for a title that moves.
   */
  async ensureTemplateRaster(input: {
    readonly templateId: TemplateId;
    readonly version: number;
    readonly props: TemplateProps;
    readonly width: number;
    readonly height: number;
    readonly detail?: { readonly window: PixelRect; readonly scale: number };
    readonly signal?: AbortSignal;
  }): Promise<{ readonly key: string; readonly imagePath: string }> {
    // Throws TEMPLATE_PROPS_INVALID before any process starts if the text no longer fits.
    const whole = layoutTemplate(input.templateId, input.props, input);
    const { detail } = input;
    const layout = detail ? titleDetail(whole, detail.window, detail.scale) : whole;
    const { free, shape, width, height } = layout;
    const size = { width, height };
    const key = buildDerivedCacheKey({
      fingerprint: shape
        ? drawnShapeFingerprint([shape], size)
        : free
          ? freeTitleFingerprint(free, size)
          : templateRasterFingerprint(input),
      profile: `template-${String(width)}x${String(height)}${detail ? `-${canonicalJson(detail)}` : ''}`,
      algorithmVersion: TEMPLATE_RENDERER_VERSION,
    });
    const finalPath = path.join(this.#cacheDir, `kator-template-${key}.png`);
    await this.#generateDerivedAtomically({
      finalPath,
      tmpPrefix: `kator-template-${key}`,
      ext: 'png',
      kind: 'title-card',
      ...(free
        ? titleFontSource(free)
        : { sourcePath: TEMPLATE_FONT_PATH, fingerprint: TEMPLATE_FONT.sha256 }),
      signal: input.signal,
      produce: async (tmpPath, jobSignal, remainingCapacityBytes) => {
        if (free) {
          await this.#drawFreeTitle(free, size, tmpPath, jobSignal, remainingCapacityBytes);
          return;
        }
        if (shape) {
          const script = { ass: drawnShapeAss([shape], size), fonts: [] };
          await this.#drawScript(script, size, 1, tmpPath, jobSignal, remainingCapacityBytes);
          return;
        }
        await assertDrawtextAvailable(this.#ffmpegBin);
        const font = verifyTemplateFont();
        const job = buildTemplateRasterJob(layout, tmpPath);
        const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-template-'));
        try {
          writeTemplateScratch(scratch, job, font);
          await runFfmpeg(job.args, {
            ffmpegBin: this.#ffmpegBin,
            signal: jobSignal,
            timeoutMs: 30_000,
            maxOutputPath: tmpPath,
            maxOutputBytes: remainingCapacityBytes,
            cwd: scratch,
          });
        } finally {
          fs.rmSync(scratch, { recursive: true, force: true });
        }
        const png = readPngHeader(tmpPath);
        if (!png || !png.rgba || png.width !== width || png.height !== height) {
          throw new Error('TEMPLATE_RASTER_INVALID');
        }
      },
    });
    return { key, imagePath: finalPath };
  }

  /** The text of a clip's mask, white on nothing, for the preview. Export draws its own. */
  async ensureShapeText(
    input: Pick<ClipShape, 'text' | 'font' | 'weight'> & { readonly signal?: AbortSignal },
  ): Promise<{ readonly imagePath: string }> {
    const layout = shapeTextPreviewLayout(input);
    const size = { width: layout.box.w, height: layout.box.h };
    const key = buildDerivedCacheKey({
      fingerprint: freeTitleFingerprint(layout, size),
      profile: 'shape-text',
      algorithmVersion: TEMPLATE_RENDERER_VERSION,
    });
    const imagePath = path.join(this.#cacheDir, `kator-title-${key}.png`);
    await this.#generateDerivedAtomically({
      finalPath: imagePath,
      tmpPrefix: `kator-title-${key}`,
      ext: 'png',
      kind: 'title-card',
      ...titleFontSource(layout),
      signal: input.signal,
      interactive: true,
      produce: (tmpPath, jobSignal, remaining) =>
        this.#drawFreeTitle(layout, size, tmpPath, jobSignal, remaining),
    });
    return { imagePath };
  }

  /** Draws a free-text title: the finished picture, or its whole entrance as a lossless movie. */
  async #drawFreeTitle(
    layout: FreeTitleLayout,
    stage: { readonly width: number; readonly height: number },
    tmpPath: string,
    signal: AbortSignal,
    maxOutputBytes: number,
    entrance?: TitleEntrance,
  ): Promise<void> {
    await this.#drawScript(
      {
        ass: freeTitleAss(layout, stage, entrance),
        fonts: Object.values(layout.fonts),
      },
      stage,
      (entrance?.frames ?? 0) + 1,
      tmpPath,
      signal,
      maxOutputBytes,
    );
  }

  /** Draws the frames of a script on nothing: a picture for one, a lossless movie for more. */
  async #drawScript(
    script: { readonly ass: string; readonly fonts: readonly TitleFontKey[] },
    stage: { readonly width: number; readonly height: number },
    frames: number,
    tmpPath: string,
    signal: AbortSignal,
    maxOutputBytes: number,
  ): Promise<void> {
    await assertCaptionFilterAvailable(this.#ffmpegBin);
    const movie = !tmpPath.endsWith('.png');
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-title-'));
    try {
      writeTitleScratch(scratch, script);
      await runFfmpeg(freeTitleDrawArgs(stage, frames, tmpPath), {
        ffmpegBin: this.#ffmpegBin,
        signal,
        timeoutMs: movie ? 120_000 : 30_000,
        maxOutputPath: tmpPath,
        maxOutputBytes,
        cwd: scratch,
      });
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
    if (movie) return;
    const png = readPngHeader(tmpPath);
    if (!png || !png.rgba || png.width !== stage.width || png.height !== stage.height) {
      throw new Error('TEMPLATE_RASTER_INVALID');
    }
  }

  /**
   * The entrance of a title that comes in piece by piece or of a shape that draws itself, one movie
   * frame per project frame and then the finished picture, or null without one. Export plays this
   * movie. Only a shape's shows the `detail` that was asked for; a title's is the whole stage.
   */
  async ensureTitleEntrance(input: TitleEntranceInput): Promise<{
    readonly moviePath: string;
    readonly frames: number;
    readonly detailed: boolean;
  } | null> {
    if (input.templateId === 'shape') return this.#ensureShapeEntrance(input);
    const drawn = templateEntrance(input);
    if (!drawn) return null;
    const { layout, entrance } = drawn;
    const key = titleEntranceKey(layout, input);
    const moviePath = path.join(this.#cacheDir, `kator-title-${key}.mov`);
    await this.#generateDerivedAtomically({
      finalPath: moviePath,
      tmpPrefix: `kator-title-${key}`,
      ext: 'mov',
      kind: 'title-card',
      ...titleFontSource(layout),
      signal: input.signal,
      produce: (tmpPath, jobSignal, remaining) =>
        this.#drawFreeTitle(layout, input, tmpPath, jobSignal, remaining, entrance),
    });
    return { moviePath, frames: entrance.frames, detailed: false };
  }

  async #ensureShapeEntrance(input: TitleEntranceInput) {
    const { props, detail } = input;
    const whole = layoutTemplate('shape', props, input);
    const entrance = shapeEntrance({ ...props, shape: props.shape! }, props.motion, input, input);
    if (!entrance) return null;
    const drawn = Array.from({ length: entrance.frames }, (_, frame) => entrance.at(frame));
    const window = detail?.window ?? { x: 0, y: 0, width: input.width, height: input.height };
    const scale = detail?.scale ?? 1;
    const size = { width: window.width * scale, height: window.height * scale };
    const shapes = [...drawn, whole.shape!].map((shape) => scaleDrawnShape(shape, window, scale));
    const key = buildDerivedCacheKey({
      fingerprint: drawnShapeFingerprint(shapes, size),
      profile: `shape-entrance-${String(size.width)}x${String(size.height)}`,
      algorithmVersion: TEMPLATE_RENDERER_VERSION,
    });
    const moviePath = path.join(this.#cacheDir, `kator-title-${key}.mov`);
    await this.#generateDerivedAtomically({
      finalPath: moviePath,
      tmpPrefix: `kator-title-${key}`,
      ext: 'mov',
      kind: 'title-card',
      ...{ sourcePath: TEMPLATE_FONT_PATH, fingerprint: TEMPLATE_FONT.sha256 },
      signal: input.signal,
      produce: (tmpPath, jobSignal, remaining) => {
        const script = { ass: drawnShapeAss(shapes, size), fonts: [] };
        return this.#drawScript(script, size, shapes.length, tmpPath, jobSignal, remaining);
      },
    });
    return { moviePath, frames: entrance.frames, detailed: detail !== undefined };
  }

  /** The same frames laid out in one image, which the preview steps through. */
  async ensureTitleEntranceSheet(
    input: TitleEntranceInput,
  ): Promise<{ readonly imagePath: string } | null> {
    const drawn = templateEntrance(input);
    if (!drawn) return null;
    const key = titleEntranceKey(drawn.layout, input);
    const imagePath = path.join(this.#cacheDir, `kator-title-${key}.png`);
    if (fs.existsSync(imagePath)) return { imagePath };
    const movie = (await this.ensureTitleEntrance(input))!;
    const release = this.acquireLease(movie.moviePath);
    try {
      await this.#generateDerivedAtomically({
        finalPath: imagePath,
        tmpPrefix: `kator-title-${key}`,
        ext: 'png',
        kind: 'title-card',
        ...titleFontSource(drawn.layout),
        signal: input.signal,
        produce: (tmpPath, jobSignal, remaining) =>
          runFfmpeg(entranceSheetArgs(movie.moviePath, drawn.sheet, tmpPath), {
            ffmpegBin: this.#ffmpegBin,
            signal: jobSignal,
            timeoutMs: 60_000,
            maxOutputPath: tmpPath,
            maxOutputBytes: remaining,
          }).then(() => undefined),
      });
    } finally {
      release();
    }
    return { imagePath };
  }

  /**
   * Draws one caption into a transparent PNG of the stage size, or returns the cached one. The
   * key covers the text, style, stage, fonts and renderer, so no revision is involved and an
   * unsaved caption can be previewed exactly as it will export.
   */
  async ensureCaptionRaster(
    input: CaptionRasterInput & { readonly signal?: AbortSignal },
  ): Promise<{ readonly key: string; readonly imagePath: string }> {
    const key = buildDerivedCacheKey({
      fingerprint: captionRasterFingerprint(input),
      profile: `caption-${String(input.width)}x${String(input.height)}`,
      algorithmVersion: CAPTION_RENDERER_VERSION,
    });
    const finalPath = path.join(this.#cacheDir, `kator-caption-${key}.png`);
    const { sourcePath, fingerprint } = captionFontSource(input.style.preset);
    await this.#generateDerivedAtomically({
      finalPath,
      tmpPrefix: `kator-caption-${key}`,
      ext: 'png',
      kind: 'caption',
      sourcePath,
      fingerprint,
      signal: input.signal,
      interactive: true,
      produce: async (tmpPath, jobSignal, remainingCapacityBytes) => {
        await assertCaptionFilterAvailable(this.#ffmpegBin);
        const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-caption-'));
        try {
          writeCaptionScratch(scratch, captionRasterAss(input), input.style.preset);
          await runFfmpeg(captionRasterArgs(input, tmpPath), {
            ffmpegBin: this.#ffmpegBin,
            signal: jobSignal,
            timeoutMs: 30_000,
            maxOutputPath: tmpPath,
            maxOutputBytes: remainingCapacityBytes,
            cwd: scratch,
          });
        } finally {
          fs.rmSync(scratch, { recursive: true, force: true });
        }
        const png = readPngHeader(tmpPath);
        if (!png || !png.rgba || png.width !== input.width || png.height !== input.height) {
          throw new Error('CAPTION_RASTER_INVALID');
        }
      },
    });
    return { key, imagePath: finalPath };
  }

  async #ensureSheet(input: {
    readonly kind: 'contact-sheet' | 'frame-sheet';
    readonly sourcePath: string;
    readonly fingerprint: string;
    readonly profile: string;
    readonly sampling:
      | { readonly intervalSeconds: number }
      | { readonly frameNumbers: readonly number[]; readonly logSelectedFrames: boolean };
    readonly cols: number;
    readonly rows: number;
    readonly tileWidth: number;
    readonly tileHeight: number;
    /** Checks run before generation, inside the job slot; a cached sheet passed them already. */
    readonly verify?: (signal: AbortSignal) => Promise<void>;
    /** Checks FFmpeg's logged output before the sheet is published. */
    readonly checkFrames?: (stderr: string) => void;
    readonly signal?: AbortSignal | undefined;
  }): Promise<{ readonly key: string; readonly imagePath: string }> {
    const key = buildDerivedCacheKey({
      fingerprint: input.fingerprint,
      profile: input.profile,
      algorithmVersion: CONTACT_SHEET_ALGORITHM_VERSION,
    });
    const finalPath = path.join(this.#cacheDir, `kator-sheet-${key}.jpg`);

    await this.#generateDerivedAtomically({
      finalPath,
      tmpPrefix: `kator-sheet-${key}`,
      ext: 'jpg',
      kind: input.kind,
      sourcePath: input.sourcePath,
      fingerprint: input.fingerprint,
      signal: input.signal,
      produce: async (tmpPath, jobSignal, remainingCapacityBytes) => {
        await input.verify?.(jobSignal);
        const args = buildContactSheetFfmpegArgs({
          sourcePath: input.sourcePath,
          outputPath: tmpPath,
          ...input.sampling,
          cols: input.cols,
          rows: input.rows,
          tileWidth: input.tileWidth,
          tileHeight: input.tileHeight,
        });
        const stderr = await runFfmpeg(args, {
          ffmpegBin: this.#ffmpegBin,
          signal: jobSignal,
          maxOutputPath: tmpPath,
          maxOutputBytes: remainingCapacityBytes,
          captureStderrBytes: input.checkFrames ? 256 * 1024 : 0,
        });
        input.checkFrames?.(stderr);
      },
    });
    return { key, imagePath: finalPath };
  }
}

/**
 * One derived-media manager per open project, shared by the editor's media routes and the
 * agent's read-only media tools so both use one cache, one job queue and one shutdown.
 */
const projectMediaManagers = new WeakMap<object, MediaProxyManager>();

/** Chosen in Settings; without it the environment decides. */
let chosenCacheProfile: MediaCacheProfile | undefined;

/** Applies to projects opened from now on; see `replaceProjectMediaManager` for an open one. */
export function setMediaCacheProfile(profile: MediaCacheProfile | undefined): void {
  chosenCacheProfile = profile;
}

export function projectMediaManager(owner: object, projectId: string): MediaProxyManager {
  let manager = projectMediaManagers.get(owner);
  if (!manager) {
    const safeProjectId = projectId.replace(/[^A-Za-z0-9._-]/g, '_');
    const located = owner as { readonly runtimeDir?: unknown; readonly projectDir?: unknown };
    const config = resolveMediaCacheConfig({
      projectId: safeProjectId,
      runtimeDir: typeof located.runtimeDir === 'string' ? located.runtimeDir : undefined,
      projectDir: typeof located.projectDir === 'string' ? located.projectDir : undefined,
      profile: chosenCacheProfile,
    });
    // Previews left from the larger storage would otherwise keep their space for good.
    if (config.profile === 'standard' && typeof located.runtimeDir === 'string')
      clearCache(path.join(located.runtimeDir, 'derived', 'proxy'));
    manager = new MediaProxyManager({
      cacheDir: config.cacheDir,
      maxBudgetBytes: config.maxBudgetBytes,
      cacheConfig: config,
    });
    projectMediaManagers.set(owner, manager);
  }
  return manager;
}

/** Removes Kator's own rebuildable files from a cache folder, except those in use. */
function clearCache(cacheDir: string, inUse?: ReadonlySet<string>): void {
  try {
    enforceCacheBudget(cacheDir, 0, inUse);
  } catch {
    // Rebuildable files that cannot be removed now only cost space.
  }
}

/** Stops the open project's media jobs and drops its previews, so the next use follows the setting. */
export async function replaceProjectMediaManager(owner: object): Promise<void> {
  const manager = projectMediaManagers.get(owner);
  if (!manager) return;
  // First, so a request that arrives meanwhile already gets the new storage.
  projectMediaManagers.delete(owner);
  await manager.cancelAllAndWait();
  clearCache(manager.cacheConfig.cacheDir, manager.leasedPaths());
}

/** Cancels the project's running and queued derived-media jobs, if it has a manager. */
export function cancelProjectMediaJobs(owner: object): void {
  projectMediaManagers.get(owner)?.cancelAll();
}

/** Cancels the project's media jobs and awaits confirmed subprocess termination. */
export async function cancelProjectMediaJobsAndWait(owner: object): Promise<void> {
  await projectMediaManagers.get(owner)?.cancelAllAndWait();
}

function rejectJson(res: ServerResponse, status: number, code: string): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify({ error: code }));
}

/**
 * Streams an already-generated proxy file through the same per-asset grant and byte-range
 * path as `serveProjectMedia`. Never modifies originals.
 */
export function serveDerivedFile(
  req: IncomingMessage,
  res: ServerResponse,
  input: {
    readonly url: URL;
    readonly metadata: ProjectMetadata;
    readonly projectId: string;
    readonly assetId: string;
    readonly signer: MediaGrantSigner;
    readonly filePath: string;
    readonly contentType: string;
    readonly acquireLease?: ((filePath: string) => () => void) | undefined;
  },
): void {
  const releaseLease = input.acquireLease?.(input.filePath);
  const releaseOnce = () => releaseLease?.();
  let streamStarted = false;
  let fd: number | undefined;
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      rejectJson(res, 405, 'METHOD_NOT_ALLOWED');
      return;
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      rejectJson(res, 403, 'FORBIDDEN_ORIGIN');
      return;
    }
    if (
      input.projectId !== input.metadata.projectId ||
      !input.signer.verify(input.url.searchParams.get('grant'), input.projectId, input.assetId)
    ) {
      rejectJson(res, 401, 'UNAUTHORIZED');
      return;
    }

    try {
      fd = fs.openSync(input.filePath, fs.constants.O_RDONLY);
    } catch {
      rejectJson(res, 404, 'DERIVED_MEDIA_UNAVAILABLE');
      return;
    }
    let size: number;
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) throw new Error('not a regular file');
      size = stat.size;
    } catch {
      fs.closeSync(fd);
      fd = undefined;
      rejectJson(res, 404, 'DERIVED_MEDIA_UNAVAILABLE');
      return;
    }

    const headers: Record<string, string> = {
      'content-type': input.contentType,
      'accept-ranges': 'bytes',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'cross-origin',
    };
    const range = parseByteRange(
      typeof req.headers.range === 'string' ? req.headers.range : undefined,
      size,
    );
    if (range === 'unsatisfiable') {
      fs.closeSync(fd);
      fd = undefined;
      res.writeHead(416, { ...headers, 'content-range': `bytes */${String(size)}` });
      res.end();
      return;
    }
    const start = range?.start ?? 0;
    const end = range?.end ?? size - 1;
    res.writeHead(range ? 206 : 200, {
      ...headers,
      'content-length': String(size === 0 ? 0 : end - start + 1),
      ...(range
        ? { 'content-range': `bytes ${String(start)}-${String(end)}/${String(size)}` }
        : {}),
    });
    if (req.method === 'HEAD' || size === 0) {
      fs.closeSync(fd);
      fd = undefined;
      res.end();
      return;
    }
    const stream = fs.createReadStream('', { fd, start, end, autoClose: true });
    fd = undefined;
    streamStarted = true;
    stream.on('error', () => {
      releaseOnce();
      res.destroy();
    });
    stream.on('close', releaseOnce);
    res.on('close', () => {
      releaseOnce();
      stream.destroy();
    });
    stream.pipe(res);
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore best-effort descriptor cleanup on exceptional exit.
      }
    }
    if (!streamStarted) {
      releaseOnce();
    }
  }
}
