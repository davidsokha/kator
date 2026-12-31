import type { EditCommand, ProjectMetadata, SafeScalar } from '@kator/contracts';
import {
  CoreValidationError,
  normalizeTemplateProps,
  serializeFilmComposition,
  validateAndCompileEditBatch,
  type ParsedFilmDocument,
} from '@kator/core';

import type { EditHistory, HistoryStep } from './edit-history.js';

/** A project's metadata and timeline as shown or as last accepted by the server. */
export interface ProjectState {
  readonly metadata: ProjectMetadata;
  readonly document: ParsedFilmDocument;
}

/** Options controlling how `onSubmitEdit` settles for the caller. */
export interface SubmitEditOptions {
  /**
   * When true, the returned promise waits for the server to confirm or refuse this edit through
   * the existing edit queue (including preflight refusals, queue discards, and project switches).
   * Callers that omit this keep fire-and-forget behavior so unhandled rejections never occur.
   */
  readonly waitForCommit?: boolean | undefined;
}

/** Final outcome of a queued edit for callers that opted in via `waitForCommit`. */
export type EditSettlement = { readonly ok: true } | { readonly ok: false; readonly error: Error };

/** An edit, undo or redo shown on screen and waiting for the server to confirm it. */
export interface QueuedEdit {
  readonly commands: readonly EditCommand[];
  readonly label: 'edit' | 'undo' | 'redo';
  readonly reverse: Extract<HistoryStep, { kind: 'commands' }> | null;
  readonly reversing: Extract<HistoryStep, { kind: 'commands' }> | undefined;
  /** The undo/redo history before this edit, put back if the server refuses it. */
  readonly historyBefore: EditHistory;
  /** Title/shape props before this edit, cached for instant checkpoint-backed undo. */
  readonly beforeTemplateProps?:
    Readonly<Record<string, Readonly<Record<string, SafeScalar>>>> | undefined;
  /** Optional settlement hook for callers that explicitly wait for server confirmation. */
  readonly onSettled?: ((outcome: EditSettlement) => void) | undefined;
}

/** Edits that may wait for the server at once; more are refused until it catches up. */
export const MAX_QUEUED_EDITS = 20;

export type EditPrediction =
  | { readonly ok: true; readonly document: ParsedFilmDocument }
  | { readonly ok: false; readonly message: string };

/**
 * Predicts the project after `commands`, using the same `@kator/core` compiler the server runs,
 * so an edit can be shown before the server answers. The prediction is display-only: the server
 * still validates every edit against its own current revision, and its answer replaces the
 * prediction (or, on refusal, the editor goes back to the server's state).
 *
 * A refusal here uses the server's `CODE: message` format, so the same notice text applies.
 */
export function predictEdit(
  metadata: ProjectMetadata,
  document: ParsedFilmDocument,
  commands: readonly EditCommand[],
): EditPrediction {
  try {
    const compiled = validateAndCompileEditBatch({
      html: serializeFilmComposition(document),
      metadata,
      currentRevision: metadata.activeRevision,
      request: {
        projectId: metadata.projectId,
        baseRevision: metadata.activeRevision,
        requestId: 'local-prediction',
        actor: 'human',
        commands,
      },
    });
    return { ok: true, document: compiled.document };
  } catch (err) {
    if (err instanceof CoreValidationError) {
      return { ok: false, message: `${err.code}: ${err.message}` };
    }
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * What titles and shapes look like after `commands`, by clip. Their files are not part of the
 * timeline, so a new design is shown from here until the server's answer brings it.
 */
export function predictTemplateProps(
  commands: readonly EditCommand[],
): Record<string, Readonly<Record<string, SafeScalar>>> {
  return Object.fromEntries(
    commands.flatMap((command) =>
      command.kind === 'applyTemplate'
        ? [
            [
              command.clipId,
              { ...normalizeTemplateProps(command.templateId, command.version, command.props) },
            ] as const,
          ]
        : [],
    ),
  ) as Record<string, Readonly<Record<string, SafeScalar>>>;
}

/**
 * Replays edits still waiting for the server on top of the server's latest accepted document.
 * Returns null when one of them no longer applies, which means the waiting edits must be dropped.
 */
export function replayPendingEdits(
  metadata: ProjectMetadata,
  document: ParsedFilmDocument,
  pending: readonly (readonly EditCommand[])[],
): ParsedFilmDocument | null {
  let current = document;
  for (const commands of pending) {
    const next = predictEdit(metadata, current, commands);
    if (!next.ok) return null;
    current = next.document;
  }
  return current;
}
