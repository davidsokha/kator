import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  CaptionCue,
  CaptionStyle,
  ClipBlend,
  ClipFades,
  ClipFraming,
  ClipKeyframe,
  ClipLook,
  ClipMask,
  ClipShape,
  DiagnosticAspectBucket,
  DiagnosticExportEncoder,
  DiagnosticResolutionBucket,
  KatorErrorCode,
  MediaAssetRecord,
  ProjectMetadata,
  StreamInventory,
  TemplateId,
} from '@kator/contracts';
import type { DiagnosticEventInput } from './diagnostics/diagnostics-store.js';
import {
  DEFAULT_FRAMING,
  DUCK_RAMP_SECONDS,
  MASK_COLOR,
  captionTrackCues,
  captionTrackStyle,
  clipBlend,
  clipFades,
  clipFraming,
  clipKeyframes,
  hasMotion,
  hasShapeMotion,
  clipShape,
  keyframeExpression,
  type KeyframeProperty,
  clipLook,
  fadeSeconds,
  lookColor,
  turnedSize,
  clipMasks,
  clipPlaysEmbeddedAudio,
  clipSpeed,
  clipTimelineDuration,
  clipVolume,
  duckSpans,
  duckSpansFor,
  filmGroups,
  flattenGroups,
  foldLinkedAudio,
  groupBlends,
  groupDrawScale,
  groupMiddle,
  framingRect,
  shownPicture,
  type ShownPicture,
  inferMediaKind,
  isCaptionClip,
  isCaptionTrack,
  isGroupClip,
  maskBlurSigma,
  maskPixelRect,
  parseFilmComposition,
  placedContents,
  planExportParts,
  rationalTimeToSeconds,
  type DuckSpan,
  type PixelRect,
  type ParsedClip,
  type ParsedTrack,
  hasOwnEntrance,
  isTitleTextMotion,
  layoutTemplate,
  templateSlide,
  titleBox,
  titleDrawScale,
  titleWindow,
  type TemplateProps,
  type TemplateSlide,
  type TemplateShot,
} from '@kator/core';
import {
  needsExplicitAudio,
  resolvePlaybackAudioFromInventory,
  type PlaybackAudio,
} from './audio-selection.js';
import { videoColorMatrix, type ColorMatrix } from './color-matrix.js';
import { resolveRuntimeTool } from './runtime-tools.js';
import { probeStreamInventory } from './stream-inventory.js';
import {
  DEFAULT_MIN_DISK_HEADROOM_BYTES,
  assertDiskHeadroom,
  verifyFileSha256,
  mediaJobTimeoutMs,
  type MediaProxyManager,
  type TitleEntranceInput,
} from './media-proxy.js';
import {
  CAPTION_FILTER,
  assertCaptionFilterAvailable,
  buildCaptionAss,
  writeCaptionScratch,
} from './captions/caption-render.js';
import {
  isTemplateClip,
  readTemplateShot,
  templateClipTiming,
} from './templates/template-clips.js';
import { writeTitleFonts } from './templates/free-title-render.js';
import {
  SHAPE_FONTS_DIRNAME,
  drawShapeMask,
  type ShapeMaskDrawing,
} from './templates/shape-mask-render.js';

/**
 * Gate 6 — Kator authoritative FFmpeg export engine (ADR-G6-01).
 *
 * Consumes canonical `film.html` via `@kator/core` `parseFilmComposition()` and compiles a
 * deterministic FFmpeg filter_complex graph that preserves:
 * - Timeline gaps (black base canvas + silent base audio)
 * - Overlapping video & image layers (track z-order via `overlay=enable='between(t,...)'`)
 * - Independent audio tracks + video-embedded audio (via `adelay` + `amix`, handling silent videos)
 * - Trims, source offsets, stage dimensions, rational timebase, and track mute/hide semantics
 * - Fail-closed refusal of unsupported composition elements (never silently omitted)
 * - Mandatory `baseRevision`, single-concurrency, no-overwrite, pre/post original SHA-256 checks,
 *   real FFmpeg progress, cancellation, atomic `.tmp` publication, and `ffprobe` MP4 validation.
 */

export type ExportJobStatus = 'running' | 'completed' | 'cancelled' | 'failed';

export interface ExportJobState {
  readonly jobId: string;
  readonly projectId: string;
  readonly revision: string;
  readonly status: ExportJobStatus;
  readonly progress: number;
  /** The finished file; the first one when the export was split. */
  readonly outputPath?: string | undefined;
  /** Every finished file of a split export, in order. */
  readonly outputPaths?: readonly string[] | undefined;
  /** A split export's file count and the one being rendered, from 1. */
  readonly partCount?: number | undefined;
  readonly currentPart?: number | undefined;
  /** Loudest sample of the finished sound in dBFS; above 0 it can distort. Absent if unknown. */
  readonly peakDb?: number | undefined;
  readonly error?: string | undefined;
  readonly startedAt: string;
  readonly finishedAt?: string | undefined;
}

export interface PlannedExportClip {
  readonly clip: ParsedClip;
  /** `group` is the clear picture that the pieces of a group are drawn on. */
  readonly kind: 'video' | 'image' | 'audio' | 'template' | 'group';
  /** For templates, the derived PNG; the font is verified when it is drawn. Empty for groups. */
  readonly sourcePath: string;
  /** Original-media SHA-256; empty for templates, which have no original. */
  readonly sha256: string;
  readonly atSec: number;
  readonly sourceInSec: number;
  readonly sourceOutSec: number;
  /** Length on the timeline. */
  readonly durationSec: number;
  /** Playback speed; absent at normal speed. */
  readonly speed?: number;
  readonly muted: boolean;
  readonly hidden: boolean;
  readonly hasAudio: boolean;
  /** The decoder that reads a video's transparency. FFmpeg's own ones for VP8 and VP9 drop it. */
  readonly alphaDecoder?: 'libvpx' | 'libvpx-vp9';
  /** Source picture dimensions when known; lets export skip no-op scaling. */
  readonly sourceWidth?: number;
  readonly sourceHeight?: number;
  /**
   * The audio stream this clip's original plays, by absolute index (ADR-M1-02). Absent for
   * assets that keep FFmpeg's default pick (the first audio stream, as before).
   */
  readonly audioStreamIndex?: number;
  /** How long after the picture the original's sound starts; absent when it does not. */
  readonly audioDelayMs?: number;
  /**
   * Positive offset FFmpeg adds when a negative container start (e.g. Matroska AAC priming on
   * FFmpeg < 8.1) is shifted to zero without `-copyts`. Added to `trim`/`atrim` bounds so audio
   * and video stay aligned to exact source timestamps across seeks and cuts.
   */
  readonly startShiftSec?: number;
  /** Templates: the template's own duration and fade, so split parts fade as one. */
  readonly templateDurationSec?: number;
  readonly fadeSec?: number;
  /** Titles that come in piece by piece: no fade in, and `sourcePath` may be their entrance. */
  readonly fadesIn?: boolean;
  readonly entrance?: boolean;
  /** For a piece of a group: when the group shows it, and the group's own clip. */
  readonly within?: {
    readonly clip: ParsedClip;
    readonly startSec: number;
    readonly endSec: number;
  };
  /** The ID of the group on whose picture this one is drawn; absent for one drawn on the film. */
  readonly canvasId?: string;
  /** The colour matrix of a piece whose file does not state one, when it is not FFmpeg's guess. */
  readonly matrix?: ColorMatrix['name'];
  /** The entrance shows the whole stage, of which a placed title takes its part. */
  readonly entranceWhole?: boolean;
  readonly slide?: TemplateSlide | null;
  /** Set when a title is framed, keyframed or masked: what its picture shows of the stage. */
  readonly title?: PlacedTitle;
  /** Where a reframed picture lands; absent for the default centred fit. */
  readonly frame?: PixelRect;
  /** What a crop and an angle leave of it; absent when it is shown whole and upright. */
  readonly shown?: ShownPicture;
  /** The mask the picture is seen through. It moves with `keyframes`. */
  readonly shape?: ClipShape;
  readonly masks?: readonly { readonly rect: PixelRect; readonly mode: ClipMask['mode'] }[];
  readonly maskSigma?: number;
  /** 0-1 clip volume and the spans in which other tracks lower it; absent when unchanged. */
  readonly volume?: number;
  readonly ducks?: readonly DuckSpan[];
  /** How the picture is turned and coloured. */
  readonly look?: ClipLook;
  /** How the picture mixes with what lies below it. */
  readonly blend?: ClipBlend;
  /** Fades of the picture, and of the sound, which can come from a linked clip. */
  readonly fades?: ClipFades;
  readonly soundFades?: ClipFades;
  /** Set when keyframes move, zoom or turn the picture. `frame` is then only its first place. */
  readonly motion?: PictureMotion;
  /** Keyframes of the picture, and of the sound, which can come from a linked clip. */
  readonly keyframes?: readonly ClipKeyframe[];
  readonly soundKeyframes?: readonly ClipKeyframe[];
}

/**
 * The picture of a title that has settings of its own: a part of the stage, drawn larger. In a
 * group, the stage is the group's picture, which can itself be larger than the film's.
 */
interface PlacedTitle {
  readonly window: PixelRect;
  readonly scale: number;
  /** What the title grows and turns around, in stage pixels. */
  readonly middle: { readonly x: number; readonly y: number };
  /** The part of the stage that is worked out and laid over the film: all the title ever covers. */
  readonly place: PixelRect;
}

/** What the exporter needs to draw a moving picture, by the geometry of `framingRect`. */
interface PictureMotion {
  readonly framing: ClipFraming | null;
  /** The picture's size on the stage at zoom 1. */
  readonly width: number;
  readonly height: number;
  readonly minZoom: number;
  readonly maxZoom: number;
}

/** Part of the timeline to export, in seconds. */
export interface ExportRange {
  readonly startSec: number;
  readonly endSec: number;
}

/** How the exporter gets template PNGs: shots captured with the revision, drawn on demand. */
export interface ExportTemplateSource {
  /** Shot files of the exported revision, by clip `sourcePath`. */
  readonly shots: ReadonlyMap<string, TemplateShot>;
  readonly ensureRaster: (input: {
    readonly templateId: TemplateId;
    readonly version: number;
    readonly props: TemplateProps;
    readonly width: number;
    readonly height: number;
    /** Only this part of the stage, drawn larger. */
    readonly detail?: { readonly window: PixelRect; readonly scale: number };
    readonly signal?: AbortSignal;
  }) => Promise<{ readonly imagePath: string }>;
  /** The movie of a title that comes in piece by piece, or null when it has no such entrance. */
  readonly ensureEntrance: (
    input: TitleEntranceInput,
  ) => Promise<{ readonly moviePath: string; readonly detailed: boolean } | null>;
}

export interface ExportRenderPlan {
  readonly width: number;
  readonly height: number;
  readonly fpsNumerator: number;
  readonly fpsDenominator: number;
  /** Length of the exported video. */
  readonly totalDurationSec: number;
  /** Timeline time the video starts at; absent when it starts at zero. */
  readonly rangeStartSec?: number;
  /** Colour matrix pictures are written with, when the footage does not use BT.601. */
  readonly pictureMatrix?: ColorMatrix;
  /** ASS script for the caption track, drawn over everything else. */
  readonly captionAss?: string;
  /** Raw range-local caption cues + style so parallel chunks can emit per-chunk ASS scripts. */
  readonly captionSpec?: {
    readonly cues: readonly CaptionCue[];
    readonly style: CaptionStyle;
  };
  readonly clips: readonly PlannedExportClip[];
}

interface ActiveJobRecord {
  state: ExportJobState;
  readonly controller: AbortController;
  promise: Promise<ExportJobState>;
}

const MAX_RETAINED_JOBS = 32;
const DEFAULT_EXPORT_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes hard ceiling
/** Encoder threads: most of the machine, leaving two cores for the editor, and never under two. */
export function exportThreadCount(cores = os.availableParallelism()): number {
  return Math.max(2, cores - 2);
}

export type ExportVideoEncoder =
  'libx264' | 'h264_nvenc' | 'h264_qsv' | 'h264_amf' | 'h264_videotoolbox';

const HW_ENCODER_CANDIDATES: readonly ExportVideoEncoder[] =
  process.platform === 'darwin' ? ['h264_videotoolbox'] : ['h264_nvenc', 'h264_qsv', 'h264_amf'];

const detectedEncoderCache = new Map<string, Promise<ExportVideoEncoder>>();

function videoEncoderOutputArgs(encoder: ExportVideoEncoder): string[] {
  switch (encoder) {
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', 'p1', '-rc', 'vbr', '-cq', '19', '-b:v', '0'];
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '19'];
    case 'h264_amf':
      return ['-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '19', '-qp_p', '19'];
    case 'h264_videotoolbox':
      return ['-c:v', 'h264_videotoolbox', '-q:v', '65'];
    case 'libx264':
    default:
      return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18'];
  }
}

function probeHardwareEncoder(ffmpegBin: string, encoder: ExportVideoEncoder): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const child = spawn(
      ffmpegBin,
      [
        '-hide_banner',
        '-v',
        'error',
        '-nostdin',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=256x256:r=30:d=0.1',
        '-frames:v',
        '1',
        ...videoEncoderOutputArgs(encoder),
        '-pix_fmt',
        'yuv420p',
        '-f',
        'null',
        '-',
      ],
      { stdio: 'ignore' },
    );
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited.
      }
      done(false);
    }, 5_000);
    child.on('error', () => done(false));
    child.on('close', (code) => done(code === 0));
  });
}

/**
 * Resolves the fastest verified H.264 encoder for `ffmpegBin` (cached once per binary).
 * Set `KATOR_EXPORT_ENCODER=software` to force `libx264`.
 */
export function resolveExportVideoEncoder(
  ffmpegBin = resolveRuntimeTool('ffmpeg'),
): Promise<ExportVideoEncoder> {
  const mode = (process.env['KATOR_EXPORT_ENCODER'] ?? 'auto').trim().toLowerCase();
  if (mode === 'software' || mode === 'libx264') {
    return Promise.resolve('libx264');
  }
  let cached = detectedEncoderCache.get(ffmpegBin);
  if (!cached) {
    cached = (async (): Promise<ExportVideoEncoder> => {
      for (const candidate of HW_ENCODER_CANDIDATES) {
        if (await probeHardwareEncoder(ffmpegBin, candidate)) {
          return candidate;
        }
      }
      return 'libx264';
    })();
    detectedEncoderCache.set(ffmpegBin, cached);
  }
  return cached;
}

function isHardwareDimensionsSupported(width: number, height: number): boolean {
  return width >= 160 && height >= 160 && width <= 4096 && height <= 4096;
}

const EXPORT_LOUDNESS_WARNING_DB = 1;

export function bucketExportResolution(width: number, height: number): DiagnosticResolutionBucket {
  const minSide = Math.min(width, height);
  const maxSide = Math.max(width, height);
  if (maxSide <= 1280 && minSide <= 720) return '<=720p';
  if (maxSide <= 1920 && minSide <= 1080) return '1080p';
  return '1440p+';
}

export function bucketExportAspect(width: number, height: number): DiagnosticAspectBucket {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return 'other';
  }
  const ratio = width / height;
  if (Math.abs(ratio - 1) <= 0.08) return 'square';
  if (ratio > 1) return 'landscape';
  if (ratio < 1) return 'portrait';
  return 'other';
}

/**
 * Decides how many parallel video chunks to use for an export.
 * Set `KATOR_EXPORT_CHUNKS=1` to disable chunking or an integer `2..8` to override.
 */
export function resolveExportChunkCount(
  totalDurationSec: number,
  videoEncoder: ExportVideoEncoder,
  cores = os.availableParallelism(),
  options: { readonly multiClipOrFiltered?: boolean } = {},
): number {
  const raw = (process.env['KATOR_EXPORT_CHUNKS'] ?? 'auto').trim().toLowerCase();
  if (raw === '1' || raw === 'off' || raw === 'false') return 1;
  if (raw !== 'auto') {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isInteger(parsed) && parsed >= 2 && totalDurationSec >= 2) {
      return Math.min(8, parsed);
    }
    return 1;
  }
  if (cores < 4) return 1;
  if (videoEncoder === 'libx264') {
    if (totalDurationSec < 10) return 1;
    const maxSw = Math.min(4, Math.max(2, Math.floor(exportThreadCount(cores) / 2)));
    return Math.min(maxSw, Math.max(2, Math.floor(totalDurationSec / 5)));
  }
  // On hardware encoders (NVENC/QSV/AMF), splitting short clean single-clip timelines adds
  // duplicate GOP decoding overhead; chunk when >= 24s or >= 10s with multiple clips/filters.
  const minHwDur = options.multiClipOrFiltered ? 10 : 24;
  if (totalDurationSec < minHwDur) return 1;
  return 2;
}

function concatListPath(filePath: string): string {
  return filePath.replaceAll('\\', '/').replaceAll("'", "'\\''");
}

function parseRationalRate(rate?: string): number {
  if (!rate) return 0;
  const parts = rate.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    return den > 0 ? num / den : 0;
  }
  return Number(rate);
}

interface StreamCopyProbe {
  readonly videoMatches: boolean;
  readonly audioCopyable: boolean;
}

function probeStreamCopyEligibility(
  filePath: string,
  expected: {
    readonly width: number;
    readonly height: number;
    readonly fps: number;
    readonly audioStreamIndex?: number;
    readonly needAudioCopy: boolean;
  },
  options: { readonly ffprobeBin?: string; readonly signal?: AbortSignal } = {},
): Promise<StreamCopyProbe> {
  const bin = options.ffprobeBin ?? resolveRuntimeTool('ffprobe');
  return new Promise<StreamCopyProbe>((resolve) => {
    if (options.signal?.aborted) {
      resolve({ videoMatches: false, audioCopyable: false });
      return;
    }
    const child = spawn(
      bin,
      [
        '-v',
        'error',
        '-show_entries',
        'stream=index,codec_type,codec_name,pix_fmt,width,height,r_frame_rate,avg_frame_rate,sample_rate,channels',
        '-of',
        'json',
        filePath,
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const out: Buffer[] = [];
    let settled = false;
    const finish = (res: StreamCopyProbe) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve(res);
    };
    const onAbort = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited.
      }
      finish({ videoMatches: false, audioCopyable: false });
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(onAbort, 5_000);
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.on('error', () => finish({ videoMatches: false, audioCopyable: false }));
    child.on('close', (code) => {
      if (code !== 0) {
        finish({ videoMatches: false, audioCopyable: false });
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(out).toString('utf8')) as {
          streams?: {
            index?: number;
            codec_type?: string;
            codec_name?: string;
            pix_fmt?: string;
            width?: number;
            height?: number;
            r_frame_rate?: string;
            avg_frame_rate?: string;
            sample_rate?: string;
            channels?: number;
          }[];
        };
        const streams = parsed.streams ?? [];
        const v = streams.find((s) => s.codec_type === 'video');
        const rFps = parseRationalRate(v?.r_frame_rate);
        const avgFps = parseRationalRate(v?.avg_frame_rate);
        const videoMatches =
          v?.codec_name === 'h264' &&
          v.pix_fmt === 'yuv420p' &&
          v.width === expected.width &&
          v.height === expected.height &&
          Math.abs(rFps - expected.fps) < 1e-3 &&
          Math.abs(avgFps - expected.fps) < 1e-3;
        let audioCopyable = false;
        if (videoMatches && expected.needAudioCopy) {
          const a =
            expected.audioStreamIndex !== undefined
              ? streams.find((s) => s.index === expected.audioStreamIndex)
              : streams.find((s) => s.codec_type === 'audio');
          audioCopyable =
            a?.codec_type === 'audio' &&
            a.codec_name === 'aac' &&
            Number(a.sample_rate) === 48_000 &&
            a.channels === 2;
        }
        finish({ videoMatches, audioCopyable });
      } catch {
        finish({ videoMatches: false, audioCopyable: false });
      }
    });
  });
}

/**
 * Builds lossless `-c:v copy` FFmpeg arguments when the entire export is a single clean,
 * full-stage, unmasked, keyframe-0-aligned CFR H.264 clip matching the project grid.
 * Returns `null` when re-encoding is required.
 */
export async function tryBuildStreamCopyArgs(
  plan: ExportRenderPlan,
  outputPath: string,
  options: { readonly ffprobeBin?: string; readonly signal?: AbortSignal } = {},
): Promise<string[] | null> {
  const mode = (process.env['KATOR_EXPORT_STREAM_COPY'] ?? 'auto').trim().toLowerCase();
  if (mode === '0' || mode === 'off' || mode === 'false') return null;
  if (plan.captionAss) return null;

  const rangeStart = plan.rangeStartSec ?? 0;
  const rangeEnd = rangeStart + plan.totalDurationSec;
  const activeVisual: PlannedExportClip[] = [];
  const activeAudio: PlannedExportClip[] = [];
  for (const item of plan.clips) {
    const clipEnd = item.atSec + item.durationSec;
    if (clipEnd <= rangeStart + 1e-6 || item.atSec >= rangeEnd - 1e-6) continue;
    if (item.kind !== 'audio' && !item.hidden) activeVisual.push(item);
    if (!item.muted && item.hasAudio) activeAudio.push(item);
  }
  if (activeVisual.length !== 1 || activeVisual[0]!.within) return null;
  const clip = activeVisual[0]!;
  if (clip.kind !== 'video' || clip.frame || clip.masks?.length || clip.speed) return null;
  if (clip.look || clip.fades || clip.blend) return null;
  if (activeAudio.some((a) => a !== clip)) return null;

  const headTrim = Math.max(0, rangeStart - clip.atSec);
  const tailTrim = Math.max(0, clip.atSec + clip.durationSec - rangeEnd);
  const effectiveAt = Math.max(0, clip.atSec - rangeStart);
  const effectiveSourceIn = clip.sourceInSec + headTrim;
  const effectiveSourceOut = Math.max(effectiveSourceIn, clip.sourceOutSec - tailTrim);
  const effectiveDuration = effectiveSourceOut - effectiveSourceIn;

  // Must start cleanly at frame 0 (guaranteed IDR keyframe) and cover the full export duration.
  if (effectiveAt > 1e-6 || effectiveSourceIn > 1e-6) return null;
  if (Math.abs(effectiveDuration - plan.totalDurationSec) > 1e-4) return null;

  const fps = plan.fpsNumerator / plan.fpsDenominator;
  const hasOwnAudio = !clip.muted && clip.hasAudio;
  const needAudioCopy =
    hasOwnAudio &&
    (clip.volume ?? 1) === 1 &&
    !clip.soundFades &&
    !clip.soundKeyframes &&
    !(clip.ducks && clip.ducks.length > 0);
  const probe = await probeStreamCopyEligibility(
    clip.sourcePath,
    {
      width: plan.width,
      height: plan.height,
      fps,
      ...(clip.audioStreamIndex !== undefined ? { audioStreamIndex: clip.audioStreamIndex } : {}),
      needAudioCopy,
    },
    options,
  );
  if (!probe.videoMatches) return null;

  const totalDur = plan.totalDurationSec.toFixed(6);
  const args: string[] = [
    '-v',
    'error',
    '-nostdin',
    '-y',
    '-progress',
    'pipe:1',
    '-protocol_whitelist',
    'file',
    '-i',
    clip.sourcePath,
  ];
  if (probe.audioCopyable) {
    const audioMap =
      clip.audioStreamIndex !== undefined ? `0:${String(clip.audioStreamIndex)}` : '0:a:0';
    args.push(
      '-map',
      '0:v:0',
      '-map',
      audioMap,
      '-sn',
      '-dn',
      '-t',
      totalDur,
      '-c:v',
      'copy',
      '-c:a',
      'copy',
      '-movflags',
      '+faststart',
      '-f',
      'mp4',
      outputPath,
    );
    return args;
  }
  if (!hasOwnAudio) {
    args.push(
      '-f',
      'lavfi',
      '-t',
      totalDur,
      '-i',
      'anullsrc=channel_layout=stereo:sample_rate=48000',
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-sn',
      '-dn',
      '-t',
      totalDur,
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-movflags',
      '+faststart',
      '-f',
      'mp4',
      outputPath,
    );
    return args;
  }
  // Video stream copy + filtered/re-encoded AAC audio.
  // Copied video retains any FFmpeg negative-start shift (no setpts=PTS-STARTPTS), so audio
  // must trim from 0 in that same shifted clock rather than adding clip.startShiftSec.
  const audioSrc = audioInputLabel(0, clip);
  const gain = gainFilter(clip, rangeStart, plan.totalDurationSec);
  args.push(
    '-filter_complex',
    `[${audioSrc}]${trimAudioFilter(clip, '0', totalDur)}${gain}[aout]`,
    '-map',
    '0:v:0',
    '-map',
    '[aout]',
    '-sn',
    '-dn',
    '-t',
    totalDur,
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    outputPath,
  );
  return args;
}

/**
 * Probes whether a media file contains at least one audio stream via async cancellable ffprobe.
 * Fails closed (rejects) on launch error, non-zero exit, or timeout so audio is never silently dropped.
 */
function probeHasAudioStream(
  filePath: string,
  options: {
    readonly ffprobeBin?: string;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
  } = {},
): Promise<boolean> {
  const bin = options.ffprobeBin ?? resolveRuntimeTool('ffprobe');
  const timeoutMs = options.timeoutMs ?? 10_000;
  return new Promise<boolean>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('EXPORT_CANCELLED'));
      return;
    }
    const child = spawn(
      bin,
      [
        '-v',
        'error',
        '-select_streams',
        'a',
        '-show_entries',
        'stream=codec_type',
        '-of',
        'csv=p=0',
        filePath,
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const out: Buffer[] = [];
    let settled = false;
    let pendingError: Error | null = null;
    const finish = (err?: Error, value = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(value);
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
    const onAbort = () => killAndWait(new Error('EXPORT_CANCELLED'));
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => killAndWait(new Error('AUDIO_PROBE_TIMEOUT')), timeoutMs);
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.on('error', () => finish(pendingError ?? new Error('AUDIO_PROBE_FAILED')));
    child.on('close', (code) => {
      if (pendingError) {
        finish(pendingError);
      } else if (code !== 0) {
        finish(new Error('AUDIO_PROBE_FAILED'));
      } else {
        finish(undefined, Buffer.concat(out).toString('utf8').trim().length > 0);
      }
    });
  });
}

/** Validates exported MP4 against the expected render plan (codecs, dimensions, fps, frame-aware duration). */
export function validateExportedMp4(
  filePath: string,
  expected: Pick<
    ExportRenderPlan,
    'width' | 'height' | 'fpsNumerator' | 'fpsDenominator' | 'totalDurationSec'
  >,
  options: {
    readonly ffprobeBin?: string;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
  } = {},
): Promise<{
  readonly width: number;
  readonly height: number;
  readonly durationSeconds: number;
  readonly frameCount: number;
}> {
  const bin = options.ffprobeBin ?? resolveRuntimeTool('ffprobe');
  // Every frame is decoded and counted, so the limit grows with the film.
  const timeoutMs = options.timeoutMs ?? mediaJobTimeoutMs(15_000, expected.totalDurationSec);
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('EXPORT_CANCELLED'));
      return;
    }
    const child = spawn(
      bin,
      [
        '-v',
        'error',
        '-count_packets',
        '-show_entries',
        'stream=codec_type,codec_name,width,height,r_frame_rate,duration,nb_frames,nb_read_packets',
        '-of',
        'json',
        filePath,
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const out: Buffer[] = [];
    let settled = false;
    let pendingError: Error | null = null;
    const finish = (
      err?: Error,
      val?: {
        readonly width: number;
        readonly height: number;
        readonly durationSeconds: number;
        readonly frameCount: number;
      },
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(val!);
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
    const onAbort = () => killAndWait(new Error('EXPORT_CANCELLED'));
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(
      () => killAndWait(new Error('EXPORT_OUTPUT_VALIDATION_TIMEOUT')),
      timeoutMs,
    );
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.on('error', () => finish(pendingError ?? new Error('EXPORT_OUTPUT_VALIDATION_FAILED')));
    child.on('close', (code) => {
      if (pendingError) {
        finish(pendingError);
        return;
      }
      if (code !== 0) {
        finish(new Error('EXPORT_OUTPUT_VALIDATION_FAILED'));
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(out).toString('utf8')) as {
          streams?: {
            codec_type?: string;
            codec_name?: string;
            width?: number;
            height?: number;
            r_frame_rate?: string;
            duration?: string;
            nb_frames?: string;
            nb_read_packets?: string;
          }[];
        };
        const video = parsed.streams?.find((s) => s.codec_type === 'video');
        const audio = parsed.streams?.find((s) => s.codec_type === 'audio');
        const vDur = Number(video?.duration ?? 0);
        const aDur = Number(audio?.duration ?? 0);
        const nbFrames = Number(video?.nb_read_packets ?? video?.nb_frames ?? 0);
        const expectedFrames = Math.round(
          (expected.totalDurationSec * expected.fpsNumerator) / expected.fpsDenominator,
        );
        const expectedFps = expected.fpsNumerator / expected.fpsDenominator;
        const rateParts = (video?.r_frame_rate ?? '').split('/');
        const actualFps =
          rateParts.length === 2
            ? Number(rateParts[0]) / Number(rateParts[1])
            : Number(video?.r_frame_rate ?? 0);
        const videoTol = Math.max(0.05, (1.5 * expected.fpsDenominator) / expected.fpsNumerator);
        if (
          video?.codec_name !== 'h264' ||
          audio?.codec_name !== 'aac' ||
          video.width !== expected.width ||
          video.height !== expected.height ||
          !Number.isFinite(actualFps) ||
          Math.abs(actualFps - expectedFps) > 0.05 ||
          !Number.isInteger(nbFrames) ||
          nbFrames <= 0 ||
          nbFrames !== expectedFrames ||
          !Number.isFinite(vDur) ||
          Math.abs(vDur - expected.totalDurationSec) > videoTol ||
          !Number.isFinite(aDur) ||
          Math.abs(aDur - expected.totalDurationSec) > 0.12
        ) {
          finish(new Error('EXPORT_OUTPUT_PLAN_MISMATCH'));
          return;
        }
        finish(undefined, {
          width: video.width,
          height: video.height,
          durationSeconds: vDur,
          frameCount: nbFrames,
        });
      } catch {
        finish(new Error('EXPORT_OUTPUT_VALIDATION_FAILED'));
      }
    });
  });
}

/**
 * Compiles canonical `film.html` + `ProjectMetadata` into a timeline-faithful render plan.
 * Fails closed on unsupported elements (never silently discards accepted composition content).
 */
export async function buildCompositionRenderPlan(
  filmHtml: string,
  metadata: ProjectMetadata,
  options: {
    readonly ffprobeBin?: string;
    readonly signal?: AbortSignal;
    readonly templates?: ExportTemplateSource;
    readonly range?: ExportRange;
    /** Leaves out all sound, so that a question about it cannot stop a single frame. */
    readonly pictureOnly?: boolean;
    /** Leaves out everything to look at, so that no title has to be drawn to hear the film. */
    readonly soundOnly?: boolean;
    /** Stream inventories for the audio choice; probes the file directly when omitted. */
    readonly inventories?: {
      get(asset: { sha256: string; locator: string }): Promise<StreamInventory>;
    };
  } = {},
): Promise<ExportRenderPlan> {
  const doc = parseFilmComposition(filmHtml, {
    rateNumerator: metadata.defaultTimebase.rateNumerator,
    rateDenominator: metadata.defaultTimebase.rateDenominator,
  });

  const assetByAlias = new Map(metadata.assets.map((a) => [a.aliasPath, a]));
  const assetByLocator = new Map(metadata.assets.map((a) => [a.locator, a]));
  const audioStreamCache = new Map<string, boolean>();
  const audioChoiceCache = new Map<
    string,
    { audioStreamIndex?: number; audioDelayMs?: number; startShiftSec?: number } | null
  >();
  const inventoryCache = new Map<string, StreamInventory>();
  const inventories = options.inventories ?? {
    get: (asset: { sha256: string; locator: string }) =>
      probeStreamInventory(asset.locator, asset.sha256, {
        ...(options.signal ? { signal: options.signal } : {}),
      }),
  };
  const getInventory = async (asset: MediaAssetRecord): Promise<StreamInventory> => {
    const cached = inventoryCache.get(asset.assetId);
    if (cached) return cached;
    const inventory = await inventories.get(asset);
    inventoryCache.set(asset.assetId, inventory);
    return inventory;
  };
  const computeStartShiftSec = (inventory: StreamInventory): number => {
    const containerStartSec = inventory.container.start
      ? rationalTimeToSeconds(inventory.container.start)
      : 0;
    const videoStart = inventory.streams.find((stream) => stream.codecType === 'video')?.start;
    const videoStartSec = videoStart ? rationalTimeToSeconds(videoStart) : 0;
    return containerStartSec < 0 ? Math.max(0, videoStartSec - containerStartSec) : 0;
  };
  const clips: PlannedExportClip[] = [];
  let maxEndSec = 0;
  const ducking = duckSpans(doc);
  const groups = filmGroups(doc);
  // A picture and its linked sound that still match are rendered as one input, as before the
  // sound was separated. Sound that was moved, trimmed or unlinked is mixed on its own.
  const folded = foldLinkedAudio(flattenGroups(doc));
  const foldedAudioIds = new Set([...folded.values()].map((sound) => sound.clip.id));
  const isMuted = (track: ParsedTrack) =>
    track.attrs['muted'] === true || track.attrs['muted'] === 'true';
  /** The stream a video asset plays, or null when it has no sound. */
  const resolveVideoSound = async (
    asset: MediaAssetRecord,
  ): Promise<{
    audioStreamIndex?: number;
    audioDelayMs?: number;
    startShiftSec?: number;
  } | null> => {
    // A Matroska original, or one with a recorded choice, uses exactly its selected stream;
    // a "choice required" asset stops the export instead of mixing in a guessed track.
    const cached = audioChoiceCache.get(asset.assetId);
    if (cached !== undefined) return cached;
    const inventory = needsExplicitAudio(asset) ? await getInventory(asset) : null;
    const audio: PlaybackAudio = inventory
      ? resolvePlaybackAudioFromInventory(asset, inventory)
      : { kind: 'legacy' };
    if (audio.kind === 'stream') {
      const startShiftSec = inventory ? computeStartShiftSec(inventory) : 0;
      const resolved = {
        audioStreamIndex: audio.streamIndex,
        ...(audio.delayMs !== undefined ? { audioDelayMs: audio.delayMs } : {}),
        ...(startShiftSec > 0 ? { startShiftSec } : {}),
      };
      audioChoiceCache.set(asset.assetId, resolved);
      return resolved;
    }
    if (audio.kind !== 'legacy') {
      audioChoiceCache.set(asset.assetId, null);
      return null;
    }
    let found = audioStreamCache.get(asset.locator);
    if (found === undefined) {
      found = await probeHasAudioStream(asset.locator, options);
      audioStreamCache.set(asset.locator, found);
    }
    const resolved = found ? {} : null;
    audioChoiceCache.set(asset.assetId, resolved);
    return resolved;
  };
  const fps = doc.timebase.rateNumerator / doc.timebase.rateDenominator;
  // Whole frames, so the cut lands exactly where the preview shows it.
  const toFrame = (sec: number) => Math.round(sec * fps) / fps;
  const range = options.range
    ? { startSec: toFrame(options.range.startSec), endSec: toFrame(options.range.endSec) }
    : null;
  let captionAss: string | undefined;
  let captionSpec:
    { readonly cues: readonly CaptionCue[]; readonly style: CaptionStyle } | undefined;
  const outsideRange = (atSec: number, durationSec: number) =>
    range !== null && (atSec >= range.endSec || atSec + durationSec <= range.startSec);

  /** Where the pieces of a group are drawn and when they are seen. */
  interface GroupPlan {
    readonly within: NonNullable<PlannedExportClip['within']>;
    /** Set when the group has a picture of its own, `scale` times as large as the stage. */
    readonly canvas: { readonly id: string; readonly scale: number } | null;
  }

  /** Adds a group: a picture of its own when it has settings, and what is on it either way. */
  const planGroup = async (clip: ParsedClip, muted: boolean, hidden: boolean) => {
    const group = groups.get(clip.id)!;
    const atSec = rationalTimeToSeconds(clip.at);
    const durationSec =
      rationalTimeToSeconds(clip.sourceOut) - rationalTimeToSeconds(clip.sourceIn);
    maxEndSec = Math.max(maxEndSec, atSec + durationSec);
    if (durationSec <= 0 || outsideRange(atSec, durationSec)) return;
    const framing = clipFraming(clip);
    const keyframes = clipKeyframes(clip);
    const look = clipLook(clip);
    const shape = clipShape(clip);
    const fades = clipFades(clip);
    const motion = framing || hasMotion(keyframes) ? titleMotion(framing, keyframes, doc) : null;
    // Without settings the pieces are drawn straight on the film, as if they were not grouped,
    // unless one of them blends: it does so only with the others in the group.
    const blend = clipBlend(clip);
    const settings = motion ?? look ?? shape ?? fades ?? blend;
    const plain = !settings && !keyframes.length && !groupBlends(group);
    const window = { x: 0, y: 0, width: doc.width, height: doc.height };
    const { x, y } = groupMiddle(clip);
    const middle = { x: x * doc.width, y: y * doc.height };
    const scale = motion ? groupDrawScale(doc, motion.maxZoom) : 1;
    if (!plain) {
      clips.push({
        clip,
        kind: 'group',
        sourcePath: '',
        sha256: '',
        atSec,
        sourceInSec: rationalTimeToSeconds(clip.sourceIn),
        sourceOutSec: rationalTimeToSeconds(clip.sourceOut),
        durationSec,
        muted,
        hidden,
        hasAudio: false,
        title: {
          window,
          middle,
          scale,
          place: motion ? titleReach({ window, middle }, framing, keyframes, null, doc) : window,
        },
        keyframes,
        ...(motion ? { motion } : {}),
        ...(look ? { look } : {}),
        ...(shape ? { shape } : {}),
        ...(fades ? { fades } : {}),
        ...(blend ? { blend } : {}),
      });
    }
    const inside: GroupPlan = {
      within: { clip, startSec: atSec, endSec: atSec + durationSec },
      canvas: plain ? null : { id: clip.id, scale },
    };
    for (const track of placedContents(group)) await planTrack(track, inside);
  };

  const planTrack = async (track: ParsedTrack, inside: GroupPlan | null) => {
    const scale = inside?.canvas?.scale ?? 1;
    const stage = { width: doc.width * scale, height: doc.height * scale };
    const placement = inside
      ? {
          within: inside.within,
          ...(inside.canvas ? { canvasId: inside.canvas.id } : {}),
        }
      : {};
    /** Whether none of a clip is in the export, or in what a group shows. */
    const isUnseen = (atSec: number, durationSec: number) =>
      outsideRange(atSec, durationSec) ||
      (inside !== null &&
        (atSec >= inside.within.endSec - 1e-6 ||
          atSec + durationSec <= inside.within.startSec + 1e-6));
    /** A group ends where its clip does, whatever is in it. */
    const reaches = (endSec: number) => {
      if (!inside) maxEndSec = Math.max(maxEndSec, endSec);
    };
    /** A piece can begin before a group that was made shorter at its start. */
    const startOf = (atSec: number) => (inside ? atSec : Math.max(0, atSec));
    const muted = isMuted(track);
    const hidden =
      options.soundOnly === true ||
      track.attrs['hidden'] === true ||
      track.attrs['hidden'] === 'true';
    if (isCaptionTrack(track)) {
      const cues = captionTrackCues(track);
      for (const cue of cues) maxEndSec = Math.max(maxEndSec, cue.endMs / 1000);
      if (!hidden && cues.length) {
        const startMs = range ? Math.round(Math.max(0, range.startSec) * 1000) : 0;
        const endMs = range ? Math.round(range.endSec * 1000) : Number.POSITIVE_INFINITY;
        const visibleCues = range
          ? cues
              .filter((cue) => cue.endMs > startMs && cue.startMs < endMs)
              .map((cue) => ({
                ...cue,
                startMs: Math.max(0, cue.startMs - startMs),
                endMs: Math.min(endMs, cue.endMs) - startMs,
              }))
          : cues;
        if (visibleCues.length) {
          const style = captionTrackStyle(track);
          captionSpec = { cues: visibleCues, style };
          captionAss = buildCaptionAss({
            cues: visibleCues,
            style,
            width: doc.width,
            height: doc.height,
            fps,
          });
        }
      }
    }
    for (const clip of track.clips) {
      if (clip.disabled || isCaptionClip(clip) || foldedAudioIds.has(clip.id)) continue;
      if (isGroupClip(clip)) {
        await planGroup(clip, muted, hidden);
        continue;
      }
      if (isTemplateClip(clip)) {
        const atSec = rationalTimeToSeconds(clip.at);
        const durationSec =
          rationalTimeToSeconds(clip.sourceOut) - rationalTimeToSeconds(clip.sourceIn);
        if (durationSec <= 0) continue;
        reaches(startOf(atSec) + durationSec);
        // A hidden track draws nothing, so its templates are neither drawn nor required.
        if (hidden || isUnseen(atSec, durationSec)) continue;
        const shot = options.templates?.shots.get(clip.sourcePath);
        if (!shot) throw new Error('TEMPLATE_SHOT_MISSING');
        const timing = templateClipTiming(clip, shot);
        const drawing = {
          templateId: shot.templateId,
          version: shot.version,
          props: shot.props,
          width: doc.width,
          height: doc.height,
          ...(options.signal ? { signal: options.signal } : {}),
        };
        const keyframes = clipKeyframes(clip);
        const framing = clipFraming(clip);
        const look = clipLook(clip);
        const shape = clipShape(clip);
        const blend = clipBlend(clip);
        const motion =
          framing || hasMotion(keyframes) ? titleMotion(framing, keyframes, doc) : null;
        let title: PlacedTitle | null = null;
        let detail: { readonly window: PixelRect; readonly scale: number } | null = null;
        if (motion || look || shape || keyframes.length || scale > 1) {
          const layout = layoutTemplate(shot.templateId, shot.props, doc);
          const box = titleBox(layout);
          const window = titleWindow(layout);
          const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          const slide = templateSlide(shot.props.motion, timing.templateDurationSec, doc);
          const place = motion
            ? titleReach({ window, middle }, framing, keyframes, slide, doc)
            : window;
          // The entrance of a title is a movie of the whole stage, which is not drawn larger.
          const drawScale = isTitleTextMotion(shot.props.motion)
            ? 1
            : titleDrawScale(window, (motion?.maxZoom ?? 1) * scale);
          detail = { window, scale: drawScale };
          title = {
            window: enlarged(window, scale),
            middle: { x: middle.x * scale, y: middle.y * scale },
            place: enlarged(place, scale),
            scale: drawScale / scale,
          };
        }
        const entrance = await options.templates!.ensureEntrance({
          ...drawing,
          durationSeconds: timing.templateDurationSec,
          fps: doc.timebase.rateNumerator / doc.timebase.rateDenominator,
          ...(detail ? { detail } : {}),
        });
        const sourcePath =
          entrance?.moviePath ??
          (
            await options.templates!.ensureRaster({
              ...drawing,
              ...(detail ? { detail } : {}),
            })
          ).imagePath;
        clips.push({
          clip,
          kind: 'template',
          sourcePath,
          sha256: '',
          atSec: startOf(timing.atSec),
          sourceInSec: Math.max(0, timing.sourceInSec),
          sourceOutSec: timing.sourceOutSec,
          durationSec,
          muted,
          hidden,
          hasAudio: false,
          templateDurationSec: timing.templateDurationSec,
          fadeSec: timing.fadeSec,
          fadesIn: !hasOwnEntrance(shot.props.motion),
          entrance: entrance !== null,
          entranceWhole: entrance?.detailed === false,
          slide: templateSlide(shot.props.motion, timing.templateDurationSec, stage),
          ...placement,
          ...(title ? { title, keyframes } : {}),
          ...(motion
            ? {
                motion: {
                  ...motion,
                  width: motion.width * scale,
                  height: motion.height * scale,
                },
              }
            : {}),
          ...(look ? { look } : {}),
          ...(shape ? { shape } : {}),
          ...(blend ? { blend } : {}),
        });
        continue;
      }
      if (clip.tag !== 'video' && clip.tag !== 'img' && clip.tag !== 'audio') {
        throw new Error(`UNSUPPORTED_EXPORT_ELEMENT:${clip.tag}`);
      }
      const asset = assetByAlias.get(clip.sourcePath) ?? assetByLocator.get(clip.sourcePath);
      if (!asset) {
        throw new Error(`MISSING_ORIGINAL_ASSET:${clip.sourcePath}`);
      }
      const atSec = startOf(rationalTimeToSeconds(clip.at));
      const sourceInSec = Math.max(0, rationalTimeToSeconds(clip.sourceIn));
      const sourceOutSec = Math.max(sourceInSec, rationalTimeToSeconds(clip.sourceOut));
      const speed = clipSpeed(clip);
      const durationSec =
        speed === 1
          ? sourceOutSec - sourceInSec
          : rationalTimeToSeconds(clipTimelineDuration(clip));
      if (durationSec <= 0) continue;
      reaches(atSec + durationSec);
      if (isUnseen(atSec, durationSec)) continue;

      const linkedSound = folded.get(clip.id);
      const isVideoAsset = inferMediaKind(asset.codec, asset.aliasPath) === 'video';
      let sound: {
        audioStreamIndex?: number;
        audioDelayMs?: number;
        startShiftSec?: number;
      } | null = null;
      if (options.pictureOnly) {
        // No sound to look up.
      } else if (clip.tag === 'audio') {
        // An audio clip can play the sound of a video.
        sound = isVideoAsset ? await resolveVideoSound(asset) : {};
      } else if (clip.tag === 'video' && (linkedSound || clipPlaysEmbeddedAudio(clip))) {
        sound = await resolveVideoSound(asset);
      }
      let videoStartShiftSec = sound?.startShiftSec ?? 0;
      if (clip.tag === 'video' && !sound?.startShiftSec && needsExplicitAudio(asset)) {
        videoStartShiftSec = computeStartShiftSec(await getInventory(asset));
      }

      const endSec = atSec + durationSec;
      const look = clip.tag === 'audio' ? null : clipLook(clip);
      const blend = clip.tag === 'audio' ? null : clipBlend(clip);
      const fades = clip.tag === 'audio' ? null : clipFades(clip);
      const soundFades = sound ? clipFades(linkedSound?.clip ?? clip) : null;
      // Everything after the turn, masks included, works on the turned picture.
      const source = turnedSize({ width: asset.width, height: asset.height }, look);
      const framing = clip.tag === 'audio' ? null : clipFraming(clip);
      const masks = clip.tag === 'audio' ? [] : clipMasks(clip);
      const volume = clipVolume(linkedSound?.clip ?? clip) / 100;
      const ducks = duckSpansFor(ducking, linkedSound?.track.id ?? track.id, atSec, endSec);
      const keyframes = clipKeyframes(clip);
      const soundKeyframes = linkedSound ? clipKeyframes(linkedSound.clip) : keyframes;
      const pictureKeyframes = clip.tag === 'audio' ? [] : keyframes;
      const motion =
        hasMotion(pictureKeyframes) && source.width > 0 && source.height > 0
          ? pictureMotion(framing, pictureKeyframes, source, stage)
          : null;
      const shape = clip.tag === 'audio' ? null : clipShape(clip);
      const changes =
        pictureKeyframes.some((item) => item.opacity !== undefined) ||
        (shape !== null && hasShapeMotion(pictureKeyframes));
      const frame =
        (framing ||
          look ||
          blend ||
          fades ||
          motion ||
          changes ||
          shape ||
          asset.transparent ||
          inside?.canvas) &&
        clip.tag !== 'audio' &&
        source.width > 0 &&
        source.height > 0
          ? framingRect(framing, source, stage)
          : null;
      // Blended or on a group's picture a video is mixed as colours, so they are worked out here.
      const matrix =
        (inside?.canvas || blend) && clip.tag === 'video' && !hidden
          ? await videoColorMatrix(asset.locator, Math.min(asset.width, asset.height), options)
          : null;
      clips.push({
        ...placement,
        ...(matrix && !matrix.stated && matrix.name !== 'bt601' ? { matrix: matrix.name } : {}),
        // A picture that is see-through or coloured is placed exactly, without black bars that
        // would cover what is below or change colour with it. The preview does the same.
        ...(frame ? { frame } : {}),
        ...(frame && !motion && (framing?.crop || framing?.angle)
          ? { shown: shownPicture(framing, frame) }
          : {}),
        ...(frame && shape ? { shape } : {}),
        ...(look ? { look } : {}),
        ...(blend ? { blend } : {}),
        ...(fades ? { fades } : {}),
        ...(soundFades ? { soundFades } : {}),
        ...(motion ? { motion } : {}),
        ...(motion || changes ? { keyframes: pictureKeyframes } : {}),
        ...(sound && soundKeyframes.some((item) => item.volume !== undefined)
          ? { soundKeyframes }
          : {}),
        ...(masks.length
          ? {
              masks: masks.map((mask) => ({ rect: maskPixelRect(mask, source), mode: mask.mode })),
              maskSigma: maskBlurSigma(source),
            }
          : {}),
        ...(volume !== 1 ? { volume } : {}),
        ...(ducks.length ? { ducks } : {}),
        clip,
        kind: clip.tag === 'img' ? 'image' : clip.tag,
        sourcePath: asset.locator,
        sha256: asset.sha256,
        atSec,
        sourceInSec,
        sourceOutSec,
        durationSec,
        ...(speed !== 1 ? { speed } : {}),
        muted: linkedSound ? isMuted(linkedSound.track) : muted,
        hidden,
        hasAudio: sound !== null,
        ...(asset.transparent && clip.tag === 'video'
          ? { alphaDecoder: asset.codec === 'vp8' ? 'libvpx' : 'libvpx-vp9' }
          : {}),
        ...(asset.width > 0 && asset.height > 0
          ? { sourceWidth: source.width, sourceHeight: source.height }
          : {}),
        ...sound,
        ...(videoStartShiftSec > 0 ? { startShiftSec: videoStartShiftSec } : {}),
      });
    }
  };
  for (const track of doc.tracks) await planTrack(track, null);

  if ((clips.length === 0 && !captionAss && !range) || maxEndSec <= 0) {
    throw new Error('NO_EXPORTABLE_CLIPS');
  }
  // Captions end on a millisecond, which can be just past the last frame. FFmpeg would then write
  // one frame more than planned.
  const contentEndSec = toFrame(maxEndSec);
  const startSec = range ? Math.max(0, range.startSec) : 0;
  const endSec = range ? Math.min(range.endSec, contentEndSec) : contentEndSec;
  if (endSec - startSec < 1 / fps - 1e-6) throw new Error('EXPORT_RANGE_INVALID');

  // Pictures are written with the colour matrix the footage uses, so a frame taken from a video
  // has the same colours as the video around it.
  const footage = clips.find((item) => item.kind === 'video' && !item.hidden);
  const pictureMatrix =
    footage &&
    clips.some(
      (item) => (item.kind === 'image' || item.kind === 'group' || item.blend) && !item.hidden,
    )
      ? await videoColorMatrix(
          footage.sourcePath,
          Math.min(footage.sourceWidth ?? 0, footage.sourceHeight ?? 0),
          options,
        )
      : null;

  return {
    width: doc.width,
    height: doc.height,
    fpsNumerator: doc.timebase.rateNumerator,
    fpsDenominator: doc.timebase.rateDenominator,
    totalDurationSec: endSec - startSec,
    ...(startSec > 0 ? { rangeStartSec: startSec } : {}),
    ...(pictureMatrix && pictureMatrix.name !== 'bt601' ? { pictureMatrix } : {}),
    ...(captionAss ? { captionAss } : {}),
    ...(captionSpec ? { captionSpec } : {}),
    clips,
  };
}

/**
 * Trims a clip's sound and restarts it at zero, at 48 kHz stereo. When the original's sound starts
 * after its picture, the gap is filled with silence instead of being closed. The gap comes from the
 * decoded timestamps: FFmpeg versions differ in whether AAC priming counts towards a stated start.
 */
function trimAudioFilter(item: PlannedExportClip, start: string, end: string): string {
  const trim = `atrim=start=${start}:end=${end}`;
  const restart = item.audioDelayMs
    ? `asetpts=PTS-${start}/TB,aresample=48000:async=1:first_pts=0`
    : 'asetpts=PTS-STARTPTS,aresample=48000';
  return `${trim},${restart},aformat=channel_layouts=stereo${tempoFilter(item.speed ?? 1)}`;
}

/**
 * Speeds sound up or slows it down at its own pitch, as a browser does in the preview. One
 * `atempo` keeps every sample only from half to double speed, so larger changes are chained.
 */
export function tempoFilter(speed: number): string {
  const factors: number[] = [];
  let rest = speed;
  while (rest > 2) {
    factors.push(2);
    rest /= 2;
  }
  while (rest < 0.5) {
    factors.push(0.5);
    rest /= 0.5;
  }
  if (rest !== 1) factors.push(rest);
  return factors.map((factor) => `,atempo=${String(Number(factor.toFixed(6)))}`).join('');
}

/** The clip's audio input: its chosen stream by absolute index, or the input's first audio. */
function audioInputLabel(index: number, item: PlannedExportClip): string {
  return item.audioStreamIndex !== undefined
    ? `${String(index)}:${String(item.audioStreamIndex)}`
    : `${String(index)}:a`;
}

/** Clip volume and ducking, after the clip is placed so `t` is range-local time (see `duckGainAt`). */
function gainFilter(
  item: PlannedExportClip,
  rangeStartSec = 0,
  totalDurationSec = Number.POSITIVE_INFINITY,
): string {
  const volume = item.volume ?? 1;
  const ducks = (item.ducks ?? [])
    .map((d) => ({
      startSec: d.startSec - rangeStartSec,
      endSec: d.endSec - rangeStartSec,
      level: d.level,
    }))
    .filter((d) => d.endSec > 0 && d.startSec < totalDurationSec);
  const fade = fadeSeconds(item.soundFades, item.durationSec);
  const startSec = item.atSec - rangeStartSec;
  const endSec = startSec + item.durationSec;
  const ramps = [
    ...(fade.in > 0 ? [`clip((t-(${startSec.toFixed(4)}))/${fade.in.toFixed(4)},0,1)`] : []),
    ...(fade.out > 0 ? [`clip((${endSec.toFixed(4)}-t)/${fade.out.toFixed(4)},0,1)`] : []),
  ];
  const percent = keyframeExpression(
    item.soundKeyframes ?? [],
    'volume',
    sourceTime(item, 't', -startSec),
    item.sourceInSec,
    item.sourceOutSec,
  );
  const level = percent && `${percent}/100`;
  if (!level && volume === 1 && !ducks.length && !ramps.length) return '';
  if (!level && !ducks.length && !ramps.length) return `,volume=${volume.toFixed(2)}`;
  const gain = ducks
    .map(({ startSec, endSec, level }) => {
      const ramp = Math.min(DUCK_RAMP_SECONDS, (endSec - startSec) / 2).toFixed(4);
      const depth = `clip(min((t-${startSec.toFixed(4)})/${ramp},(${endSec.toFixed(4)}-t)/${ramp}),0,1)`;
      return `(1-${(1 - level).toFixed(2)}*${depth})`;
    })
    .reduce<string | null>((all, next) => (all ? `min(${all},${next})` : next), null);
  const factors = [level ?? volume.toFixed(2), ...(gain ? [gain] : []), ...ramps].join('*');
  return `,volume=volume='${factors}':eval=frame`;
}

/** Turns and colours a picture, before anything else is done to it. Starts with a comma. */
function lookFilter(item: PlannedExportClip): string {
  const { look } = item;
  if (!look) return '';
  const parts: string[] = [];
  if (look.rotate === 90) parts.push('transpose=clock');
  if (look.rotate === 270) parts.push('transpose=cclock');
  const half = look.rotate === 180;
  if (look.flipX !== half) parts.push('hflip');
  if (look.flipY !== half) parts.push('vflip');
  const color = lookColor(look);
  if (color) {
    // Brightness and contrast scale luma and chroma alike, so no trip through RGB is needed. Luma
    // is clipped in between, as the preview does.
    const chromaGain = color.saturation * color.brightness * color.contrast;
    const chroma = `clip(128+${chromaGain.toFixed(4)}*(val-128),minval,maxval)`;
    const lit = `clip(${color.brightness.toFixed(4)}*(val-minval),0,maxval-minval)`;
    const middle = '(maxval-minval)/2';
    const luma = `clip(minval+${middle}+${color.contrast.toFixed(4)}*(${lit}-${middle}),minval,maxval)`;
    parts.push(
      `format=${item.kind === 'image' || item.alphaDecoder ? 'yuva420p' : 'yuv420p'}`,
      `lutyuv=y='${luma}':u='${chroma}':v='${chroma}'`,
    );
  }
  return parts.map((part) => `,${part}`).join('');
}

function hasAlpha(item: PlannedExportClip): boolean {
  return (
    Boolean(item.alphaDecoder) ||
    Boolean(item.fades) ||
    Boolean(item.keyframes) ||
    Boolean(item.shape) ||
    Boolean(item.shown?.angle) ||
    (item.look?.opacity ?? 100) < 100
  );
}

/**
 * Opacity and fades, for frames that start at zero. Frame times are first moved to where they are
 * in the clip, so an export range or part that starts inside a fade continues it.
 */
function alphaFilter(item: PlannedExportClip, headTrimSec: number): string {
  if (!hasAlpha(item)) return '';
  const opacity = item.look?.opacity ?? 100;
  const fade = fadeSeconds(item.fades, item.durationSec);
  return [
    ',format=yuva420p',
    ...(opacity < 100 ? [`lutyuv=a='val*${(opacity / 100).toFixed(2)}'`] : []),
    ...(fade.in > 0 || fade.out > 0
      ? [`setpts=PTS-STARTPTS+round(${headTrimSec.toFixed(6)}/TB)`]
      : []),
    ...(fade.in > 0 ? [`fade=t=in:st=0:d=${fade.in.toFixed(6)}:alpha=1`] : []),
    ...(fade.out > 0
      ? [
          `fade=t=out:st=${(item.durationSec - fade.out).toFixed(6)}:d=${fade.out.toFixed(6)}:alpha=1`,
        ]
      : []),
  ].join(',');
}

/** Source seconds, from a clock that reads `-shiftSec` when the clip starts. */
function sourceTime(item: PlannedExportClip, clock: string, shiftSec: number): string {
  const elapsed = `(${clock}${shiftSec < 0 ? '-' : '+'}${Math.abs(shiftSec).toFixed(6)})`;
  return `(${item.sourceInSec.toFixed(6)}+${elapsed}*${String(item.speed ?? 1)})`;
}

function pictureMotion(
  framing: ClipFraming | null,
  keyframes: readonly ClipKeyframe[],
  source: { readonly width: number; readonly height: number },
  stage: { readonly width: number; readonly height: number },
): PictureMotion {
  const zooms = keyframes.flatMap((item) => item.zoom ?? []);
  if (!zooms.length) zooms.push(framing?.zoom ?? 1);
  const { width, height } = framingRect(
    { ...DEFAULT_FRAMING, mode: framing?.mode ?? 'fit' },
    source,
    stage,
    true,
  );
  return {
    framing,
    width,
    height,
    minZoom: Math.min(...zooms),
    maxZoom: Math.max(...zooms),
  };
}

const enlarged = ({ x, y, width, height }: PixelRect, scale: number): PixelRect => ({
  x: x * scale,
  y: y * scale,
  width: width * scale,
  height: height * scale,
});

function titleMotion(
  framing: ClipFraming | null,
  keyframes: readonly ClipKeyframe[],
  stage: { readonly width: number; readonly height: number },
): PictureMotion {
  return pictureMotion(framing && { ...framing, mode: 'fit' }, keyframes, stage, stage);
}

/** The part of the stage a moving title can cover, in even pixels. */
function titleReach(
  { window, middle }: Pick<PlacedTitle, 'window' | 'middle'>,
  framing: ClipFraming | null,
  keyframes: readonly ClipKeyframe[],
  slide: TemplateSlide | null,
  stage: { readonly width: number; readonly height: number },
): PixelRect {
  // Between two keyframes a value never leaves the range of the two.
  const range = (key: 'zoom' | 'x' | 'y' | 'angle', fixed: number) => {
    const values = keyframes.flatMap((item) => item[key] ?? []);
    return values.length ? [Math.min(...values), Math.max(...values)] : [fixed, fixed];
  };
  const [, zoom] = range('zoom', framing?.zoom ?? 1);
  const [from, to] = range('angle', framing?.angle ?? 0).map((angle) => (angle * Math.PI) / 180);
  /** How far a corner of the window gets in a direction while it turns. */
  const furthest = (direction: number) =>
    zoom! *
    Math.max(
      ...[window.x, window.x + window.width].flatMap((x) =>
        [window.y, window.y + window.height].map((y) => {
          const start = Math.atan2(y - middle.y, x - middle.x) - direction;
          const [low, high] = [start + from!, start + to!];
          const passes = Math.floor(high / (2 * Math.PI)) >= Math.ceil(low / (2 * Math.PI));
          const most = passes ? 1 : Math.max(Math.cos(low), Math.cos(high));
          return Math.hypot(x - middle.x, y - middle.y) * most;
        }),
      ),
    );
  // A little more, for the soft edges that enlarging draws.
  const margin = 4;
  const along = (axis: 'x' | 'y', size: number, direction: number) => {
    const [least, most] = range(axis, framing?.[axis] ?? 0).map((part) => part * size);
    const slid = slide?.[axis] ?? 0;
    const low = middle[axis] + least! + Math.min(0, slid) - furthest(direction + Math.PI) - margin;
    const high = middle[axis] + most! + Math.max(0, slid) + furthest(direction) + margin;
    const start = Math.min(size - 2, Math.max(0, Math.floor(low / 2) * 2));
    return { start, length: Math.max(2, Math.min(size, Math.ceil(high / 2) * 2) - start) };
  };
  const x = along('x', stage.width, 0);
  const y = along('y', stage.height, Math.PI / 2);
  return { x: x.start, y: y.start, width: x.length, height: y.length };
}

/** Of what lies below a blended clip, one frame in this many is mixed while the clip is not seen. */
const BLEND_IDLE_FRAMES = 10;

/** Clear space around a moving picture, so its edges blend with what is below them. */
const MOTION_BORDER = 4;

/**
 * The `perspective` filter that shows a prepared picture where its framing and keyframes say.
 * Frames must arrive on the project grid, the first one `headTrimSec` into the clip.
 */
function movedCorners(
  item: PlannedExportClip,
  { framing }: PictureMotion,
  plan: ExportRenderPlan,
  headTrimSec: number,
  canvas: {
    readonly canvasWidth: number;
    readonly canvasHeight: number;
    /** Pixels of the canvas for one of the stage. */
    readonly detail: number;
    /** The corner of the canvas on the stage. */
    readonly corner?: { readonly x: number; readonly y: number };
    /** What the picture grows and turns around when it is in its place, on the stage. */
    readonly middle: { readonly x: number; readonly y: number };
    /** The same point in the prepared picture, and how many of its pixels one stage pixel takes. */
    readonly centerX: number;
    readonly centerY: number;
    readonly scaleX: number;
    readonly scaleY: number;
  },
): string {
  const { canvasWidth, canvasHeight, detail, middle, corner = { x: 0, y: 0 } } = canvas;
  const time = sourceTime(
    item,
    // `perspective` counts its first frame as 1.
    `(on-1)*${String(plan.fpsDenominator)}/${String(plan.fpsNumerator)}`,
    headTrimSec,
  );
  const value = (property: KeyframeProperty, fixed: number) =>
    keyframeExpression(
      item.keyframes ?? [],
      property,
      time,
      item.sourceInSec + headTrimSec * (item.speed ?? 1),
      item.sourceOutSec,
    ) ?? `(${String(fixed)})`;
  const zoom = value('zoom', framing?.zoom ?? 1);
  // A title's own slide into its place comes on top.
  const slid = (start: number) =>
    start && item.slide
      ? `-(${String(start)})*pow(clip(1-${time}/${item.slide.seconds.toFixed(9)},0,1),3)`
      : '';
  const x = value('x', framing?.x ?? 0);
  const y = value('y', framing?.y ?? 0);
  const angle = value('angle', framing?.angle ?? 0);
  const turn = `(${angle}*PI/180)`;
  const upright = angle === '(0)';
  // Where each corner of the canvas looks in the prepared picture. Pixels are measured at their
  // middle, half a pixel in.
  const corners = [
    [0, 0],
    [canvasWidth, 0],
    [0, canvasHeight],
    [canvasWidth, canvasHeight],
  ].flatMap(([cornerX, cornerY], i) => {
    const dx = `(${String((cornerX! + 0.5) / detail + corner.x - middle.x)}-${x}*${String(plan.width)}${slid(item.slide?.x ?? 0)})`;
    const dy = `(${String((cornerY! + 0.5) / detail + corner.y - middle.y)}-${y}*${String(plan.height)}${slid(item.slide?.y ?? 0)})`;
    const alongX = upright ? dx : `(${dx}*cos${turn}+${dy}*sin${turn})`;
    const alongY = upright ? dy : `(${dy}*cos${turn}-${dx}*sin${turn})`;
    return [
      `x${String(i)}='${String(canvas.centerX - 0.5)}+${alongX}*${canvas.scaleX.toFixed(8)}/${zoom}'`,
      `y${String(i)}='${String(canvas.centerY - 0.5)}+${alongY}*${canvas.scaleY.toFixed(8)}/${zoom}'`,
    ];
  });
  return `perspective=${corners.join(':')}:interpolation=cubic:sense=source:eval=frame`;
}

/** Cuts the stage, or the part of it that is needed, out of the canvas a picture was moved on. */
function stageOfCanvas(
  { width, height }: { readonly width: number; readonly height: number },
  detail: number,
): readonly string[] {
  return [
    `crop=${String(width * detail)}:${String(height * detail)}:0:0:exact=1`,
    ...(detail > 1 ? [`scale=${String(width)}:${String(height)}:flags=area`] : []),
  ];
}

/**
 * Moves, zooms and turns a title on a clear canvas that covers its place, like `motionFilter`.
 * Colours are weighted by opacity meanwhile, so that the clear pixels around the letters do not
 * mix into their edges.
 */
function titleMotionFilter(
  item: PlannedExportClip,
  { window, scale, middle, place }: PlacedTitle,
  motion: PictureMotion,
  plan: ExportRenderPlan,
  headTrimSec: number,
): string {
  const detail = scale / motion.minZoom > 2 ? 2 : 1;
  const canvasWidth = Math.max(
    Math.round(window.width * scale) + 2 * MOTION_BORDER,
    place.width * detail,
  );
  const canvasHeight = Math.max(
    Math.round(window.height * scale) + 2 * MOTION_BORDER,
    place.height * detail,
  );
  return [
    'format=gbrap,premultiply=inplace=1,format=yuva444p',
    `pad=${[canvasWidth, canvasHeight, MOTION_BORDER, MOTION_BORDER].map(String).join(':')}:color=black@0`,
    movedCorners(item, motion, plan, headTrimSec, {
      canvasWidth,
      canvasHeight,
      detail,
      corner: place,
      middle,
      centerX: MOTION_BORDER + (middle.x - window.x) * scale,
      centerY: MOTION_BORDER + (middle.y - window.y) * scale,
      scaleX: scale,
      scaleY: scale,
    }),
    ...stageOfCanvas(place, detail),
    'format=gbrap,unpremultiply=inplace=1,format=rgba',
  ].join(',');
}

/**
 * Moves, zooms and turns a picture on a clear canvas that covers the stage. `perspective` places
 * it to a fraction of a pixel on every frame; `scale` and `overlay` use whole pixels, which makes a
 * slow zoom shake. Frames must arrive on the project grid, the first one `headTrimSec` into the
 * clip. Starts with a comma.
 */
function motionFilter(
  item: PlannedExportClip,
  motion: PictureMotion,
  plan: ExportRenderPlan,
  headTrimSec: number,
  shapeFor: (size: { readonly width: number; readonly height: number }) => string,
): string {
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  const { framing, minZoom, maxZoom } = motion;
  // As large as it is ever shown, but no larger than the original: `perspective` can enlarge.
  const largest = Math.min(maxZoom, Math.max(minZoom, (item.sourceWidth ?? 0) / motion.width));
  const width = even(motion.width * largest);
  const height = even(motion.height * largest);
  // `perspective` reads too few pixels when it makes a picture much smaller, so it draws those
  // twice as large first.
  const detail = largest / minZoom > 2 ? 2 : 1;
  const crop = shownPicture(framing, { x: 0, y: 0, width, height }).crop;
  const shown = crop ?? { x: 0, y: 0, width, height };
  const canvasWidth = Math.max(shown.width + 2 * MOTION_BORDER, plan.width * detail);
  const canvasHeight = Math.max(shown.height + 2 * MOTION_BORDER, plan.height * detail);
  const corners = movedCorners(item, motion, plan, headTrimSec, {
    canvasWidth,
    canvasHeight,
    detail,
    middle: { x: plan.width / 2, y: plan.height / 2 },
    centerX: MOTION_BORDER + width / 2 - shown.x,
    centerY: MOTION_BORDER + height / 2 - shown.y,
    scaleX: width / motion.width,
    scaleY: height / motion.height,
  });
  return [
    `,scale=${String(width)}:${String(height)}${shapeFor({ width, height })}`,
    ...(crop
      ? [`crop=${[crop.width, crop.height, crop.x, crop.y].map(String).join(':')}:exact=1`]
      : []),
    'format=yuva420p',
    `pad=${String(canvasWidth)}:${String(canvasHeight)}:${String(MOTION_BORDER)}:${String(MOTION_BORDER)}:color=black@0`,
    corners,
    ...stageOfCanvas(plan, detail),
  ].join(',');
}

/** The even-sized box a turned picture is drawn in, with room for its smoothed edges. */
function turnedBox({ bounds }: ShownPicture): { readonly width: number; readonly height: number } {
  const size = (value: number) => Math.ceil(value / 2) * 2 + 4;
  return { width: size(bounds.width), height: size(bounds.height) };
}

/** Crops and turns a picture that already has its size on the stage. Starts with a comma. */
function shownFilter({ shown }: PlannedExportClip): string {
  if (!shown) return '';
  const { crop, angle } = shown;
  const parts: string[] = [];
  if (crop) {
    parts.push(`crop=${[crop.width, crop.height, crop.x, crop.y].map(String).join(':')}:exact=1`);
  }
  if (angle) {
    const box = turnedBox(shown);
    parts.push(
      // A clear border lets the edges blend with what is below them.
      'pad=iw+4:ih+4:2:2:color=black@0',
      `rotate=${((angle * Math.PI) / 180).toFixed(8)}:ow=${String(box.width)}:oh=${String(box.height)}:c=black@0`,
    );
  }
  return parts.map((part) => `,${part}`).join('');
}

/** Where a clip's prepared picture is laid over the stage. */
function overlayOrigin({ frame, shown, motion }: PlannedExportClip): string {
  if (!frame || motion) return '0:0';
  if (!shown?.angle) {
    return `${String(frame.x + (shown?.crop?.x ?? 0))}:${String(frame.y + (shown?.crop?.y ?? 0))}`;
  }
  const box = turnedBox(shown);
  const { x, y, width, height } = shown.bounds;
  return `${String(Math.round(x + (width - box.width) / 2))}:${String(Math.round(y + (height - box.height) / 2))}`;
}

interface ActiveExportClip {
  readonly item: PlannedExportClip;
  readonly inputIdx: number;
  readonly effectiveAt: number;
  readonly effectiveEnd: number;
  readonly effectiveDuration: number;
  readonly headTrim: number;
  readonly effectiveSourceIn: number;
  readonly effectiveSourceOut: number;
  readonly seekSec: number;
  readonly localIn: number;
  readonly localOut: number;
  /** Video trim/phase override for head-trimmed speed-retimed video clips. */
  readonly videoPhase?: {
    readonly localIn: number;
    readonly localOut: number;
    readonly anchor: number;
  };
}

/**
 * Compiles an `ExportRenderPlan` into deterministic FFmpeg filter_complex arguments:
 * - Range-local coordinates `[0, totalDurationSec]` (zero pre-range rendering)
 * - Fast input seeking (`-ss` + `-t`) with preroll for frame-exact cuts
 * - `trim` before spatial masks (`gblur`/`drawbox`) so masks never run on discarded frames
 * - `concat` base layer for non-overlapping opaque video clips; `overlay` for upper layers
 * - Silent base audio + delayed clip audio mixed via `amix`
 */
export function buildCompositionFfmpegArgs(
  plan: ExportRenderPlan,
  outputPath: string,
  options: CompositionOptions = {},
): string[] {
  return buildComposition(plan, outputPath, options).args;
}

interface CompositionOptions {
  readonly videoEncoder?: ExportVideoEncoder;
  readonly mode?: 'both' | 'video' | 'audio';
  readonly threads?: number;
  readonly videoTrackTimescale?: number;
  /** Writes the first frame as a PNG of this size instead of a video. */
  readonly still?: { readonly width: number; readonly height: number };
}

function buildComposition(
  plan: ExportRenderPlan,
  outputPath: string,
  options: CompositionOptions,
): {
  readonly args: string[];
  /** Mask drawings the filters read, by file name. */
  readonly shapes: ReadonlyMap<string, ShapeMaskDrawing>;
} {
  const shapes = new Map<string, ShapeMaskDrawing>();
  const mode = options.still ? 'video' : (options.mode ?? 'both');
  const includeVideo = mode !== 'audio';
  const includeAudio = mode !== 'video';
  const args: string[] = ['-v', 'error', '-nostdin', '-y', '-progress', 'pipe:1'];
  const fpsExpr = `${String(plan.fpsNumerator)}/${String(plan.fpsDenominator)}`;
  const fps = plan.fpsNumerator / plan.fpsDenominator;
  const rangeStart = plan.rangeStartSec ?? 0;
  const rangeEnd = rangeStart + plan.totalDurationSec;
  const totalDur = plan.totalDurationSec.toFixed(6);
  const totalFrames = Math.round(plan.totalDurationSec * fps);
  const rangeStartTicks = Math.round(rangeStart * fps);

  /** The plan as a clip's picture sees it: on the stage, or on the picture of its group. */
  const canvases = new Map(
    plan.clips.flatMap((item) => {
      const scale = item.kind === 'group' ? (item.title?.scale ?? 1) : null;
      return scale === null
        ? []
        : [
            [
              item.clip.id,
              { ...plan, width: plan.width * scale, height: plan.height * scale },
            ] as const,
          ];
    }),
  );
  const canvasOf = (item: PlannedExportClip) =>
    canvases.get(item.kind === 'group' ? item.clip.id : (item.canvasId ?? '')) ?? plan;

  const activeClips: ActiveExportClip[] = [];
  for (const item of plan.clips) {
    const needsVideo = includeVideo && item.kind !== 'audio' && !item.hidden;
    const needsAudio = includeAudio && !item.muted && item.hasAudio;
    if (!needsVideo && !needsAudio) continue;

    const clipEnd = item.atSec + item.durationSec;
    const shownFrom = Math.max(rangeStart, item.within?.startSec ?? rangeStart);
    const headTrim = Math.max(0, shownFrom - item.atSec);
    const tailTrim = Math.max(0, clipEnd - Math.min(rangeEnd, item.within?.endSec ?? rangeEnd));
    const effectiveAt = Math.max(shownFrom, item.atSec) - rangeStart;
    const speed = item.speed ?? 1;
    const effectiveSourceIn = item.sourceInSec + headTrim * speed;
    const effectiveSourceOut = Math.max(effectiveSourceIn, item.sourceOutSec - tailTrim * speed);
    const effectiveDuration = item.speed
      ? item.durationSec - headTrim - tailTrim
      : effectiveSourceOut - effectiveSourceIn;
    if (effectiveDuration <= 1e-6) continue;

    const inputIdx = activeClips.length;
    let seekSec = 0;
    let videoPhase: ActiveExportClip['videoPhase'];

    if (item.kind === 'group') {
      const { width, height } = canvasOf(item);
      args.push('-f', 'lavfi', '-t', effectiveDuration.toFixed(6), '-i');
      args.push(
        `color=c=black@0:s=${String(width)}x${String(height)}:r=${fpsExpr},format=rgba,settb=${String(plan.fpsDenominator)}/${String(plan.fpsNumerator)}`,
      );
    } else if (item.kind === 'image') {
      args.push(
        '-loop',
        '1',
        '-framerate',
        fpsExpr,
        '-t',
        effectiveDuration.toFixed(6),
        '-i',
        item.sourcePath,
      );
    } else if (item.kind === 'template') {
      // Frames on the project grid in the template's own time, from 0 to the clip's end.
      const length = Math.max(item.templateDurationSec ?? 0, effectiveSourceOut);
      // An entrance is played once and its last frame, the finished title, held in the filter.
      if (item.entrance) args.push('-i', item.sourcePath);
      else
        args.push(
          '-loop',
          '1',
          '-framerate',
          fpsExpr,
          '-t',
          length.toFixed(6),
          '-i',
          item.sourcePath,
        );
    } else {
      // Originals are untrusted containers: only the local file protocol may be opened.
      // FFmpeg's input-side `-ss` performs frame-accurate seeking by default; seeking directly to
      // `effectiveSourceIn` avoids stepping backwards across a keyframe into an entire prior GOP.
      // For head-trimmed speed-retimed video, keep a small bounded preroll clamped to the clip's
      // source range so the frame covering `effectiveSourceIn` is decoded and placed at its
      // exact sub-frame phase while audio continues trimming at `effectiveSourceIn`.
      const preserveSpeedPhase = needsVideo && item.kind === 'video' && speed !== 1 && headTrim > 0;
      const videoPrerollSec = preserveSpeedPhase
        ? Math.min(headTrim * speed, Math.max(2 / fps, 0.1))
        : 0;
      const videoTailSec = preserveSpeedPhase
        ? Math.min(tailTrim * speed, Math.max(2 / fps, 0.1))
        : 0;
      if (preserveSpeedPhase) {
        const seekTarget = effectiveSourceIn - videoPrerollSec;
        if (seekTarget > 1e-6) {
          seekSec = Number(seekTarget.toFixed(6));
        }
      } else if (effectiveSourceIn > 1e-6) {
        seekSec = effectiveSourceIn;
      }
      const startShift =
        item.kind === 'video' || item.kind === 'audio' ? (item.startShiftSec ?? 0) : 0;
      if (preserveSpeedPhase) {
        videoPhase = {
          localIn: startShift,
          localOut: effectiveSourceOut - seekSec + videoTailSec + startShift,
          anchor: effectiveSourceIn - seekSec + startShift,
        };
      }
      const readDur = effectiveSourceOut - seekSec + videoTailSec + startShift + 0.1;
      args.push('-protocol_whitelist', 'file');
      if (!includeVideo) args.push('-discard:v', 'all');
      if (!includeAudio) args.push('-discard:a', 'all');
      if (includeVideo) {
        const decThreads = Math.max(
          2,
          Math.floor(
            (options.threads ?? exportThreadCount()) / Math.min(4, Math.max(1, plan.clips.length)),
          ),
        );
        args.push('-threads', String(decThreads));
      }
      if (seekSec > 0) {
        args.push('-ss', seekSec.toFixed(6));
      }
      if (includeVideo && item.alphaDecoder) args.push('-c:v', item.alphaDecoder);
      args.push('-t', readDur.toFixed(6), '-i', item.sourcePath);
    }

    activeClips.push({
      item,
      inputIdx,
      effectiveAt,
      effectiveEnd: effectiveAt + effectiveDuration,
      effectiveDuration,
      headTrim,
      effectiveSourceIn,
      effectiveSourceOut,
      seekSec,
      localIn:
        effectiveSourceIn -
        seekSec +
        (item.kind === 'video' || item.kind === 'audio' ? (item.startShiftSec ?? 0) : 0),
      localOut:
        effectiveSourceOut -
        seekSec +
        (item.kind === 'video' || item.kind === 'audio' ? (item.startShiftSec ?? 0) : 0),
      ...(videoPhase ? { videoPhase } : {}),
    });
  }

  const filters: string[] = [];
  // 1 us epsilon prevents 6-decimal rounding (e.g. 2/30 -> 0.066667) from excluding the
  // intended first frame or retaining an unintended final frame on half-open [at, end).
  const bound = (sec: number) => Math.max(0, sec - 1e-6).toFixed(6);

  // A sped-up or slowed-down clip is retimed before it is put on the project frame grid.
  const restartPts = (clip: ActiveExportClip) =>
    (clip.videoPhase
      ? `setpts=(PTS-(${clip.videoPhase.anchor.toFixed(6)})/TB)/${String(clip.item.speed)}`
      : clip.item.speed
        ? `setpts=(PTS-STARTPTS)/${String(clip.item.speed)}`
        : 'setpts=PTS-STARTPTS') + lookFilter(clip.item);
  const fpsFilter = (clip: ActiveExportClip) =>
    clip.videoPhase ? `fps=${fpsExpr}:start_time=0` : `fps=${fpsExpr}`;
  // Its last picture is held to the clip's exact length, which is rounded to whole frames.
  const tailPad = (clip: ActiveExportClip) =>
    clip.item.speed
      ? `tpad=stop_mode=clone:stop_duration=${clip.effectiveDuration.toFixed(6)}`
      : 'tpad=stop_mode=add:color=black:stop_duration=0.5';
  const holdOverlay = (clip: ActiveExportClip) =>
    clip.item.speed
      ? `,${tailPad(clip)},trim=end_frame=${String(Math.max(1, Math.ceil(clip.effectiveDuration * fps - 1e-3)))}`
      : '';

  const appendMasks = (inputLabel: string, clip: ActiveExportClip): string => {
    let current = inputLabel;
    (clip.item.masks ?? []).forEach(({ rect, mode }, m) => {
      const masked = `vmask${String(clip.inputIdx)}x${String(m)}`;
      const size = `${String(rect.width)}:${String(rect.height)}`;
      const position = `${String(rect.x)}:${String(rect.y)}`;
      if (mode === 'solid') {
        filters.push(
          `[${current}]drawbox=${position}:${size}:color=0x${MASK_COLOR}:t=fill[${masked}]`,
        );
      } else {
        const sigma = clip.item.maskSigma ?? 8;
        // Downscale large blur regions before gblur and upscale back: ~6x-12x faster on CPU
        // with visually equivalent Gaussian smoothing over subtitle bars.
        let blurFilter: string;
        if (rect.width >= 64 && rect.height >= 32 && sigma >= 4) {
          const dw = Math.max(4, Math.round(rect.width / 4));
          const dh = Math.max(4, Math.round(rect.height / 4));
          blurFilter = `scale=${String(dw)}:${String(dh)}:flags=fast_bilinear,gblur=sigma=${(sigma / 4).toFixed(2)}:steps=1,scale=${size}:flags=bilinear`;
        } else if (rect.width >= 32 && rect.height >= 16 && sigma >= 2) {
          const dw = Math.max(4, Math.round(rect.width / 2));
          const dh = Math.max(4, Math.round(rect.height / 2));
          blurFilter = `scale=${String(dw)}:${String(dh)}:flags=fast_bilinear,gblur=sigma=${(sigma / 2).toFixed(2)}:steps=1,scale=${size}:flags=bilinear`;
        } else {
          blurFilter = `gblur=sigma=${String(sigma)}:steps=2`;
        }
        filters.push(
          `[${current}]split[${masked}a][${masked}b]`,
          `[${masked}b]crop=${size}:${position},${blurFilter}[${masked}c]`,
          `[${masked}a][${masked}c]overlay=${position}:format=auto[${masked}]`,
        );
      }
      current = masked;
    });
    return current;
  };

  /** Multiplies how solid a picture is by a grey one. Both must have the project's frames. */
  const seenThrough = (inputLabel: string, maskLabel: string, id: string): readonly string[] => [
    `[${inputLabel}]split[${id}a][${id}b]`,
    `[${id}b]alphaextract[${id}c]`,
    `[${id}c][${maskLabel}]blend=all_mode=multiply:shortest=1[${id}d]`,
    `[${id}a][${id}d]alphamerge`,
  ];

  /**
   * Puts a clip's mask on its picture, which has the given size and frames that are on the grid and
   * start at zero. The result goes on a chain of filters: it starts with a comma, and continues in
   * chains of its own.
   */
  const shapePart = (
    clip: ActiveExportClip,
    picture: { readonly width: number; readonly height: number },
    window?: PixelRect,
  ): string => {
    const { item, headTrim, inputIdx } = clip;
    if (!item.shape) return '';
    const id = `vshape${String(inputIdx)}`;
    const fileName = `shape-${String(inputIdx)}.ass`;
    const drawing = drawShapeMask({
      shape: item.shape,
      keyframes: item.keyframes ?? [],
      picture,
      window,
      frames: Math.ceil(clip.effectiveDuration * fps - 1e-3),
      sourceMsAt: (frame) =>
        (item.sourceInSec + (headTrim + frame / fps) * (item.speed ?? 1)) * 1000,
      fpsNumerator: plan.fpsNumerator,
      fpsDenominator: plan.fpsDenominator,
      fileName,
    });
    shapes.set(fileName, drawing);
    const [split, ...rest] = seenThrough(`${id}p`, `${id}m`, id);
    return `,format=${window ? 'rgba' : 'yuva420p'}[${id}p];${[`${drawing.filter}[${id}m]`, split!, ...rest].join(';')}`;
  };

  /** Changes how solid a picture is over the clip. Frames must be on the grid and start at zero. */
  const appendOpacity = (inputLabel: string, clip: ActiveExportClip): string => {
    const { item, headTrim, inputIdx } = clip;
    const opacity = keyframeExpression(
      item.keyframes ?? [],
      'opacity',
      sourceTime(item, 'T', headTrim),
      item.sourceInSec + headTrim * (item.speed ?? 1),
      item.sourceOutSec,
    );
    if (!opacity) return inputLabel;
    const box = item.title
      ? item.title.place
      : item.motion
        ? canvasOf(item)
        : item.shown?.angle
          ? turnedBox(item.shown)
          : (item.shown?.crop ?? item.frame!);
    const id = `vkey${String(inputIdx)}`;
    // A few pixels are worked out and enlarged: doing it for every pixel is many times slower.
    filters.push(
      `color=c=black:s=16x16:r=${fpsExpr}:d=${(clip.effectiveDuration + 1).toFixed(6)},format=gray,geq=lum='255*${opacity}/100',scale=${String(box.width)}:${String(box.height)}:flags=neighbor[${id}m]`,
    );
    const parts = seenThrough(inputLabel, `${id}m`, id);
    filters.push(...parts.slice(0, -1), `${parts.at(-1)!}[${id}]`);
    return id;
  };

  const fitFilterFor = (clip: ActiveExportClip): string => {
    const { item } = clip;
    const isImage = item.kind === 'image';
    const { width: stageWidth, height: stageHeight } = canvasOf(item);
    const stageSize = `${String(stageWidth)}:${String(stageHeight)}`;
    if (item.motion) {
      const shapeFor = (size: Parameters<typeof shapePart>[1]) => shapePart(clip, size);
      return motionFilter(item, item.motion, canvasOf(item), clip.headTrim, shapeFor).slice(1);
    }
    if (item.frame) {
      const { width, height } = item.frame;
      return `scale=${String(width)}:${String(height)}${shapePart(clip, item.frame)}${shownFilter(item)}`;
    }
    if (!isImage && item.sourceWidth === stageWidth && item.sourceHeight === stageHeight) {
      return '';
    }
    return `scale=${stageSize}:force_original_aspect_ratio=decrease,pad=${stageSize}:(ow-iw)/2:(oh-ih)/2${isImage ? ':color=black@0' : ''}`;
  };

  // Partition visual clips into a fast sequential `concat` base layer (non-overlapping opaque
  // full-stage video clips) and an `overlay` layer for overlapping clips, images, templates,
  // reframed clips, or sub-frame-aligned cuts.
  const overlaps = (a: ActiveExportClip, b: ActiveExportClip): boolean =>
    a.effectiveAt < b.effectiveEnd - 1e-6 && b.effectiveAt < a.effectiveEnd - 1e-6;

  let currentVideoLabel = 'vbase';
  if (includeVideo) {
    interface BaseClipEntry {
      readonly clip: ActiveExportClip;
      readonly startFrame: number;
      readonly endFrame: number;
    }
    const baseClips: BaseClipEntry[] = [];
    const overlayClips: ActiveExportClip[] = [];

    for (const clip of activeClips) {
      if (clip.item.kind === 'audio' || clip.item.hidden || clip.item.canvasId) continue;
      const startFrame = Math.round(clip.effectiveAt * fps);
      const endFrame = Math.round(clip.effectiveEnd * fps);
      const frameAligned =
        endFrame > startFrame &&
        startFrame >= 0 &&
        endFrame <= totalFrames &&
        Math.abs(clip.effectiveAt * fps - startFrame) < 1e-3 &&
        Math.abs(clip.effectiveEnd * fps - endFrame) < 1e-3;
      const canJoinBase =
        clip.item.kind === 'video' &&
        !clip.item.canvasId &&
        !clip.item.frame &&
        !clip.item.blend &&
        frameAligned &&
        !baseClips.some((b) => overlaps(b.clip, clip)) &&
        !overlayClips.some((o) => overlaps(o, clip));
      if (canJoinBase) {
        baseClips.push({ clip, startFrame, endFrame });
      } else {
        overlayClips.push(clip);
      }
    }

    // 1. Base video layer (`concat` of sequential clips + minimal gap segments, or black canvas).
    if (baseClips.length === 0) {
      filters.push(
        `color=c=black:s=${String(plan.width)}x${String(plan.height)}:r=${fpsExpr}:d=${totalDur},format=yuv420p[vbase]`,
      );
    } else {
      baseClips.sort((a, b) => a.startFrame - b.startFrame);
      const segments: { readonly label: string; readonly filterIdx: number }[] = [];
      let cursorFrame = 0;
      let segIdx = 0;

      const pushBlackGap = (gapFrames: number) => {
        const label = `vseg${String(segIdx++)}`;
        const gapDur = (gapFrames / fps).toFixed(6);
        const filterIdx = filters.length;
        filters.push(
          `color=c=black:s=${String(plan.width)}x${String(plan.height)}:r=${fpsExpr}:d=${gapDur},trim=end_frame=${String(gapFrames)},format=yuv420p,setsar=1[${label}]`,
        );
        segments.push({ label, filterIdx });
      };

      for (const entry of baseClips) {
        if (entry.startFrame > cursorFrame) {
          pushBlackGap(entry.startFrame - cursorFrame);
        }
        const { clip } = entry;
        const segFrames = entry.endFrame - entry.startFrame;
        const startStr = bound(clip.videoPhase?.localIn ?? clip.localIn);
        const endStr = bound(clip.videoPhase?.localOut ?? clip.localOut);

        // Trim FIRST so spatial masks (gblur/drawbox) only process kept frames.
        let srcLabel = `${String(clip.inputIdx)}:v`;
        if (clip.item.masks?.length) {
          const trimmed = `vtrim${String(clip.inputIdx)}`;
          filters.push(
            `[${srcLabel}]trim=start=${startStr}:end=${endStr},${restartPts(clip)}[${trimmed}]`,
          );
          srcLabel = appendMasks(trimmed, clip);
        }
        const fit = fitFilterFor(clip);
        const fitPart = fit ? `,${fit}` : '';
        const label = `vseg${String(segIdx++)}`;
        const filterIdx = filters.length;
        if (clip.item.masks?.length) {
          filters.push(
            `[${srcLabel}]${fpsFilter(clip)}${fitPart},format=yuv420p,setsar=1,${tailPad(clip)},trim=end_frame=${String(segFrames)}[${label}]`,
          );
        } else {
          filters.push(
            `[${srcLabel}]trim=start=${startStr}:end=${endStr},${restartPts(clip)},${fpsFilter(clip)}${fitPart},format=yuv420p,setsar=1,${tailPad(clip)},trim=end_frame=${String(segFrames)}[${label}]`,
          );
        }
        segments.push({ label, filterIdx });
        cursorFrame = entry.endFrame;
      }

      if (totalFrames > cursorFrame) {
        pushBlackGap(totalFrames - cursorFrame);
      }

      const exactGrid = `settb=${String(plan.fpsDenominator)}/${String(plan.fpsNumerator)},setpts=N`;
      if (segments.length === 1) {
        const only = segments[0]!;
        filters[only.filterIdx] = filters[only.filterIdx]!.replace(
          `[${only.label}]`,
          `,${exactGrid}[vbase]`,
        );
      } else {
        const concatInputs = segments.map((s) => `[${s.label}]`).join('');
        filters.push(
          `${concatInputs}concat=n=${String(segments.length)}:v=1:a=0,${exactGrid}[vbase]`,
        );
      }
    }

    let overlayIdx = 0;

    /**
     * Mixes a clip's prepared picture with what is there, as `mix-blend-mode` does in the preview:
     * the mixed colours are worked out in RGB and laid over with the clip's own opacity. On a
     * group's clear picture the clip keeps its own colours where nothing lies below it.
     */
    const blendOver = (
      below: string,
      prepared: string,
      clip: ActiveExportClip,
      nextComposite: string,
      /** Where the prepared picture goes, as `x:y`. */
      origin: string,
    ): void => {
      const { item } = clip;
      const id = `vblend${String(clip.inputIdx)}`;
      const seen = `gte(t,${bound(clip.effectiveAt)})*lt(t,${bound(clip.effectiveEnd)})`;
      const onCanvas = Boolean(item.canvasId);
      const matrix = plan.pictureMatrix;
      const toColours =
        onCanvas || !matrix || matrix.stated ? '' : `scale=in_color_matrix=${matrix.name},`;
      // Outside the clip a few frames still pass, unseen. With none, FFmpeg would keep every frame
      // before the clip in memory until its first one arrives.
      filters.push(
        `[${below}]split[${id}below][${id}part]`,
        `[${id}part]select='${seen}+not(mod(n,${String(BLEND_IDLE_FRAMES)}))',${toColours}format=${onCanvas ? 'rgba' : 'gbrp'},split=${onCanvas ? '3' : '2'}[${id}base][${id}sheet]${onCanvas ? `[${id}under]` : ''}`,
        // The clip on a clear picture as large as what it is mixed with.
        `[${id}sheet]format=rgba,lutrgb=r=0:g=0:b=0:a=0[${id}clear]`,
        `[${id}clear][${prepared}]overlay=${origin}:enable='${seen}':eof_action=pass:format=rgb,format=gbrap,split=${onCanvas ? '3' : '2'}[${id}own][${id}solid]${onCanvas ? `[${id}top]` : ''}`,
        `[${id}solid]alphaextract[${id}alpha]`,
        `[${id}own]format=gbrp[${id}colours]`,
        `[${id}base]format=gbrp[${id}ground]`,
        `[${id}ground][${id}colours]blend=all_mode=${item.blend!}[${id}mixed]`,
      );
      let mixed = `${id}mixed`;
      if (onCanvas) {
        filters.push(
          `[${id}under]alphaextract[${id}cover]`,
          `[${mixed}][${id}cover]alphamerge[${id}covered]`,
          `[${id}top]format=gbrp[${id}plain]`,
          `[${id}plain][${id}covered]overlay=format=rgb,format=gbrp[${id}all]`,
        );
        mixed = `${id}all`;
      }
      const stored = onCanvas
        ? 'format=rgba'
        : `scale=out_color_matrix=${matrix?.name ?? 'bt601'}:out_range=tv,format=yuva420p${matrix?.stated ? '' : ',setparams=colorspace=unknown'}`;
      filters.push(
        `[${mixed}][${id}alpha]alphamerge,${stored}[${id}done]`,
        `[${id}below][${id}done]overlay=0:0:enable='${seen}':eof_action=pass${onCanvas ? ':format=rgb' : ''}[${nextComposite}]`,
      );
    };

    /** When a clip is first seen, in the stream's own ticks. */
    const placeAt = (clip: ActiveExportClip): string => {
      // A piece that its group shows only from the middle on starts with the group.
      const cutByGroup =
        clip.headTrim > 0 && clip.item.within && clip.item.within.startSec > rangeStart + 1e-6;
      if (clip.headTrim > 0 && !cutByGroup) return '0';
      const { at } = cutByGroup ? clip.item.within!.clip : clip.item.clip;
      // Express placement in exact rational seconds / TB and round to integer ticks so
      // decimal truncation (e.g. 1/30 -> 0.033333) never shifts placement back by one frame.
      return rangeStart > 0
        ? `round(((${at.ticks}*${String(at.rateDenominator)}/${String(at.rateNumerator)})-(${String(rangeStartTicks)}*${String(plan.fpsDenominator)}/${String(plan.fpsNumerator)}))/TB)`
        : `round((${at.ticks}*${String(at.rateDenominator)}/${String(at.rateNumerator)})/TB)`;
    };

    /** Draws the pieces of a group on its clear picture, and gives that its fades. */
    const groupPicture = (clip: ActiveExportClip): string => {
      const { item, inputIdx, headTrim } = clip;
      const id = `vgroup${String(inputIdx)}`;
      let label = `${id}x0`;
      filters.push(`[${String(inputIdx)}:v]setpts=PTS-STARTPTS+${placeAt(clip)}[${label}]`);
      for (const piece of activeClips) {
        if (piece.item.canvasId !== item.clip.id || piece.item.kind === 'audio') continue;
        if (!piece.item.hidden) label = drawOver(label, piece);
      }
      const fade = fadeSeconds(item.fades, item.durationSec);
      const out = (item.durationSec - fade.out).toFixed(6);
      const fades = [
        ...(fade.in > 0 ? [`fade=t=in:st=0:d=${fade.in.toFixed(6)}:alpha=1,`] : []),
        ...(fade.out > 0 ? [`fade=t=out:st=${out}:d=${fade.out.toFixed(6)}:alpha=1,`] : []),
      ].join('');
      const clock = fades ? `setpts=PTS-STARTPTS+round(${headTrim.toFixed(6)}/TB),${fades}` : '';
      return `[${label}]format=rgba,${clock}setpts=PTS-STARTPTS`;
    };

    /** Puts a clip's picture over what is there and returns the label of the result. */
    const drawOver = (currentVideoLabel: string, clip: ActiveExportClip): string => {
      const { item } = clip;
      const canvas = canvasOf(item);
      // On a group's clear picture colours are mixed as they are shown, with their opacity.
      const blend = item.canvasId ? ':format=rgb' : '';
      const prepared = `vprep${String(clip.inputIdx)}`;
      const nextComposite = `vcomp${String(overlayIdx++)}`;
      // Tagged only when the footage is: FFmpeg converts one of the two when they disagree.
      const matrixPart =
        plan.pictureMatrix && !item.canvasId && !item.blend
          ? `,scale=out_color_matrix=${plan.pictureMatrix.name}:out_range=tv,format=yuva420p${plan.pictureMatrix.stated ? '' : ',setparams=colorspace=unknown'}`
          : '';
      const startStr = bound(clip.localIn);
      const endStr = bound(clip.localOut);
      const atOffsetExpr = placeAt(clip);
      const atBoundStr = bound(clip.effectiveAt);
      const atEndStr = bound(clip.effectiveEnd);

      if (item.kind === 'template' || item.kind === 'group') {
        // Same opacity as `templateOpacity` in core: fade in from the template's start, out to
        // its end, then cut this clip's slice and place it. Shown on the half-open [at, end).
        const fade = (item.fadeSec ?? 0).toFixed(6);
        const fadeOutStart = ((item.templateDurationSec ?? 0) - (item.fadeSec ?? 0)).toFixed(6);
        const held = item.entrance
          ? `settb=AVTB,setpts=N*${String(plan.fpsDenominator)}/(${String(plan.fpsNumerator)}*TB),fps=${fpsExpr},tpad=stop_mode=clone:stop_duration=${Math.max(item.templateDurationSec ?? 0, clip.localOut).toFixed(6)},`
          : '';
        const fadeIn = item.fadesIn === false ? '' : `fade=t=in:st=0:d=${fade}:alpha=1,`;
        // Keyframes of the opacity say all of it, so they replace the fades.
        const fades = item.keyframes?.some(({ opacity }) => opacity !== undefined)
          ? ''
          : `${fadeIn}fade=t=out:st=${fadeOutStart}:d=${fade}:alpha=1,`;
        const slice =
          item.kind === 'group'
            ? groupPicture(clip)
            : `[${String(clip.inputIdx)}:v]${held}format=rgba,${fades}trim=start=${startStr}:end=${endStr},setpts=PTS-STARTPTS`;
        const { slide, title, motion } = item;
        if (title) {
          const { window, scale } = title;
          const opacity = (item.look?.opacity ?? 100) / 100;
          const pixels = (value: number) => Math.round(value * scale);
          const drawn = {
            x: pixels(window.x),
            y: pixels(window.y),
            width: pixels(window.width),
            height: pixels(window.height),
          };
          const cut = [drawn.width, drawn.height, drawn.x, drawn.y].map(String).join(':');
          // A group's own picture is measured on the film's stage.
          const { width, height } = item.kind === 'group' ? plan : canvas;
          const stage = { width: pixels(width), height: pixels(height) };
          const placed = `vplace${String(clip.inputIdx)}`;
          filters.push(
            [
              slice,
              ...(item.entranceWhole ? [`,crop=${cut}`] : []),
              ...(opacity < 1 ? [`,colorchannelmixer=aa=${opacity.toFixed(2)}`] : []),
              shapePart(clip, stage, drawn),
              ...(motion
                ? [
                    `,${titleMotionFilter(item, title, motion, item.kind === 'group' ? plan : canvas, clip.headTrim)}`,
                  ]
                : scale === 1
                  ? []
                  : [`,scale=${String(window.width)}:${String(window.height)}`]),
              `,format=rgba${item.kind === 'group' ? matrixPart : ''}[${placed}]`,
            ].join(''),
          );
          filters.push(
            `[${appendOpacity(placed, clip)}]setpts=PTS-STARTPTS+${atOffsetExpr}[${prepared}]`,
          );
        } else {
          filters.push(`${slice}+${atOffsetExpr}[${prepared}]`);
        }
        // `templateOffset` in core, on this clip's slice of the template's own time. A title that
        // moves was slid with the rest of its movement.
        const corner = title?.place ?? { x: 0, y: 0 };
        const along = (start: number, from: number) =>
          slide && start && !motion
            ? `'${from ? String(from) : ''}${start < 0 ? '-' : from ? '+' : ''}2*round(${String(Math.abs(start) / 2)}*pow(clip(1-(t-(${(clip.effectiveAt - clip.localIn).toFixed(9)}))/${slide.seconds.toFixed(9)},0,1),3))'`
            : String(from);
        const origin = `${along(slide?.x ?? 0, corner.x)}:${along(slide?.y ?? 0, corner.y)}`;
        if (item.blend) {
          blendOver(currentVideoLabel, prepared, clip, nextComposite, origin);
          return nextComposite;
        }
        filters.push(
          `[${currentVideoLabel}][${prepared}]overlay=${origin}:enable='gte(t,${atBoundStr})*lt(t,${atEndStr})':eof_action=pass${blend}[${nextComposite}]`,
        );
        return nextComposite;
      }

      const fit = fitFilterFor(clip);
      const fitPart = fit ? `,${fit}` : '';
      const alpha = alphaFilter(item, clip.headTrim);
      // What changes frame by frame is put on frames that start at zero, before they are placed.
      const framewise = Boolean(item.keyframes) || Boolean(item.shape);
      if (item.kind === 'video') {
        const vStartStr = bound(clip.videoPhase?.localIn ?? clip.localIn);
        const vEndStr = bound(clip.videoPhase?.localOut ?? clip.localOut);
        const colours = item.matrix ? `,scale=in_color_matrix=${item.matrix},format=rgba` : '';
        // Trim FIRST so masks (gblur/drawbox) only run on kept frames, in source coordinates.
        let srcLabel = `${String(clip.inputIdx)}:v`;
        if (framewise) {
          const trimmed = `vtrim${String(clip.inputIdx)}`;
          const placed = `vplace${String(clip.inputIdx)}`;
          filters.push(
            `[${srcLabel}]trim=start=${vStartStr}:end=${vEndStr},${restartPts(clip)}[${trimmed}]`,
          );
          srcLabel = appendMasks(trimmed, clip);
          filters.push(
            `[${srcLabel}]${fpsFilter(clip)}${holdOverlay(clip)}${alpha}${item.fades ? ',setpts=PTS-STARTPTS' : ''}${fitPart},format=yuva420p[${placed}]`,
          );
          srcLabel = appendOpacity(placed, clip);
          filters.push(
            `[${srcLabel}]setpts=PTS-STARTPTS+${atOffsetExpr},setsar=1${colours}[${prepared}]`,
          );
        } else if (item.masks?.length) {
          const trimmed = `vtrim${String(clip.inputIdx)}`;
          filters.push(
            `[${srcLabel}]trim=start=${vStartStr}:end=${vEndStr},${restartPts(clip)}[${trimmed}]`,
          );
          srcLabel = appendMasks(trimmed, clip);
          filters.push(
            `[${srcLabel}]${fpsFilter(clip)}${holdOverlay(clip)}${alpha},setpts=PTS-STARTPTS+${atOffsetExpr}${fitPart},format=${hasAlpha(item) ? 'yuva420p' : 'yuv420p'},setsar=1${colours}[${prepared}]`,
          );
        } else {
          filters.push(
            `[${srcLabel}]trim=start=${vStartStr}:end=${vEndStr},${restartPts(clip)},${fpsFilter(clip)}${holdOverlay(clip)}${alpha},setpts=PTS-STARTPTS+${atOffsetExpr}${fitPart},format=${hasAlpha(item) ? 'yuva420p' : 'yuv420p'},setsar=1${colours}[${prepared}]`,
          );
        }
      } else {
        let imageLabel = `${String(clip.inputIdx)}:v`;
        const look = lookFilter(item);
        if (look) {
          const looked = `vlook${String(clip.inputIdx)}`;
          filters.push(`[${imageLabel}]${look.slice(1)}[${looked}]`);
          imageLabel = looked;
        }
        const maskedLabel = appendMasks(imageLabel, clip);
        if (framewise) {
          const placed = `vplace${String(clip.inputIdx)}`;
          filters.push(
            `[${maskedLabel}]format=rgba${alpha},setpts=PTS-STARTPTS,fps=${fpsExpr}${matrixPart}${fitPart},format=yuva420p[${placed}]`,
          );
          filters.push(
            `[${appendOpacity(placed, clip)}]setpts=PTS-STARTPTS+${atOffsetExpr},setsar=1[${prepared}]`,
          );
        } else {
          filters.push(
            `[${maskedLabel}]format=rgba${alpha},setpts=PTS-STARTPTS+${atOffsetExpr},fps=${fpsExpr}${fitPart}${matrixPart},setsar=1[${prepared}]`,
          );
        }
      }

      const origin = overlayOrigin(item);
      if (item.blend) {
        blendOver(currentVideoLabel, prepared, clip, nextComposite, origin);
        return nextComposite;
      }
      filters.push(
        `[${currentVideoLabel}][${prepared}]overlay=${origin}:enable='gte(t,${atBoundStr})*lt(t,${atEndStr})':eof_action=pass${blend}[${nextComposite}]`,
      );
      return nextComposite;
    };
    for (const clip of overlayClips) currentVideoLabel = drawOver(currentVideoLabel, clip);

    if (plan.captionAss) {
      filters.push(`[${currentVideoLabel}]${CAPTION_FILTER}[vcaptioned]`);
      currentVideoLabel = 'vcaptioned';
    }
  }

  // 2. Sample-exact sequential `concat` base audio + `amix` only for overlapping audio clips.
  let finalAudioLabel = 'abase';
  if (includeAudio) {
    const sampleRate = 48_000;
    const totalSamples = Math.round(plan.totalDurationSec * sampleRate);
    const baseAudioClips: {
      readonly clip: ActiveExportClip;
      readonly startSample: number;
      readonly endSample: number;
    }[] = [];
    const mixAudioClips: ActiveExportClip[] = [];

    for (const clip of activeClips) {
      const { item } = clip;
      if (item.muted || !item.hasAudio) continue;
      const startSample = Math.max(0, Math.round(clip.effectiveAt * sampleRate));
      const endSample = Math.min(totalSamples, Math.round(clip.effectiveEnd * sampleRate));
      const canJoinBase =
        endSample > startSample && !baseAudioClips.some((b) => overlaps(b.clip, clip));
      if (canJoinBase) {
        baseAudioClips.push({ clip, startSample, endSample });
      } else {
        mixAudioClips.push(clip);
      }
    }

    if (baseAudioClips.length === 0) {
      filters.push(
        `anullsrc=channel_layout=stereo:sample_rate=${String(sampleRate)},atrim=duration=${totalDur},asetpts=PTS-STARTPTS[abase]`,
      );
    } else {
      baseAudioClips.sort((a, b) => a.startSample - b.startSample);
      const audioSegments: { readonly label: string; readonly filterIdx: number }[] = [];
      let cursorSample = 0;
      let aSegIdx = 0;

      const pushSilenceGap = (gapSamples: number) => {
        const label = `aseg${String(aSegIdx++)}`;
        const filterIdx = filters.length;
        filters.push(
          `anullsrc=channel_layout=stereo:sample_rate=${String(sampleRate)},atrim=end_sample=${String(gapSamples)},asetpts=PTS-STARTPTS[${label}]`,
        );
        audioSegments.push({ label, filterIdx });
      };

      for (const entry of baseAudioClips) {
        if (entry.startSample > cursorSample) {
          pushSilenceGap(entry.startSample - cursorSample);
        }
        const { clip } = entry;
        const segSamples = entry.endSample - entry.startSample;
        const startStr = clip.localIn.toFixed(6);
        const endStr = clip.localOut.toFixed(6);
        const label = `aseg${String(aSegIdx++)}`;
        const filterIdx = filters.length;
        // Shift ducking spans into clip-local time because `asetpts=PTS-STARTPTS` starts at t=0.
        const gain = gainFilter(clip.item, rangeStart + clip.effectiveAt, clip.effectiveDuration);
        filters.push(
          `[${audioInputLabel(clip.inputIdx, clip.item)}]${trimAudioFilter(clip.item, startStr, endStr)}${gain},apad=pad_len=${String(segSamples)},atrim=end_sample=${String(segSamples)},asetpts=PTS-STARTPTS[${label}]`,
        );
        audioSegments.push({ label, filterIdx });
        cursorSample = entry.endSample;
      }

      if (totalSamples > cursorSample) {
        pushSilenceGap(totalSamples - cursorSample);
      }

      if (audioSegments.length === 1) {
        const only = audioSegments[0]!;
        filters[only.filterIdx] = filters[only.filterIdx]!.replace(`[${only.label}]`, '[abase]');
      } else {
        const concatInputs = audioSegments.map((s) => `[${s.label}]`).join('');
        filters.push(`${concatInputs}concat=n=${String(audioSegments.length)}:v=0:a=1[abase]`);
      }
    }

    if (mixAudioClips.length > 0) {
      const audioLabels: string[] = ['[abase]'];
      for (const clip of mixAudioClips) {
        const { item } = clip;
        const aLabel = `a${String(clip.inputIdx)}`;
        const startStr = clip.localIn.toFixed(6);
        const endStr = clip.localOut.toFixed(6);
        const delayMs = Math.max(0, Math.round(clip.effectiveAt * 1000));
        const delayFilter = delayMs > 0 ? `,adelay=${String(delayMs)}|${String(delayMs)}` : '';
        const lengthFilter = item.speed ? `,atrim=end=${clip.effectiveDuration.toFixed(6)}` : '';
        filters.push(
          `[${audioInputLabel(clip.inputIdx, item)}]${trimAudioFilter(item, startStr, endStr)}${lengthFilter}${delayFilter}${gainFilter(item, rangeStart, plan.totalDurationSec)}[${aLabel}]`,
        );
        audioLabels.push(`[${aLabel}]`);
      }
      filters.push(
        `${audioLabels.join('')}amix=inputs=${String(audioLabels.length)}:duration=first:normalize=0[aout]`,
      );
      finalAudioLabel = 'aout';
    }
  }

  const threads = options.threads ?? exportThreadCount();
  if (options.still) {
    const { width, height } = options.still;
    filters.push(
      `[${currentVideoLabel}]scale=${String(width)}:${String(height)}:flags=area,format=rgb24[still]`,
    );
    args.push('-filter_complex', filters.join(';'), '-map', '[still]', '-frames:v', '1');
    args.push('-threads', String(threads), '-c:v', 'png', '-f', 'image2', '-update', '1');
    args.push(outputPath);
    return { args, shapes };
  }
  const videoEncoder = options.videoEncoder ?? 'libx264';
  args.push('-filter_complex', filters.join(';'));
  if (includeVideo) args.push('-map', `[${currentVideoLabel}]`);
  if (includeAudio) args.push('-map', `[${finalAudioLabel}]`);
  args.push('-sn', '-dn', '-threads', String(threads));
  if (includeVideo) {
    args.push(...videoEncoderOutputArgs(videoEncoder), '-pix_fmt', 'yuv420p');
    if (options.videoTrackTimescale) {
      args.push('-video_track_timescale', String(options.videoTrackTimescale));
    }
  } else {
    args.push('-vn');
  }
  if (includeAudio) {
    args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2');
  } else {
    args.push('-an');
  }
  if (mode === 'both') {
    args.push('-movflags', '+faststart');
  }
  args.push('-f', 'mp4', outputPath);
  return { args, shapes };
}

/** The shots of every title that is drawn, by clip `sourcePath`. */
export function captureTemplateShots(
  filmHtml: string,
  metadata: ProjectMetadata,
  read: (clip: ParsedClip) => TemplateShot,
): Map<string, TemplateShot> {
  const shots = new Map<string, TemplateShot>();
  const { tracks } = flattenGroups(parseFilmComposition(filmHtml, metadata.defaultTimebase));
  for (const track of tracks) {
    if (track.attrs['hidden'] === true || track.attrs['hidden'] === 'true') continue;
    for (const clip of track.clips) {
      if (clip.disabled || !isTemplateClip(clip) || shots.has(clip.sourcePath)) continue;
      shots.set(clip.sourcePath, read(clip));
    }
  }
  return shots;
}

/** Windows takes a command of at most 32,767 characters, and Linux an argument of 131,071 bytes. */
const MAX_INLINE_GRAPH = 24_000;

/** Runs FFmpeg. A long filter graph, as many moving clips make, is given to it in a file. */
export async function runExportFfmpeg(
  args: readonly string[],
  totalDurationSec: number,
  options: Parameters<typeof spawnExportFfmpeg>[2],
): Promise<void> {
  const at = args.indexOf('-filter_complex');
  const graph = args[at + 1];
  if (at === -1 || !graph || graph.length <= MAX_INLINE_GRAPH) {
    return spawnExportFfmpeg(args, totalDurationSec, options);
  }
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kator-graph-'));
  try {
    const file = path.join(dir, 'graph.txt');
    await fs.promises.writeFile(file, graph, { mode: 0o600 });
    const withFile = [...args.slice(0, at), '-/filter_complex', file, ...args.slice(at + 2)];
    await spawnExportFfmpeg(withFile, totalDurationSec, options);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

/**
 * Renders a plan with FFmpeg. The scripts and fonts that its caption and mask filters read are in a
 * folder of their own while it runs.
 */
export async function renderComposition(
  plan: ExportRenderPlan,
  outputPath: string,
  options: CompositionOptions,
  run: Omit<Parameters<typeof spawnExportFfmpeg>[2], 'cwd'>,
): Promise<void> {
  const { args, shapes } = buildComposition(plan, outputPath, options);
  const captions = options.mode === 'audio' ? undefined : plan.captionAss;
  if (!captions && !shapes.size) {
    return runExportFfmpeg(args, plan.totalDurationSec, run);
  }
  await assertCaptionFilterAvailable(run.ffmpegBin);
  const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kator-render-'));
  try {
    if (captions) {
      if (!plan.captionSpec) throw new Error('CAPTION_SPEC_MISSING');
      writeCaptionScratch(cwd, captions, plan.captionSpec.style.preset);
    }
    if (shapes.size) {
      writeTitleFonts(
        path.join(cwd, SHAPE_FONTS_DIRNAME),
        [...shapes.values()].flatMap((shape) => shape.fonts),
      );
      for (const [name, { ass }] of shapes) await fs.promises.writeFile(path.join(cwd, name), ass);
    }
    await runExportFfmpeg(args, plan.totalDurationSec, { ...run, cwd });
  } finally {
    await fs.promises.rm(cwd, { recursive: true, force: true });
  }
}

function spawnExportFfmpeg(
  args: readonly string[],
  totalDurationSec: number,
  options: {
    readonly ffmpegBin?: string;
    readonly signal: AbortSignal;
    readonly onProgress: (progress: number) => void;
    /** Folder the caption filter's relative file names refer to. */
    readonly cwd?: string | undefined;
  },
): Promise<void> {
  const bin = options.ffmpegBin ?? resolveRuntimeTool('ffmpeg');
  return new Promise<void>((resolve, reject) => {
    if (options.signal.aborted) {
      reject(new Error('EXPORT_CANCELLED'));
      return;
    }
    const child = spawn(bin, [...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(options.cwd ? { cwd: options.cwd } : {}),
    });
    const stderrChunks: Buffer[] = [];
    let stdoutBuf = '';
    let settled = false;
    let pendingError: Error | null = null;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      options.signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };

    const onAbort = () => {
      if (pendingError) return;
      pendingError = new Error('EXPORT_CANCELLED');
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited.
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        finish(pendingError);
      }
    };
    options.signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('out_time_us=')) {
          const us = Number(line.slice('out_time_us='.length));
          if (Number.isFinite(us) && totalDurationSec > 0) {
            const ratio = Math.min(0.99, Math.max(0, us / 1_000_000 / totalDurationSec));
            options.onProgress(Number(ratio.toFixed(3)));
          }
        }
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrChunks.length < 16) stderrChunks.push(chunk);
    });
    child.on('error', (err) => finish(pendingError ?? err));
    child.on('close', (code) => {
      if (pendingError) {
        finish(pendingError);
      } else if (code === 0) {
        options.onProgress(0.99);
        finish();
      } else {
        const msg = Buffer.concat(stderrChunks).toString('utf8').trim();
        finish(new Error(`EXPORT_FFMPEG_FAILED (${String(code)})${msg ? `: ${msg}` : ''}`));
      }
    });
  });
}

/** The overall peak printed by FFmpeg's `astats`; undefined for silence or anything unexpected. */
export function parseOverallPeakDb(log: string): number | undefined {
  const value = Number(/Peak level dB:\s*(-?\d+(?:\.\d+)?)/.exec(log)?.[1] ?? Number.NaN);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Measures the loudest sample of a finished file. AAC keeps levels above 0 dBFS, which players cut
 * off, so a mix that is too loud is only found by decoding it. Never fails an export: a level that
 * could not be measured is unknown.
 */
export function measurePeakDb(
  file: string,
  ffmpegBin: string,
  signal: AbortSignal,
): Promise<number | undefined> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(undefined);
      return;
    }
    const child = spawn(
      ffmpegBin,
      [
        ...['-hide_banner', '-nostdin', '-nostats', '-i', file, '-map', '0:a:0?', '-vn'],
        ...['-af', 'astats=measure_perchannel=none:measure_overall=Peak_level'],
        ...['-f', 'null', '-'],
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
    );
    let log = '';
    let settled = false;
    let aborted = false;
    const finish = (value: number | undefined) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = () => {
      if (aborted) return;
      aborted = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited.
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        finish(undefined);
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    child.stderr.on('data', (chunk: Buffer) => {
      log = (log + chunk.toString('utf8')).slice(-8192);
    });
    child.on('error', () => finish(undefined));
    child.on('close', (code) =>
      finish(!aborted && code === 0 ? parseOverallPeakDb(log) : undefined),
    );
  });
}

/** Letters of any script are kept (a Khmer title stays readable); separators never are. */
const UNSAFE_FILENAME_RE = /[^\p{L}\p{M}\p{N}._ -]/gu;

function realPathOrResolved(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    const dir = path.dirname(target);
    try {
      return path.join(fs.realpathSync(dir), path.basename(target));
    } catch {
      return path.resolve(target);
    }
  }
}

/** Refuses to replace a folder, symlink, or an original of this project under any spelling of its path. */
function assertReplaceable(target: string, metadata: ProjectMetadata): void {
  const entry = fs.lstatSync(target, { throwIfNoEntry: false });
  if (entry?.isSymbolicLink()) throw new Error('EXPORT_FILE_EXISTS');
  const existing = entry ?? fs.statSync(target, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw new Error('EXPORT_FILE_EXISTS');
  const resolvedTarget = realPathOrResolved(target);
  for (const { locator } of metadata.assets) {
    const original = fs.statSync(locator, { throwIfNoEntry: false });
    const resolvedOriginal = realPathOrResolved(locator);
    if (
      path.resolve(locator) === path.resolve(target) ||
      resolvedOriginal === resolvedTarget ||
      (existing && original && original.dev === existing.dev && original.ino === existing.ino)
    ) {
      throw new Error('EXPORT_WOULD_REPLACE_ORIGINAL');
    }
  }
}

function classifyExportErrorCode(message: string): KatorErrorCode {
  if (message === 'EXPORT_FILE_EXISTS') return 'EXPORT_FILE_EXISTS';
  if (message === 'STALE_REVISION') return 'STALE_REVISION';
  if (message.startsWith('MISSING_ASSET')) return 'MISSING_ASSET';
  if (message.startsWith('ASSET_FINGERPRINT_MISMATCH')) return 'ASSET_FINGERPRINT_MISMATCH';
  if (
    message.startsWith('EXPORT_OUTPUT_VALIDATION_FAILED') ||
    message.startsWith('EXPORT_OUTPUT_PLAN_MISMATCH')
  ) {
    return 'EXPORT_OUTPUT_VALIDATION_FAILED';
  }
  if (message.startsWith('EXPORT_FFMPEG_FAILED')) return 'EXPORT_FFMPEG_FAILED';
  return 'EXPORT_FAILED';
}

export class MediaExportManager {
  readonly #exportDir: string;
  readonly #ffmpegBin: string;
  readonly #jobs = new Map<string, ActiveJobRecord>();
  readonly #projectDir: string | undefined;
  readonly #media: MediaProxyManager | undefined;
  readonly #onDiagnostic: ((event: DiagnosticEventInput) => void) | undefined;
  #activeJobId: string | null = null;

  constructor(options: {
    readonly projectDir?: string;
    readonly exportDir: string;
    readonly ffmpegBin?: string;
    /** Derived-media manager that draws template PNGs; without it templates are refused. */
    readonly media?: MediaProxyManager;
    readonly onDiagnostic?: (event: DiagnosticEventInput) => void;
  }) {
    this.#projectDir = options.projectDir;
    this.#media = options.media;
    this.#onDiagnostic = options.onDiagnostic;
    this.#exportDir = options.exportDir;
    this.#ffmpegBin = options.ffmpegBin ?? resolveRuntimeTool('ffmpeg');
    fs.mkdirSync(this.#exportDir, { recursive: true });
  }

  getJob(jobId: string): ExportJobState | undefined {
    return this.#jobs.get(jobId)?.state;
  }

  /** `name.mp4`, or `name 2.mp4` and so on when an earlier export already has that name. */
  availableName(requested: string, directory: string = this.#exportDir): string {
    const safe = requested.replace(UNSAFE_FILENAME_RE, '_');
    const { name, ext } = path.parse(safe);
    for (let n = 1; ; n += 1) {
      const candidate = n === 1 ? safe : `${name} ${String(n)}${ext}`;
      if (!fs.existsSync(path.join(directory, candidate))) return candidate;
    }
  }

  /** `name - part 01.mp4` and so on, renumbering the name when any of those files exists. */
  #availablePartNames(filename: string, count: number, directory: string): string[] {
    const name = filename.replace(/\.mp4$/i, '');
    const digits = Math.max(2, String(count).length);
    for (let n = 1; ; n += 1) {
      const stem = n === 1 ? name : `${name} ${String(n)}`;
      const names = Array.from(
        { length: count },
        (_, i) => `${stem} - part ${String(i + 1).padStart(digits, '0')}.mp4`,
      );
      if (!names.some((file) => fs.existsSync(path.join(directory, file)))) return names;
    }
  }

  hasRunningJob(): boolean {
    return this.#activeJobId !== null;
  }

  #pruneCompletedJobs(): void {
    if (this.#jobs.size <= MAX_RETAINED_JOBS) return;
    for (const [id, rec] of this.#jobs) {
      if (this.#jobs.size <= MAX_RETAINED_JOBS) break;
      if (rec.state.status !== 'running') {
        this.#jobs.delete(id);
      }
    }
  }

  startExport(input: {
    readonly filmHtml: string;
    readonly metadata: ProjectMetadata;
    readonly baseRevision: string;
    readonly outputFilename?: string | undefined;
    /** A user-chosen existing folder; the server route authorizes it before calling here. */
    readonly outputDirectory?: string | undefined;
    /** Uses `outputFilename` as written; without it, unusual characters become `_`. */
    readonly exactFilename?: boolean | undefined;
    /** Replaces an existing file of that name once the new one is finished and checked. */
    readonly overwrite?: boolean | undefined;
    readonly range?: ExportRange | undefined;
    /** Saves consecutive files of this many seconds instead of one file. */
    readonly splitSec?: number | undefined;
  }): ExportJobState {
    if (!input.baseRevision || !input.baseRevision.trim()) {
      throw new Error('BASE_REVISION_REQUIRED');
    }
    if (input.baseRevision !== input.metadata.activeRevision) {
      throw new Error('STALE_REVISION');
    }
    if (this.#activeJobId !== null) {
      throw new Error('EXPORT_ALREADY_RUNNING');
    }
    const exportDir = input.outputDirectory ?? this.#exportDir;
    if (input.outputDirectory !== undefined) {
      if (!path.isAbsolute(exportDir) || exportDir.includes('\0')) {
        throw new Error('EXPORT_DIRECTORY_INVALID');
      }
      let directory: fs.Stats;
      try {
        directory = fs.statSync(exportDir);
      } catch {
        throw new Error('EXPORT_DIRECTORY_INVALID');
      }
      if (!directory.isDirectory()) {
        throw new Error('EXPORT_DIRECTORY_INVALID');
      }
    }

    // Template shot files are read now, with the revision being exported, not later.
    const shots = captureTemplateShots(input.filmHtml, input.metadata, (clip) => {
      if (!this.#projectDir || !this.#media) throw new Error('TEMPLATE_RENDERER_UNAVAILABLE');
      return readTemplateShot(this.#projectDir, clip);
    });

    const jobId = `exp-${randomUUID().slice(0, 8)}`;
    const requestedName =
      input.outputFilename ?? `kator-export-${input.metadata.activeRevision}-${jobId}.mp4`;
    const safeName = input.exactFilename
      ? path.basename(requestedName)
      : requestedName.replace(UNSAFE_FILENAME_RE, '_');
    if (!safeName || safeName === '.' || safeName === '..') {
      throw new Error('EXPORT_FILENAME_INVALID');
    }
    const overwrite = input.overwrite === true && input.splitSec === undefined;
    if (overwrite) {
      assertReplaceable(path.join(exportDir, safeName), input.metadata);
    }
    // A split export picks free part names once it knows how many files there are.
    if (
      !overwrite &&
      input.splitSec === undefined &&
      fs.existsSync(path.join(exportDir, safeName))
    ) {
      throw new Error('EXPORT_FILE_EXISTS');
    }
    const tmpPaths: string[] = [];

    const controller = new AbortController();
    const initialState: ExportJobState = {
      jobId,
      projectId: input.metadata.projectId,
      revision: input.metadata.activeRevision,
      status: 'running',
      progress: 0,
      startedAt: new Date().toISOString(),
    };

    const record: ActiveJobRecord = {
      state: initialState,
      controller,
      promise: Promise.resolve(initialState),
    };

    this.#activeJobId = jobId;
    const capturedFilmHtml = input.filmHtml;
    const capturedMetadata = input.metadata;

    const leases: (() => void)[] = [];
    const media = this.#media;
    const templates: ExportTemplateSource | undefined =
      media && shots.size
        ? {
            shots,
            ensureRaster: async (raster) => {
              const result = await media.ensureTemplateRaster(raster);
              // Hold the PNG for the rest of the export so the cache cannot evict it.
              leases.push(media.acquireLease(result.imagePath));
              return result;
            },
            ensureEntrance: async (title) => {
              const result = await media.ensureTitleEntrance(title);
              if (result) leases.push(media.acquireLease(result.moviePath));
              return result;
            },
          }
        : undefined;

    const run = (async (): Promise<ExportJobState> => {
      const exportStartPerf = performance.now();
      const deadlineTimer = setTimeout(() => controller.abort(), DEFAULT_EXPORT_TIMEOUT_MS);
      deadlineTimer.unref();
      let usedEncoder: DiagnosticExportEncoder | undefined;
      let exportResolutionBucket: DiagnosticResolutionBucket | undefined;
      let exportAspectBucket: DiagnosticAspectBucket | undefined;
      let exportSplit: boolean | undefined;
      let exportHasCaptions: boolean | undefined;
      try {
        assertDiskHeadroom(exportDir, DEFAULT_MIN_DISK_HEADROOM_BYTES);
        const planRange = (range: ExportRange | undefined) =>
          buildCompositionRenderPlan(capturedFilmHtml, capturedMetadata, {
            signal: controller.signal,
            ...(templates ? { templates } : {}),
            ...(range ? { range } : {}),
          });
        const fullPlan = await planRange(input.range);
        exportResolutionBucket = bucketExportResolution(fullPlan.width, fullPlan.height);
        exportAspectBucket = bucketExportAspect(fullPlan.width, fullPlan.height);
        exportHasCaptions = Boolean(fullPlan.captionAss);
        const fullStart = fullPlan.rangeStartSec ?? 0;
        const parts =
          input.splitSec === undefined
            ? []
            : planExportParts(
                { startSec: fullStart, endSec: fullStart + fullPlan.totalDurationSec },
                input.splitSec,
                fullPlan.fpsNumerator / fullPlan.fpsDenominator,
              );
        const split = parts.length > 1;
        exportSplit = split;
        const fileNames = split
          ? this.#availablePartNames(safeName, parts.length, exportDir)
          : [input.splitSec === undefined ? safeName : this.availableName(safeName, exportDir)];
        const finalPaths = fileNames.map((name) => path.join(exportDir, name));
        for (const name of fileNames) {
          tmpPaths.push(
            path.join(
              exportDir,
              `${name}.tmp.${String(process.pid)}.${randomBytes(4).toString('hex')}.mp4`,
            ),
          );
        }
        if (fullPlan.captionAss || fullPlan.clips.some((clip) => clip.shape))
          await assertCaptionFilterAvailable(this.#ffmpegBin);

        // Pre-export original-media SHA-256 verification (originals only, never proxies) in
        // parallel with hardware encoder resolution.
        const uniqueOriginals = new Map<string, string>();
        for (const item of fullPlan.clips) {
          if (item.kind !== 'template' && item.kind !== 'group')
            uniqueOriginals.set(item.sourcePath, item.sha256);
        }
        const [detectedEncoder] = await Promise.all([
          resolveExportVideoEncoder(this.#ffmpegBin),
          (async () => {
            for (const [srcPath, expectedSha] of uniqueOriginals) {
              const ok = await verifyFileSha256(srcPath, expectedSha, controller.signal);
              if (controller.signal.aborted) throw new Error('EXPORT_CANCELLED');
              if (!ok) throw new Error(`ORIGINAL_MEDIA_CHANGED:${path.basename(srcPath)}`);
            }
          })(),
        ]);

        const videoEncoder: ExportVideoEncoder =
          detectedEncoder !== 'libx264' &&
          isHardwareDimensionsSupported(fullPlan.width, fullPlan.height)
            ? detectedEncoder
            : 'libx264';
        usedEncoder = videoEncoder;

        /** Renders one file. True when its output was already validated. */
        const renderFile = async (
          plan: ExportRenderPlan,
          tmpPath: string,
          updateProgress: (progress: number) => void,
        ): Promise<boolean> => {
          const runSinglePass = async (encoder: ExportVideoEncoder) => {
            await renderComposition(
              plan,
              tmpPath,
              { videoEncoder: encoder },
              {
                ffmpegBin: this.#ffmpegBin,
                signal: controller.signal,
                onProgress: updateProgress,
              },
            );
          };

          const runParallelChunked = async (encoder: ExportVideoEncoder, chunkCount: number) => {
            const fps = plan.fpsNumerator / plan.fpsDenominator;
            const totalFrames = Math.round(plan.totalDurationSec * fps);
            if (totalFrames < chunkCount * 2) {
              await runSinglePass(encoder);
              return;
            }
            const chunkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-export-chunks-'));
            try {
              const baseRangeStart = plan.rangeStartSec ?? 0;
              // Collect clip boundary frames inside (0, totalFrames) so chunk splits snap to
              // existing cuts when nearby instead of splitting a clip in half and double-decoding it.
              const cutFrames = new Set<number>();
              for (const item of plan.clips) {
                if (item.kind === 'audio' || item.hidden) continue;
                for (const t of [
                  item.atSec - baseRangeStart,
                  item.atSec + item.durationSec - baseRangeStart,
                ]) {
                  const f = Math.round(t * fps);
                  if (f > 0 && f < totalFrames) cutFrames.add(f);
                }
              }
              const splitFrames: number[] = [0];
              const idealStep = totalFrames / chunkCount;
              const snapWindow = Math.round(idealStep * 0.25);
              for (let k = 1; k < chunkCount; k += 1) {
                const target = Math.round(k * idealStep);
                let best = target;
                let bestDist = snapWindow + 1;
                for (const cf of cutFrames) {
                  const dist = Math.abs(cf - target);
                  if (
                    dist < bestDist &&
                    cf > splitFrames[splitFrames.length - 1]! &&
                    cf < totalFrames
                  ) {
                    best = cf;
                    bestDist = dist;
                  }
                }
                splitFrames.push(best);
              }
              splitFrames.push(totalFrames);

              const timescale =
                plan.fpsNumerator < 1000 ? plan.fpsNumerator * 1000 : plan.fpsNumerator;
              const perChunkThreads = Math.max(2, Math.floor(exportThreadCount() / chunkCount));

              const chunkProgress = new Array<number>(chunkCount).fill(0);
              const chunkDurations: number[] = [];
              const chunkPaths: string[] = [];

              const reportAggregateProgress = () => {
                let weighted = 0;
                for (let k = 0; k < chunkCount; k += 1) {
                  weighted += chunkProgress[k]! * chunkDurations[k]!;
                }
                const ratio = Math.min(0.96, weighted / Math.max(1e-6, plan.totalDurationSec));
                updateProgress(Number(ratio.toFixed(3)));
              };

              const chunkController = new AbortController();
              const onParentAbortForChunks = () => chunkController.abort();
              controller.signal.addEventListener('abort', onParentAbortForChunks, { once: true });
              if (controller.signal.aborted) chunkController.abort();
              let firstChunkError: unknown;
              let hasChunkError = false;
              const runChunkTask = async (task: () => Promise<void>) => {
                try {
                  await task();
                } catch (err) {
                  if (!hasChunkError) {
                    hasChunkError = true;
                    firstChunkError = err;
                    chunkController.abort();
                  }
                  throw err;
                }
              };
              const audioPath = path.join(chunkDir, 'audio.m4a');
              const chunkTasks: Promise<void>[] = [];
              try {
                for (let k = 0; k < chunkCount; k += 1) {
                  const f0 = splitFrames[k]!;
                  const f1 = splitFrames[k + 1]!;
                  const offsetSec = (f0 * plan.fpsDenominator) / plan.fpsNumerator;
                  const chunkDurSec = ((f1 - f0) * plan.fpsDenominator) / plan.fpsNumerator;
                  const chunkRangeStart = baseRangeStart + offsetSec;
                  const chunkPath = path.join(chunkDir, `chunk-${String(k)}.mp4`);
                  chunkPaths.push(chunkPath);
                  chunkDurations.push(chunkDurSec);

                  let chunkCaptionAss: string | undefined;
                  let chunkCaptionSpec: ExportRenderPlan['captionSpec'];
                  if (plan.captionSpec) {
                    const offsetMs = Math.round(offsetSec * 1000);
                    const endMs = Math.round((offsetSec + chunkDurSec) * 1000);
                    const visibleCues = plan.captionSpec.cues
                      .filter((cue) => cue.endMs > offsetMs && cue.startMs < endMs)
                      .map((cue) => ({
                        ...cue,
                        startMs: Math.max(0, cue.startMs - offsetMs),
                        endMs: Math.min(endMs, cue.endMs) - offsetMs,
                      }));
                    if (visibleCues.length) {
                      chunkCaptionSpec = { cues: visibleCues, style: plan.captionSpec.style };
                      chunkCaptionAss = buildCaptionAss({
                        cues: visibleCues,
                        style: plan.captionSpec.style,
                        width: plan.width,
                        height: plan.height,
                        fps,
                      });
                    }
                  }

                  const chunkPlan: ExportRenderPlan = {
                    width: plan.width,
                    height: plan.height,
                    fpsNumerator: plan.fpsNumerator,
                    fpsDenominator: plan.fpsDenominator,
                    totalDurationSec: chunkDurSec,
                    ...(chunkRangeStart > 0 ? { rangeStartSec: chunkRangeStart } : {}),
                    ...(chunkCaptionAss && chunkCaptionSpec
                      ? { captionAss: chunkCaptionAss, captionSpec: chunkCaptionSpec }
                      : {}),
                    clips: plan.clips,
                    ...(plan.pictureMatrix ? { pictureMatrix: plan.pictureMatrix } : {}),
                  };

                  const idx = k;
                  chunkTasks.push(
                    runChunkTask(() =>
                      renderComposition(
                        chunkPlan,
                        chunkPath,
                        {
                          videoEncoder: encoder,
                          mode: 'video',
                          threads: perChunkThreads,
                          videoTrackTimescale: timescale,
                        },
                        {
                          ffmpegBin: this.#ffmpegBin,
                          signal: chunkController.signal,
                          onProgress: (p) => {
                            chunkProgress[idx] = p;
                            reportAggregateProgress();
                          },
                        },
                      ),
                    ),
                  );
                }

                // Encode one continuous AAC audio track in parallel so chunk boundaries have zero
                // AAC priming drift or audio glitches.
                chunkTasks.push(
                  runChunkTask(() =>
                    renderComposition(
                      plan,
                      audioPath,
                      { mode: 'audio', threads: 2 },
                      {
                        ffmpegBin: this.#ffmpegBin,
                        signal: chunkController.signal,
                        onProgress: () => {},
                      },
                    ),
                  ),
                );

                await Promise.allSettled(chunkTasks);
                if (hasChunkError) throw firstChunkError;
              } finally {
                controller.signal.removeEventListener('abort', onParentAbortForChunks);
              }

              const listPath = path.join(chunkDir, 'concat.txt');
              fs.writeFileSync(
                listPath,
                `${chunkPaths.map((p) => `file '${concatListPath(p)}'`).join('\n')}\n`,
                'utf8',
              );
              const stitchArgs = [
                '-v',
                'error',
                '-nostdin',
                '-y',
                '-progress',
                'pipe:1',
                '-f',
                'concat',
                '-safe',
                '0',
                '-i',
                listPath,
                '-i',
                audioPath,
                '-map',
                '0:v:0',
                '-map',
                '1:a:0',
                '-c',
                'copy',
                '-movflags',
                '+faststart',
                '-f',
                'mp4',
                tmpPath,
              ];
              await runExportFfmpeg(stitchArgs, plan.totalDurationSec, {
                ffmpegBin: this.#ffmpegBin,
                signal: controller.signal,
                onProgress: () => updateProgress(0.99),
              });
            } finally {
              fs.rmSync(chunkDir, { recursive: true, force: true });
            }
          };

          let validated = false;
          const streamCopyArgs = await tryBuildStreamCopyArgs(plan, tmpPath, {
            signal: controller.signal,
          });
          if (streamCopyArgs) {
            try {
              await runExportFfmpeg(streamCopyArgs, plan.totalDurationSec, {
                ffmpegBin: this.#ffmpegBin,
                signal: controller.signal,
                onProgress: updateProgress,
              });
              await validateExportedMp4(tmpPath, plan, { signal: controller.signal });
              validated = true;
            } catch {
              if (controller.signal.aborted) {
                throw new Error('EXPORT_CANCELLED');
              }
              // Stream-copy output did not satisfy exact frame/duration validation (e.g. non-keyframe
              // trim boundary): discard temp file and fall back cleanly to full re-encode.
              try {
                if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
              } catch {
                // Ignore cleanup errors before fallback.
              }
            }
          }

          if (!validated) {
            const activeVisualClips = plan.clips.filter((c) => c.kind !== 'audio' && !c.hidden);
            const multiClipOrFiltered =
              activeVisualClips.length > 1 ||
              Boolean(plan.captionAss) ||
              activeVisualClips.some((c) => Boolean(c.masks?.length) || Boolean(c.frame));
            const chunkCount = resolveExportChunkCount(
              plan.totalDurationSec,
              videoEncoder,
              os.availableParallelism(),
              { multiClipOrFiltered },
            );
            try {
              if (chunkCount > 1) {
                await runParallelChunked(videoEncoder, chunkCount);
              } else {
                await runSinglePass(videoEncoder);
              }
            } catch (encodeErr) {
              if (controller.signal.aborted) {
                throw encodeErr;
              }
              if (videoEncoder === 'libx264' && chunkCount <= 1) {
                throw encodeErr;
              }
              // Chunked or hardware encode failed at runtime (e.g. NVENC session limit or driver
              // issue): fall back transparently to single-pass software libx264 on a clean temp file.
              try {
                if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
              } catch {
                // Ignore cleanup errors before fallback.
              }
              if (videoEncoder !== 'libx264') {
                usedEncoder = 'libx264_fallback';
              }
              await runSinglePass('libx264');
            }
          }
          return validated;
        };

        // The last file is checked together with the originals, below.
        let unchecked: { readonly path: string; readonly plan: ExportRenderPlan } | undefined;
        let doneSec = 0;
        for (const [index, tmpPath] of tmpPaths.entries()) {
          // Each file gets the full time limit, so a long split is not cut off part way.
          deadlineTimer.refresh();
          if (split) {
            assertDiskHeadroom(exportDir, DEFAULT_MIN_DISK_HEADROOM_BYTES);
            record.state = {
              ...record.state,
              partCount: parts.length,
              currentPart: index + 1,
            };
          }
          const plan = split ? await planRange(parts[index]) : fullPlan;
          const validated = await renderFile(plan, tmpPath, (progress) => {
            if (record.state.status !== 'running') return;
            const overall = split
              ? (doneSec + progress * plan.totalDurationSec) / fullPlan.totalDurationSec
              : progress;
            record.state = { ...record.state, progress: Math.min(1, overall) };
          });
          if (validated) {
            // Already checked.
          } else if (index < tmpPaths.length - 1) {
            await validateExportedMp4(tmpPath, plan, { signal: controller.signal });
          } else {
            unchecked = { path: tmpPath, plan };
          }
          doneSec += plan.totalDurationSec;
        }
        deadlineTimer.refresh();

        let peakDb: number | undefined;
        // Post-export original-media SHA-256 verification (and MP4 validation when not already
        // validated by the stream-copy fast path) in parallel.
        const postController = new AbortController();
        const onParentAbortPost = () => postController.abort();
        controller.signal.addEventListener('abort', onParentAbortPost, { once: true });
        if (controller.signal.aborted) postController.abort();
        let firstPostError: unknown;
        let hasPostError = false;
        const runPostTask = async (task: () => Promise<unknown>) => {
          try {
            await task();
          } catch (err) {
            if (!hasPostError) {
              hasPostError = true;
              firstPostError = err;
              postController.abort();
            }
            throw err;
          }
        };
        try {
          await Promise.allSettled([
            runPostTask(async () => {
              for (const [srcPath, expectedSha] of uniqueOriginals) {
                const ok = await verifyFileSha256(srcPath, expectedSha, postController.signal);
                if (!ok) {
                  throw new Error(
                    `ORIGINAL_MEDIA_MODIFIED_DURING_EXPORT:${path.basename(srcPath)}`,
                  );
                }
              }
            }),
            ...(unchecked
              ? [
                  runPostTask(() =>
                    validateExportedMp4(unchecked.path, unchecked.plan, {
                      signal: postController.signal,
                    }),
                  ),
                ]
              : []),
            runPostTask(async () => {
              for (const file of tmpPaths) {
                if (postController.signal.aborted) break;
                const peak = await measurePeakDb(file, this.#ffmpegBin, postController.signal);
                if (peak !== undefined) peakDb = Math.max(peakDb ?? peak, peak);
              }
            }),
          ]);
          if (hasPostError) throw firstPostError;
        } finally {
          controller.signal.removeEventListener('abort', onParentAbortPost);
        }
        if (controller.signal.aborted) {
          throw new Error('EXPORT_CANCELLED');
        }
        // Atomic no-overwrite publication: hard-link fails with EEXIST if the file already exists.
        // A split export publishes every file or none.
        const published: string[] = [];
        try {
          for (const [index, finalPath] of finalPaths.entries()) {
            if (overwrite) {
              // Re-check immediately before replacing to narrow the render-window TOCTOU race (not an atomic check-and-rename).
              assertReplaceable(finalPath, capturedMetadata);
              // Also atomic: the old file stays whole until the new one takes its place.
              fs.renameSync(tmpPaths[index]!, finalPath);
              continue;
            }
            fs.linkSync(tmpPaths[index]!, finalPath);
            published.push(finalPath);
          }
        } catch (linkErr) {
          for (const file of published) fs.rmSync(file, { force: true });
          if ((linkErr as NodeJS.ErrnoException).code === 'EEXIST') {
            throw new Error('EXPORT_FILE_EXISTS');
          }
          throw linkErr;
        }
        record.state = {
          ...record.state,
          status: 'completed',
          progress: 1,
          outputPath: finalPaths[0],
          ...(split ? { outputPaths: finalPaths } : {}),
          ...(peakDb === undefined ? {} : { peakDb }),
          finishedAt: new Date().toISOString(),
        };
        this.#onDiagnostic?.({
          type: 'export.completed',
          outcome: 'success',
          durationMs: Math.max(0, Math.round(performance.now() - exportStartPerf)),
          ...(usedEncoder ? { exportEncoder: usedEncoder } : {}),
          ...(exportResolutionBucket ? { exportResolutionBucket } : {}),
          ...(exportAspectBucket ? { exportAspectBucket } : {}),
          ...(exportSplit !== undefined ? { exportSplit } : {}),
          ...(exportHasCaptions !== undefined ? { exportHasCaptions } : {}),
          exportLoudnessWarning: peakDb !== undefined && peakDb >= EXPORT_LOUDNESS_WARNING_DB,
        });
        return record.state;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const cancelled = controller.signal.aborted || message === 'EXPORT_CANCELLED';
        record.state = {
          ...record.state,
          status: cancelled ? 'cancelled' : 'failed',
          error: cancelled ? undefined : message,
          finishedAt: new Date().toISOString(),
        };
        const durationMs = Math.max(0, Math.round(performance.now() - exportStartPerf));
        const exportMeta = {
          ...(usedEncoder ? { exportEncoder: usedEncoder } : {}),
          ...(exportResolutionBucket ? { exportResolutionBucket } : {}),
          ...(exportAspectBucket ? { exportAspectBucket } : {}),
          ...(exportSplit !== undefined ? { exportSplit } : {}),
          ...(exportHasCaptions !== undefined ? { exportHasCaptions } : {}),
        };
        this.#onDiagnostic?.(
          cancelled
            ? { type: 'export.cancelled', outcome: 'cancelled', durationMs, ...exportMeta }
            : {
                type: 'export.failed',
                outcome: 'failure',
                errorCode: classifyExportErrorCode(message),
                durationMs,
                ...exportMeta,
              },
        );
        return record.state;
      } finally {
        clearTimeout(deadlineTimer);
        for (const release of leases) release();
        for (const tmpPath of tmpPaths) {
          try {
            fs.rmSync(tmpPath, { force: true });
          } catch {
            // Best-effort cleanup of this export's own temporary files.
          }
        }
        if (this.#activeJobId === jobId) {
          this.#activeJobId = null;
        }
        this.#pruneCompletedJobs();
      }
    })();

    record.promise = run;
    this.#jobs.set(jobId, record);
    return initialState;
  }

  async waitForJob(jobId: string): Promise<ExportJobState | undefined> {
    const record = this.#jobs.get(jobId);
    if (!record) return undefined;
    return record.promise;
  }

  cancel(jobId: string): boolean {
    const record = this.#jobs.get(jobId);
    if (!record || record.state.status !== 'running') return false;
    record.controller.abort();
    return true;
  }

  async cancelAllAndWait(): Promise<void> {
    const active: Promise<ExportJobState>[] = [];
    for (const record of this.#jobs.values()) {
      if (record.state.status === 'running') {
        record.controller.abort();
        active.push(record.promise);
      }
    }
    await Promise.allSettled(active);
  }
}
