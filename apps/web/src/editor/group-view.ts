import type { RationalTime } from '@kator/contracts';
import { clipAtSource, sourceMsAt } from './keyframe-view.js';
import { isPlacedTitle } from './picture-layout.js';
import type {
  GroupView,
  TimelineClipView,
  TimelineTrackView,
  WorkspaceProjectView,
} from './workspace-store.js';

export function groupOf(
  project: WorkspaceProjectView | null | undefined,
  groupId: string,
): GroupView | undefined {
  return project?.groups?.find((group) => group.id === groupId);
}

/** Only what is in one group, as a project of its own at the film's times; null when it is gone. */
export function openGroup(
  film: WorkspaceProjectView | null | undefined,
  groupId: string | null,
): WorkspaceProjectView | null {
  const group = groupId === null ? undefined : groupOf(film, groupId);
  if (!film || !group) return null;
  const { groups: _groups, ...rest } = film;
  return { ...rest, tracks: group.tracks, clips: group.clips, inside: { groupId: group.id, film } };
}

/** The group a clip is in, or null for a clip of the film itself. */
export function groupHolding(film: WorkspaceProjectView, clipId: string): string | null {
  return film.groups?.find((group) => group.clips.some((clip) => clip.id === clipId))?.id ?? null;
}

/** The clips of the film and of its groups, also when only one group is open. */
export function allClips(project: WorkspaceProjectView): readonly TimelineClipView[] {
  const film = project.inside?.film ?? project;
  return film.groups ? [...film.clips, ...film.groups.flatMap((group) => group.clips)] : film.clips;
}

/** Every clip and track ID of the film, so that a new one is used nowhere else. */
export function takenIds(project: WorkspaceProjectView): {
  readonly clips: ReadonlySet<string>;
  readonly tracks: ReadonlySet<string>;
} {
  // A plan can already have added clips and tracks to its own copy of the project.
  const parts = [project, ...(project.groups ?? [])];
  if (project.inside) parts.push(project.inside.film, ...(project.inside.film.groups ?? []));
  const ids = (list: (part: (typeof parts)[number]) => readonly { readonly id: string }[]) =>
    new Set(parts.flatMap((part) => list(part).map(({ id }) => id)));
  return { clips: ids((part) => part.clips), tracks: ids((part) => part.tracks) };
}

function placed(clip: TimelineClipView, group: TimelineClipView): TimelineClipView[] {
  const { shown, ...piece } = clip;
  if (shown === null) return [];
  return [
    {
      ...piece,
      ...(shown
        ? { ...shown, uncut: { startTime: clip.startTime, durationTime: clip.durationTime } }
        : {}),
      piece: { groupId: group.id, boxed: isPlacedTitle(group) },
    },
  ];
}

const flattened = new WeakMap<WorkspaceProjectView, WorkspaceProjectView>();

/**
 * The film as the preview draws it: the pieces of each group on tracks that follow the group's, and
 * no longer than the group shows them. The groups' own clips stay, for their place in the stack.
 */
export function flatProject(project: WorkspaceProjectView): WorkspaceProjectView {
  if (!project.groups?.length) return project;
  const known = flattened.get(project);
  if (known) return known;
  const tracks: TimelineTrackView[] = [];
  const pieces: TimelineClipView[] = [];
  for (const track of project.tracks) {
    tracks.push(track);
    for (const clip of project.clips) {
      const group = clip.group && clip.trackId === track.id ? groupOf(project, clip.id) : undefined;
      if (!group) continue;
      tracks.push(...group.tracks);
      pieces.push(...group.clips.flatMap((piece) => placed(piece, clip)));
    }
  }
  const { groups: _groups, ...rest } = project;
  const flat = { ...rest, tracks, clips: [...project.clips, ...pieces] };
  flattened.set(project, flat);
  return flat;
}

/** A clip with the settings it has at a moment of the timeline. */
export function clipAtTime(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
  time: RationalTime,
): TimelineClipView {
  const frameSeconds = project.fpsDenominator / project.fpsNumerator;
  return clipAtSource(clip, sourceMsAt(clip, time, frameSeconds));
}

/** The group that moves, turns or masks a piece of a flat project, as it is at a moment. */
export function groupAround(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
  time: RationalTime,
): TimelineClipView | undefined {
  const { piece } = clip;
  if (!piece?.boxed) return undefined;
  const group = project.clips.find(({ id }) => id === piece.groupId);
  return group && clipAtTime(project, group, time);
}
