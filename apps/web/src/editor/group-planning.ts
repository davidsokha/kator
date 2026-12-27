import type { EditCommand } from '@kator/contracts';
import { compareRationalTime, middleOfBoxes } from '@kator/core';
import {
  clipSettingPlan,
  firstFrame,
  fromFrames,
  isPropertyLocked,
  toFrames,
  withLinkedClips,
  type EditPlan,
  type PlannedEdit,
  type RefusedEdit,
} from './edit-planning.js';
import { groupOf } from './group-view.js';
import { hasOwnSettings, restingBoxes } from './picture-layout.js';
import { stageOf, type TimelineClipView, type WorkspaceProjectView } from './workspace-store.js';

const refuse = (reason: string): RefusedEdit => ({ ok: false, reason });

export const newGroupId = () => `group-${crypto.randomUUID()}`;

/** Makes one clip of the chosen clips and everything linked to them. */
export function planMakeGroup(
  project: WorkspaceProjectView,
  clipIds: readonly string[],
  name: string,
): (PlannedEdit & { readonly groupId: string }) | RefusedEdit {
  const pieces = withLinkedClips(project, clipIds);
  if (project.inside) {
    return refuse('A group cannot hold another group. Go back to the film to make a new one.');
  }
  if (!pieces.length) return refuse('Select the clips to group.');
  const inner = pieces.find((clip) => clip.group);
  if (inner) {
    return refuse(`${inner.label} is already a group, and a group cannot hold another.`);
  }
  if (pieces.some((clip) => clip.caption)) return refuse('A subtitle cannot be in a group.');
  const locked = pieces.find((clip) => isPropertyLocked(clip, 'move'));
  if (locked) return refuse(`${locked.label} is locked. Unlock it first.`);

  const level = new Map(
    project.tracks.flatMap((track, index) => (track.kind === 'audio' ? [] : [[track.id, index]])),
  );
  const pictures = pieces.filter((clip) => level.has(clip.trackId));
  if (!pictures.length) return refuse('Select at least one clip that can be seen, not only sound.');
  const top = Math.max(...pictures.map((clip) => level.get(clip.trackId)!));
  const span = (clip: TimelineClipView) => {
    const start = toFrames(clip.startTime, project);
    return { start, end: start + toFrames(clip.durationTime, project) };
  };
  const between = project.clips.find((clip) => {
    const at = level.get(clip.trackId);
    if (at === undefined || at > top || project.tracks[at]!.hidden || pieces.includes(clip)) {
      return false;
    }
    const own = span(clip);
    return pictures.some((piece) => {
      const { start, end } = span(piece);
      return level.get(piece.trackId)! < at && own.start < end && start < own.end;
    });
  });
  if (between) {
    return refuse(
      `${between.label} lies between these clips. Select it too, or move it to another track first.`,
    );
  }

  // In a group a clip blends only with the others in it, so the picture would change.
  for (const piece of pictures.filter((clip) => clip.blend)) {
    const { start, end } = span(piece);
    const below = project.clips.find((clip) => {
      const at = level.get(clip.trackId);
      if (at === undefined || at >= level.get(piece.trackId)! || clip.caption) return false;
      const own = span(clip);
      return (
        !project.tracks[at]!.hidden && !pieces.includes(clip) && own.start < end && start < own.end
      );
    });
    if (below) {
      return refuse(
        `${piece.label} blends with ${below.label} below it, but in a group only with the clips of that group. Select ${below.label} too, or set the blending to Normal first.`,
      );
    }
  }

  const groupId = newGroupId();
  const stage = stageOf(project);
  const spans = pieces.map(span);
  const start = Math.min(...spans.map((item) => item.start));
  return {
    ok: true,
    commands: [
      {
        kind: 'makeGroup',
        groupId,
        clipIds: pieces.map((clip) => clip.id),
        name,
        middle: middleOfBoxes(restingBoxes(pictures, project.media, stage), stage),
      },
    ],
    preview: { start, length: Math.max(...spans.map((item) => item.end)) - start },
    summary: 'Group clips',
    groupId,
  };
}

/** Whether taking a group apart loses how it was moved, resized, masked, faded, blended or animated. */
export const losesSettings = (clip: TimelineClipView) =>
  Boolean(clip.group) && hasOwnSettings(clip);

/** Puts the pieces of the chosen groups back on the timeline. */
export function planUngroup(
  project: WorkspaceProjectView,
  clipIds: readonly string[],
): (PlannedEdit & { readonly pieceIds: readonly string[] }) | RefusedEdit {
  const groups = project.clips.filter((clip) => clip.group && clipIds.includes(clip.id));
  if (!groups.length) return refuse('Select a group to take it apart.');
  const locked = groups.find((clip) => clip.locked);
  if (locked) return refuse(`${locked.label} is locked. Unlock it first.`);
  return {
    ok: true,
    commands: groups.map((clip) => ({ kind: 'ungroup', groupId: clip.id })),
    preview: { start: 0, length: 0 },
    summary: groups.length === 1 ? `Ungroup ${groups[0]!.label}` : 'Ungroup clips',
    pieceIds: groups.flatMap(({ id }) =>
      (groupOf(project, id)?.clips ?? []).flatMap((piece) =>
        piece.shown === null ? [] : [piece.id],
      ),
    ),
  };
}

export function planNameGroup(clip: TimelineClipView, name: string): EditPlan {
  const next = name.trim();
  if (!next || next === clip.label) return refuse('No change.');
  return clipSettingPlan('Rename group', [{ kind: 'nameGroup', groupId: clip.id, name: next }]);
}

/** Aims an edit planned on an open group at that group, and keeps it within what one can hold. */
export function inOpenGroup<T extends EditPlan>(
  project: WorkspaceProjectView,
  plan: T,
): T | RefusedEdit {
  const { inside } = project;
  if (!inside || !plan.ok) return plan;
  const earliest = fromFrames(firstFrame(project), project);
  const commands: EditCommand[] = [];
  for (const command of plan.commands) {
    if (command.kind === 'setCaption' || command.kind === 'setCaptions') {
      return refuse('A group cannot hold subtitles. Go back to the film to change them.');
    }
    if ('at' in command && compareRationalTime(command.at, earliest) < 0) {
      return refuse(
        'Nothing in a group can start before the group does. Move the playhead to a later place.',
      );
    }
    commands.push(command.kind === 'addTrack' ? { ...command, groupId: inside.groupId } : command);
  }
  return { ...plan, commands };
}
