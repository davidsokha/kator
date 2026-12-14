import type { MediaAssetRecord, SelectedAudioStream, StreamInventory } from '@kator/contracts';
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
  | 'UNSUPPORTED_AUDIO_START_OFFSET';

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
 * How far a stream may start from zero (video) or from the video (audio) before a Matroska source
 * is refused. It is the proxy's existing nonzero-start tolerance, and it admits the roughly 20 ms
 * negative start that AAC priming leaves on an ordinary file.
 */
export const MATROSKA_START_TOLERANCE_SEC = 0.05;

function startSeconds(stream: {
  readonly start: Parameters<typeof rationalTimeToSeconds>[0] | null;
}) {
  return stream.start === null ? 0 : rationalTimeToSeconds(stream.start);
}

/**
 * Refuses a Matroska source whose timeline Kator cannot reproduce, instead of correcting it.
 *
 * The preview proxy and the export graph both take source time from the stream's own timestamps
 * after resetting the picture to zero, so a picture that starts late, or a selected audio stream
 * that starts away from the picture, would play in one place and export in another (the export
 * filter restarts the trimmed audio at zero). One check in the shared resolver gives the proxy,
 * the waveform and the export the same answer; there is no timestamp normalization. Silent files
 * (`none`) only need the picture check.
 */
function assertSupportedMatroskaTiming(
  inventory: StreamInventory,
  audioIndex: number | null,
): void {
  const video = inventory.streams.find((stream) => stream.codecType === 'video');
  const videoStart = video ? startSeconds(video) : 0;
  if (Math.abs(videoStart) > MATROSKA_START_TOLERANCE_SEC) {
    throw new AudioSelectionError('UNSUPPORTED_NONZERO_START_TIME');
  }
  if (audioIndex === null) return;
  const audio = inventory.streams.find((stream) => stream.index === audioIndex);
  if (audio && Math.abs(startSeconds(audio) - videoStart) > MATROSKA_START_TOLERANCE_SEC) {
    throw new AudioSelectionError('UNSUPPORTED_AUDIO_START_OFFSET');
  }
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
    if (isMatroskaAsset(asset)) assertSupportedMatroskaTiming(inventory, recorded.streamIndex);
    return { kind: 'stream', streamIndex: recorded.streamIndex, codecName: recorded.codecName };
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
    assertSupportedMatroskaTiming(inventory, picked.stream.index);
    return { kind: 'stream', streamIndex: picked.stream.index, codecName };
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
