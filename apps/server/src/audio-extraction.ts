import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import {
  AUDIO_ARTIFACT_SCHEMA_VERSION,
  AUDIO_PROFILES,
  type AudioArtifact,
  type AudioExtractionErrorCode,
  type AudioPreparation,
  type AudioProfile,
  type ProjectMetadata,
  type RationalTime,
  type StreamEntry,
  type StreamInventory,
} from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { derivableMediaType, type MediaGrantSigner } from './media-access.js';
import { withSharedMediaJobSlot } from './media-job-slot.js';
import { resolveRuntimeTool } from './runtime-tools.js';
import {
  DEFAULT_MIN_DISK_HEADROOM_BYTES,
  assertDiskHeadroom,
  buildDerivedCacheKey,
  enforceCacheBudget,
  mediaJobTimeoutMs,
  serveDerivedFile,
  verifyFileSha256,
} from './media-proxy.js';
import {
  type StreamInventoryAsset,
  StreamInventoryError,
  type StreamInventoryStore,
  probeStreamInventory,
  selectStream,
} from './stream-inventory.js';

/**
 * Cached audio extraction (ADR-M1-01, M1-D). One selected audio stream of a registered original is
 * written, on request, as a WAV in the machine-local derived directory.
 *
 * - `analysis-v1`: mono, 16 kHz, signed 16-bit PCM (speech recognition and listening).
 * - `editing-v1`: the source sample rate and channel layout in lossless PCM. The sample format
 *   follows the decoder's, so float audio stays 32-bit float; nothing is quantized or downmixed.
 *
 * Source-time mapping is recorded, never corrected: sample `n` is `streamStart + n / sampleRate`.
 * FFmpeg is run without any resampler timestamp correction, and the extracted length is verified
 * against the stream's declared length so that padding, stretching or truncation is refused
 * instead of hidden. Originals are only read. Work runs in the shared single-slot job queue.
 */

export const AUDIO_EXTRACTOR_VERSION = 'kator-audio-v1';
export const DEFAULT_AUDIO_CACHE_BUDGET_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB, working value
export const ANALYSIS_SAMPLE_RATE = 16_000;
export const AUDIO_FILE_PREFIX = 'kator-audio-';

const MAX_CHANNELS = 8;
const MIN_SAMPLE_RATE = 8_000;
const MAX_SAMPLE_RATE = 384_000;
const WAV_HEADER_ALLOWANCE_BYTES = 4096;
/** Working value: lossy codecs end on a whole codec frame (AAC 1024, MP3 1152, Opus 960 samples). */
const LOSSY_END_PADDING_SECONDS = 0.15;
/** Resampling may round the length by a sample or two at the output rate. */
const RESAMPLE_ROUNDING_SAMPLES = 2;
const TMP_STALE_MS = 60 * 60 * 1000;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const LOSSLESS_CODEC = /^(?:pcm_.+|flac|alac|wavpack|tta|ape)$/;

export class AudioExtractionError extends Error {
  readonly code: AudioExtractionErrorCode;
  constructor(code: AudioExtractionErrorCode) {
    super(code);
    this.name = 'AudioExtractionError';
    this.code = code;
  }
}

export function isAudioProfile(value: unknown): value is AudioProfile {
  return typeof value === 'string' && (AUDIO_PROFILES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------------------------
// Format decisions

export interface AudioOutputFormat {
  readonly codec: string;
  readonly sampleRate: number;
  readonly channels: number;
  readonly bytesPerSample: number;
  /** True when the output sample rate differs from the source's. */
  readonly resampled: boolean;
}

const EDITING_PCM: Readonly<Record<string, { codec: string; bytes: number }>> = {
  u8: { codec: 'pcm_u8', bytes: 1 },
  u8p: { codec: 'pcm_u8', bytes: 1 },
  s16: { codec: 'pcm_s16le', bytes: 2 },
  s16p: { codec: 'pcm_s16le', bytes: 2 },
  s32: { codec: 'pcm_s32le', bytes: 4 },
  s32p: { codec: 'pcm_s32le', bytes: 4 },
  flt: { codec: 'pcm_f32le', bytes: 4 },
  fltp: { codec: 'pcm_f32le', bytes: 4 },
  dbl: { codec: 'pcm_f64le', bytes: 8 },
  dblp: { codec: 'pcm_f64le', bytes: 8 },
};

/** Decides the output format for a stream, or refuses when the stream cannot be described. */
export function audioOutputFormat(profile: AudioProfile, stream: StreamEntry): AudioOutputFormat {
  const audio = stream.audio;
  const rate = audio?.sampleRate ?? null;
  const channels = audio?.channels ?? null;
  if (
    rate === null ||
    channels === null ||
    rate < MIN_SAMPLE_RATE ||
    rate > MAX_SAMPLE_RATE ||
    channels < 1 ||
    channels > MAX_CHANNELS
  ) {
    throw new AudioExtractionError('AUDIO_FORMAT_UNSUPPORTED');
  }
  if (profile === 'analysis-v1') {
    return {
      codec: 'pcm_s16le',
      sampleRate: ANALYSIS_SAMPLE_RATE,
      channels: 1,
      bytesPerSample: 2,
      resampled: rate !== ANALYSIS_SAMPLE_RATE,
    };
  }
  const pcm = audio?.sampleFormat ? EDITING_PCM[audio.sampleFormat] : undefined;
  if (!pcm) throw new AudioExtractionError('AUDIO_FORMAT_UNSUPPORTED');
  return {
    codec: pcm.codec,
    sampleRate: rate,
    channels,
    bytesPerSample: pcm.bytes,
    resampled: false,
  };
}

/** Seconds of audio the stream is declared to hold, from its own duration or the container's. */
function declaredSeconds(stream: StreamEntry, inventory: StreamInventory): number | null {
  const time = stream.duration ?? inventory.container.duration;
  if (!time || time.rateNumerator <= 0) return null;
  const seconds = (Number(time.ticks) * time.rateDenominator) / time.rateNumerator;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

export function estimateAudioBytes(seconds: number, format: AudioOutputFormat): number {
  return (
    Math.ceil(seconds * format.sampleRate) * format.channels * format.bytesPerSample +
    WAV_HEADER_ALLOWANCE_BYTES
  );
}

export function buildAudioFfmpegArgs(input: {
  readonly sourcePath: string;
  readonly streamIndex: number;
  readonly profile: AudioProfile;
  readonly format: AudioOutputFormat;
  readonly maxBytes: number;
  readonly outputPath: string;
}): string[] {
  return [
    '-nostdin',
    '-v',
    'error',
    '-hide_banner',
    '-protocol_whitelist',
    'file',
    '-i',
    input.sourcePath,
    // One audio stream by absolute index; no video, subtitles, data, chapters or tags.
    '-map',
    `0:${String(input.streamIndex)}`,
    '-vn',
    '-sn',
    '-dn',
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    // Only the analysis profile changes the signal, and only by resampling and downmixing.
    // No `aresample=async` or `apad`: timing differences are recorded, not repaired.
    ...(input.profile === 'analysis-v1' ? ['-ac', '1', '-ar', String(ANALYSIS_SAMPLE_RATE)] : []),
    '-c:a',
    input.format.codec,
    '-rf64',
    'auto',
    '-fflags',
    '+bitexact',
    '-flags:a',
    '+bitexact',
    '-fs',
    String(input.maxBytes),
    '-f',
    'wav',
    '-y',
    input.outputPath,
  ];
}

// ---------------------------------------------------------------------------------------------
// Verification

/** Samples at `rate` that a rational duration spans, rounded to nearest. */
function samplesAtRate(time: RationalTime, rate: number): number | null {
  try {
    const numerator = BigInt(time.ticks) * BigInt(rate) * BigInt(time.rateDenominator);
    const denominator = BigInt(time.rateNumerator);
    if (denominator <= 0n) return null;
    return Number((numerator + denominator / 2n) / denominator);
  } catch {
    return null;
  }
}

export interface DurationCheckResult {
  readonly basis: AudioArtifact['durationCheck']['basis'];
  readonly declared: RationalTime | null;
  readonly deltaSamples: number | null;
  readonly toleranceSamples: number | null;
  readonly ok: boolean;
}

/**
 * Compares the extracted length with the declared one. With the stream's own duration, a result
 * shorter than declared means lost audio and one longer than the codec's end padding means padding
 * or looping; both are refused. With only the container's duration the result is checked from
 * above. With neither, nothing is compared and the artifact says so.
 */
export function checkExtractedDuration(input: {
  readonly sampleCount: number;
  readonly streamDuration: RationalTime | null;
  readonly containerDuration: RationalTime | null;
  readonly format: AudioOutputFormat;
  readonly sourceCodec: string | null;
}): DurationCheckResult {
  const basis = input.streamDuration
    ? 'stream'
    : input.containerDuration
      ? 'container-upper-bound'
      : 'unavailable';
  const declared = input.streamDuration ?? input.containerDuration;
  const declaredSamples = declared ? samplesAtRate(declared, input.format.sampleRate) : null;
  if (!declared || declaredSamples === null) {
    return {
      basis: 'unavailable',
      declared: null,
      deltaSamples: null,
      toleranceSamples: null,
      ok: true,
    };
  }
  const rounding = input.format.resampled ? RESAMPLE_ROUNDING_SAMPLES : 1;
  const lossless = input.sourceCodec !== null && LOSSLESS_CODEC.test(input.sourceCodec);
  const toleranceSamples = lossless
    ? rounding
    : Math.ceil(LOSSY_END_PADDING_SECONDS * input.format.sampleRate) + rounding;
  const deltaSamples = input.sampleCount - declaredSamples;
  const notTooLong = deltaSamples <= toleranceSamples;
  const notTooShort = basis === 'container-upper-bound' || deltaSamples >= -rounding;
  return { basis, declared, deltaSamples, toleranceSamples, ok: notTooLong && notTooShort };
}

// ---------------------------------------------------------------------------------------------
// FFmpeg execution

function readFfmpegVersion(bin: string): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    execFile(
      bin,
      ['-hide_banner', '-version'],
      { timeout: 10_000, maxBuffer: 64 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        const match = /^ffmpeg version ([A-Za-z0-9._+~-]{1,40})/.exec(stdout);
        resolve(match?.[1] ?? null);
      },
    );
    // Windows throws here, rather than calling back, for a file it cannot run.
  }).catch(() => null);
}

function runFfmpeg(
  bin: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly signal: AbortSignal },
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (options.signal.aborted) {
      reject(new AudioExtractionError('AUDIO_CANCELLED'));
      return;
    }
    const child = spawn(bin, [...args], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let settled = false;
    let timedOut = false;
    // Output is discarded: it could name paths or content, and no code path reports it.
    child.stderr.resume();
    const finish = (error?: AudioExtractionError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onAbort = () => {
      child.kill('SIGKILL');
      finish(new AudioExtractionError('AUDIO_CANCELLED'));
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeoutMs);
    options.signal.addEventListener('abort', onAbort, { once: true });
    child.once('error', () => finish(new AudioExtractionError('AUDIO_EXTRACTION_FAILED')));
    child.once('close', (code) => {
      if (timedOut) finish(new AudioExtractionError('AUDIO_EXTRACTION_TIMEOUT'));
      else if (code === 0) finish();
      else finish(new AudioExtractionError('AUDIO_EXTRACTION_FAILED'));
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Store

interface SidecarRecord {
  readonly artifact: AudioArtifact;
  readonly source: { readonly sizeBytes: number; readonly mtimeMs: number };
}

export interface AudioExtractionAsset extends StreamInventoryAsset {
  readonly sha256: string;
  readonly locator: string;
}

export interface AudioExtractionOptions {
  readonly cacheDir: string;
  readonly inventory: Pick<StreamInventoryStore, 'get'>;
  readonly budgetBytes?: number;
  readonly minHeadroomBytes?: number;
  readonly ffmpegBin?: string;
  readonly ffprobe?: typeof probeStreamInventory;
  /** Overrides the duration-scaled job time limit (tests). */
  readonly timeoutMs?: number;
}

export interface AudioRequest {
  readonly profile: AudioProfile;
  /** Absolute stream index; required when the file has several audio streams. */
  readonly streamIndex?: number | undefined;
}

export class AudioExtractionStore {
  readonly #cacheDir: string;
  readonly #inventory: Pick<StreamInventoryStore, 'get'>;
  readonly #budgetBytes: number;
  readonly #minHeadroomBytes: number;
  readonly #ffmpegBin: string;
  readonly #probe: typeof probeStreamInventory;
  readonly #timeoutMs: number | null;
  readonly #inflight = new Map<string, Promise<AudioArtifact>>();
  readonly #leases = new Map<string, number>();
  #controller = new AbortController();
  #swept = false;
  #ffmpegVersion: Promise<string | null> | null = null;

  constructor(options: AudioExtractionOptions) {
    this.#cacheDir = options.cacheDir;
    this.#inventory = options.inventory;
    this.#budgetBytes = options.budgetBytes ?? DEFAULT_AUDIO_CACHE_BUDGET_BYTES;
    this.#minHeadroomBytes = options.minHeadroomBytes ?? DEFAULT_MIN_DISK_HEADROOM_BYTES;
    this.#ffmpegBin = options.ffmpegBin ?? resolveRuntimeTool('ffmpeg');
    this.#probe = options.ffprobe ?? probeStreamInventory;
    this.#timeoutMs = options.timeoutMs ?? null;
  }

  static cacheKey(input: {
    assetSha256: string;
    streamIndex: number;
    profile: AudioProfile;
    ffmpegVersion: string | null;
  }): string {
    return buildDerivedCacheKey({
      fingerprint: `${input.assetSha256}:${String(input.streamIndex)}`,
      profile: input.profile,
      algorithmVersion: `${AUDIO_EXTRACTOR_VERSION}+ffmpeg-${input.ffmpegVersion ?? 'unknown'}`,
    });
  }

  /** Path of an artifact's WAV, or null when it is not (or no longer) in the cache. */
  fileFor(artifact: AudioArtifact): string | null {
    const wav = this.#wavPath(artifact.artifactId);
    try {
      return fs.statSync(wav).size === artifact.byteSize ? wav : null;
    } catch {
      return null;
    }
  }

  /** Reference-counted lease that protects a derived file from eviction while it is in use. */
  lease(filePath: string): () => void {
    this.#leases.set(filePath, (this.#leases.get(filePath) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = (this.#leases.get(filePath) ?? 1) - 1;
      if (next <= 0) {
        this.#leases.delete(filePath);
        this.#evict();
      } else {
        this.#leases.set(filePath, next);
      }
    };
  }

  leaseCount(filePath: string): number {
    return this.#leases.get(filePath) ?? 0;
  }

  /** Aborts running and queued extractions; a later request starts a fresh one. */
  async cancelAll(): Promise<void> {
    const running = [...this.#inflight.values()];
    this.#controller.abort();
    this.#controller = new AbortController();
    await Promise.allSettled(running);
  }

  /** Chooses the stream and output for a request; non-ready outcomes are returned as results. */
  async #plan(
    asset: AudioExtractionAsset,
    request: AudioRequest,
  ): Promise<
    | { readonly kind: 'result'; readonly result: AudioPreparation }
    | {
        readonly kind: 'plan';
        readonly inventory: StreamInventory;
        readonly stream: StreamEntry;
        readonly format: AudioOutputFormat;
        readonly seconds: number | null;
        readonly ffmpegVersion: string | null;
        readonly key: string;
      }
  > {
    if (!isAudioProfile(request.profile)) throw new AudioExtractionError('AUDIO_PROFILE_INVALID');
    if (!SHA256_PATTERN.test(asset.sha256)) throw new AudioExtractionError('AUDIO_SOURCE_CHANGED');
    const inventory = await this.#inventory.get(asset);
    const selection = selectStream(inventory, 'audio', request.streamIndex);
    if (selection.kind === 'none') return { kind: 'result', result: { status: 'no-audio' } };
    if (selection.kind === 'not-found') throw new AudioExtractionError('AUDIO_STREAM_NOT_FOUND');
    if (selection.kind === 'choice-required') {
      return {
        kind: 'result',
        result: {
          status: 'choice-required',
          candidates: selection.candidates.map((stream) => stream.index),
        },
      };
    }
    const stream = selection.stream;
    const format = audioOutputFormat(request.profile, stream);
    const seconds = declaredSeconds(stream, inventory);
    if (seconds !== null && estimateAudioBytes(seconds, format) > this.#budgetBytes) {
      throw new AudioExtractionError('AUDIO_TOO_LARGE');
    }
    const ffmpegVersion = await (this.#ffmpegVersion ??= readFfmpegVersion(this.#ffmpegBin));
    const key = AudioExtractionStore.cacheKey({
      assetSha256: asset.sha256,
      streamIndex: stream.index,
      profile: request.profile,
      ffmpegVersion,
    });
    return { kind: 'plan', inventory, stream, format, seconds, ffmpegVersion, key };
  }

  /** The cached artifact for a request, or null; never starts an extraction. */
  async cached(asset: AudioExtractionAsset, request: AudioRequest): Promise<AudioArtifact | null> {
    const plan = await this.#plan(asset, request);
    return plan.kind === 'plan' ? this.#readHit(plan.key, asset) : null;
  }

  async prepare(
    asset: AudioExtractionAsset,
    request: AudioRequest,
    signal?: AbortSignal,
  ): Promise<AudioPreparation> {
    const plan = await this.#plan(asset, request);
    if (plan.kind === 'result') return plan.result;
    const { inventory, stream, format, seconds, ffmpegVersion, key } = plan;

    const hit = await this.#readHit(key, asset);
    if (hit) return { status: 'ready', artifact: hit };

    let pending = this.#inflight.get(key);
    if (!pending) {
      pending = this.#extract({
        key,
        asset,
        inventory,
        stream,
        profile: request.profile,
        format,
        seconds,
        ffmpegVersion,
      }).finally(() => {
        this.#inflight.delete(key);
      });
      this.#inflight.set(key, pending);
    }
    // A caller's signal stops that caller's wait; the shared job keeps running for others.
    const artifact = await new Promise<AudioArtifact>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new AudioExtractionError('AUDIO_CANCELLED'));
        return;
      }
      const onAbort = () => reject(new AudioExtractionError('AUDIO_CANCELLED'));
      signal?.addEventListener('abort', onAbort, { once: true });
      pending.then(resolve, reject).finally(() => signal?.removeEventListener('abort', onAbort));
    });
    return { status: 'ready', artifact };
  }

  // ---- internals -------------------------------------------------------------------------

  #wavPath(key: string): string {
    return path.join(this.#cacheDir, `${AUDIO_FILE_PREFIX}${key}.wav`);
  }

  #sidecarPath(key: string): string {
    return path.join(this.#cacheDir, `${AUDIO_FILE_PREFIX}${key}.json`);
  }

  #evict(): void {
    enforceCacheBudget(this.#cacheDir, this.#budgetBytes, new Set(this.#leases.keys()));
  }

  async #readHit(key: string, asset: AudioExtractionAsset): Promise<AudioArtifact | null> {
    let record: SidecarRecord;
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.#sidecarPath(key), 'utf8'));
      record = parsed as SidecarRecord;
      const artifact = record.artifact;
      if (
        artifact.schemaVersion !== AUDIO_ARTIFACT_SCHEMA_VERSION ||
        artifact.artifactId !== key ||
        artifact.assetSha256 !== asset.sha256 ||
        !isAudioProfile(artifact.profile) ||
        typeof record.source.sizeBytes !== 'number' ||
        typeof record.source.mtimeMs !== 'number' ||
        this.fileFor(artifact) === null
      ) {
        return null;
      }
    } catch {
      return null;
    }
    const stat = safeStat(asset.locator);
    if (!stat) throw new AudioExtractionError('AUDIO_SOURCE_CHANGED');
    if (stat.size !== record.source.sizeBytes || stat.mtimeMs !== record.source.mtimeMs) {
      // Size or time moved: only the registered fingerprint can say whether the content did.
      const same = await verifyFileSha256(asset.locator, asset.sha256, this.#controller.signal);
      if (!same) throw new AudioExtractionError('AUDIO_SOURCE_CHANGED');
      this.#writeSidecar(key, {
        artifact: record.artifact,
        source: { sizeBytes: stat.size, mtimeMs: stat.mtimeMs },
      });
    }
    // Touch for least-recently-used eviction.
    const now = new Date();
    try {
      fs.utimesSync(this.#wavPath(key), now, now);
    } catch {
      // Best effort.
    }
    return record.artifact;
  }

  #writeSidecar(key: string, record: SidecarRecord): void {
    const target = this.#sidecarPath(key);
    const tmp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(record), { mode: 0o600 });
      fs.renameSync(tmp, target);
    } catch {
      fs.rmSync(tmp, { force: true });
    }
  }

  #sweepStaleTemps(): void {
    if (this.#swept) return;
    this.#swept = true;
    try {
      for (const name of fs.readdirSync(this.#cacheDir)) {
        if (!name.startsWith(`${AUDIO_FILE_PREFIX}tmp-`)) continue;
        const full = path.join(this.#cacheDir, name);
        try {
          if (Date.now() - fs.statSync(full).mtimeMs > TMP_STALE_MS)
            fs.rmSync(full, { force: true });
        } catch {
          // Vanished or locked: leave it.
        }
      }
    } catch {
      // Directory not created yet.
    }
  }

  #extract(job: {
    key: string;
    asset: AudioExtractionAsset;
    inventory: StreamInventory;
    stream: StreamEntry;
    profile: AudioProfile;
    format: AudioOutputFormat;
    seconds: number | null;
    ffmpegVersion: string | null;
  }): Promise<AudioArtifact> {
    const signal = this.#controller.signal;
    return withSharedMediaJobSlot(
      async () => {
        if (signal.aborted) throw new AudioExtractionError('AUDIO_CANCELLED');
        const before = safeStat(job.asset.locator);
        if (!before) throw new AudioExtractionError('AUDIO_SOURCE_CHANGED');
        if (before.size !== job.inventory.sourceSizeBytes) {
          throw new AudioExtractionError('AUDIO_SOURCE_CHANGED');
        }
        fs.mkdirSync(this.#cacheDir, { recursive: true, mode: 0o700 });
        this.#sweepStaleTemps();
        const estimate = job.seconds === null ? 0 : estimateAudioBytes(job.seconds, job.format);
        try {
          assertDiskHeadroom(this.#cacheDir, estimate + this.#minHeadroomBytes);
        } catch {
          throw new AudioExtractionError('AUDIO_INSUFFICIENT_DISK');
        }

        const tmp = path.join(
          this.#cacheDir,
          `${AUDIO_FILE_PREFIX}tmp-${randomBytes(8).toString('hex')}.wav`,
        );
        const releaseTmp = this.lease(tmp);
        try {
          await runFfmpeg(
            this.#ffmpegBin,
            buildAudioFfmpegArgs({
              sourcePath: job.asset.locator,
              streamIndex: job.stream.index,
              profile: job.profile,
              format: job.format,
              maxBytes: this.#budgetBytes,
              outputPath: tmp,
            }),
            { timeoutMs: this.#timeoutMs ?? mediaJobTimeoutMs(30_000, job.seconds), signal },
          );
          const after = safeStat(job.asset.locator);
          if (!after || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
            throw new AudioExtractionError('AUDIO_SOURCE_CHANGED');
          }
          const artifact = await this.#verify(tmp, job);
          fs.renameSync(tmp, this.#wavPath(job.key));
          this.#writeSidecar(job.key, {
            artifact,
            source: { sizeBytes: after.size, mtimeMs: after.mtimeMs },
          });
          return artifact;
        } catch (error) {
          fs.rmSync(tmp, { force: true });
          throw error instanceof AudioExtractionError
            ? error
            : new AudioExtractionError('AUDIO_EXTRACTION_FAILED');
        } finally {
          releaseTmp();
          this.#evict();
        }
      },
      { signal, kind: 'audio-extraction' },
    ).catch((error: unknown) => {
      if (error instanceof AudioExtractionError) throw error;
      const message = error instanceof Error ? error.message : '';
      if (message === 'MEDIA_JOB_QUEUE_FULL') throw new AudioExtractionError('AUDIO_QUEUE_FULL');
      if (signal.aborted) throw new AudioExtractionError('AUDIO_CANCELLED');
      throw new AudioExtractionError('AUDIO_EXTRACTION_FAILED');
    });
  }

  /** Re-reads the written WAV with ffprobe and checks it against what was requested. */
  async #verify(
    wavPath: string,
    job: {
      key: string;
      asset: AudioExtractionAsset;
      inventory: StreamInventory;
      stream: StreamEntry;
      profile: AudioProfile;
      format: AudioOutputFormat;
      ffmpegVersion: string | null;
    },
  ): Promise<AudioArtifact> {
    const size = fs.statSync(wavPath).size;
    if (size >= this.#budgetBytes) throw new AudioExtractionError('AUDIO_TOO_LARGE');
    let written: StreamInventory;
    try {
      written = await this.#probe(wavPath, job.asset.sha256, { signal: this.#controller.signal });
    } catch {
      throw new AudioExtractionError('AUDIO_VERIFICATION_FAILED');
    }
    const [only, ...rest] = written.streams;
    const audio = only?.audio;
    const format = job.format;
    if (
      rest.length > 0 ||
      !only ||
      only.codecType !== 'audio' ||
      !audio ||
      only.codecName !== format.codec ||
      audio.sampleRate !== format.sampleRate ||
      audio.channels !== format.channels ||
      !only.duration
    ) {
      throw new AudioExtractionError('AUDIO_VERIFICATION_FAILED');
    }
    const sampleCount = Number(only.duration.ticks);
    if (
      !Number.isSafeInteger(sampleCount) ||
      sampleCount <= 0 ||
      only.duration.rateNumerator !== format.sampleRate ||
      only.duration.rateDenominator !== 1
    ) {
      throw new AudioExtractionError('AUDIO_VERIFICATION_FAILED');
    }
    const check = checkExtractedDuration({
      sampleCount,
      streamDuration: job.stream.duration,
      containerDuration: job.inventory.container.duration,
      format,
      sourceCodec: job.stream.codecName,
    });
    if (!check.ok) throw new AudioExtractionError('AUDIO_VERIFICATION_FAILED');
    return {
      schemaVersion: AUDIO_ARTIFACT_SCHEMA_VERSION,
      artifactId: job.key,
      profile: job.profile,
      assetSha256: job.asset.sha256,
      stream: { index: job.stream.index, codecName: job.stream.codecName },
      format: {
        codec: format.codec,
        sampleRate: format.sampleRate,
        channels: format.channels,
        channelLayout: audio.channelLayout,
      },
      sampleCount,
      duration: createRationalTime(BigInt(sampleCount), format.sampleRate, 1),
      mapping: { streamStart: job.stream.start },
      durationCheck: {
        basis: check.basis,
        declared: check.declared,
        deltaSamples: check.deltaSamples,
        toleranceSamples: check.toleranceSamples,
      },
      byteSize: size,
      extractor: { version: AUDIO_EXTRACTOR_VERSION, ffmpegVersion: job.ffmpegVersion },
    };
  }
}

function safeStat(filePath: string): fs.Stats | null {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Routes

/** `/api/projects/<projectId>/media/<assetId>/audio`: prepare (or reuse) an audio artifact. */
export const MEDIA_AUDIO_ROUTE =
  /^\/api\/projects\/([A-Za-z0-9._-]{1,128})\/media\/([A-Za-z0-9._-]{1,128})\/audio$/;
/** `/api/projects/<projectId>/media/<assetId>/audio/file`: the prepared WAV, with ranges. */
export const MEDIA_AUDIO_FILE_ROUTE =
  /^\/api\/projects\/([A-Za-z0-9._-]{1,128})\/media\/([A-Za-z0-9._-]{1,128})\/audio\/file$/;

const STATUS_FOR_ERROR: Readonly<Record<AudioExtractionErrorCode, number>> = {
  AUDIO_PROFILE_INVALID: 400,
  AUDIO_STREAM_NOT_FOUND: 404,
  AUDIO_FORMAT_UNSUPPORTED: 422,
  AUDIO_TOO_LARGE: 413,
  AUDIO_INSUFFICIENT_DISK: 507,
  AUDIO_QUEUE_FULL: 503,
  AUDIO_SOURCE_CHANGED: 409,
  AUDIO_EXTRACTION_FAILED: 422,
  AUDIO_EXTRACTION_TIMEOUT: 504,
  AUDIO_VERIFICATION_FAILED: 422,
  AUDIO_CANCELLED: 503,
};

function refuse(res: ServerResponse, status: number, code: string): void {
  if (res.headersSent) return;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify({ error: code }));
}

interface AudioRouteInput {
  readonly url: URL;
  readonly metadata: ProjectMetadata;
  readonly projectId: string;
  readonly assetId: string;
  readonly signer: MediaGrantSigner;
  readonly store: AudioExtractionStore;
}

/** Validates method, origin, grant, asset and query. Returns null after writing a refusal. */
function authorizeAudioRequest(
  req: IncomingMessage,
  res: ServerResponse,
  input: AudioRouteInput,
): { asset: AudioExtractionAsset; request: AudioRequest } | null {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    refuse(res, 405, 'METHOD_NOT_ALLOWED');
    return null;
  }
  if (req.headers['sec-fetch-site'] === 'cross-site') {
    refuse(res, 403, 'FORBIDDEN_ORIGIN');
    return null;
  }
  const { metadata, projectId, assetId } = input;
  if (
    projectId !== metadata.projectId ||
    !input.signer.verify(input.url.searchParams.get('grant'), projectId, assetId)
  ) {
    refuse(res, 401, 'UNAUTHORIZED');
    return null;
  }
  const asset = metadata.assets.find((item) => item.assetId === assetId);
  if (!asset || !derivableMediaType(asset)) {
    refuse(res, 404, 'NOT_FOUND');
    return null;
  }
  const profile = input.url.searchParams.get('profile');
  if (!isAudioProfile(profile)) {
    refuse(res, 400, 'AUDIO_PROFILE_INVALID');
    return null;
  }
  const streamParam = input.url.searchParams.get('stream');
  let streamIndex: number | undefined;
  if (streamParam !== null) {
    if (!/^\d{1,4}$/.test(streamParam)) {
      refuse(res, 400, 'AUDIO_STREAM_NOT_FOUND');
      return null;
    }
    streamIndex = Number(streamParam);
  }
  // Without an explicit stream, the asset's own audio choice is the default, so extraction hears
  // what the editor plays. An explicit `stream` (transcribing another language track, say) wins
  // and never changes the asset's choice (ADR-M1-02).
  streamIndex ??= asset.selectedAudioStream?.streamIndex;
  return { asset, request: { profile, streamIndex } };
}

function refuseFromError(res: ServerResponse, error: unknown): void {
  if (error instanceof AudioExtractionError) {
    refuse(res, STATUS_FOR_ERROR[error.code], error.code);
  } else if (error instanceof StreamInventoryError) {
    refuse(res, error.code === 'FILE_UNAVAILABLE' ? 404 : 422, error.code);
  } else {
    refuse(res, 500, 'INTERNAL_ERROR');
  }
}

/** Prepares or reuses the audio artifact for one registered asset and returns its description. */
export function serveMediaAudio(
  req: IncomingMessage,
  res: ServerResponse,
  input: AudioRouteInput,
): void {
  const authorized = authorizeAudioRequest(req, res, input);
  if (!authorized) return;
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
  input.store.prepare(authorized.asset, authorized.request, controller.signal).then(
    (result) => {
      if (res.destroyed) return;
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'private, no-cache',
        'x-content-type-options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify(result));
    },
    (error: unknown) => refuseFromError(res, error),
  );
}

/** Serves an already prepared WAV; it never starts an extraction. */
export function serveMediaAudioFile(
  req: IncomingMessage,
  res: ServerResponse,
  input: AudioRouteInput,
): void {
  const authorized = authorizeAudioRequest(req, res, input);
  if (!authorized) return;
  const { asset, request } = authorized;
  void (async () => {
    try {
      const artifact = await input.store.cached(asset, request);
      const filePath = artifact ? input.store.fileFor(artifact) : null;
      if (!filePath) {
        refuse(res, 404, 'AUDIO_NOT_PREPARED');
        return;
      }
      serveDerivedFile(req, res, {
        url: input.url,
        metadata: input.metadata,
        projectId: input.projectId,
        assetId: input.assetId,
        signer: input.signer,
        filePath,
        contentType: 'audio/wav',
        acquireLease: (file) => input.store.lease(file),
      });
    } catch (error) {
      refuseFromError(res, error);
    }
  })();
}
