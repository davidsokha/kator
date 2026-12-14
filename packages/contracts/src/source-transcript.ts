import type { RationalTime } from './index.js';

/**
 * Acquired source transcript (ADR-M1-01, M1-C): the text and timing of a subtitle source exactly
 * as acquired. It is derived analysis, immutable once acquired, and never composition content.
 * Human corrections and review state belong to a separate overlay (M1-E), not to this record.
 */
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
] as const;

export type SubtitleAcquisitionErrorCode = (typeof SUBTITLE_ACQUISITION_ERROR_CODES)[number];
