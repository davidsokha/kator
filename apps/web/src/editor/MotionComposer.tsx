import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  MANNEQUIN_PACK_ID,
  MOTION_SEQUENCE_LIMITS,
  planMotionSequence,
  validateMotionSequence,
  type MotionSequenceStep,
} from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, TrashIcon } from '../ui/icons.js';
import { Button, IconButton, NumberInput, Select, type SelectOption } from '../ui/primitives.js';
import { nextMotionSequenceId, type MotionSequenceRequest } from './motion-sequence-planning.js';
import type { WorkspaceProjectView } from './workspace-store.js';

export type MotionMoveId = 'jab' | 'cross' | 'slip';

interface MoveDraft {
  readonly moveId: MotionMoveId;
  readonly speed: number;
  readonly pauseAfterMs: number;
}

const MOVE_DEFS: readonly {
  readonly id: MotionMoveId;
  readonly key: 'motion.jab' | 'motion.cross' | 'motion.slip';
}[] = [
  { id: 'jab', key: 'motion.jab' },
  { id: 'cross', key: 'motion.cross' },
  { id: 'slip', key: 'motion.slip' },
];
const DEFAULT_MOVE: MoveDraft = { moveId: 'jab', speed: 1, pauseAfterMs: 0 };
const MIN_SPEED = MOTION_SEQUENCE_LIMITS.minSpeed;
const MAX_SPEED = MOTION_SEQUENCE_LIMITS.maxSpeed;
const MAX_PAUSE_MS = MOTION_SEQUENCE_LIMITS.maxPauseMs;
const MAX_MOVES = MOTION_SEQUENCE_LIMITS.maxMoves;

function isMoveId(value: string): value is MotionMoveId {
  return value === 'jab' || value === 'cross' || value === 'slip';
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampSpeed(value: number): number {
  return Math.round(clamp(value, MIN_SPEED, MAX_SPEED) * 1_000_000) / 1_000_000;
}

function clampPause(value: number): number {
  return Math.round(clamp(value, 0, MAX_PAUSE_MS));
}

function draftFromMoves(moves: readonly MotionSequenceStep[] | undefined): MoveDraft[] {
  if (!moves?.length) return [{ ...DEFAULT_MOVE }];
  return moves.slice(0, MAX_MOVES).map((move) => ({
    moveId: isMoveId(move.moveId) ? move.moveId : 'jab',
    speed: typeof move.speed === 'number' ? clampSpeed(move.speed) : 1,
    pauseAfterMs: typeof move.pauseAfterMs === 'number' ? clampPause(move.pauseAfterMs) : 0,
  }));
}

function draftKey(
  sequenceId: string | undefined,
  startSeconds: number,
  trackId: string | undefined,
  moves: readonly MoveDraft[],
): string {
  return JSON.stringify([sequenceId ?? null, startSeconds, trackId ?? null, moves]);
}

export interface MotionComposerProps {
  readonly project: WorkspaceProjectView;
  /** Present when editing an existing generated motion picture clip. */
  readonly initialSequenceId?: string | undefined;
  readonly initialMoves?: readonly MotionSequenceStep[] | undefined;
  readonly startSeconds: number;
  readonly trackId?: string | undefined;
  readonly submitLabel: string;
  readonly onSubmitMotionSequence: (request: MotionSequenceRequest) => Promise<unknown>;
  readonly onCancel?: (() => void) | undefined;
  readonly disabled?: boolean | undefined;
}

/** Edits the ordered moves, speeds and pauses of one mannequin motion sequence. */
export function MotionComposer({
  project,
  initialSequenceId,
  initialMoves,
  startSeconds,
  trackId,
  submitLabel,
  onSubmitMotionSequence,
  onCancel,
  disabled = false,
}: MotionComposerProps) {
  const { t } = useI18n();
  const [moves, setMoves] = useState<MoveDraft[]>(() => draftFromMoves(initialMoves));
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fieldDisabled = disabled || adding;
  const submitTokenRef = useRef<object | null>(null);
  const initialMovesDraft = draftFromMoves(initialMoves);
  const externalKey = initialSequenceId
    ? draftKey(initialSequenceId, startSeconds, trackId, initialMovesDraft)
    : null;
  const currentKey = draftKey(initialSequenceId, startSeconds, trackId, moves);
  const lastExternalKeyRef = useRef<string | null>(externalKey);
  const latestExternalKeyRef = useRef<string | null>(externalKey);
  latestExternalKeyRef.current = externalKey;
  const isDirty = Boolean(initialSequenceId && currentKey !== lastExternalKeyRef.current);
  const isConflicted = Boolean(
    initialSequenceId && !adding && isDirty && externalKey !== lastExternalKeyRef.current,
  );

  useEffect(
    () => () => {
      submitTokenRef.current = null;
    },
    [],
  );
  useEffect(() => {
    submitTokenRef.current = null;
    setAdding(false);
  }, [project.projectId]);
  useEffect(() => {
    if (!initialSequenceId || externalKey === null || submitTokenRef.current !== null) return;
    if (externalKey === lastExternalKeyRef.current) return;
    // Keep a changed draft when the same sequence changes elsewhere.
    if (currentKey !== lastExternalKeyRef.current) return;
    lastExternalKeyRef.current = externalKey;
    setMoves(initialMovesDraft);
    setError(null);
  }, [initialSequenceId, externalKey, currentKey, initialMovesDraft]);

  const sequenceId = initialSequenceId ?? nextMotionSequenceId(project);
  const moveOptions: SelectOption<MotionMoveId>[] = MOVE_DEFS.map((move) => ({
    value: move.id,
    label: t(move.key),
  }));
  const cleanMoves = moves.map((move) => ({
    moveId: move.moveId,
    speed: clampSpeed(move.speed),
    pauseAfterMs: clampPause(move.pauseAfterMs),
  }));
  let durationSeconds: number | null = null;
  let draftProblem: string | null = null;
  if (!sequenceId) {
    draftProblem = t('motion.limitReached');
  } else {
    try {
      const sequence = validateMotionSequence({ packId: MANNEQUIN_PACK_ID, moves: cleanMoves });
      const plan = planMotionSequence(sequence, {
        rateNumerator: project.fpsNumerator,
        rateDenominator: project.fpsDenominator,
      });
      durationSeconds = plan.frameCount / (project.fpsNumerator / project.fpsDenominator);
    } catch (problem) {
      draftProblem = problem instanceof Error ? problem.message : t('motion.invalidSequence');
    }
  }

  function updateMoves(update: (current: MoveDraft[]) => MoveDraft[]) {
    setMoves(update);
    setError(null);
  }

  function updateMove(index: number, patch: Partial<MoveDraft>) {
    updateMoves((current) =>
      current.map((move, at) => (at === index ? { ...move, ...patch } : move)),
    );
  }

  function moveStep(index: number, delta: -1 | 1) {
    updateMoves((current) => {
      const target = index + delta;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item!);
      return next;
    });
  }

  function addMove() {
    updateMoves((current) =>
      current.length >= MAX_MOVES ? current : [...current, { ...DEFAULT_MOVE }],
    );
  }

  function removeMove(index: number) {
    updateMoves((current) =>
      current.length <= 1 ? current : current.filter((_, at) => at !== index),
    );
  }

  function reloadLatest() {
    lastExternalKeyRef.current = latestExternalKeyRef.current;
    setMoves(draftFromMoves(initialMoves));
    setError(null);
  }

  function handleCancel() {
    submitTokenRef.current = null;
    setAdding(false);
    onCancel?.();
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (disabled || adding || submitTokenRef.current !== null) return;
    if (isConflicted) {
      setError(t('motion.changedExternally'));
      return;
    }
    if (!sequenceId) {
      setError(t('motion.limitReached'));
      return;
    }
    if (draftProblem) {
      setError(draftProblem);
      return;
    }
    const request: MotionSequenceRequest = {
      sequenceId,
      moves: cleanMoves,
      atSeconds: Math.max(0, startSeconds),
      ...(trackId ? { trackId } : {}),
    };
    const token = {};
    const submittedKey = currentKey;
    submitTokenRef.current = token;
    setAdding(true);
    setError(null);
    void Promise.resolve()
      .then(() => onSubmitMotionSequence(request))
      .then(
        () => {
          if (submitTokenRef.current !== token) return;
          submitTokenRef.current = null;
          lastExternalKeyRef.current = submittedKey;
          setAdding(false);
          onCancel?.();
        },
        (problem: unknown) => {
          if (submitTokenRef.current !== token) return;
          submitTokenRef.current = null;
          setAdding(false);
          setError(
            problem instanceof Error
              ? problem.message.replace(/^[A-Z_]+:\s*/, '')
              : String(problem),
          );
        },
      );
  }

  return (
    <form
      className="kator-motion-composer"
      aria-label={t('motion.formAria')}
      aria-busy={adding}
      data-agent-confirm="Adds or updates a mannequin motion sequence, its HUD and its sounds"
      onSubmit={handleSubmit}
    >
      <div className="kator-motion-composer__note">{t('motion.stageNote')}</div>
      <div className="kator-motion-composer__moves">
        {moves.map((move, index) => {
          const number = index + 1;
          return (
            <div className="kator-motion-move" key={index}>
              <div className="kator-motion-move__head">
                <span className="kator-template-composer__label">
                  {t('motion.moveNumber', { number })}
                </span>
                <div className="kator-motion-move__actions">
                  <IconButton
                    size="sm"
                    variant="ghost"
                    aria-label={t('motion.moveUp', { number })}
                    title={t('motion.moveUp', { number })}
                    disabled={fieldDisabled || index === 0}
                    onClick={() => moveStep(index, -1)}
                  >
                    <ArrowUpIcon size={16} />
                  </IconButton>
                  <IconButton
                    size="sm"
                    variant="ghost"
                    aria-label={t('motion.moveDown', { number })}
                    title={t('motion.moveDown', { number })}
                    disabled={fieldDisabled || index === moves.length - 1}
                    onClick={() => moveStep(index, 1)}
                  >
                    <ArrowDownIcon size={16} />
                  </IconButton>
                  <IconButton
                    size="sm"
                    variant="ghost"
                    aria-label={t('motion.remove', { number })}
                    title={t('motion.remove', { number })}
                    disabled={fieldDisabled || moves.length <= 1}
                    onClick={() => removeMove(index)}
                  >
                    <TrashIcon size={16} />
                  </IconButton>
                </div>
              </div>
              <div className="kator-motion-move__fields">
                <div className="kator-template-composer__field">
                  <span className="kator-template-composer__label">{t('motion.type')}</span>
                  <Select
                    ariaLabel={t('motion.moveTypeAria', { number })}
                    size="sm"
                    value={move.moveId}
                    options={moveOptions}
                    onChange={(value) => updateMove(index, { moveId: value })}
                    disabled={fieldDisabled}
                  />
                </div>
                <div className="kator-motion-move__numbers">
                  <div className="kator-template-composer__field">
                    <span className="kator-template-composer__label">{t('motion.speed')}</span>
                    <NumberInput
                      ariaLabel={t('motion.speedAria', { number })}
                      value={move.speed}
                      min={MIN_SPEED}
                      max={MAX_SPEED}
                      step={0.05}
                      unit="×"
                      disabled={fieldDisabled}
                      onValueChange={(value) => updateMove(index, { speed: clampSpeed(value) })}
                    />
                  </div>
                  <div className="kator-template-composer__field">
                    <span className="kator-template-composer__label">{t('motion.pause')}</span>
                    <NumberInput
                      ariaLabel={t('motion.pauseAria', { number })}
                      value={move.pauseAfterMs}
                      min={0}
                      max={MAX_PAUSE_MS}
                      step={50}
                      unit="ms"
                      disabled={fieldDisabled}
                      onValueChange={(value) =>
                        updateMove(index, { pauseAfterMs: clampPause(value) })
                      }
                    />
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <Button
        type="button"
        size="sm"
        variant="secondary"
        className="kator-motion-composer__add"
        disabled={fieldDisabled || moves.length >= MAX_MOVES}
        onClick={addMove}
      >
        <PlusIcon size={16} />
        {t('motion.addMove')}
      </Button>

      <div className="kator-motion-composer__summary">
        {durationSeconds !== null
          ? t('motion.duration', { seconds: durationSeconds.toFixed(2) })
          : null}
      </div>

      {isConflicted ? (
        <div
          className="kator-template-composer__notice kator-template-composer__conflict"
          role="status"
        >
          <span>{t('motion.changedExternally')}</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={fieldDisabled}
            onClick={reloadLatest}
          >
            {t('motion.loadLatest')}
          </Button>
        </div>
      ) : null}

      {draftProblem && !error ? (
        <div className="kator-template-composer__error" role="status">
          {draftProblem}
        </div>
      ) : null}

      {adding ? (
        <div className="kator-template-composer__notice" role="status">
          {t('motion.preparing')}
        </div>
      ) : null}

      {error ? (
        <div className="kator-template-composer__error" role="alert">
          {error}
        </div>
      ) : null}

      <div
        className={`kator-template-composer__actions${onCancel ? ' kator-template-composer__actions--pinned' : ''}`}
      >
        {onCancel ? (
          <Button type="button" size="sm" variant="ghost" disabled={adding} onClick={handleCancel}>
            {t('common.cancel')}
          </Button>
        ) : null}
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={disabled || adding || !sequenceId || draftProblem !== null || isConflicted}
        >
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
