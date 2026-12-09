import { spawn } from 'node:child_process';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectMetadata } from '@kator/contracts';
import { rationalTimeToSeconds } from '@kator/core';
import { type MediaGrantSigner, mediaTypeForPath } from './media-access.js';

/**
 * Waveform peaks for a project asset, computed once on the server.
 *
 * The browser used to download each whole file and decode all of its audio to draw a waveform,
 * which took seconds per file. Here ffmpeg decodes the audio only, mono at a low sample rate, and
 * the response is a few kilobytes of peak levels. Access uses the same per-asset grant as the media
 * route; results are cached in memory for the life of the process and never written to disk.
 */

/** Matches `/api/projects/<projectId>/media/<assetId>/peaks`. */
export const MEDIA_PEAKS_ROUTE =
  /^\/api\/projects\/([A-Za-z0-9._-]{1,128})\/media\/([A-Za-z0-9._-]{1,128})\/peaks$/;

const DECODE_SAMPLE_RATE = 8000;
const MAX_PEAKS_PER_SECOND = 100;
const MAX_PEAKS = 30000;
const MIN_AUDIBLE_PEAK = 0.002;
const MAX_CACHE_ENTRIES = 64;
// Gate 6 / Track D (PERF-08): cap concurrent background FFmpeg jobs to 1 on the low profile.
const MAX_CONCURRENT_DECODES = 1;
const DECODE_TIMEOUT_MS = 120_000;

export interface PeaksResult {
  /** Peaks per second of source, or 0 when the asset has no audible audio. */
  readonly peaksPerSecond: number;
  /** Levels 0..255 relative to the loudest peak, base64-encoded; null for no audible audio. */
  readonly peaks: string | null;
}

/** Folds 16-bit little-endian mono samples into per-bucket absolute peaks. */
export class PeakAccumulator {
  readonly #samplesPerPeak: number;
  readonly #peaks: number[] = [];
  #bucketMax = 0;
  #bucketCount = 0;
  #carry: Buffer | null = null;

  constructor(samplesPerPeak: number) {
    this.#samplesPerPeak = Math.max(1, Math.floor(samplesPerPeak));
  }

  push(chunk: Buffer): void {
    let data = chunk;
    if (this.#carry) {
      data = Buffer.concat([this.#carry, chunk]);
      this.#carry = null;
    }
    const usable = data.length - (data.length % 2);
    for (let offset = 0; offset < usable; offset += 2) {
      const sample = Math.abs(data.readInt16LE(offset)) / 32768;
      if (sample > this.#bucketMax) this.#bucketMax = sample;
      this.#bucketCount += 1;
      if (this.#bucketCount === this.#samplesPerPeak) {
        this.#peaks.push(this.#bucketMax);
        this.#bucketMax = 0;
        this.#bucketCount = 0;
      }
    }
    if (usable < data.length) this.#carry = data.subarray(usable);
  }

  /** Normalized 0..255 levels, or null when nothing reaches an audible level. */
  finish(): Uint8Array | null {
    if (this.#bucketCount > 0) this.#peaks.push(this.#bucketMax);
    const max = this.#peaks.reduce((a, b) => Math.max(a, b), 0);
    if (max < MIN_AUDIBLE_PEAK) return null;
    return Uint8Array.from(this.#peaks, (peak) => Math.round((peak / max) * 255));
  }
}

const cache = new Map<string, PeaksResult>();
const inflight = new Map<string, Promise<PeaksResult>>();
let running = 0;
const waiting: (() => void)[] = [];

async function withDecodeSlot<T>(task: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT_DECODES) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  running += 1;
  try {
    return await task();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

function decodePeaks(locator: string, durationSeconds: number): Promise<PeaksResult> {
  const peaksPerSecond =
    durationSeconds > 0
      ? Math.min(MAX_PEAKS_PER_SECOND, MAX_PEAKS / durationSeconds)
      : MAX_PEAKS_PER_SECOND;
  const accumulator = new PeakAccumulator(DECODE_SAMPLE_RATE / peaksPerSecond);
  return new Promise<PeaksResult>((resolve, reject) => {
    // Arguments only, no shell; the locator is an absolute path to a registered asset.
    const child = spawn(
      'ffmpeg',
      [
        '-v',
        'error',
        '-nostdin',
        '-i',
        locator,
        '-vn',
        '-sn',
        '-map',
        '0:a:0?',
        '-ac',
        '1',
        '-ar',
        String(DECODE_SAMPLE_RATE),
        '-f',
        's16le',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const timer = setTimeout(() => child.kill('SIGKILL'), DECODE_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => accumulator.push(chunk));
    // ffmpeg's error text is only checked for the no-audio case below; it is never logged.
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      // `0:a:0?` maps nothing when the file has no audio track, which ffmpeg reports as an empty
      // output. That is a real answer (no waveform), not a failure.
      if (code !== 0 && stderr.includes('does not contain any stream')) {
        resolve({ peaksPerSecond: 0, peaks: null });
        return;
      }
      if (code !== 0) {
        reject(new Error('ffmpeg could not decode the audio'));
        return;
      }
      const levels = accumulator.finish();
      resolve(
        levels
          ? { peaksPerSecond, peaks: Buffer.from(levels).toString('base64') }
          : { peaksPerSecond: 0, peaks: null },
      );
    });
  });
}

function reject(res: ServerResponse, status: number, code: string): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify({ error: code }));
}

export function serveMediaPeaks(
  req: IncomingMessage,
  res: ServerResponse,
  input: {
    readonly url: URL;
    readonly metadata: ProjectMetadata;
    readonly projectId: string;
    readonly assetId: string;
    readonly signer: MediaGrantSigner;
  },
): void {
  if (req.method !== 'GET') {
    reject(res, 405, 'METHOD_NOT_ALLOWED');
    return;
  }
  if (req.headers['sec-fetch-site'] === 'cross-site') {
    reject(res, 403, 'FORBIDDEN_ORIGIN');
    return;
  }
  const { metadata, projectId, assetId } = input;
  if (
    projectId !== metadata.projectId ||
    !input.signer.verify(input.url.searchParams.get('grant'), projectId, assetId)
  ) {
    reject(res, 401, 'UNAUTHORIZED');
    return;
  }
  const asset = metadata.assets.find((item) => item.assetId === assetId);
  const type = asset ? (mediaTypeForPath(asset.aliasPath) ?? mediaTypeForPath(asset.locator)) : '';
  if (!asset || !type || !(type.startsWith('audio/') || type.startsWith('video/'))) {
    reject(res, 404, 'NOT_FOUND');
    return;
  }
  let key: string;
  try {
    const stat = fs.statSync(asset.locator);
    if (!stat.isFile()) throw new Error('not a regular file');
    key = `${asset.locator}\0${String(stat.size)}\0${String(stat.mtimeMs)}`;
  } catch {
    reject(res, 404, 'MEDIA_UNAVAILABLE');
    return;
  }

  const send = (result: PeaksResult) => {
    if (res.destroyed) return;
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    });
    res.end(JSON.stringify(result));
  };
  const cached = cache.get(key);
  if (cached) {
    send(cached);
    return;
  }
  let pending = inflight.get(key);
  if (!pending) {
    const durationSeconds = rationalTimeToSeconds(asset.duration);
    pending = withDecodeSlot(() => decodePeaks(asset.locator, durationSeconds))
      .then((result) => {
        if (cache.size >= MAX_CACHE_ENTRIES) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(key, result);
        return result;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  pending.then(send, () => {
    if (!res.headersSent) reject(res, 422, 'AUDIO_UNREADABLE');
  });
}
