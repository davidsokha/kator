import type { EditCommand } from '@kator/contracts';
import {
  planTitlePackLayout,
  opacityLook,
  type TitlePackId,
  type TitlePackTone,
} from '@kator/core';
import { MAX_TRACKS, fromFrames, type EditPlan } from './edit-planning.js';
import { newGroupId } from './group-planning.js';
import { takenIds } from './group-view.js';
import { stageOf, type WorkspaceProjectView } from './workspace-store.js';

export interface InsertTitlePackInput {
  readonly packId: TitlePackId;
  readonly frame: number;
  readonly durationSeconds: number;
  readonly primaryText: string;
  readonly secondaryText: string;
  readonly eyebrow: string;
  readonly badge: string;
  readonly footer: string;
  readonly tone: TitlePackTone;
}

/**
 * Plans an atomic single-revision batch that adds an editable group of existing native
 * `free_text` + `shape` clips. Refuses cleanly when inside an open group, lacking track
 * headroom, or when any piece fails Core validation (zero partial writes).
 */
export function planInsertTitlePack(
  project: WorkspaceProjectView,
  input: InsertTitlePackInput,
): EditPlan {
  if (project.inside) {
    return {
      ok: false,
      reason: 'A group cannot hold another group. Go back to the film to add a title pack.',
    };
  }
  if (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0) {
    return { ok: false, reason: 'Duration must be a finite positive number.' };
  }
  const length = Math.round(
    (input.durationSeconds * project.fpsNumerator) / project.fpsDenominator,
  );
  if (
    !Number.isSafeInteger(input.frame) ||
    input.frame < 0 ||
    !Number.isSafeInteger(length) ||
    length < 1
  ) {
    return { ok: false, reason: 'Duration must be at least 1 frame.' };
  }
  const stage = stageOf(project);
  let layout;
  try {
    layout = planTitlePackLayout(
      {
        packId: input.packId,
        primaryText: input.primaryText,
        secondaryText: input.secondaryText,
        eyebrow: input.eyebrow,
        badge: input.badge,
        footer: input.footer,
        tone: input.tone,
        durationSeconds: input.durationSeconds,
      },
      stage,
    );
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'This title pack could not be laid out.',
    };
  }

  // `makeGroup` collapses temporary empty overlay tracks after grouping, leaving 1 track,
  // but during batch validation each simultaneous piece occupies one temporary track.
  if (project.tracks.length + layout.pieces.length > MAX_TRACKS) {
    return {
      ok: false,
      reason: 'Not enough free tracks to add this title pack; remove unused tracks first.',
    };
  }

  const taken = takenIds(project);
  const usedTracks = new Set(taken.tracks);
  const usedClips = new Set(taken.clips);
  const nextTempTrack = () => {
    for (let n = 1; ; n += 1) {
      const id = `t${String(n)}`;
      if (!usedTracks.has(id)) {
        usedTracks.add(id);
        return id;
      }
    }
  };
  const nextClipId = () => {
    for (;;) {
      const id = `tpl-${crypto.randomUUID().slice(0, 8)}`;
      if (!usedClips.has(id)) {
        usedClips.add(id);
        return id;
      }
    }
  };

  const at = fromFrames(input.frame, project);
  const duration = fromFrames(length, project);
  const commands: EditCommand[] = [];
  const clipIds: string[] = [];

  for (const piece of layout.pieces) {
    const trackId = nextTempTrack();
    const clipId = nextClipId();
    clipIds.push(clipId);
    commands.push(
      { kind: 'addTrack', trackId, trackKind: 'overlay' },
      {
        kind: 'applyTemplate',
        clipId,
        trackId,
        at,
        duration,
        templateId: piece.templateId,
        version: 1,
        props: piece.props,
      },
    );
    if (piece.framing) {
      commands.push({ kind: 'setFraming', clipId, framing: piece.framing });
    }
    if (piece.opacity !== undefined) {
      commands.push({ kind: 'setClipLook', clipId, look: opacityLook(piece.opacity) });
    }
  }

  const groupId = newGroupId();
  commands.push({
    kind: 'makeGroup',
    groupId,
    clipIds,
    name: layout.groupName,
  });

  return {
    ok: true,
    commands,
    preview: { start: input.frame, length },
    summary: `Add ${layout.groupName}`,
  };
}
