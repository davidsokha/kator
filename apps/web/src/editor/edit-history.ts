import type { EditCommand, SafeScalar } from '@kator/contracts';
import { canonicalJson, invertEditCommands, type ParsedFilmDocument } from '@kator/core';
import type { ProjectState } from './optimistic-edit.js';

export interface RestorePreviewState extends ProjectState {
  readonly templateProps?:
    Readonly<Record<string, Readonly<Record<string, SafeScalar>>>> | undefined;
}

/**
 * One undo or redo step for this browser session. A `commands` step is sent through the normal
 * revision-checked command path and names clips by ID, so it reverses only what one edit touched
 * and keeps anything changed since, such as agent edits. A `restore` step restores a whole
 * checkpoint; it is used only where no reverse commands exist (checkpoint restores, approved
 * proposals) and replaces everything changed after that checkpoint.
 */
export type HistoryStep =
  | { readonly kind: 'commands'; readonly commands: readonly EditCommand[] }
  | {
      readonly kind: 'restore';
      readonly revisionId: string;
      readonly expectedRevision: string;
      readonly expectedStateId: string;
      readonly restoredStateId: string;
      /** Set when this restore step reverses an applied proposal, so its chat receipt can offer Undo. */
      readonly proposalId?: string | undefined;
      /** Cached target state so checkpoint-backed undo/redo updates the UI immediately while the server commits. */
      readonly preview?: RestorePreviewState | undefined;
    };

export interface EditHistory {
  readonly undo: readonly HistoryStep[];
  readonly redo: readonly HistoryStep[];
}

export const EMPTY_HISTORY: EditHistory = { undo: [], redo: [] };

/** Undo history is bounded, like most editors; the oldest steps drop off first. */
export const MAX_HISTORY_STEPS = 100;

export function pushHistoryStep(stack: readonly HistoryStep[], step: HistoryStep): HistoryStep[] {
  const next = [...stack, step];
  return next.length > MAX_HISTORY_STEPS ? next.slice(next.length - MAX_HISTORY_STEPS) : next;
}

/** A null inverse needs a checkpoint pair recorded after the server accepts the edit. */
export function reverseStepFor(
  before: ParsedFilmDocument,
  commands: readonly EditCommand[],
): Extract<HistoryStep, { kind: 'commands' }> | null {
  const inverse = invertEditCommands(before, commands);
  return inverse && inverse.length > 0 ? { kind: 'commands', commands: inverse } : null;
}

/**
 * Compare accepted composition and metadata after a local inverse. Raw element formatting and
 * the revision ID can change when the same edit is serialized again. Parsed attributes, timing,
 * clip order, media registrations and locks all remain part of the comparison.
 */
export function sameHistoryContent(before: ProjectState, after: ProjectState): boolean {
  const content = ({ metadata, document }: ProjectState) => ({
    metadata: { ...metadata, activeRevision: undefined },
    document: {
      ...document,
      tracks: document.tracks.map((track) => ({
        ...track,
        clips: track.clips.map(({ rawElement: _raw, src: _src, attrs, ...clip }) => {
          const { id: _id, src: _source, at: _at, disabled: _disabled, ...otherAttrs } = attrs;
          return { ...clip, attrs: otherAttrs };
        }),
      })),
    },
  });
  return canonicalJson(content(before)) === canonicalJson(content(after));
}

function errorCode(message: string): string {
  return /^([A-Z_]+):/.exec(message)?.[1] ?? '';
}

/**
 * A stale-revision refusal only means this window was behind: the step is still valid and is
 * kept for another try once the project has been reloaded. Any other refusal means the clips
 * changed so the step no longer fits, and keeping it would block every older step.
 */
export function keepStepAfterRefusal(message: string): boolean {
  const code = errorCode(message);
  return code === 'STALE_REVISION' || code === 'UNRECONCILED_RECOVERY_STATE';
}

export function describeHistoryError(direction: 'undo' | 'redo', message: string): string {
  const action = direction === 'undo' ? 'undone' : 'redone';
  const code = errorCode(message);
  if (code === 'STALE_REVISION') {
    return `Nothing was ${action} because the project changed first. The timeline now shows the latest version; try again.`;
  }
  if (code === 'UNRECONCILED_RECOVERY_STATE') {
    return 'Editing is paused until the interrupted operation is resolved.';
  }
  if (code === 'LOCKED_PROPERTY') {
    return `Nothing was ${action} because a lock now protects that clip, so the step was removed from history.`;
  }
  return `Nothing was ${action} because the clips it changed have changed since, so the step was removed from history.`;
}
