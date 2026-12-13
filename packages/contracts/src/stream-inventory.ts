import type { RationalTime } from './index.js';

/**
 * Derived record of every relevant stream in one registered original (ADR-M1-01, M1-B).
 *
 * It is analysis data keyed by the asset's SHA-256 and `STREAM_INVENTORY_SCHEMA_VERSION`, not a
 * second asset registry: `MediaAssetRecord` stays authoritative for identity, and nothing here is
 * composition timing. A value ffprobe did not report is `null`, never zero.
 */
export const STREAM_INVENTORY_SCHEMA_VERSION = 1 as const;

export type StreamCodecType = 'video' | 'audio' | 'subtitle' | 'data' | 'attachment' | 'other';

/** Disposition flags Kator reports; ffprobe flags outside this list are ignored. */
export const STREAM_DISPOSITION_FLAGS = [
  'default',
  'forced',
  'hearing_impaired',
  'visual_impaired',
  'comment',
  'attached_pic',
  'original',
  'dub',
  'lyrics',
  'karaoke',
  'clean_effects',
  'captions',
  'descriptions',
] as const;

export type StreamDispositionFlag = (typeof STREAM_DISPOSITION_FLAGS)[number];

/** A frame rate as the exact fraction ffprobe reports; not a time. */
export interface StreamFrameRate {
  readonly numerator: number;
  readonly denominator: number;
}

export interface VideoStreamDetails {
  /** Coded size as stored in the stream. */
  readonly codedWidth: number | null;
  readonly codedHeight: number | null;
  /** Size after the stream's display rotation is applied, as a player shows it. */
  readonly displayWidth: number | null;
  readonly displayHeight: number | null;
  /** Degrees players apply when showing the stream; 0 when none is declared. */
  readonly rotation: number;
  readonly averageFrameRate: StreamFrameRate | null;
  readonly realFrameRate: StreamFrameRate | null;
  readonly fieldOrder: string | null;
}

export interface AudioStreamDetails {
  readonly sampleRate: number | null;
  readonly channels: number | null;
  readonly channelLayout: string | null;
  readonly sampleFormat: string | null;
  readonly bitsPerSample: number | null;
}

/**
 * `textual` streams carry text that FFmpeg can write as SRT or WebVTT; `bitmap` streams carry
 * pictures of text and are refused for acquisition; `unknown` is any other codec.
 */
export type SubtitleStreamClass = 'textual' | 'bitmap' | 'unknown';

export interface SubtitleStreamDetails {
  readonly class: SubtitleStreamClass;
  /** True only for text codecs that M1 can acquire. */
  readonly supported: boolean;
}

export interface StreamEntry {
  /** ffprobe's absolute stream index. Stable for a given file fingerprint. */
  readonly index: number;
  readonly codecType: StreamCodecType;
  readonly codecName: string | null;
  /** Language tag as the file reports it (untrusted). Null when absent or not a plain tag. */
  readonly language: string | null;
  readonly dispositions: readonly StreamDispositionFlag[];
  /** The stream's own clock; `start` and `duration` use it as their rate. */
  readonly timeBase: { readonly numerator: number; readonly denominator: number } | null;
  /** First presentation time of this stream on the container clock; null when unreported. */
  readonly start: RationalTime | null;
  /** Null when the container does not report a duration for this stream. */
  readonly duration: RationalTime | null;
  readonly video: VideoStreamDetails | null;
  readonly audio: AudioStreamDetails | null;
  readonly subtitle: SubtitleStreamDetails | null;
}

export interface StreamInventory {
  readonly schemaVersion: typeof STREAM_INVENTORY_SCHEMA_VERSION;
  /** The registered fingerprint this inventory was requested for. Not re-hashed by the probe. */
  readonly assetSha256: string;
  readonly container: {
    readonly formatName: string | null;
    readonly start: RationalTime | null;
    readonly duration: RationalTime | null;
  };
  readonly streams: readonly StreamEntry[];
  /** Streams the file declares. Greater than `streams.length` when `truncated`. */
  readonly totalStreams: number;
  /** True when `streams` was cut at the inventory's stream limit. */
  readonly truncated: boolean;
  /** Byte size of the file when it was probed; a cache hint, not proof of identity. */
  readonly sourceSizeBytes: number;
}
