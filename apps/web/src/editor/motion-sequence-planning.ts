import type { EditCommand, ProjectMetadata } from '@kator/contracts';
import {
  MAX_MOTION_SEQUENCES,
  type MotionBackground,
  type NormalizedMotionSequenceStep,
  type ParsedFilmDocument,
} from '@kator/core';
import type { PlannedEdit } from './edit-planning.js';
import { allClips } from './group-view.js';
import type { WorkspaceProjectView } from './workspace-store.js';

/** One manual motion sequence edit request, planned and baked by the server. */
export interface MotionSequenceRequest {
  readonly sequenceId: string;
  readonly moves: readonly NormalizedMotionSequenceStep[];
  readonly atSeconds: number;
  readonly background?: MotionBackground | undefined;
  readonly trackId?: string | undefined;
}

export interface PreparedMotionSequence {
  readonly sequenceId: string;
  readonly mediaId: string;
  readonly frameCount: number;
  readonly durationSeconds: number;
  readonly width: number;
  readonly height: number;
  readonly clipIds: {
    readonly picture: string;
    readonly hudBase: string;
    readonly hudActive: readonly string[];
    readonly sfx: readonly string[];
  };
  readonly commands: readonly EditCommand[];
  readonly media: {
    readonly result: {
      readonly metadata: ProjectMetadata;
      readonly document: ParsedFilmDocument;
    } | null;
    readonly importedIds: readonly string[];
    readonly existingIds: readonly string[];
    readonly relinkedIds: readonly string[];
  };
}

/** First free `motion-N` ID, or null when the film already holds its maximum sequences. */
export function nextMotionSequenceId(project: WorkspaceProjectView): string | null {
  const taken = new Set(
    allClips(project).flatMap((clip) => (clip.motion ? [clip.motion.sequenceId] : [])),
  );
  if (taken.size >= MAX_MOTION_SEQUENCES) return null;
  for (let index = 1; index <= MAX_MOTION_SEQUENCES; index += 1) {
    const candidate = `motion-${String(index)}`;
    if (!taken.has(candidate)) return candidate;
  }
  return null;
}

/** Turns the server's prepared commands into the shared planned-edit shape for the edit queue. */
export function planPreparedMotionEdit(
  prepared: PreparedMotionSequence,
  request: MotionSequenceRequest,
  project: WorkspaceProjectView,
): PlannedEdit {
  const fps = project.fpsNumerator / project.fpsDenominator;
  return {
    ok: true,
    commands: prepared.commands,
    preview: {
      start: Math.round(request.atSeconds * fps),
      length: Math.max(1, Math.round(prepared.durationSeconds * fps)),
      ...(request.trackId ? { trackId: request.trackId } : {}),
    },
    summary: request.trackId ? 'Update motion sequence' : 'Add motion sequence',
  };
}
