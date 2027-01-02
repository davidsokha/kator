import type { EditCommand, ProjectMetadata } from '@kator/contracts';
import {
  CoreValidationError,
  MANNEQUIN_PACK_ID,
  planMotionSequence,
  rationalTimeToSeconds,
  validateMotionSequence,
  type ParsedFilmDocument,
} from '@kator/core';
import { ServerOperationError } from '../project/project-manager.js';
import { MotionSequenceBaker, type MotionRendererInfo } from './motion-sequence-bake.js';
import { planMotionSequenceEdit } from './motion-sequence-edit.js';
import { motionOutputSize, motionSequenceBakeKey } from './motion-sequence-key.js';
import { motionMediaId } from './motion-sequence-media.js';

export const MOTION_SEQUENCE_ARG_KEYS = [
  'sequenceId',
  'moves',
  'background',
  'atSeconds',
  'trackId',
] as const;

const MOTION_SEQUENCE_KEYS = new Set<string>(MOTION_SEQUENCE_ARG_KEYS);

export function assertMotionSequenceArgKeys(
  record: Record<string, unknown>,
  label = 'motion sequence',
): void {
  for (const key of Object.keys(record)) {
    if (
      !MOTION_SEQUENCE_KEYS.has(key) ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    ) {
      throw new ServerOperationError(
        'UNSUPPORTED_MUTATION',
        `Unexpected property "${key}" in ${label}`,
        400,
      );
    }
  }
}

export interface MotionSequencePrepareHost {
  readonly madeMediaDir: string;
  readonly browser: () => Promise<string | null>;
}

export interface PrepareMotionSequenceInput {
  readonly metadata: ProjectMetadata;
  readonly document: ParsedFilmDocument;
  readonly host: MotionSequencePrepareHost;
  readonly args: Record<string, unknown>;
  readonly signal?: AbortSignal | undefined;
  readonly label?: string | undefined;
}

export interface PreparedMotionSequence {
  readonly sequenceId: string;
  readonly mediaId: string;
  readonly frameCount: number;
  readonly durationSeconds: number;
  readonly width: number;
  readonly height: number;
  readonly renderer?: MotionRendererInfo | undefined;
  readonly plan: {
    readonly frameCount: number;
    readonly steps: readonly {
      readonly index: number;
      readonly moveId: string;
      readonly label: string;
      readonly startFrame: number;
      readonly endFrame: number;
      readonly cueFrame: number;
      readonly startSeconds: number;
      readonly endSeconds: number;
      readonly cueSeconds: number;
      readonly speed: number;
      readonly pauseAfterMs: number;
    }[];
    readonly cues: readonly {
      readonly stepIndex: number;
      readonly moveId: string;
      readonly label: string;
      readonly soundId: string;
      readonly frame: number;
      readonly seconds: number;
      readonly sample: unknown;
    }[];
  };
  readonly clipIds: {
    readonly picture: string;
    readonly hudBase: string;
    readonly hudActive: readonly string[];
    readonly sfx: readonly string[];
  };
  readonly commands: readonly EditCommand[];
}

/**
 * Validates one declarative motion sequence, plans its atomic editor commands and bakes the
 * mannequin picture under the project's media area. The agent tool and the editor's motion
 * composer share this path, including the closed input fields and error mapping.
 */
export async function prepareMotionSequence(
  input: PrepareMotionSequenceInput,
): Promise<PreparedMotionSequence> {
  const args = input.args;
  assertMotionSequenceArgKeys(args, input.label);
  const executable = await input.host.browser();
  if (!executable) {
    throw new ServerOperationError(
      'PROVIDER_UNAVAILABLE',
      "Motion sequences need the sandboxed clip browser. In Settings -> Local AI -> Generated clips, install it, or call install_local_model with modelId 'clip-browser'.",
      503,
    );
  }
  const { metadata, document } = input;
  let spec;
  let plan;
  let output;
  let cacheKey;
  let edit;
  try {
    spec = validateMotionSequence({
      packId: MANNEQUIN_PACK_ID,
      ...(args['background'] === undefined ? {} : { background: args['background'] }),
      moves: args['moves'],
    });
    plan = planMotionSequence(spec, metadata.defaultTimebase);
    output = motionOutputSize(document.width, document.height);
    cacheKey = motionSequenceBakeKey({
      spec,
      timebase: metadata.defaultTimebase,
      width: output.width,
      height: output.height,
    });
    edit = planMotionSequenceEdit({
      sequenceId: args['sequenceId'],
      sequence: spec,
      atSeconds: args['atSeconds'],
      trackId: args['trackId'],
      mediaId: motionMediaId(cacheKey),
      document,
      timebase: metadata.defaultTimebase,
    });
  } catch (error) {
    if (error instanceof ServerOperationError) throw error;
    if (error instanceof CoreValidationError) {
      throw new ServerOperationError(error.code, error.message, 400);
    }
    throw error;
  }
  const mediaId = motionMediaId(cacheKey);
  const baker = new MotionSequenceBaker(async () => executable);
  const baked = await baker.bake({
    sequence: spec,
    timebase: metadata.defaultTimebase,
    stage: { width: document.width, height: document.height },
    mediaDir: input.host.madeMediaDir,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (baked.cacheKey !== cacheKey) {
    throw new ServerOperationError(
      'STALE_REVISION',
      'The motion bake does not match the planned sequence revision',
      409,
    );
  }
  const seconds = (frame: number) =>
    Number(
      (
        (frame * metadata.defaultTimebase.rateDenominator) /
        metadata.defaultTimebase.rateNumerator
      ).toFixed(3),
    );
  return {
    sequenceId: edit.sequenceId,
    mediaId,
    frameCount: plan.frameCount,
    durationSeconds: edit.durationSeconds,
    width: output.width,
    height: output.height,
    ...(baked.renderer ? { renderer: baked.renderer } : {}),
    plan: {
      frameCount: plan.frameCount,
      steps: plan.steps.map((step) => ({
        index: step.index,
        moveId: step.moveId,
        label: step.label,
        startFrame: step.startFrame,
        endFrame: step.endFrame,
        cueFrame: step.cueFrame,
        startSeconds: seconds(step.startFrame),
        endSeconds: seconds(step.endFrame),
        cueSeconds: seconds(step.cueFrame),
        speed: step.speed,
        pauseAfterMs: spec.moves[step.index]?.pauseAfterMs ?? 0,
      })),
      cues: plan.cues.map((cue) => ({
        stepIndex: cue.stepIndex,
        moveId: cue.moveId,
        label: cue.label,
        soundId: cue.soundId,
        frame: cue.frame,
        seconds: rationalTimeToSeconds(cue.time),
        sample: cue.sample,
      })),
    },
    clipIds: edit.clipIds,
    commands: edit.commands,
  };
}
