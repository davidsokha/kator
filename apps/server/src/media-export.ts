import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ClipMask, ProjectMetadata, StreamInventory, TemplateId } from '@kator/contracts';
import {
  DUCK_RAMP_SECONDS,
  MASK_COLOR,
  captionTrackCues,
  captionTrackStyle,
  clipFraming,
  clipMasks,
  clipVolume,
  duckSpans,
  duckSpansFor,
  framingRect,
  isCaptionClip,
  isCaptionTrack,
  maskBlurSigma,
  maskPixelRect,
  parseFilmComposition,
  rationalTimeToSeconds,
  type DuckSpan,
  type PixelRect,
  type ParsedClip,
  type TemplateProps,
  type TemplateShot,
} from '@kator/core';
import { resolvePlaybackAudio, type PlaybackAudio } from './audio-selection.js';
import { resolveRuntimeTool } from './runtime-tools.js';
import { probeStreamInventory } from './stream-inventory.js';
import {
  DEFAULT_MIN_DISK_HEADROOM_BYTES,
  assertDiskHeadroom,
  verifyFileSha256,
  mediaJobTimeoutMs,
  type MediaProxyManager,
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
  readonly outputPath?: string | undefined;
  readonly error?: string | undefined;
  readonly startedAt: string;
  readonly finishedAt?: string | undefined;
}

export interface PlannedExportClip {
  readonly clip: ParsedClip;
  readonly kind: 'video' | 'image' | 'audio' | 'template';
  /** For templates, the derived PNG; the font is verified when it is drawn. */
  readonly sourcePath: string;
  /** Original-media SHA-256; empty for templates, which have no original. */
  readonly sha256: string;
  readonly atSec: number;
  readonly sourceInSec: number;
  readonly sourceOutSec: number;
  readonly durationSec: number;
  readonly muted: boolean;
  readonly hidden: boolean;
  readonly hasAudio: boolean;
  /**
   * The audio stream this clip's original plays, by absolute index (ADR-M1-02). Absent for
   * assets that keep FFmpeg's default pick (the first audio stream, as before).
   */
  readonly audioStreamIndex?: number;
  /** Templates: the template's own duration and fade, so split parts fade as one. */
  readonly templateDurationSec?: number;
  readonly fadeSec?: number;
  /** Where a reframed picture lands; absent for the default centred fit. */
  readonly frame?: PixelRect;
  readonly masks?: readonly { readonly rect: PixelRect; readonly mode: ClipMask['mode'] }[];
  readonly maskSigma?: number;
  /** 0-1 clip volume and the spans in which other tracks lower it; absent when unchanged. */
  readonly volume?: number;
  readonly ducks?: readonly DuckSpan[];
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
    readonly signal?: AbortSignal;
  }) => Promise<{ readonly imagePath: string }>;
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
  /** ASS script for the caption track, drawn over everything else. */
  readonly captionAss?: string;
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
      { stdio: ['ignore', 'pipe', 'pipe'] },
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
        '-threads',
        '0',
        '-count_frames',
        '-show_entries',
        'stream=codec_type,codec_name,width,height,r_frame_rate,duration,nb_read_frames',
        '-of',
        'json',
        filePath,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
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
            nb_read_frames?: string;
          }[];
        };
        const video = parsed.streams?.find((s) => s.codec_type === 'video');
        const audio = parsed.streams?.find((s) => s.codec_type === 'audio');
        const vDur = Number(video?.duration ?? 0);
        const aDur = Number(audio?.duration ?? 0);
        const nbFrames = Number(video?.nb_read_frames ?? 0);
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
  const audioChoiceCache = new Map<string, PlaybackAudio>();
  const inventories = options.inventories ?? {
    get: (asset: { sha256: string; locator: string }) =>
      probeStreamInventory(asset.locator, asset.sha256, {
        ...(options.signal ? { signal: options.signal } : {}),
      }),
  };
  const clips: PlannedExportClip[] = [];
  let maxEndSec = 0;
  const ducking = duckSpans(doc);
  const fps = doc.timebase.rateNumerator / doc.timebase.rateDenominator;
  // Whole frames, so the cut lands exactly where the preview shows it.
  const toFrame = (sec: number) => Math.round(sec * fps) / fps;
  const range = options.range
    ? { startSec: toFrame(options.range.startSec), endSec: toFrame(options.range.endSec) }
    : null;
  let captionAss: string | undefined;
  const outsideRange = (atSec: number, durationSec: number) =>
    range !== null && (atSec >= range.endSec || atSec + durationSec <= range.startSec);

  for (const track of doc.tracks) {
    const muted = track.attrs['muted'] === true || track.attrs['muted'] === 'true';
    const hidden = track.attrs['hidden'] === true || track.attrs['hidden'] === 'true';
    if (isCaptionTrack(track)) {
      const cues = captionTrackCues(track);
      for (const cue of cues) maxEndSec = Math.max(maxEndSec, cue.endMs / 1000);
      if (!hidden && cues.length) {
        captionAss = buildCaptionAss({
          cues,
          style: captionTrackStyle(track),
          width: doc.width,
          height: doc.height,
          fps,
        });
      }
    }
    for (const clip of track.clips) {
      if (clip.disabled || isCaptionClip(clip)) continue;
      if (isTemplateClip(clip)) {
        const atSec = rationalTimeToSeconds(clip.at);
        const durationSec =
          rationalTimeToSeconds(clip.sourceOut) - rationalTimeToSeconds(clip.sourceIn);
        if (durationSec <= 0) continue;
        maxEndSec = Math.max(maxEndSec, Math.max(0, atSec) + durationSec);
        // A hidden track draws nothing, so its templates are neither drawn nor required.
        if (hidden || outsideRange(atSec, durationSec)) continue;
        const shot = options.templates?.shots.get(clip.sourcePath);
        if (!shot) throw new Error('TEMPLATE_SHOT_MISSING');
        const timing = templateClipTiming(clip, shot);
        const { imagePath } = await options.templates!.ensureRaster({
          templateId: shot.templateId,
          version: shot.version,
          props: shot.props,
          width: doc.width,
          height: doc.height,
          ...(options.signal ? { signal: options.signal } : {}),
        });
        clips.push({
          clip,
          kind: 'template',
          sourcePath: imagePath,
          sha256: '',
          atSec: Math.max(0, timing.atSec),
          sourceInSec: Math.max(0, timing.sourceInSec),
          sourceOutSec: timing.sourceOutSec,
          durationSec,
          muted,
          hidden,
          hasAudio: false,
          templateDurationSec: timing.templateDurationSec,
          fadeSec: timing.fadeSec,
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
      const atSec = Math.max(0, rationalTimeToSeconds(clip.at));
      const sourceInSec = Math.max(0, rationalTimeToSeconds(clip.sourceIn));
      const sourceOutSec = Math.max(sourceInSec, rationalTimeToSeconds(clip.sourceOut));
      const durationSec = sourceOutSec - sourceInSec;
      if (durationSec <= 0) continue;
      if (outsideRange(atSec, durationSec)) {
        maxEndSec = Math.max(maxEndSec, atSec + durationSec);
        continue;
      }

      let hasAudio = false;
      let audioStreamIndex: number | undefined;
      if (clip.tag === 'audio') {
        hasAudio = true;
      } else if (clip.tag === 'video') {
        // A Matroska original, or one with a recorded choice, uses exactly its selected stream;
        // a "choice required" asset stops the export instead of mixing in a guessed track.
        let audio = audioChoiceCache.get(asset.assetId);
        if (!audio) {
          audio = await resolvePlaybackAudio(asset, inventories);
          audioChoiceCache.set(asset.assetId, audio);
        }
        if (audio.kind === 'stream') {
          hasAudio = true;
          audioStreamIndex = audio.streamIndex;
        } else if (audio.kind === 'legacy') {
          const cached = audioStreamCache.get(asset.locator);
          if (cached !== undefined) {
            hasAudio = cached;
          } else {
            hasAudio = await probeHasAudioStream(asset.locator, options);
            audioStreamCache.set(asset.locator, hasAudio);
          }
        }
      }

      const endSec = atSec + durationSec;
      if (endSec > maxEndSec) maxEndSec = endSec;

      const source = { width: asset.width, height: asset.height };
      const framing = clip.tag === 'audio' ? null : clipFraming(clip);
      const masks = clip.tag === 'audio' ? [] : clipMasks(clip);
      const volume = clipVolume(clip) / 100;
      const ducks = duckSpansFor(ducking, track.id, atSec, endSec);
      clips.push({
        ...(framing ? { frame: framingRect(framing, source, doc) } : {}),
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
        muted,
        hidden,
        hasAudio,
        ...(audioStreamIndex !== undefined ? { audioStreamIndex } : {}),
      });
    }
  }

  if ((clips.length === 0 && !captionAss && !range) || maxEndSec <= 0) {
    throw new Error('NO_EXPORTABLE_CLIPS');
  }
  const startSec = range ? Math.max(0, range.startSec) : 0;
  const endSec = range ? Math.min(range.endSec, maxEndSec) : maxEndSec;
  if (endSec - startSec < 1 / fps - 1e-6) throw new Error('EXPORT_RANGE_INVALID');

  return {
    width: doc.width,
    height: doc.height,
    fpsNumerator: doc.timebase.rateNumerator,
    fpsDenominator: doc.timebase.rateDenominator,
    totalDurationSec: endSec - startSec,
    ...(startSec > 0 ? { rangeStartSec: startSec } : {}),
    ...(captionAss ? { captionAss } : {}),
    clips,
  };
}

/** The clip's audio input: its chosen stream by absolute index, or the input's first audio. */
function audioInputLabel(index: number, item: PlannedExportClip): string {
  return item.audioStreamIndex !== undefined
    ? `${String(index)}:${String(item.audioStreamIndex)}`
    : `${String(index)}:a`;
}

/** Clip volume and ducking, after the clip is placed so `t` is timeline time (see `duckGainAt`). */
function gainFilter(item: PlannedExportClip): string {
  const volume = item.volume ?? 1;
  const ducks = item.ducks ?? [];
  if (volume === 1 && !ducks.length) return '';
  if (!ducks.length) return `,volume=${volume.toFixed(2)}`;
  const gain = ducks
    .map(({ startSec, endSec, level }) => {
      const ramp = Math.min(DUCK_RAMP_SECONDS, (endSec - startSec) / 2).toFixed(4);
      const depth = `clip(min((t-${startSec.toFixed(4)})/${ramp},(${endSec.toFixed(4)}-t)/${ramp}),0,1)`;
      return `(1-${(1 - level).toFixed(2)}*${depth})`;
    })
    .reduce((all, next) => `min(${all},${next})`);
  return `,volume=volume='${volume.toFixed(2)}*${gain}':eval=frame`;
}

/**
 * Compiles an `ExportRenderPlan` into deterministic FFmpeg filter_complex arguments:
 * - Black base canvas of `totalDurationSec` (preserves all timeline gaps)
 * - Track-ordered visual overlays (`overlay=enable='between(t,at,end)'`)
 * - Silent base audio + delayed clip audio mixed via `amix`
 */
export function buildCompositionFfmpegArgs(plan: ExportRenderPlan, outputPath: string): string[] {
  const args: string[] = ['-v', 'error', '-nostdin', '-y', '-progress', 'pipe:1'];
  const fpsExpr = `${String(plan.fpsNumerator)}/${String(plan.fpsDenominator)}`;
  const rangeStart = plan.rangeStartSec ?? 0;
  // The timeline is composed from zero to the end of the range, then cut.
  const totalDur = (rangeStart + plan.totalDurationSec).toFixed(6);

  for (const item of plan.clips) {
    if (item.kind === 'image') {
      args.push(
        '-loop',
        '1',
        '-framerate',
        fpsExpr,
        '-t',
        item.durationSec.toFixed(6),
        '-i',
        item.sourcePath,
      );
    } else if (item.kind === 'template') {
      // Frames on the project grid in the template's own time, from 0 to the clip's end.
      const length = Math.max(item.templateDurationSec ?? 0, item.sourceOutSec);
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
      args.push('-protocol_whitelist', 'file', '-i', item.sourcePath);
    }
  }

  const filters: string[] = [];
  // 1. Base black video canvas for full timeline duration (preserves gaps).
  filters.push(
    `color=c=black:s=${String(plan.width)}x${String(plan.height)}:r=${fpsExpr}:d=${totalDur},format=yuv420p[vbase]`,
  );

  let currentVideoLabel = 'vbase';
  let overlayIdx = 0;

  for (let i = 0; i < plan.clips.length; i += 1) {
    const item = plan.clips[i]!;
    if (item.kind === 'audio' || item.hidden) continue;

    const prepared = `vprep${String(i)}`;
    const nextComposite = `vcomp${String(overlayIdx++)}`;
    // 1 us epsilon prevents 6-decimal rounding (e.g. 2/30 -> 0.066667) from excluding the
    // intended first frame or retaining an unintended final frame on half-open [at, end).
    const bound = (sec: number) => Math.max(0, sec - 1e-6).toFixed(6);
    const startStr = bound(item.sourceInSec);
    const endStr = bound(item.sourceOutSec);
    const at = item.clip.at;
    // Express placement in exact rational seconds / TB and round to integer ticks so
    // decimal truncation (e.g. 1/30 -> 0.033333) never shifts placement back by one frame.
    const atOffsetExpr = `round((${at.ticks}*${String(at.rateDenominator)}/${String(at.rateNumerator)})/TB)`;
    const atBoundStr = bound(item.atSec);
    const atEndStr = bound(item.atSec + item.durationSec);

    if (item.kind === 'template') {
      // Same opacity as `templateOpacity` in core: fade in from the template's start, out to
      // its end, then cut this clip's slice and place it. Shown on the half-open [at, end).
      const fade = (item.fadeSec ?? 0).toFixed(6);
      const fadeOutStart = ((item.templateDurationSec ?? 0) - (item.fadeSec ?? 0)).toFixed(6);
      filters.push(
        `[${String(i)}:v]format=rgba,fade=t=in:st=0:d=${fade}:alpha=1,fade=t=out:st=${fadeOutStart}:d=${fade}:alpha=1,trim=start=${startStr}:end=${endStr},setpts=PTS-STARTPTS+${atOffsetExpr}[${prepared}]`,
      );
      filters.push(
        `[${currentVideoLabel}][${prepared}]overlay=0:0:enable='gte(t,${atBoundStr})*lt(t,${atEndStr})':eof_action=pass[${nextComposite}]`,
      );
      currentVideoLabel = nextComposite;
      continue;
    }

    // Masks are drawn on the source picture, before it is scaled, so reframing never moves them
    // off the subtitles they cover.
    let input = `${String(i)}:v`;
    (item.masks ?? []).forEach(({ rect, mode }, m) => {
      const masked = `vmask${String(i)}x${String(m)}`;
      const size = `${String(rect.width)}:${String(rect.height)}`;
      const position = `${String(rect.x)}:${String(rect.y)}`;
      if (mode === 'solid') {
        filters.push(
          `[${input}]drawbox=${position}:${size}:color=0x${MASK_COLOR}:t=fill[${masked}]`,
        );
      } else {
        filters.push(
          `[${input}]split[${masked}a][${masked}b]`,
          `[${masked}b]crop=${size}:${position},gblur=sigma=${String(item.maskSigma ?? 8)}:steps=2[${masked}c]`,
          `[${masked}a][${masked}c]overlay=${position}:format=auto[${masked}]`,
        );
      }
      input = masked;
    });

    const stageSize = `${String(plan.width)}:${String(plan.height)}`;
    const fit = item.frame
      ? `scale=${String(item.frame.width)}:${String(item.frame.height)}`
      : `scale=${stageSize}:force_original_aspect_ratio=decrease,pad=${stageSize}:(ow-iw)/2:(oh-ih)/2`;
    if (item.kind === 'video') {
      filters.push(
        `[${input}]trim=start=${startStr}:end=${endStr},setpts=PTS-STARTPTS,fps=${fpsExpr},setpts=PTS-STARTPTS+${atOffsetExpr},${fit},format=yuv420p,setsar=1[${prepared}]`,
      );
    } else {
      filters.push(
        `[${input}]format=rgba,setpts=PTS-STARTPTS+${atOffsetExpr},fps=${fpsExpr},${fit}${item.frame ? '' : ':color=black@0'},setsar=1[${prepared}]`,
      );
    }

    const origin = item.frame ? `${String(item.frame.x)}:${String(item.frame.y)}` : '0:0';
    filters.push(
      `[${currentVideoLabel}][${prepared}]overlay=${origin}:enable='gte(t,${atBoundStr})*lt(t,${atEndStr})':eof_action=pass[${nextComposite}]`,
    );
    currentVideoLabel = nextComposite;
  }

  if (plan.captionAss) {
    filters.push(`[${currentVideoLabel}]${CAPTION_FILTER}[vcaptioned]`);
    currentVideoLabel = 'vcaptioned';
  }
  if (rangeStart > 0) {
    filters.push(
      `[${currentVideoLabel}]trim=start=${Math.max(0, rangeStart - 1e-6).toFixed(6)},setpts=PTS-STARTPTS[vrange]`,
    );
    currentVideoLabel = 'vrange';
  }

  // 2. Base silence audio + delayed active audio streams mixed via amix.
  filters.push(
    `anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${totalDur},asetpts=PTS-STARTPTS[abase]`,
  );
  const audioLabels: string[] = ['[abase]'];
  for (let i = 0; i < plan.clips.length; i += 1) {
    const item = plan.clips[i]!;
    if (item.muted || !item.hasAudio) continue;
    const aLabel = `a${String(i)}`;
    const startStr = item.sourceInSec.toFixed(6);
    const endStr = item.sourceOutSec.toFixed(6);
    const delayMs = Math.max(0, Math.round(item.atSec * 1000));
    const delayFilter = delayMs > 0 ? `,adelay=${String(delayMs)}|${String(delayMs)}` : '';
    filters.push(
      `[${audioInputLabel(i, item)}]atrim=start=${startStr}:end=${endStr},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo${delayFilter}${gainFilter(item)}[${aLabel}]`,
    );
    audioLabels.push(`[${aLabel}]`);
  }

  let finalAudioLabel = 'abase';
  if (audioLabels.length > 1) {
    filters.push(
      `${audioLabels.join('')}amix=inputs=${String(audioLabels.length)}:duration=first:normalize=0[aout]`,
    );
    finalAudioLabel = 'aout';
  }
  if (rangeStart > 0) {
    filters.push(
      `[${finalAudioLabel}]atrim=start=${rangeStart.toFixed(6)},asetpts=PTS-STARTPTS[arange]`,
    );
    finalAudioLabel = 'arange';
  }

  args.push(
    '-filter_complex',
    filters.join(';'),
    '-map',
    `[${currentVideoLabel}]`,
    '-map',
    `[${finalAudioLabel}]`,
    '-threads',
    String(exportThreadCount()),
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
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

function runExportFfmpeg(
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
        options.onProgress(1);
        finish();
      } else {
        const msg = Buffer.concat(stderrChunks).toString('utf8').trim();
        finish(new Error(`EXPORT_FFMPEG_FAILED (${String(code)})${msg ? `: ${msg}` : ''}`));
      }
    });
  });
}

/** Letters of any script are kept (a Khmer title stays readable); separators never are. */
const UNSAFE_FILENAME_RE = /[^\p{L}\p{M}\p{N}._ -]/gu;

export class MediaExportManager {
  readonly #exportDir: string;
  readonly #ffmpegBin: string;
  readonly #jobs = new Map<string, ActiveJobRecord>();
  readonly #projectDir: string | undefined;
  readonly #media: MediaProxyManager | undefined;
  #activeJobId: string | null = null;

  constructor(options: {
    readonly projectDir?: string;
    readonly exportDir: string;
    readonly ffmpegBin?: string;
    /** Derived-media manager that draws template PNGs; without it templates are refused. */
    readonly media?: MediaProxyManager;
  }) {
    this.#projectDir = options.projectDir;
    this.#media = options.media;
    this.#exportDir = options.exportDir;
    this.#ffmpegBin = options.ffmpegBin ?? resolveRuntimeTool('ffmpeg');
    fs.mkdirSync(this.#exportDir, { recursive: true });
  }

  getJob(jobId: string): ExportJobState | undefined {
    return this.#jobs.get(jobId)?.state;
  }

  /** `name.mp4`, or `name 2.mp4` and so on when an earlier export already has that name. */
  availableName(requested: string): string {
    const safe = requested.replace(UNSAFE_FILENAME_RE, '_');
    const { name, ext } = path.parse(safe);
    for (let n = 1; ; n += 1) {
      const candidate = n === 1 ? safe : `${name} ${String(n)}${ext}`;
      if (!fs.existsSync(path.join(this.#exportDir, candidate))) return candidate;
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
    readonly range?: ExportRange | undefined;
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

    // Template shot files are read now, with the revision being exported, not later.
    const shots = this.#captureTemplateShots(input.filmHtml, input.metadata);

    const jobId = `exp-${randomUUID().slice(0, 8)}`;
    const safeName = (
      input.outputFilename ?? `kator-export-${input.metadata.activeRevision}-${jobId}.mp4`
    ).replace(UNSAFE_FILENAME_RE, '_');
    const finalPath = path.join(this.#exportDir, safeName);
    if (fs.existsSync(finalPath)) {
      throw new Error('EXPORT_FILE_EXISTS');
    }

    const tmpPath = path.join(
      this.#exportDir,
      `${safeName}.tmp.${String(process.pid)}.${randomBytes(4).toString('hex')}.mp4`,
    );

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
          }
        : undefined;

    let captionScratch: string | undefined;
    const run = (async (): Promise<ExportJobState> => {
      const deadlineTimer = setTimeout(() => controller.abort(), DEFAULT_EXPORT_TIMEOUT_MS);
      deadlineTimer.unref();
      try {
        assertDiskHeadroom(this.#exportDir, DEFAULT_MIN_DISK_HEADROOM_BYTES);
        const plan = await buildCompositionRenderPlan(capturedFilmHtml, capturedMetadata, {
          signal: controller.signal,
          ...(templates ? { templates } : {}),
          ...(input.range ? { range: input.range } : {}),
        });
        if (plan.captionAss) {
          await assertCaptionFilterAvailable(this.#ffmpegBin);
          captionScratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-export-captions-'));
          writeCaptionScratch(captionScratch, plan.captionAss);
        }

        // Pre-export original-media SHA-256 verification (originals only, never proxies).
        const uniqueOriginals = new Map<string, string>();
        for (const item of plan.clips) {
          if (item.kind !== 'template') uniqueOriginals.set(item.sourcePath, item.sha256);
        }
        for (const [srcPath, expectedSha] of uniqueOriginals) {
          const ok = await verifyFileSha256(srcPath, expectedSha, controller.signal);
          if (controller.signal.aborted) throw new Error('EXPORT_CANCELLED');
          if (!ok) throw new Error(`ORIGINAL_MEDIA_CHANGED:${path.basename(srcPath)}`);
        }

        const args = buildCompositionFfmpegArgs(plan, tmpPath);
        await runExportFfmpeg(args, plan.totalDurationSec, {
          ffmpegBin: this.#ffmpegBin,
          signal: controller.signal,
          cwd: captionScratch,
          onProgress: (progress) => {
            if (record.state.status === 'running') {
              record.state = { ...record.state, progress };
            }
          },
        });

        // Post-export original-media SHA-256 verification.
        for (const [srcPath, expectedSha] of uniqueOriginals) {
          const ok = await verifyFileSha256(srcPath, expectedSha, controller.signal);
          if (!ok) {
            throw new Error(`ORIGINAL_MEDIA_MODIFIED_DURING_EXPORT:${path.basename(srcPath)}`);
          }
        }

        await validateExportedMp4(tmpPath, plan, { signal: controller.signal });
        if (controller.signal.aborted) {
          throw new Error('EXPORT_CANCELLED');
        }
        // Atomic no-overwrite publication: hard-link fails with EEXIST if finalPath already exists.
        try {
          fs.linkSync(tmpPath, finalPath);
        } catch (linkErr) {
          if ((linkErr as NodeJS.ErrnoException).code === 'EEXIST') {
            throw new Error('EXPORT_FILE_EXISTS');
          }
          throw linkErr;
        }
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // Best-effort cleanup of temp link after atomic publish.
        }
        record.state = {
          ...record.state,
          status: 'completed',
          progress: 1,
          outputPath: finalPath,
          finishedAt: new Date().toISOString(),
        };
        return record.state;
      } catch (err) {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // Ignore cleanup errors.
        }
        const message = err instanceof Error ? err.message : String(err);
        const cancelled = controller.signal.aborted || message === 'EXPORT_CANCELLED';
        record.state = {
          ...record.state,
          status: cancelled ? 'cancelled' : 'failed',
          error: cancelled ? undefined : message,
          finishedAt: new Date().toISOString(),
        };
        return record.state;
      } finally {
        clearTimeout(deadlineTimer);
        for (const release of leases) release();
        if (captionScratch) fs.rmSync(captionScratch, { recursive: true, force: true });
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

  #captureTemplateShots(filmHtml: string, metadata: ProjectMetadata): Map<string, TemplateShot> {
    const shots = new Map<string, TemplateShot>();
    const doc = parseFilmComposition(filmHtml, metadata.defaultTimebase);
    for (const track of doc.tracks) {
      if (track.attrs['hidden'] === true || track.attrs['hidden'] === 'true') continue;
      for (const clip of track.clips) {
        if (clip.disabled || !isTemplateClip(clip) || shots.has(clip.sourcePath)) continue;
        if (!this.#projectDir || !this.#media) throw new Error('TEMPLATE_RENDERER_UNAVAILABLE');
        shots.set(clip.sourcePath, readTemplateShot(this.#projectDir, clip));
      }
    }
    return shots;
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
