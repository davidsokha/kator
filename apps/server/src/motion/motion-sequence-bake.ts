import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  MANNEQUIN_PACK,
  STAGE_SIDE_MAX,
  STAGE_SIDE_MIN,
  canonicalJson,
  planMotionSequence,
  validateMotionSequence,
  type MotionPack,
  type MotionPlan,
  type MotionSequenceSpec,
  type MotionTimebase,
} from '@kator/core';
import { withClipPage, ClipPageError } from '../clips/clip-page.js';
import { encodeFrames } from '../clips/encode-frames.js';
import { ServerOperationError } from '../project/project-manager.js';
import { resolveContainedPath } from '../security.js';
import { renderMannequinPage } from './mannequin-page.js';

/** Folder in a project's media area for baked motion pictures. */
export const MOTION_SEQUENCES_DIR = 'motion-sequences';
/** Changes whenever the pinned renderer, rig, lighting or output pipeline changes. */
export const MOTION_RENDERER_VERSION = 'kator-mannequin-three-0.188.0-v1';
/** Larger stages are rendered with this many pixels and enlarged by the exporter. */
export const MAX_MOTION_FRAME_PIXELS = 1920 * 1080;
/** A single bake is bounded even if a browser frame stalls repeatedly. */
const MOTION_BAKE_TIMEOUT_MS = 15 * 60_000;

const refused = (message: string, status = 400) =>
  new ServerOperationError('UNSUPPORTED_MUTATION', message, status);

function publishDerivedFile(target: string, file: string): void {
  try {
    fs.renameSync(target, file);
  } catch (error) {
    // Another bake may have published the same key first; keep that complete file.
    const existing = fs.statSync(file, { throwIfNoEntry: false });
    if (!existing?.isFile() || existing.size <= 0) throw error;
  }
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
    throw refused(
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
    throw refused('motion timebase must have positive whole rates');
  }
  if (
    !Number.isSafeInteger(input.width) ||
    input.width < 2 ||
    input.width % 2 !== 0 ||
    !Number.isSafeInteger(input.height) ||
    input.height < 2 ||
    input.height % 2 !== 0
  ) {
    throw refused('motion output width and height must be even whole numbers');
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

function motionFailure(error: unknown): unknown {
  if (error instanceof ServerOperationError) return error;
  if (!(error instanceof ClipPageError)) return error;
  if (error.problem === 'sandbox') {
    return new ServerOperationError(
      'PROVIDER_UNAVAILABLE',
      'This computer blocks the sandbox that the motion clip baker needs.',
      503,
    );
  }
  if (error.problem === 'stopped') {
    return new ServerOperationError(
      'PROVIDER_UNAVAILABLE',
      'Baking the motion clip was stopped',
      409,
    );
  }
  return new ServerOperationError(
    error.problem === 'start' || error.problem === 'timeout'
      ? 'PROVIDER_UNAVAILABLE'
      : 'UNSUPPORTED_MUTATION',
    error.message,
    error.problem === 'start' || error.problem === 'timeout' ? 503 : 422,
  );
}

export interface MotionBakeDiagnostic {
  readonly outcome: 'success' | 'failure' | 'cancelled';
  readonly durationMs: number;
}

export interface MotionRendererInfo {
  readonly vendor: string;
  readonly renderer: string;
  readonly software: boolean;
}

export interface MotionBakeResult {
  readonly cacheKey: string;
  readonly file: string;
  readonly width: number;
  readonly height: number;
  readonly frameCount: number;
  readonly cacheHit: boolean;
  readonly plan: MotionPlan;
  /** Present after a new bake; lets benchmarks see whether hardware or software WebGL rendered. */
  readonly renderer?: MotionRendererInfo | undefined;
}

export interface MotionBakeInput {
  readonly sequence: unknown;
  readonly timebase: MotionTimebase;
  readonly stage: { readonly width: number; readonly height: number };
  readonly mediaDir: string;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ((fraction: number) => void) | undefined;
}

/**
 * Bakes the one mannequin motion-sequence preset into an opaque MP4 in the derived-media area.
 * It runs in its own sandboxed page and uses the same timing plan as HUD and sound placement.
 */
export class MotionSequenceBaker {
  constructor(
    private readonly resolveBrowser: () => Promise<string | null>,
    private readonly onDiagnostic?: ((event: MotionBakeDiagnostic) => void) | undefined,
  ) {}

  async bake(input: MotionBakeInput): Promise<MotionBakeResult> {
    if (input.signal?.aborted) {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'Baking the motion clip was stopped',
        409,
      );
    }
    const spec = validateMotionSequence(input.sequence);
    const plan = planMotionSequence(spec, input.timebase);
    const output = motionOutputSize(input.stage.width, input.stage.height);
    const cacheKey = motionSequenceBakeKey({
      spec,
      timebase: input.timebase,
      width: output.width,
      height: output.height,
    });
    fs.mkdirSync(input.mediaDir, { recursive: true });
    const dir = resolveContainedPath(input.mediaDir, MOTION_SEQUENCES_DIR);
    const file = resolveContainedPath(input.mediaDir, `${MOTION_SEQUENCES_DIR}/${cacheKey}.mp4`);
    const existing = fs.statSync(file, { throwIfNoEntry: false });
    if (existing?.isFile() && existing.size > 0) {
      return {
        cacheKey,
        file,
        width: output.width,
        height: output.height,
        frameCount: plan.frameCount,
        cacheHit: true,
        plan,
      };
    }

    const executable = await this.resolveBrowser();
    if (!executable) {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'The motion clip baker needs the sandboxed clip browser installed in Settings -> Local AI -> Generated clips.',
        503,
      );
    }
    fs.mkdirSync(dir, { recursive: true });
    const work = fs.mkdtempSync(path.join(dir, '.baking-'));
    const timeout = AbortSignal.timeout(MOTION_BAKE_TIMEOUT_MS);
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
    const started = performance.now();
    try {
      const html = renderMannequinPage({
        plan,
        width: output.width,
        height: output.height,
      });
      const target = path.join(work, 'motion.mp4');
      let rendererInfo: MotionRendererInfo | undefined;
      input.onProgress?.(0);
      await encodeFrames(target, input.timebase, output, (write) =>
        withClipPage(
          {
            executable,
            html,
            width: output.width,
            height: output.height,
            scale: 1,
            signal,
          },
          async (page) => {
            for (let frame = 0; frame < plan.frameCount; frame += 1) {
              signal.throwIfAborted();
              const ms =
                (frame * 1000 * input.timebase.rateDenominator) / input.timebase.rateNumerator;
              const png = await page.frame(ms);
              if (frame === 0) {
                const raw = await page.evaluate<Record<string, unknown>>(
                  'window.__katorRendererInfo',
                );
                if (
                  raw &&
                  typeof raw['vendor'] === 'string' &&
                  typeof raw['renderer'] === 'string' &&
                  typeof raw['software'] === 'boolean'
                ) {
                  rendererInfo = {
                    vendor: raw['vendor'],
                    renderer: raw['renderer'],
                    software: raw['software'],
                  };
                }
              }
              await write(png);
              input.onProgress?.((frame + 1) / plan.frameCount);
            }
            const messages = page.messages();
            if (messages.length > 0) {
              throw refused(`The mannequin page failed: ${messages.join('; ')}`, 422);
            }
          },
        ),
      );
      publishDerivedFile(target, file);
      this.onDiagnostic?.({
        outcome: 'success',
        durationMs: Math.max(0, Math.round(performance.now() - started)),
      });
      return {
        cacheKey,
        file,
        width: output.width,
        height: output.height,
        frameCount: plan.frameCount,
        cacheHit: false,
        plan,
        ...(rendererInfo ? { renderer: rendererInfo } : {}),
      };
    } catch (error) {
      const stopped = input.signal?.aborted === true;
      const timedOut = !stopped && timeout.aborted;
      const cancelled =
        stopped || (!timedOut && error instanceof ClipPageError && error.problem === 'stopped');
      this.onDiagnostic?.({
        outcome: cancelled ? 'cancelled' : 'failure',
        durationMs: Math.max(0, Math.round(performance.now() - started)),
      });
      if (stopped) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'Baking the motion clip was stopped',
          409,
        );
      }
      if (timedOut) {
        throw new ServerOperationError(
          'PROVIDER_UNAVAILABLE',
          'Baking the motion clip timed out',
          503,
        );
      }
      throw motionFailure(error);
    } finally {
      await fs.promises
        .rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        .catch(() => undefined);
    }
  }
}
