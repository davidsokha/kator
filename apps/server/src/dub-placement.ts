import { createHash } from 'node:crypto';
import type {
  DubbingSession,
  DubbingCue,
  DubbingMode,
  EditCommand,
  MediaAssetRecord,
} from '@kator/contracts';
import {
  clipDuckOthers,
  clipKeyframes,
  clipLinkId,
  clipPlaysEmbeddedAudio,
  clipVolume,
  compareRationalTime,
  createRationalTime,
  captionTrackCues,
  flattenGroups,
  isCaptionTrack,
  rationalTimeToSeconds,
  clipSpeed,
  clipTimelineDuration,
} from '@kator/core';
import type { ProjectManager } from './project/project-manager.js';
import { detectSourceLanguage } from './dubbing-translation.js';

export interface DubLine {
  startMs: number;
  endMs: number;
  text: string;
  speaker?: string | null | undefined;
}
export function resolveDubPlacement(
  state: ReturnType<ProjectManager['readState']>,
  assetId: string,
  clipId: string,
  revision: string,
) {
  const { document, metadata } = state;
  const asset = metadata.assets.find((a) => a.assetId === assetId);
  const clip = flattenGroups(document)
    .tracks.flatMap((t) => t.clips)
    .find((c) => c.id === clipId);
  if (
    !asset ||
    !clip ||
    clip.disabled ||
    // Source lines and generated speech are placed one to one, so a changed speed is refused.
    clipSpeed(clip) !== 1 ||
    !['video', 'audio'].includes(clip.tag) ||
    ![asset.assetId, asset.aliasPath, asset.locator].includes(clip.sourcePath) ||
    metadata.activeRevision !== revision
  )
    return null;
  const atMs = Math.round(rationalTimeToSeconds(clip.at) * 1000);
  const inMs = Math.round(rationalTimeToSeconds(clip.sourceIn) * 1000);
  const durationMs = Math.round(rationalTimeToSeconds(clipTimelineDuration(clip)) * 1000);
  const captions = document.tracks
    .filter(isCaptionTrack)
    .flatMap(captionTrackCues)
    .sort((a, b) => a.startMs - b.startMs);
  return { clip, atMs, inMs, durationMs, captions };
}

export function linesInRange(lines: readonly DubLine[], start: number, duration: number) {
  const overlapping = lines.filter((l) => l.startMs < start + duration && l.endMs > start);
  if (
    overlapping.some(
      (l, i) =>
        l.startMs < start ||
        l.endMs > start + duration ||
        l.endMs <= l.startMs ||
        !l.text.trim() ||
        (i > 0 && overlapping[i - 1]!.endMs > l.startMs),
    )
  )
    return null;
  return overlapping.map((l) => ({ ...l, startMs: l.startMs - start, endMs: l.endMs - start }));
}

export function seedDub(
  session: DubbingSession,
  lines: readonly DubLine[],
  mode: DubbingMode,
): DubbingSession {
  const speakers = new Map<string, string>();
  const cues = lines.map((line, index): DubbingCue => {
    const khmer = detectSourceLanguage([line.text]) === 'km';
    const key = line.speaker ?? '';
    if (!speakers.has(key))
      speakers.set(key, session.voices[speakers.size]?.speakerId ?? session.voices[0]!.speakerId);
    return {
      id: 'dub-cue-' + (index + 1),
      index,
      startMs: line.startMs,
      endMs: line.endMs,
      speakerId: mode === 'dialogue' ? speakers.get(key)! : 'narrator',
      sourceText: line.text,
      sourceOrigin: 'imported',
      captionText: khmer ? line.text : '',
      spokenText: khmer ? line.text : '',
      status: 'pending',
      locked: false,
      generationId: null,
      generatedDurationMs: null,
      appliedTempo: null,
      appliedPitch: null,
      warnings: [],
      cacheKey: null,
    };
  });
  return {
    ...session,
    cues,
    sourceLanguage: detectSourceLanguage(lines.map((l) => l.text)),
    quality: { ...session.quality, totalCues: cues.length },
  };
}

export const DUB_TRACK = 'audio-dub-km';
/** The source of a dub whose lines an agent wrote. */
export const AGENT_DUB_SOURCE = 'agent';
/** How loud other sound stays under an agent's dub, in percent. */
const AGENT_DUB_DUCK = 20;
/** How the ID of a dub begins that has the music of its clip in it. */
const WITH_MUSIC = 'dub-music-';
/** Clips that begin and end together, apart from rounding to a frame. */
const SAME_TIME_SECONDS = 0.05;

/**
 * Which part of a source an agent's dub is for. Unlike the other sources it does not name a
 * revision: accepting the dub makes a new one, and the lines are still to be found then.
 */
export function agentDubSignature(clipId: string, inMs: number, durationMs: number): string {
  return createHash('sha256')
    .update(JSON.stringify([AGENT_DUB_SOURCE, clipId, inMs, durationMs]))
    .digest('hex');
}

/**
 * The clips that play the sound of a clip: itself, or the audio clip linked to a picture. Null when
 * one cannot be switched off, because its volume moves or its track is locked.
 */
export function originalSounds(
  document: ReturnType<ProjectManager['readState']>['document'],
  clip: NonNullable<ReturnType<typeof resolveDubPlacement>>['clip'],
) {
  const linkId = clipLinkId(clip);
  const sounds = flattenGroups(document).tracks.flatMap((track) =>
    track.clips
      .filter((other) =>
        other.id === clip.id
          ? other.tag === 'audio' || clipPlaysEmbeddedAudio(other)
          : linkId !== null &&
            clipLinkId(other) === linkId &&
            other.tag === 'audio' &&
            other.sourcePath === clip.sourcePath,
      )
      .map((sound) => ({ track, sound })),
  );
  const fixed = sounds.some(
    ({ track, sound }) =>
      track.locked || clipKeyframes(sound).some(({ volume }) => volume !== undefined),
  );
  return fixed ? null : sounds.map(({ sound }) => sound);
}

/**
 * The commands that put an agent's dub over its clip, in place of an earlier dub of the same clip,
 * whose volume it keeps. A dub that has the music in it plays instead of the original sound. Null
 * when other dubbing lies there, or the original sound cannot be switched off.
 */
export function agentDubCommands(
  document: ReturnType<ProjectManager['readState']>['document'],
  placement: NonNullable<ReturnType<typeof resolveDubPlacement>>,
  recording: Pick<MediaAssetRecord, 'assetId' | 'duration'>,
  /** Unique for each recording, so that a new dub can take the place of an earlier one. */
  name: string,
  keepsMusic: boolean,
): EditCommand[] | null {
  const clipId = (keepsMusic ? WITH_MUSIC : 'dub-') + name;
  const { clip } = placement;
  const length = clipTimelineDuration(clip);
  const start = rationalTimeToSeconds(clip.at);
  const end = start + rationalTimeToSeconds(length);
  const track = document.tracks.find(({ id }) => id === DUB_TRACK);
  const commands: EditCommand[] = track
    ? []
    : [{ kind: 'addTrack', trackId: DUB_TRACK, trackKind: 'audio' }];
  let sound = { volume: 100, duckOthers: keepsMusic ? null : (AGENT_DUB_DUCK as number | null) };
  let hadMusic = false;
  for (const old of track?.clips ?? []) {
    const from = rationalTimeToSeconds(old.at);
    const to = from + rationalTimeToSeconds(clipTimelineDuration(old));
    if (to <= start || from >= end) continue;
    if (
      Math.abs(from - start) > SAME_TIME_SECONDS ||
      Math.abs(to - end) > SAME_TIME_SECONDS ||
      old.id === clip.id
    )
      return null;
    hadMusic = old.id.startsWith(WITH_MUSIC);
    if (hadMusic === keepsMusic) {
      sound = { volume: clipVolume(old), duckOthers: clipDuckOthers(old) };
    }
    commands.push({ kind: 'removeClip', clipId: old.id });
  }
  if (keepsMusic || hadMusic) {
    const originals = originalSounds(document, clip);
    if (!originals) return null;
    for (const original of originals) {
      const silent = clipVolume(original) === 0;
      // Even a silent clip would go on lowering the dub.
      if (keepsMusic ? silent && clipDuckOthers(original) === null : !silent) continue;
      commands.push({
        ...{ kind: 'setClipAudio', clipId: original.id },
        ...{ volume: keepsMusic ? 0 : 100, duckOthers: null },
      });
    }
  }
  const { duration } = recording;
  return [
    ...commands,
    {
      kind: 'insertClip',
      clipId,
      mediaId: recording.assetId,
      trackId: DUB_TRACK,
      at: clip.at,
      sourceIn: createRationalTime('0', duration.rateNumerator, duration.rateDenominator),
      sourceOut: compareRationalTime(length, duration) > 0 ? duration : length,
    },
    { kind: 'setClipAudio', clipId, ...sound },
  ];
}
