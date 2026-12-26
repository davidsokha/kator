import { rationalTimeToSeconds } from '@kator/core';
import { createAudioAnalysis, decodeMonoPcm } from './media-audio-analysis.js';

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

export const { serve: serveMediaPeaks } = createAudioAnalysis<PeaksResult>(
  'waveform',
  async (asset, audio) => {
    const durationSeconds = rationalTimeToSeconds(asset.duration);
    const peaksPerSecond =
      durationSeconds > 0
        ? Math.min(MAX_PEAKS_PER_SECOND, MAX_PEAKS / durationSeconds)
        : MAX_PEAKS_PER_SECOND;
    const accumulator = new PeakAccumulator(DECODE_SAMPLE_RATE / peaksPerSecond);
    const hasSound = await decodeMonoPcm({
      locator: asset.locator,
      audio,
      sampleRate: DECODE_SAMPLE_RATE,
      onChunk: (chunk) => accumulator.push(chunk),
    });
    const levels = hasSound ? accumulator.finish() : null;
    return levels
      ? { peaksPerSecond, peaks: Buffer.from(levels).toString('base64') }
      : { peaksPerSecond: 0, peaks: null };
  },
);
