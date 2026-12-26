import type { ClipFades, ClipKeyframe } from '@kator/contracts';
import { compareRationalTime } from '@kator/core';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

/** The clip and track that decide a picture's sound: its own, or the audio clip folded into it. */
export interface ClipSound {
  readonly trackId: string;
  readonly muted: boolean;
  readonly fades?: ClipFades | null | undefined;
  readonly keyframes?: readonly ClipKeyframe[] | undefined;
}

export interface PlaybackView {
  /** The project with each matching pair of linked clips joined, as the monitor plays it. */
  readonly project: WorkspaceProjectView | null;
  /** Sound settings for pictures whose sound comes from another clip or is turned off. */
  readonly sounds: ReadonlyMap<string, ClipSound>;
}

function sameTiming(a: TimelineClipView, b: TimelineClipView): boolean {
  const same = (x: typeof a.sourceIn, y: typeof a.sourceIn) =>
    x === undefined || y === undefined ? x === y : compareRationalTime(x, y) === 0;
  return (
    a.mediaId === b.mediaId &&
    a.speed === b.speed &&
    same(a.startTime, b.startTime) &&
    same(a.durationTime, b.durationTime) &&
    same(a.sourceIn, b.sourceIn) &&
    same(a.sourceOut, b.sourceOut)
  );
}

/**
 * Plays a picture and its linked, still matching sound from one video element, with the sound
 * clip's volume and track: the rule export uses too (`foldLinkedAudio` in `@kator/core`). Two
 * elements would have to be kept in step at every cut for something that is one file.
 */
export function playbackView(project: WorkspaceProjectView | null): PlaybackView {
  const sounds = new Map<string, ClipSound>();
  if (!project?.clips.some((clip) => clip.embeddedAudio === false)) return { project, sounds };
  const tracks = new Map(project.tracks.map((track) => [track.id, track]));
  const folded = new Set<string>();
  const volumes = new Map<string, number | undefined>();
  for (const clip of project.clips) {
    if (clip.embeddedAudio !== false) continue;
    const sound =
      clip.linkId && !tracks.get(clip.trackId)?.hidden
        ? project.clips.find(
            (other) =>
              other.linkId === clip.linkId &&
              !folded.has(other.id) &&
              tracks.get(other.trackId)?.kind === 'audio' &&
              sameTiming(clip, other),
          )
        : undefined;
    if (!sound) {
      sounds.set(clip.id, { trackId: clip.trackId, muted: true });
      continue;
    }
    folded.add(sound.id);
    volumes.set(clip.id, sound.volume);
    sounds.set(clip.id, {
      trackId: sound.trackId,
      fades: sound.fades,
      keyframes: sound.keyframes,
      muted: Boolean(tracks.get(sound.trackId)?.muted),
    });
  }
  return {
    project: {
      ...project,
      clips: project.clips
        .filter((clip) => !folded.has(clip.id))
        .map((clip) => (volumes.has(clip.id) ? { ...clip, volume: volumes.get(clip.id) } : clip)),
    },
    sounds,
  };
}
