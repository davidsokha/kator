import type { RationalTime } from './index.js';

/**
 * Derived audio extracted from one registered original (ADR-M1-01, M1-D).
 *
 * An artifact is rebuildable analysis data keyed by the asset's SHA-256, the chosen stream, the
 * profile and the extractor version. It is never composition timing and never the source for final
 * export, which keeps using the verified original (ADR-G6-01).
 */
export const AUDIO_ARTIFACT_SCHEMA_VERSION = 1 as const;

/**
 * `analysis-v1`: mono 16 kHz signed 16-bit PCM WAV for speech recognition and listening.
 * `editing-v1`: source sample rate and channel layout in lossless PCM WAV.
 */
export const AUDIO_PROFILES = ['analysis-v1', 'editing-v1'] as const;
export type AudioProfile = (typeof AUDIO_PROFILES)[number];

/** Closed error vocabulary for audio extraction; never carries paths or tool output. */
export const AUDIO_EXTRACTION_ERROR_CODES = [
  'AUDIO_PROFILE_INVALID',
  'AUDIO_STREAM_NOT_FOUND',
  'AUDIO_FORMAT_UNSUPPORTED',
  'AUDIO_TOO_LARGE',
  'AUDIO_INSUFFICIENT_DISK',
  'AUDIO_QUEUE_FULL',
  'AUDIO_SOURCE_CHANGED',
  'AUDIO_EXTRACTION_FAILED',
  'AUDIO_EXTRACTION_TIMEOUT',
  'AUDIO_VERIFICATION_FAILED',
  'AUDIO_CANCELLED',
] as const;
export type AudioExtractionErrorCode = (typeof AUDIO_EXTRACTION_ERROR_CODES)[number];

export interface AudioArtifactFormat {
  /** WAV payload codec, for example `pcm_s16le`. */
  readonly codec: string;
  readonly sampleRate: number;
  readonly channels: number;
  /** ffprobe's layout name when reported, otherwise null. */
  readonly channelLayout: string | null;
}

/**
 * How the artifact's samples relate to the source. Sample `n` of the artifact is source time
 * `streamStart + n / sampleRate`. Extraction never pads, drops or stretches samples to hide a
 * stream start offset, so a nonzero or negative (codec priming) start is carried here instead.
 */
export interface AudioSourceMapping {
  /** First presentation time of the source stream on the container clock; null when unreported. */
  readonly streamStart: RationalTime | null;
}

/**
 * Comparison of the extracted length with the length the container declared.
 *
 * - `stream`: the stream's own duration; a shorter or longer result beyond the tolerance fails.
 * - `container-upper-bound`: the stream reports none (common for Matroska audio), so only the
 *   container's duration bounds the result from above. Lost audio is not detectable this way.
 * - `unavailable`: no duration at all; nothing was compared, and that is not a pass.
 */
export interface AudioDurationCheck {
  readonly basis: 'stream' | 'container-upper-bound' | 'unavailable';
  readonly declared: RationalTime | null;
  /** Extracted samples minus declared samples at the artifact's rate; null when unavailable. */
  readonly deltaSamples: number | null;
  /** Largest positive delta accepted for this source codec, in samples. */
  readonly toleranceSamples: number | null;
}

export interface AudioArtifact {
  readonly schemaVersion: typeof AUDIO_ARTIFACT_SCHEMA_VERSION;
  /** Deterministic cache identity; equals the derived file's name stem. */
  readonly artifactId: string;
  readonly profile: AudioProfile;
  readonly assetSha256: string;
  readonly stream: { readonly index: number; readonly codecName: string | null };
  readonly format: AudioArtifactFormat;
  readonly sampleCount: number;
  /** `sampleCount` at the artifact's sample rate. */
  readonly duration: RationalTime;
  readonly mapping: AudioSourceMapping;
  readonly durationCheck: AudioDurationCheck;
  readonly byteSize: number;
  readonly extractor: { readonly version: string; readonly ffmpegVersion: string | null };
}

export type AudioPreparation =
  | { readonly status: 'ready'; readonly artifact: AudioArtifact }
  | { readonly status: 'no-audio' }
  | { readonly status: 'choice-required'; readonly candidates: readonly number[] };
