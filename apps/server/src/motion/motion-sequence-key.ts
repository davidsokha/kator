import { createHash } from 'node:crypto';
import {
  CoreValidationError,
  MANNEQUIN_PACK,
  STAGE_SIDE_MAX,
  STAGE_SIDE_MIN,
  canonicalJson,
  validateMotionSequence,
  type MotionPack,
  type MotionSequenceSpec,
  type MotionTimebase,
} from '@kator/core';

/** Changes whenever the pinned renderer, rig, lighting or output pipeline changes. */
export const MOTION_RENDERER_VERSION = 'kator-mannequin-three-0.188.0-v1';
/** Larger stages are rendered with this many pixels and enlarged by the exporter. */
export const MAX_MOTION_FRAME_PIXELS = 1920 * 1080;

function invalid(message: string): never {
  throw new CoreValidationError('UNSUPPORTED_MUTATION', message);
}

/** The even output dimensions used for a requested stage. */
export function motionOutputSize(width: number, height: number) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < STAGE_SIDE_MIN ||
    width > STAGE_SIDE_MAX ||
    height < STAGE_SIDE_MIN ||
    height > STAGE_SIDE_MAX
  ) {
    invalid(
      `stage sides must be whole numbers from ${String(STAGE_SIDE_MIN)} to ${String(STAGE_SIDE_MAX)}`,
    );
  }
  const scale = Math.min(1, Math.sqrt(MAX_MOTION_FRAME_PIXELS / (width * height)));
  const even = (side: number) => Math.max(2, Math.round((side * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/** Stable fingerprint of the closed, Kator-owned rig and move metadata. */
export function motionPackFingerprint(pack: MotionPack = MANNEQUIN_PACK): string {
  return createHash('sha256').update(canonicalJson(pack)).digest('hex');
}

export interface MotionBakeKeyInput {
  readonly spec: MotionSequenceSpec;
  readonly timebase: MotionTimebase;
  readonly width: number;
  readonly height: number;
  readonly rendererVersion?: string | undefined;
  readonly packFingerprint?: string | undefined;
}

/**
 * Cache key for an opaque baked clip. It includes normalized inputs, pack fingerprint, renderer
 * version and output settings, so a changed screenshot-like input or renderer cannot reuse stale
 * output just because `film.html` kept the same sequence text.
 */
export function motionSequenceBakeKey(input: MotionBakeKeyInput): string {
  const spec = validateMotionSequence(input.spec);
  if (
    !input.timebase ||
    typeof input.timebase !== 'object' ||
    !Number.isSafeInteger(input.timebase.rateNumerator) ||
    input.timebase.rateNumerator <= 0 ||
    !Number.isSafeInteger(input.timebase.rateDenominator) ||
    input.timebase.rateDenominator <= 0
  ) {
    invalid('motion timebase must have positive whole rates');
  }
  if (
    !Number.isSafeInteger(input.width) ||
    input.width < 2 ||
    input.width % 2 !== 0 ||
    !Number.isSafeInteger(input.height) ||
    input.height < 2 ||
    input.height % 2 !== 0
  ) {
    invalid('motion output width and height must be even whole numbers');
  }
  const material = {
    packId: spec.packId,
    packVersion: MANNEQUIN_PACK.version,
    packFingerprint: input.packFingerprint ?? motionPackFingerprint(),
    rendererVersion: input.rendererVersion ?? MOTION_RENDERER_VERSION,
    background: spec.background,
    sequence: spec.moves,
    timebase: {
      rateNumerator: input.timebase.rateNumerator,
      rateDenominator: input.timebase.rateDenominator,
    },
    width: input.width,
    height: input.height,
    alpha: false,
    format: 'mp4',
  };
  return createHash('sha256').update(canonicalJson(material)).digest('hex');
}
