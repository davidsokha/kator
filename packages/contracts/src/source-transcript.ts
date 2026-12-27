import type { RationalTime } from './index.js';

/**
 * Acquired source transcript (ADR-M1-01, M1-C): the text and timing of a subtitle source exactly
 * as acquired. It is derived analysis, immutable once acquired, and never composition content.
 * Human corrections and review state belong to a separate overlay (M1-E), not to this record.
 */
import type { AsrMode, AsrRange, OcrRegion } from './local-tasks.js';

export const SOURCE_TRANSCRIPT_SCHEMA_VERSION = 'kator.source-transcript.v1' as const;

export type SubtitleFileFormat = 'srt' | 'vtt' | 'ass';

export type TranscriptOrigin =
  | {
      readonly kind: 'external-file';
      /** SHA-256 of the subtitle file's bytes, the identity that makes a replacement visible. */
      readonly fileSha256: string;
      readonly format: SubtitleFileFormat;
      /** Signed shift the person entered to align the file with the asset; never guessed. */
      readonly offset: RationalTime | null;
      readonly parserVersion: string;
    }
  | {
      readonly kind: 'embedded';
      /** Absolute stream index in the asset, from its stream inventory. */
      readonly streamIndex: number;
      readonly codecName: string;
      readonly extractor: 'ffmpeg';
      /** Version token FFmpeg reported, or null when it could not be read. */
      readonly extractorVersion: string | null;
      readonly parserVersion: string;
    }
  | {
      readonly kind: 'ocr';
      readonly engine: 'kator-ppocrv6-worker';
      readonly engineVersion: string;
      readonly parserVersion: string;
      /** Normalized subtitle region used for the read; absent on earlier records. */
      readonly region?: OcrRegion | undefined;
      readonly model: {
        readonly id: 'pp-ocrv6-small';
        readonly detSha256: string;
        readonly recSha256: string;
        readonly dictSha256: string;
      };
    }
  | {
      readonly kind: 'asr';
      readonly engine: 'kator-speech-worker' | 'krama-worker' | 'krama-preview';
      readonly engineVersion: string;
      readonly parserVersion: string;
      readonly mode: AsrMode;
      readonly range?: AsrRange | undefined;
      readonly model:
        | {
            readonly id: 'sensevoice-small';
            readonly modelSha256: string;
            readonly tokensSha256: string;
          }
        | {
            readonly id: 'cohere-transcribe-2-nano' | 'whisper-large-v3-turbo' | 'krama-km';
            readonly modelSha256: string;
          };
    };

export interface TranscriptLanguage {
  /** Language tag from the container or the person. Never detected. */
  readonly tag: string | null;
  readonly basis: 'container-tag' | 'user' | 'unknown';
}

export interface TranscriptCue {
  /** Stable within this transcript, from the cue's position in the source. */
  readonly cueId: string;
  readonly ordinal: number;
  /** Source-relative, half-open `[start, end)`, on the clock of the asset's playback timeline. */
  readonly start: RationalTime;
  readonly end: RationalTime;
  /** Text as acquired: markup syntax removed, nothing normalized or re-spelled. */
  readonly text: string;
  /** Only when the source carries one (some ASS `Name` fields). */
  readonly speaker: string | null;
}

export interface TranscriptReport {
  /** Cues present in the source that were not kept. */
  readonly dropped: number;
  /** Counts of source constructs that were ignored, by category. No source text. */
  readonly ignoredConstructs: Readonly<Record<string, number>>;
  readonly warnings: readonly string[];
  /** True when parsing stopped at the cue limit. */
  readonly truncated: boolean;
}

export interface SourceTranscript {
  readonly schemaVersion: typeof SOURCE_TRANSCRIPT_SCHEMA_VERSION;
  /** Deterministic from the asset, the origin identity and the parser version. */
  readonly transcriptId: string;
  /** The earlier transcript of the same source that this one replaced, if any. */
  readonly supersedes: string | null;
  readonly asset: { readonly assetId: string; readonly sha256: string };
  readonly origin: TranscriptOrigin;
  readonly language: TranscriptLanguage;
  /** Resolution of the source's own timestamps, for example 1000/1 for SRT or 100/1 for ASS. */
  readonly timePrecision: { readonly rateNumerator: number; readonly rateDenominator: number };
  /** In source order. Overlapping, repeated and out-of-order cues are kept as they are. */
  readonly cues: readonly TranscriptCue[];
  readonly report: TranscriptReport;
  /** SHA-256 over the acquired fields; changes only if the acquired content changes. */
  readonly contentHash: string;
}

export type TranscriptStatus =
  | 'current'
  /** The asset's registered fingerprint is no longer the one acquired from. */
  | 'asset-changed'
  | 'asset-missing'
  /** The subtitle file's bytes no longer match the acquired fingerprint. */
  | 'source-file-changed'
  | 'source-file-missing';

/** Closed set of refusal codes for subtitle acquisition. */
export const SUBTITLE_ACQUISITION_ERROR_CODES = [
  'ASSET_NOT_FOUND',
  'SUBTITLE_FILE_UNAVAILABLE',
  'SUBTITLE_FILE_TOO_LARGE',
  'SUBTITLE_ENCODING_UNSUPPORTED',
  'SUBTITLE_FORMAT_UNSUPPORTED',
  'SUBTITLE_FORMAT_INVALID',
  'SUBTITLE_NO_CUES',
  'SUBTITLE_OFFSET_INVALID',
  'SUBTITLE_STREAM_NOT_FOUND',
  /** The stream holds pictures of text (PGS, VobSub, DVB) or an unsupported codec. */
  'SUBTITLE_STREAM_UNSUPPORTED',
  'SUBTITLE_EXTRACTION_FAILED',
  'SUBTITLE_EXTRACTION_TIMEOUT',
  'OCR_MODEL_NOT_INSTALLED',
  'OCR_SOURCE_UNSUPPORTED',
  'OCR_WORKER_UNAVAILABLE',
  'OCR_QUEUE_FULL',
  'OCR_FAILED',
  'OCR_TIMEOUT',
  'OCR_CANCELLED',
  'OCR_INVALID_OUTPUT',
  'OCR_SOURCE_CHANGED',
  'OCR_NO_CUES',
  'OCR_REGION_INVALID',
  'OCR_SAMPLE_TIME_INVALID',
  'ASR_MODEL_NOT_INSTALLED',
  'ASR_SOURCE_UNSUPPORTED',
  'ASR_WORKER_UNAVAILABLE',
  'ASR_QUEUE_FULL',
  'ASR_FAILED',
  'ASR_TIMEOUT',
  'ASR_CANCELLED',
  'ASR_INVALID_OUTPUT',
  'ASR_OUTPUT_UNRELIABLE',
  'ASR_SOURCE_CHANGED',
  'ASR_NO_CUES',
  'ASR_RANGE_INVALID',
  /** A transcript could not be durably stored; acquisition reports failure, not success. */
  'TRANSCRIPT_STORAGE_UNAVAILABLE',
] as const;

export type SubtitleAcquisitionErrorCode = (typeof SUBTITLE_ACQUISITION_ERROR_CODES)[number];

// ---------------------------------------------------------------------------------------------
// Review overlay (M1-E)

/**
 * A person's review of an acquired transcript. It is user work, not derived data: it lives in the
 * project's durable runtime store, never in a cache, and the acquired text it refers to is never
 * modified. Without an entry a cue is `unreviewed` with its acquired text and speaker.
 */
export const TRANSCRIPT_REVIEW_SCHEMA_VERSION = 'kator.transcript-review.v1' as const;

export const CUE_REVIEW_STATUSES = ['unreviewed', 'reviewed', 'rejected'] as const;
export type CueReviewStatus = (typeof CUE_REVIEW_STATUSES)[number];

export interface CueReview {
  /** Replaces the acquired text when present. */
  readonly text?: string;
  /** Replaces the acquired speaker when present; `null` clears it. */
  readonly speaker?: string | null;
  readonly status: CueReviewStatus;
  readonly note?: string;
}

export interface TranscriptReview {
  readonly schemaVersion: typeof TRANSCRIPT_REVIEW_SCHEMA_VERSION;
  readonly transcriptId: string;
  /** The `contentHash` of the transcript this review was written against. */
  readonly baseContentHash: string;
  /** Optimistic concurrency: every accepted change increases it by one. 0 means no review yet. */
  readonly version: number;
  /** Only cues that differ from the acquired state have an entry. */
  readonly cues: Readonly<Record<string, CueReview>>;
}

/** One change to a cue's review. `null` for `text`, `speaker` or `note` resets it. */
export interface CueReviewEdit {
  readonly cueId: string;
  readonly text?: string | null;
  readonly speaker?: string | null;
  readonly status?: CueReviewStatus;
  readonly note?: string | null;
}

export const TRANSCRIPT_REVIEW_ERROR_CODES = [
  'REVIEW_INVALID',
  'REVIEW_TRANSCRIPT_NOT_FOUND',
  /** The transcript's asset or subtitle file changed; it is read-only until re-acquired. */
  'REVIEW_TRANSCRIPT_STALE',
  'REVIEW_VERSION_CONFLICT',
  'REVIEW_BASE_MISMATCH',
  /** A stored review is newer than this build understands; it is neither read nor overwritten. */
  'REVIEW_UNSUPPORTED_VERSION',
  'REVIEW_STORAGE_UNAVAILABLE',
] as const;
export type TranscriptReviewErrorCode = (typeof TRANSCRIPT_REVIEW_ERROR_CODES)[number];
