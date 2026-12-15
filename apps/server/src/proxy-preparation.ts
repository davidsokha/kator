import type { MediaCacheFallbackReason, MediaCacheProfile } from './media-cache-config.js';
import { activeSharedMediaJobKind, type MediaJobKind } from './media-job-slot.js';
import type { MediaProxyManager, ProxyBuildPhase } from './media-proxy.js';
import type { PlaybackAudio } from './playback-audio.js';

/**
 * A bounded, observable lifecycle around one proxy build, so no request has to wait for FFmpeg.
 *
 * `idle -> queued -> preparing -> generating -> verifying -> ready`, or `failed` / `cancelled`.
 * It adds no scheduler: the build still runs through the proxy manager's own job slot, disk and
 * capacity checks, atomic publication and temporary-file cleanup. This class only coalesces
 * duplicate requests, owns the cancellation signal and keeps the last terminal state for a retry.
 */
export type ProxyPreparationState =
  'idle' | 'queued' | 'preparing' | 'generating' | 'verifying' | 'ready' | 'failed' | 'cancelled';

/** Closed set of failure codes. Anything else becomes `PROXY_UNAVAILABLE`; no messages or paths. */
const KNOWN_FAILURES = [
  'DERIVED_ARTIFACT_TOO_LARGE',
  'PROXY_ESTIMATE_EXCEEDS_CAPACITY',
  'INSUFFICIENT_DISK_SPACE',
  'INSUFFICIENT_CACHE_BUDGET',
  'MEDIA_JOB_QUEUE_FULL',
  'ORIGINAL_MEDIA_CHANGED',
  'UNSUPPORTED_NONZERO_START_TIME',
  'UNSUPPORTED_VFR_TIMING',
  'SOURCE_TIMING_PROBE_FAILED',
  'PROXY_TIMING_MISMATCH',
  'PROXY_PTS_DRIFT',
] as const;

export type ProxyPreparationFailure = (typeof KNOWN_FAILURES)[number] | 'PROXY_UNAVAILABLE';

export function proxyFailureCode(error: unknown): ProxyPreparationFailure {
  const message = error instanceof Error ? error.message : '';
  for (const code of KNOWN_FAILURES) if (message.startsWith(code)) return code;
  return 'PROXY_UNAVAILABLE';
}

export interface ProxyPreparationStatus {
  readonly state: ProxyPreparationState;
  /** Fraction of the source encoded, from FFmpeg's own output. Null unless `generating`. */
  readonly progress: number | null;
  readonly error?: ProxyPreparationFailure;
  /**
   * While `queued`: the kind of media job holding the shared slot, from a closed set, when there
   * is one. It says what the preview is waiting behind; it does not change the order.
   */
  readonly waitingFor?: MediaJobKind;
  /** Which cache profile is in effect, and why the extended one was refused, if it was. */
  readonly cacheProfile: MediaCacheProfile;
  readonly cacheFallbackReason?: MediaCacheFallbackReason;
}

export interface ProxyPreparationRequest {
  /** One key per asset and audio choice, so another audio choice is another build. */
  readonly key: string;
  readonly sourcePath: string;
  readonly fingerprint: string;
  readonly fps?: number | undefined;
  readonly audio?: PlaybackAudio | undefined;
  readonly durationHintSeconds?: number | undefined;
}

interface Job {
  state: Exclude<ProxyPreparationState, 'idle'>;
  progress: number | null;
  error?: ProxyPreparationFailure;
  readonly controller: AbortController;
  readonly done: Promise<void>;
}

const MAX_RETAINED_JOBS = 64;

export class ProxyPreparations {
  readonly #manager: MediaProxyManager;
  readonly #jobs = new Map<string, Job>();

  constructor(manager: MediaProxyManager) {
    this.#manager = manager;
  }

  #report(state: ProxyPreparationState, job?: Job): ProxyPreparationStatus {
    const { profile, fallbackReason } = this.#manager.cacheConfig;
    const waitingFor = state === 'queued' ? activeSharedMediaJobKind() : null;
    return {
      state,
      progress: state === 'generating' ? (job?.progress ?? null) : null,
      ...(job?.error ? { error: job.error } : {}),
      ...(waitingFor ? { waitingFor } : {}),
      cacheProfile: profile,
      ...(fallbackReason ? { cacheFallbackReason: fallbackReason } : {}),
    };
  }

  /**
   * Current state. A built proxy is always `ready`, whatever the job record says, and a proxy that
   * was built but has since been evicted is `idle` again, so the next request rebuilds it.
   */
  status(request: ProxyPreparationRequest): ProxyPreparationStatus {
    const job = this.#jobs.get(request.key);
    if (
      job &&
      (job.state === 'queued' ||
        job.state === 'preparing' ||
        job.state === 'generating' ||
        job.state === 'verifying')
    ) {
      return this.#report(job.state, job);
    }
    // Ready is a property of the file on disk, not of a past job: an evicted proxy is not ready.
    if (this.#manager.peekProxy(request)) return this.#report('ready');
    if (!job || job.state === 'ready') {
      if (job) this.#jobs.delete(request.key);
      return this.#report('idle');
    }
    return this.#report(job.state, job);
  }

  /**
   * Starts a build, or joins the one already running for this key. A ready proxy is reported as
   * is. A failed or cancelled build is started again (retry).
   */
  prepare(request: ProxyPreparationRequest): ProxyPreparationStatus {
    const current = this.status(request);
    if (current.state !== 'idle' && current.state !== 'failed' && current.state !== 'cancelled') {
      return current;
    }
    const controller = new AbortController();
    const job: Job = {
      state: 'queued',
      progress: null,
      controller,
      done: Promise.resolve(),
    };
    const done = this.#manager
      .ensureProxy({
        sourcePath: request.sourcePath,
        fingerprint: request.fingerprint,
        fps: request.fps,
        audio: request.audio,
        durationHintSeconds: request.durationHintSeconds,
        signal: controller.signal,
        onPhase: (phase: ProxyBuildPhase) => {
          job.state = phase;
          if (phase !== 'generating') job.progress = null;
        },
        onProgress: (fraction) => {
          job.progress = fraction;
        },
      })
      .then(
        () => {
          job.state = 'ready';
          job.progress = null;
        },
        (error: unknown) => {
          if (controller.signal.aborted) {
            job.state = 'cancelled';
          } else {
            job.state = 'failed';
            job.error = proxyFailureCode(error);
          }
          job.progress = null;
        },
      );
    (job as { done: Promise<void> }).done = done;
    this.#jobs.set(request.key, job);
    this.#trim();
    // A refusal such as the early size estimate settles on the next turn; report what is known.
    return this.status(request);
  }

  /** Stops a queued or running build. FFmpeg is killed and the temporary file removed by the manager. */
  cancel(request: ProxyPreparationRequest): ProxyPreparationStatus {
    const job = this.#jobs.get(request.key);
    if (job && job.state !== 'ready' && job.state !== 'failed' && job.state !== 'cancelled') {
      job.controller.abort();
    }
    return this.status(request);
  }

  /** Resolves when the build for this key has settled (for tests and orderly shutdown). */
  async settled(request: ProxyPreparationRequest): Promise<void> {
    await this.#jobs.get(request.key)?.done;
  }

  #trim(): void {
    if (this.#jobs.size <= MAX_RETAINED_JOBS) return;
    for (const [key, job] of this.#jobs) {
      if (this.#jobs.size <= MAX_RETAINED_JOBS) break;
      if (job.state === 'ready' || job.state === 'failed' || job.state === 'cancelled') {
        this.#jobs.delete(key);
      }
    }
  }
}
