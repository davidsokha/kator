import type { EditCommand, MediaBeats, TimelineMarker } from '@kator/contracts';
import { MAX_MARKERS, rationalTimeToSeconds } from '@kator/core';
import { clipSettingPlan, fromFrames, toFrames, type EditPlan } from './edit-planning.js';
import {
  serverMediaRouteUrl,
  type TimelineClipView,
  type WorkspaceProjectView,
} from './workspace-store.js';

/** Which beats get a marker: twice as many, all, or every second or fourth. */
export type BeatSpacing = 'half' | '1' | '2' | '4';

const BEAT_ID = /^beat-/;

/** Where the server works out the beats of a clip that plays sound, or null for any other clip. */
export function clipBeatsUrl(project: WorkspaceProjectView, clip: TimelineClipView): string | null {
  const media = project.media.find((item) => item.id === clip.mediaId);
  const onSoundTrack = project.tracks.find((track) => track.id === clip.trackId)?.kind === 'audio';
  const plays =
    media?.kind === 'audio' ||
    (media?.kind === 'video' &&
      media.hasAudio !== false &&
      (onSoundTrack || clip.embeddedAudio !== false));
  return plays && media.previewUrl ? serverMediaRouteUrl(media.previewUrl, 'beats') : null;
}

export async function loadBeats(url: string, signal: AbortSignal): Promise<MediaBeats> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: unknown };
    throw new Error(typeof body.error === 'string' ? body.error : 'BEATS_UNAVAILABLE');
  }
  return (await response.json()) as MediaBeats;
}

/** Markers an earlier run left in the clip. Ones the user has named since are theirs to keep. */
export function beatMarkersIn(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
): readonly TimelineMarker[] {
  const start = toFrames(clip.startTime, project);
  const end = start + toFrames(clip.durationTime, project);
  return (project.markers ?? []).filter((marker) => {
    const frame = toFrames(marker.at, project);
    return BEAT_ID.test(marker.markerId) && !marker.name && frame >= start && frame < end;
  });
}

/**
 * Timeline frames to mark for the part of the source the clip plays. `first` is the beat to start
 * from when some are left out. Frames that already have another marker are skipped.
 */
export function beatFrames(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
  beats: readonly number[],
  spacing: BeatSpacing,
  first: number,
): readonly number[] {
  const times =
    spacing === 'half'
      ? beats.flatMap((beat, i) => (i ? [(beats[i - 1]! + beat) / 2, beat] : [beat]))
      : beats;
  const start = toFrames(clip.startTime, project);
  const end = start + toFrames(clip.durationTime, project);
  const sourceIn = clip.sourceIn ? rationalTimeToSeconds(clip.sourceIn) : 0;
  const at = rationalTimeToSeconds(clip.startTime);
  const fps = project.fpsNumerator / project.fpsDenominator;
  const every = spacing === 'half' ? 1 : Number(spacing);
  const replaced = new Set(beatMarkersIn(project, clip).map((marker) => marker.markerId));
  const taken = new Set(
    (project.markers ?? [])
      .filter((marker) => !replaced.has(marker.markerId))
      .map((marker) => toFrames(marker.at, project)),
  );
  const frames = times
    .map((time) => Math.round((at + (time - sourceIn) / (clip.speed ?? 1)) * fps))
    .filter((frame) => frame >= start && frame < end)
    .filter((_, i) => i >= first && (i - first) % every === 0);
  return [...new Set(frames)].filter((frame) => !taken.has(frame));
}

/** How many more markers fit once the clip's earlier beat markers are replaced. */
export function markerRoom(project: WorkspaceProjectView, clip: TimelineClipView): number {
  return MAX_MARKERS - (project.markers?.length ?? 0) + beatMarkersIn(project, clip).length;
}

function removeCommands(project: WorkspaceProjectView, clip: TimelineClipView): EditCommand[] {
  const markerIds = beatMarkersIn(project, clip).map((marker) => marker.markerId);
  return markerIds.length ? [{ kind: 'removeMarkers', markerIds }] : [];
}

export function planRemoveBeatMarkers(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
): EditPlan {
  return clipSettingPlan('Remove beat markers', removeCommands(project, clip));
}

/** Adds one marker per frame in place of the clip's earlier beat markers, as one edit. */
export function planBeatMarkers(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
  frames: readonly number[],
): EditPlan {
  if (!frames.length) return clipSettingPlan('Add beat markers', []);
  const run = crypto.randomUUID().slice(0, 12);
  return clipSettingPlan('Add beat markers', [
    ...removeCommands(project, clip),
    {
      kind: 'setMarkers',
      markers: frames.map((frame, i) => ({
        markerId: `beat-${run}-${String(i)}`,
        at: fromFrames(frame, project),
        name: '',
      })),
    },
  ]);
}
