import type {
  MediaAssetRecord,
  RationalTime,
  SelectedAudioStream,
  StreamInventory,
} from '@kator/contracts';
import { rationalTimeToSeconds } from '@kator/core';
import type { PlaybackAudio } from './playback-audio.js';
import { selectStream } from './stream-inventory.js';

export type { PlaybackAudio } from './playback-audio.js';

/**
 * One function answers which audio stream an asset uses, for every dependent step, so the proxy,
 * the waveform, the export graph and audio extraction cannot disagree (see `PlaybackAudio`).
 *
 * A Matroska original with several audio streams, none of them chosen and none unambiguously
 * `default`, is a "choice required" error rather than a guess. Language is never used to pick.
 */
export type AudioSelectionErrorCode =
  | 'AUDIO_CHOICE_REQUIRED'
  | 'AUDIO_SELECTION_INVALID'
  | 'UNSUPPORTED_NONZERO_START_TIME'
  | 'UNSUPPORTED_AUDIO_START_OFFSET'
  | 'SOURCE_TIMING_UNAVAILABLE';

export class AudioSelectionError extends Error {
  readonly code: AudioSelectionErrorCode;
  /** Absolute indexes the person can choose from, for the "choice required" case. */
  readonly candidates: readonly number[];
  constructor(code: AudioSelectionErrorCode, candidates: readonly number[] = []) {
    super(code);
    this.name = 'AudioSelectionError';
    this.code = code;
    this.candidates = candidates;
  }
}

/** True for an asset whose preview must go through the proxy and whose audio must be explicit. */
export function isMatroskaAsset(asset: Pick<MediaAssetRecord, 'container'>): boolean {
  return asset.container === 'matroska';
}

/** Whether this asset's playback audio comes from an explicit stream mapping. */
export function needsExplicitAudio(
  asset: Pick<MediaAssetRecord, 'container' | 'selectedAudioStream'>,
): boolean {
  return isMatroskaAsset(asset) || asset.selectedAudioStream !== undefined;
}

/**
 * Checks that a recorded selection still names the same kind of stream in this inventory: an
 * audio stream at that index with that codec. The inventory is for the asset's own fingerprint,
 * so the binding to the verified SHA-256 holds by construction.
 */
export function selectionMatches(
  selection: SelectedAudioStream,
  inventory: StreamInventory,
): boolean {
  const stream = inventory.streams.find((item) => item.index === selection.streamIndex);
  return (
    stream !== undefined &&
    stream.codecType === 'audio' &&
    stream.codecName !== null &&
    stream.codecName === selection.codecName
  );
}

/**
 * The picture may start at most this far from zero. It is the proxy's own nonzero-start tolerance
 * and is unchanged.
 */
export const MATROSKA_VIDEO_START_TOLERANCE_SEC = 0.05;

/**
 * How far the picture may start after the sound. The export restarts both at zero and does not
 * correct this direction, so the exported error equals the difference. 20 ms is well inside the
 * 33.4 ms (about one frame at 30 fps) marker limit of the Gate 6 export evidence. A negative start
 * such as AAC priming (about -21 ms) counts as zero because the trim removes it.
 */
export const MATROSKA_AV_START_TOLERANCE_SEC = 0.02;

/**
 * How far the sound may start after the picture. The delay is carried in `PlaybackAudio` and kept
 * by the proxy, the waveform and the export, so it is not an error; later starts are refused.
 */
export const MATROSKA_AUDIO_DELAY_LIMIT_SEC = 0.05;

function startSeconds(stream: { readonly start: RationalTime | null } | undefined): number | null {
  return stream?.start ? rationalTimeToSeconds(stream.start) : null;
}

/**
 * Refuses a Matroska source whose timeline Kator cannot reproduce, and returns how many whole
 * milliseconds the selected sound starts after the picture.
 *
 * The preview proxy and the export graph both take source time from the stream's own timestamps
 * after resetting the picture to zero, so a late picture, or a selected audio stream that starts
 * away from the picture, would play in one place and export in another. One check in the shared
 * resolver gives the proxy, the waveform and the export the same answer. Timing that the file does not state is refused, never assumed to be zero. A
 * silent file only needs the picture check.
 */
function assertSupportedMatroskaTiming(
  inventory: StreamInventory,
  audioIndex: number | null,
): number {
  const videoStart = startSeconds(inventory.streams.find((stream) => stream.codecType === 'video'));
  if (videoStart === null) throw new AudioSelectionError('SOURCE_TIMING_UNAVAILABLE');
  if (Math.abs(videoStart) > MATROSKA_VIDEO_START_TOLERANCE_SEC) {
    throw new AudioSelectionError('UNSUPPORTED_NONZERO_START_TIME');
  }
  if (audioIndex === null) return 0;
  const audioStart = startSeconds(inventory.streams.find((stream) => stream.index === audioIndex));
  if (audioStart === null) throw new AudioSelectionError('SOURCE_TIMING_UNAVAILABLE');
  const delay = Math.max(0, audioStart) - Math.max(0, videoStart);
  if (delay > MATROSKA_AUDIO_DELAY_LIMIT_SEC || -delay > MATROSKA_AV_START_TOLERANCE_SEC) {
    throw new AudioSelectionError('UNSUPPORTED_AUDIO_START_OFFSET');
  }
  return Math.max(0, Math.round(delay * 1000));
}

/** What the person is asked to choose between, and why nothing was chosen for them. */
export function resolvePlaybackAudioFromInventory(
  asset: Pick<MediaAssetRecord, 'container' | 'selectedAudioStream' | 'sha256'>,
  inventory: StreamInventory,
): PlaybackAudio {
  if (inventory.assetSha256 !== asset.sha256) {
    throw new AudioSelectionError('AUDIO_SELECTION_INVALID');
  }
  const recorded = asset.selectedAudioStream;
  if (recorded) {
    if (!selectionMatches(recorded, inventory)) {
      throw new AudioSelectionError('AUDIO_SELECTION_INVALID');
    }
    const delayMs = isMatroskaAsset(asset)
      ? assertSupportedMatroskaTiming(inventory, recorded.streamIndex)
      : 0;
    return {
      kind: 'stream',
      streamIndex: recorded.streamIndex,
      codecName: recorded.codecName,
      ...(delayMs > 0 ? { delayMs } : {}),
    };
  }
  if (!isMatroskaAsset(asset)) return { kind: 'legacy' };
  const picked = selectStream(inventory, 'audio');
  if (picked.kind === 'none') {
    assertSupportedMatroskaTiming(inventory, null);
    return { kind: 'none' };
  }
  if (picked.kind === 'selected') {
    const codecName = picked.stream.codecName;
    if (codecName === null) throw new AudioSelectionError('AUDIO_SELECTION_INVALID');
    const delayMs = assertSupportedMatroskaTiming(inventory, picked.stream.index);
    return {
      kind: 'stream',
      streamIndex: picked.stream.index,
      codecName,
      ...(delayMs > 0 ? { delayMs } : {}),
    };
  }
  throw new AudioSelectionError(
    'AUDIO_CHOICE_REQUIRED',
    picked.kind === 'choice-required' ? picked.candidates.map((stream) => stream.index) : [],
  );
}

/**
 * The selection to record at import: a lone audio stream, or the single `default`-flagged one.
 * Null when there is no audio, or when the person has to choose.
 */
export function initialAudioSelection(inventory: StreamInventory): SelectedAudioStream | null {
  const picked = selectStream(inventory, 'audio');
  if (picked.kind !== 'selected' || picked.stream.codecName === null) return null;
  return { streamIndex: picked.stream.index, codecName: picked.stream.codecName };
}

/**
 * The audio an asset uses now. Only a Matroska original, or an asset with a recorded selection,
 * reads the stream inventory; every other asset is `legacy` without any extra probe.
 */
export async function resolvePlaybackAudio(
  asset: Pick<MediaAssetRecord, 'container' | 'selectedAudioStream' | 'sha256' | 'locator'>,
  inventories: { get(asset: { sha256: string; locator: string }): Promise<StreamInventory> },
): Promise<PlaybackAudio> {
  if (!needsExplicitAudio(asset)) return { kind: 'legacy' };
  return resolvePlaybackAudioFromInventory(asset, await inventories.get(asset));
}

/** One audio stream as the editor lists it. Language is the file's own tag, shown, never used to pick. */
export interface AudioTrackView {
  readonly index: number;
  readonly codecName: string | null;
  readonly language: string | null;
  readonly channels: number | null;
  readonly sampleRate: number | null;
  readonly isDefault: boolean;
}

/**
 * - `selected`: this stream plays (recorded, or the only/default one of a Matroska file).
 * - `choice-required`: several audio streams and none chosen; nothing plays until the person picks.
 * - `no-audio`: the file has none.
 * - `invalid`: the recorded stream no longer matches the file; the person must choose again.
 * - `default`: an older asset with no recorded choice keeps FFmpeg's default pick.
 */
export type AudioTrackState = 'selected' | 'choice-required' | 'no-audio' | 'invalid' | 'default';

export interface AudioTrackListing {
  readonly state: AudioTrackState;
  readonly tracks: readonly AudioTrackView[];
  /** The stream that plays now; null unless `state` is `selected`. */
  readonly selectedIndex: number | null;
}

export function describeAudioTracks(
  asset: Pick<MediaAssetRecord, 'container' | 'selectedAudioStream' | 'sha256'>,
  inventory: StreamInventory,
): AudioTrackListing {
  const tracks = inventory.streams
    .filter((stream) => stream.codecType === 'audio')
    .map((stream) => ({
      index: stream.index,
      codecName: stream.codecName,
      language: stream.language,
      channels: stream.audio?.channels ?? null,
      sampleRate: stream.audio?.sampleRate ?? null,
      isDefault: stream.dispositions.includes('default'),
    }));
  try {
    const audio = resolvePlaybackAudioFromInventory(asset, inventory);
    if (audio.kind === 'stream') {
      return { state: 'selected', tracks, selectedIndex: audio.streamIndex };
    }
    return { state: audio.kind === 'none' ? 'no-audio' : 'default', tracks, selectedIndex: null };
  } catch (error) {
    if (error instanceof AudioSelectionError) {
      return {
        state: error.code === 'AUDIO_CHOICE_REQUIRED' ? 'choice-required' : 'invalid',
        tracks,
        selectedIndex: null,
      };
    }
    throw error;
  }
}
