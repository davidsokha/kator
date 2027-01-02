import { CoreValidationError, createRationalTime } from './timing.js';

/**
 * Declarative mannequin motion sequences (ADR-P1-MOTION). The pack is Kator-owned data: a simple
 * joint rig and three original non-contact moves. Core validates the sequence, derives one timing
 * plan for picture, HUD and sound, and samples poses at absolute clip-local time so a direct seek
 * and a sequential bake agree.
 */

export const MANNEQUIN_PACK_ID = 'kator-mannequin@1';
export const MANNEQUIN_PACK_VERSION = 1;
export const MOTION_BACKGROUNDS = ['studio_dark'] as const;
export type MotionBackground = (typeof MOTION_BACKGROUNDS)[number];
export const DEFAULT_MOTION_BACKGROUND: MotionBackground = 'studio_dark';
/** Attribute on the baked picture clip in film.html that keeps its declarative sequence. */
export const MOTION_ATTR = 'data-kator-motion';
export const MOTION_SEQUENCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/;
export const MAX_MOTION_SEQUENCES = 16;

export const MOTION_SEQUENCE_LIMITS = {
  // The progression HUD draws one free-text line per move, and free-text titles cap at 10 lines.
  maxMoves: 10,
  minSpeed: 0.25,
  maxSpeed: 2,
  maxPauseMs: 5000,
  maxDurationSeconds: 30,
  maxFrames: 7200,
  minAudioSampleRate: 8000,
  maxAudioSampleRate: 192000,
} as const;

export const MANNEQUIN_JOINTS = [
  'torso',
  'head',
  'leftArm',
  'leftForearm',
  'rightArm',
  'rightForearm',
  'leftLeg',
  'leftShin',
  'rightLeg',
  'rightShin',
] as const;

export type MannequinJoint = (typeof MANNEQUIN_JOINTS)[number];
/** Euler XYZ rotations in radians for the fixed rig. */
export type MannequinPose = Readonly<Record<MannequinJoint, readonly [number, number, number]>>;

export interface MotionMoveKeyframe {
  readonly atMs: number;
  readonly pose: MannequinPose;
}

export interface MotionMove {
  readonly id: string;
  readonly label: string;
  readonly durationMs: number;
  /** Authored peak or beat, in source milliseconds. */
  readonly cueMs: number;
  readonly cueLabel: string;
  readonly blendInMs: number;
  readonly blendOutMs: number;
  readonly defaultSoundId: string;
  readonly keyframes: readonly MotionMoveKeyframe[];
}

export interface MotionPack {
  readonly id: string;
  readonly version: number;
  readonly title: string;
  readonly basePose: MannequinPose;
  readonly moves: readonly MotionMove[];
}

const pose = (
  torso: readonly [number, number, number],
  head: readonly [number, number, number],
  leftArm: readonly [number, number, number],
  leftForearm: readonly [number, number, number],
  rightArm: readonly [number, number, number],
  rightForearm: readonly [number, number, number],
  leftLeg: readonly [number, number, number],
  leftShin: readonly [number, number, number],
  rightLeg: readonly [number, number, number],
  rightShin: readonly [number, number, number],
): MannequinPose => ({
  torso,
  head,
  leftArm,
  leftForearm,
  rightArm,
  rightForearm,
  leftLeg,
  leftShin,
  rightLeg,
  rightShin,
});

const GUARD = pose(
  [0.04, 0.28, 0.02],
  [0, -0.24, 0],
  [-0.5, 0.12, 0.2],
  [-1.85, 0.1, 0.16],
  [-0.48, -0.1, -0.2],
  [-1.85, -0.1, -0.16],
  [-0.18, 0, 0.06],
  [0.28, 0, 0],
  [0.18, 0, -0.06],
  [0.24, 0, 0],
);

const JAB_WINDUP = pose(
  [0.04, 0.38, 0.02],
  [0, -0.32, 0],
  [-0.58, 0.18, 0.22],
  [-2.02, 0.12, 0.16],
  [-0.46, -0.1, -0.2],
  [-1.85, -0.1, -0.16],
  [-0.18, 0, 0.06],
  [0.3, 0, 0],
  [0.18, 0, -0.06],
  [0.26, 0, 0],
);

const JAB_PEAK = pose(
  [0.1, 0.5, 0.02],
  [0, -0.38, 0],
  [-1.42, 0.06, 0.06],
  [-0.12, 0, 0.04],
  [-0.5, -0.12, -0.22],
  [-1.9, -0.12, -0.18],
  [-0.22, 0, 0.06],
  [0.32, 0, 0],
  [0.16, 0, -0.06],
  [0.26, 0, 0],
);

const CROSS_WINDUP = pose(
  [0.02, 0.36, 0.03],
  [0, -0.3, 0],
  [-0.52, 0.12, 0.2],
  [-1.9, 0.1, 0.16],
  [-0.62, -0.22, -0.18],
  [-2.05, -0.14, -0.14],
  [-0.2, 0, 0.06],
  [0.32, 0, 0],
  [0.16, 0, -0.06],
  [0.28, 0, 0],
);

const CROSS_PEAK = pose(
  [0.1, -0.5, -0.04],
  [0, 0.38, 0],
  [-0.55, 0.18, 0.28],
  [-1.95, 0.12, 0.22],
  [-1.44, -0.04, -0.04],
  [-0.14, 0, -0.02],
  [-0.12, 0, 0.06],
  [0.3, 0, 0],
  [0.24, 0, -0.06],
  [0.24, 0, 0],
);

const SLIP_PEAK = pose(
  [0.12, 0.16, -0.46],
  [0.04, -0.18, 0.34],
  [-0.72, 0.1, 0.32],
  [-2.02, 0.1, 0.2],
  [-0.7, -0.1, -0.32],
  [-2.02, -0.1, -0.2],
  [-0.32, 0, 0.16],
  [0.58, 0, 0],
  [0.3, 0, -0.12],
  [0.52, 0, 0],
);

/** One Kator-owned rig and three original, non-contact moves. */
export const MANNEQUIN_PACK: MotionPack = {
  id: MANNEQUIN_PACK_ID,
  version: MANNEQUIN_PACK_VERSION,
  title: 'Kator mannequin',
  basePose: GUARD,
  moves: [
    {
      id: 'jab',
      label: 'Jab',
      durationMs: 440,
      cueMs: 170,
      cueLabel: 'peak',
      blendInMs: 90,
      blendOutMs: 110,
      defaultSoundId: 'whoosh-quick',
      keyframes: [
        { atMs: 0, pose: GUARD },
        { atMs: 150, pose: JAB_WINDUP },
        { atMs: 170, pose: JAB_PEAK },
        { atMs: 300, pose: JAB_WINDUP },
        { atMs: 440, pose: GUARD },
      ],
    },
    {
      id: 'cross',
      label: 'Cross',
      durationMs: 520,
      cueMs: 210,
      cueLabel: 'peak',
      blendInMs: 110,
      blendOutMs: 130,
      defaultSoundId: 'impact-drum',
      keyframes: [
        { atMs: 0, pose: GUARD },
        { atMs: 155, pose: CROSS_WINDUP },
        { atMs: 210, pose: CROSS_PEAK },
        { atMs: 350, pose: CROSS_WINDUP },
        { atMs: 520, pose: GUARD },
      ],
    },
    {
      id: 'slip',
      label: 'Slip',
      durationMs: 480,
      cueMs: 190,
      cueLabel: 'peak',
      blendInMs: 100,
      blendOutMs: 120,
      defaultSoundId: 'whoosh-low',
      keyframes: [
        { atMs: 0, pose: GUARD },
        { atMs: 150, pose: SLIP_PEAK },
        { atMs: 190, pose: SLIP_PEAK },
        { atMs: 330, pose: GUARD },
        { atMs: 480, pose: GUARD },
      ],
    },
  ],
};

const PACKS = new Map<string, MotionPack>([[MANNEQUIN_PACK_ID, MANNEQUIN_PACK]]);

export function motionPackForId(packId: string): MotionPack | null {
  return PACKS.get(packId) ?? null;
}

export interface MotionSequenceStep {
  readonly moveId: string;
  readonly speed?: number | undefined;
  readonly pauseAfterMs?: number | undefined;
}

export interface NormalizedMotionSequenceStep {
  readonly moveId: string;
  readonly speed: number;
  readonly pauseAfterMs: number;
}

export interface MotionSequenceSpec {
  readonly packId: string;
  readonly background?: MotionBackground | undefined;
  readonly moves: readonly MotionSequenceStep[];
}

export interface NormalizedMotionSequence {
  readonly packId: string;
  readonly background: MotionBackground;
  readonly moves: readonly NormalizedMotionSequenceStep[];
}

export interface MotionTimebase {
  readonly rateNumerator: number;
  readonly rateDenominator: number;
}

function invalid(message: string): never {
  throw new CoreValidationError('UNSUPPORTED_MUTATION', message);
}

function roundSpeed(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * Validates and normalizes a declarative sequence. Only closed pack and move IDs are accepted; no
 * markup, paths or arbitrary source is carried by the input.
 */
export function validateMotionSequence(input: unknown): NormalizedMotionSequence {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    invalid('motion sequence must be an object');
  }
  const raw = input as Record<string, unknown>;
  const allowed = new Set(['packId', 'background', 'moves']);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) invalid(`motion sequence has unknown field "${key}"`);
  }
  if (typeof raw['packId'] !== 'string') invalid('motion sequence needs packId');
  const pack = motionPackForId(raw['packId']);
  if (!pack) invalid(`Unknown motion pack "${String(raw['packId'])}"`);
  const rawBackground =
    raw['background'] === undefined ? DEFAULT_MOTION_BACKGROUND : raw['background'];
  if (
    typeof rawBackground !== 'string' ||
    !(MOTION_BACKGROUNDS as readonly string[]).includes(rawBackground)
  ) {
    invalid(`Unknown motion background "${String(rawBackground)}"`);
  }
  const background = rawBackground as MotionBackground;
  if (!Array.isArray(raw['moves'])) invalid('motion sequence moves must be an array');
  if (raw['moves'].length < 1 || raw['moves'].length > MOTION_SEQUENCE_LIMITS.maxMoves) {
    invalid(
      `motion sequence moves must contain 1 to ${String(MOTION_SEQUENCE_LIMITS.maxMoves)} moves`,
    );
  }
  const moves: NormalizedMotionSequenceStep[] = Array.from(raw['moves']).map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      invalid(`motion move ${String(index + 1)} must be an object`);
    }
    const step = item as Record<string, unknown>;
    const stepKeys = new Set(['moveId', 'speed', 'pauseAfterMs']);
    for (const key of Object.keys(step)) {
      if (!stepKeys.has(key))
        invalid(`motion move ${String(index + 1)} has unknown field "${key}"`);
    }
    const moveId = step['moveId'];
    if (typeof moveId !== 'string' || !pack.moves.some((move) => move.id === moveId)) {
      invalid(`Unknown move "${String(moveId)}" in pack "${pack.id}"`);
    }
    const rawSpeed = step['speed'] === undefined ? 1 : step['speed'];
    if (
      typeof rawSpeed !== 'number' ||
      !Number.isFinite(rawSpeed) ||
      rawSpeed < MOTION_SEQUENCE_LIMITS.minSpeed ||
      rawSpeed > MOTION_SEQUENCE_LIMITS.maxSpeed
    ) {
      invalid(
        `motion speed must be from ${String(MOTION_SEQUENCE_LIMITS.minSpeed)} to ${String(MOTION_SEQUENCE_LIMITS.maxSpeed)}`,
      );
    }
    const rawPause = step['pauseAfterMs'] === undefined ? 0 : step['pauseAfterMs'];
    if (
      typeof rawPause !== 'number' ||
      !Number.isFinite(rawPause) ||
      rawPause < 0 ||
      rawPause > MOTION_SEQUENCE_LIMITS.maxPauseMs ||
      !Number.isInteger(rawPause)
    ) {
      invalid(
        `pauseAfterMs must be a whole number from 0 to ${String(MOTION_SEQUENCE_LIMITS.maxPauseMs)}`,
      );
    }
    return {
      moveId,
      speed: roundSpeed(rawSpeed),
      pauseAfterMs: rawPause,
    };
  });
  return { packId: pack.id, background, moves };
}

export interface ValidatedClipMotionSequence {
  readonly sequenceId: string;
  readonly sequence: NormalizedMotionSequence;
}

export function validateMotionSequenceId(value: unknown): string {
  if (typeof value !== 'string' || !MOTION_SEQUENCE_ID_RE.test(value)) {
    invalid(`motion sequenceId must match ${MOTION_SEQUENCE_ID_RE.source}`);
  }
  return value;
}

/** Validates the sequence record stored on a baked picture clip. */
export function validateClipMotionSequence(input: unknown): ValidatedClipMotionSequence {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    invalid('clip motion must be an object with sequenceId and sequence');
  }
  const record = input as Record<string, unknown>;
  const allowed = new Set(['sequenceId', 'sequence']);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) invalid(`clip motion has unknown field "${key}"`);
  }
  return {
    sequenceId: validateMotionSequenceId(record['sequenceId']),
    sequence: validateMotionSequence(record['sequence']),
  };
}

export function serializeClipMotionSequence(input: ValidatedClipMotionSequence): string {
  return JSON.stringify({
    sequenceId: input.sequenceId,
    sequence: {
      packId: input.sequence.packId,
      background: input.sequence.background,
      moves: input.sequence.moves.map((move) => ({
        moveId: move.moveId,
        speed: move.speed,
        pauseAfterMs: move.pauseAfterMs,
      })),
    },
  });
}

export function parseClipMotionSequence(raw: string | true): ValidatedClipMotionSequence {
  if (typeof raw !== 'string') invalid('clip motion attribute is unreadable');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    invalid('clip motion attribute is unreadable');
  }
  return validateClipMotionSequence(parsed);
}

function validateTimebase(timebase: MotionTimebase): MotionTimebase {
  if (
    !timebase ||
    typeof timebase !== 'object' ||
    !Number.isSafeInteger(timebase.rateNumerator) ||
    timebase.rateNumerator <= 0 ||
    !Number.isSafeInteger(timebase.rateDenominator) ||
    timebase.rateDenominator <= 0
  ) {
    invalid('motion timebase must have positive whole rates');
  }
  return {
    rateNumerator: timebase.rateNumerator,
    rateDenominator: timebase.rateDenominator,
  };
}

function validateSampleRate(value: number): number {
  if (
    !Number.isSafeInteger(value) ||
    value < MOTION_SEQUENCE_LIMITS.minAudioSampleRate ||
    value > MOTION_SEQUENCE_LIMITS.maxAudioSampleRate
  ) {
    invalid(
      `audioSampleRate must be a whole number from ${String(MOTION_SEQUENCE_LIMITS.minAudioSampleRate)} to ${String(MOTION_SEQUENCE_LIMITS.maxAudioSampleRate)}`,
    );
  }
  return value;
}

function framesFor(ms: number, speed: number, fps: number): number {
  return Math.round((ms / speed / 1000) * fps);
}

/** Exact half-up rounding of frame time to the audio sample grid. */
function sampleAtFrame(frame: number, timebase: MotionTimebase, sampleRate: number): number {
  const numerator = BigInt(frame) * BigInt(sampleRate) * BigInt(timebase.rateDenominator);
  const denominator = BigInt(timebase.rateNumerator);
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  const value = Number(rounded);
  if (!Number.isSafeInteger(value)) {
    invalid('audio cue sample position exceeds the safe integer range');
  }
  return value;
}

export interface MotionPlanStep {
  readonly index: number;
  readonly moveId: string;
  readonly label: string;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly pauseEndFrame: number;
  readonly cueFrame: number;
  readonly cueLabel: string;
  readonly soundId: string;
  readonly blendInFrames: number;
  readonly blendOutFrames: number;
  readonly speed: number;
}

export interface MotionPlanCue {
  readonly stepIndex: number;
  readonly moveId: string;
  readonly label: string;
  readonly soundId: string;
  readonly frame: number;
  readonly time: {
    readonly ticks: string;
    readonly rateNumerator: number;
    readonly rateDenominator: number;
  };
  readonly sample: number;
}

export interface MotionHudSpan {
  readonly stepIndex: number;
  readonly moveId: string;
  readonly label: string;
  readonly startFrame: number;
  readonly endFrame: number;
}

export interface MotionPlan {
  readonly packId: string;
  readonly packVersion: number;
  readonly background: MotionBackground;
  readonly timebase: MotionTimebase;
  readonly audioSampleRate: number;
  readonly frameCount: number;
  readonly steps: readonly MotionPlanStep[];
  readonly cues: readonly MotionPlanCue[];
  readonly hud: readonly MotionHudSpan[];
}

/** Derives one timing plan. Frame-grid quantization happens here once for picture, HUD and sound. */
export function planMotionSequence(
  input: MotionSequenceSpec,
  timebase: MotionTimebase,
  audioSampleRate = 48000,
): MotionPlan {
  const spec = validateMotionSequence(input);
  const pack = motionPackForId(spec.packId);
  if (!pack) invalid(`Unknown motion pack "${spec.packId}"`);
  const base = validateTimebase(timebase);
  const sampleRate = validateSampleRate(audioSampleRate);
  const fps = base.rateNumerator / base.rateDenominator;
  const steps: MotionPlanStep[] = [];
  const cues: MotionPlanCue[] = [];
  const hud: MotionHudSpan[] = [];
  let cursor = 0;
  for (let index = 0; index < spec.moves.length; index += 1) {
    const step = spec.moves[index]!;
    const move = pack.moves.find((item) => item.id === step.moveId);
    if (!move) invalid(`Unknown move "${step.moveId}"`);
    const moveFrames = Math.max(1, framesFor(move.durationMs, step.speed, fps));
    const pauseFrames = Math.max(0, framesFor(step.pauseAfterMs, 1, fps));
    const startFrame = cursor;
    const endFrame = startFrame + moveFrames;
    const pauseEndFrame = endFrame + pauseFrames;
    if (
      !Number.isSafeInteger(moveFrames) ||
      !Number.isSafeInteger(pauseFrames) ||
      !Number.isSafeInteger(pauseEndFrame) ||
      pauseEndFrame > MOTION_SEQUENCE_LIMITS.maxFrames
    ) {
      invalid(
        `motion sequence exceeds ${String(MOTION_SEQUENCE_LIMITS.maxFrames)} frames at this frame rate`,
      );
    }
    const cueOffset = Math.min(
      moveFrames - 1,
      Math.max(0, Math.round((move.cueMs / step.speed / 1000) * fps)),
    );
    const cueFrame = startFrame + cueOffset;
    const cueTime = createRationalTime(cueFrame, base.rateNumerator, base.rateDenominator);
    const cueSample = sampleAtFrame(cueFrame, base, sampleRate);
    const blendInFrames = Math.min(
      moveFrames,
      Math.max(0, Math.round((move.blendInMs / step.speed / 1000) * fps)),
    );
    const blendOutFrames = Math.min(
      moveFrames,
      Math.max(0, Math.round((move.blendOutMs / step.speed / 1000) * fps)),
    );
    steps.push({
      index,
      moveId: move.id,
      label: move.label,
      startFrame,
      endFrame,
      pauseEndFrame,
      cueFrame,
      cueLabel: move.cueLabel,
      soundId: move.defaultSoundId,
      blendInFrames,
      blendOutFrames,
      speed: step.speed,
    });
    cues.push({
      stepIndex: index,
      moveId: move.id,
      label: move.cueLabel,
      soundId: move.defaultSoundId,
      frame: cueFrame,
      time: cueTime,
      sample: cueSample,
    });
    hud.push({
      stepIndex: index,
      moveId: move.id,
      label: move.label,
      startFrame,
      endFrame: pauseEndFrame,
    });
    cursor = pauseEndFrame;
  }
  const seconds = (cursor * base.rateDenominator) / base.rateNumerator;
  if (seconds > MOTION_SEQUENCE_LIMITS.maxDurationSeconds) {
    invalid(
      `motion sequence is ${seconds.toFixed(2)} s; the longest is ${String(MOTION_SEQUENCE_LIMITS.maxDurationSeconds)} s`,
    );
  }
  return {
    packId: pack.id,
    packVersion: pack.version,
    background: spec.background,
    timebase: base,
    audioSampleRate: sampleRate,
    frameCount: cursor,
    steps,
    cues,
    hud,
  };
}

function smoothstep(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

function samplePose(move: MotionMove, sourceMs: number, base: MannequinPose): MannequinPose {
  const frames = move.keyframes;
  if (!frames.length) return base;
  if (sourceMs <= frames[0]!.atMs) return frames[0]!.pose;
  const last = frames[frames.length - 1]!;
  if (sourceMs >= last.atMs) return last.pose;
  let right = 1;
  while (right < frames.length && frames[right]!.atMs < sourceMs) right += 1;
  const before = frames[right - 1]!;
  const after = frames[right]!;
  const span = after.atMs - before.atMs;
  const t = span <= 0 ? 1 : smoothstep((sourceMs - before.atMs) / span);
  return blendPose(before.pose, after.pose, t);
}

export function blendPose(a: MannequinPose, b: MannequinPose, weight: number): MannequinPose {
  const w = Math.max(0, Math.min(1, weight));
  const result = {} as Record<MannequinJoint, readonly [number, number, number]>;
  for (const joint of MANNEQUIN_JOINTS) {
    const from = a[joint];
    const to = b[joint];
    result[joint] = [
      from[0] + (to[0] - from[0]) * w,
      from[1] + (to[1] - from[1]) * w,
      from[2] + (to[2] - from[2]) * w,
    ];
  }
  return result;
}

export interface MotionSample {
  readonly frame: number;
  readonly stepIndex: number;
  readonly phase: 'move' | 'pause';
  readonly moveId: string | null;
  readonly sourceMs: number;
  readonly weight: number;
  readonly pose: MannequinPose;
}

/**
 * Samples one frame from absolute clip-local time. It never depends on earlier frames, so a
 * random seek through a blend produces the same pose as baking from the start.
 */
export function sampleMotionSequence(
  plan: MotionPlan,
  frame: number,
  packOverride?: MotionPack,
): MotionSample {
  if (!Number.isSafeInteger(frame) || frame < 0 || frame >= plan.frameCount) {
    throw new CoreValidationError(
      'INVALID_TIME_BASE',
      `frame must be a whole number from 0 to ${String(plan.frameCount - 1)}`,
    );
  }
  const pack = packOverride ?? motionPackForId(plan.packId);
  if (!pack) invalid(`Unknown motion pack "${plan.packId}"`);
  const step = plan.steps.find((item) => frame >= item.startFrame && frame < item.pauseEndFrame);
  if (!step) {
    throw new CoreValidationError('INVALID_TIME_BASE', `frame ${String(frame)} is not in the plan`);
  }
  const move = pack.moves.find((item) => item.id === step.moveId);
  if (!move) invalid(`Unknown move "${step.moveId}"`);
  if (frame >= step.endFrame) {
    return {
      frame,
      stepIndex: step.index,
      phase: 'pause',
      moveId: null,
      sourceMs: move.durationMs,
      weight: 0,
      pose: pack.basePose,
    };
  }
  const fps = plan.timebase.rateNumerator / plan.timebase.rateDenominator;
  const localFrame = frame - step.startFrame;
  const moveFrames = step.endFrame - step.startFrame;
  // At an extremely low project frame rate a move may occupy only one or two frames. Show its
  // authored peak instead of letting both blend endpoints collapse to the guard pose.
  const compressed = moveFrames <= 2;
  const sourceMs = compressed
    ? Math.min(move.durationMs, moveFrames === 1 || localFrame > 0 ? move.cueMs : 0)
    : Math.min(move.durationMs, (localFrame / fps) * step.speed * 1000);
  const inWeight = step.blendInFrames > 0 ? smoothstep(localFrame / step.blendInFrames) : 1;
  const outWeight =
    step.blendOutFrames > 0 ? smoothstep((moveFrames - 1 - localFrame) / step.blendOutFrames) : 1;
  const weight = compressed
    ? 1
    : localFrame === 0
      ? 0
      : localFrame === moveFrames - 1
        ? 0
        : Math.min(inWeight, outWeight);
  const movePose = samplePose(move, sourceMs, pack.basePose);
  return {
    frame,
    stepIndex: step.index,
    phase: 'move',
    moveId: step.moveId,
    sourceMs,
    weight,
    pose: blendPose(pack.basePose, movePose, weight),
  };
}
