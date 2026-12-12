/**
 * Gate 6 / Track B1 (PERF-02) single-in-flight preview seek scheduler and media teardown.
 *
 * Enforces:
 * - At most one active seek and one replaceable pending target (no unbounded backlog).
 * - Monotonic source generation IDs so stale callbacks after a source switch are ignored.
 * - Optional drag-cadence rate limiting (up to ~15 Hz) with immediate flush on release/jump.
 * - Bounded seek timeout recovery so a wedged decoder cannot permanently block subsequent seeks.
 * - Explicit HTMLMediaElement teardown (`pause()`, `removeAttribute('src')`, `load()`).
 */

export type SeekIntent = 'scrub' | 'commit';

export const DEFAULT_SEEK_EPSILON_SECONDS = 0.015;
export const DEFAULT_VIDEO_SEEK_BOUNDARY_OFFSET_SECONDS = 0.001;
export const MIN_SAFE_FRAME_INTERVAL_SECONDS = 0.008; // <= 125 fps; excludes ms/90kHz clocks
export const MAX_SAFE_FRAME_INTERVAL_SECONDS = 1; // >= 1 fps
export const DEFAULT_DRAG_INTERVAL_MS = 66; // ~15 Hz low-profile drag decode cadence
export const DEFAULT_SEEK_TIMEOUT_MS = 4000;

export interface BrowserVideoSeekTargetOptions {
  readonly boundaryOffsetSeconds?: number;
  /**
   * Established source-frame interval in seconds (e.g. `1 / 25` or `1001 / 30000`).
   * The +1 ms boundary nudge is only applied when a safe source-frame interval is
   * established and nudging cannot cross into the next source frame.
   */
  readonly frameIntervalSeconds?: number | undefined;
}

export function clampMediaOffset(media: HTMLMediaElement, offsetSeconds: number): number {
  const clamped = Math.max(0, offsetSeconds);
  if (Number.isFinite(media.duration) && media.duration > 0) {
    // Keep strictly below EOF without excluding legitimate final frames (e.g. 1/30s = 33.3ms).
    return Math.min(clamped, Math.max(0, media.duration - 0.001));
  }
  return clamped;
}

/**
 * Applies a bounded +1 ms offset only at the browser video `currentTime` dispatch boundary so
 * float/timebase truncation (e.g. `8.36` -> `8.359999` in Chromium) does not land just below
 * the intended frame PTS and decode the preceding frame.
 *
 * Restricted to targets with an established safe source-frame interval (`[8 ms, 1 s]`) where
 * adding the offset stays strictly inside the same source frame and below EOF.
 */
export function computeBrowserVideoSeekTarget(
  media: HTMLMediaElement,
  logicalTarget: number,
  options: BrowserVideoSeekTargetOptions = {},
): number {
  const clampedLogical = clampMediaOffset(media, logicalTarget);
  if (clampedLogical <= 0) return 0;
  const offset = Math.max(
    0,
    options.boundaryOffsetSeconds ?? DEFAULT_VIDEO_SEEK_BOUNDARY_OFFSET_SECONDS,
  );
  const frameInterval = options.frameIntervalSeconds;
  if (
    offset <= 0 ||
    frameInterval === undefined ||
    !Number.isFinite(frameInterval) ||
    frameInterval < MIN_SAFE_FRAME_INTERVAL_SECONDS ||
    frameInterval > MAX_SAFE_FRAME_INTERVAL_SECONDS ||
    offset > frameInterval * 0.25
  ) {
    return clampedLogical;
  }
  const frameIndex = Math.floor((clampedLogical + 1e-6) / frameInterval);
  const nextFrameBoundary = (frameIndex + 1) * frameInterval;
  if (clampedLogical + offset >= nextFrameBoundary - 1e-6) {
    return clampedLogical;
  }
  const nudged = clampedLogical + offset;
  if (Number.isFinite(media.duration) && media.duration > 0) {
    const maxSafe = Math.max(0, media.duration - 0.001);
    return Math.min(nudged, Math.max(clampedLogical, maxSafe));
  }
  return nudged;
}

/**
 * Releases media decoder and network resources held by an HTMLMediaElement.
 * Safe to call in both real browsers and jsdom.
 */
export function teardownMediaElement(media: HTMLMediaElement | null | undefined): void {
  if (!media) return;
  try {
    media.pause();
  } catch {
    // Ignore pause errors on unmounted/mocked elements.
  }
  try {
    media.removeAttribute('src');
    const sources = media.querySelectorAll?.('source');
    if (sources) {
      for (const source of sources) {
        source.remove();
      }
    }
    media.load();
  } catch {
    // Ignore load() errors in environments without full media support (e.g. jsdom).
  }
}

export interface PreviewSeekSchedulerOptions {
  readonly epsilonSeconds?: number;
  readonly dragIntervalMs?: number;
  readonly seekTimeoutMs?: number;
  readonly now?: () => number;
}

export class PreviewSeekScheduler {
  readonly #epsilon: number;
  readonly #dragIntervalMs: number;
  readonly #seekTimeoutMs: number;
  readonly #now: () => number;

  #generation = 0;
  #sourceUrl: string | undefined;
  #inFlight = false;
  #pendingTarget: number | null = null;
  #pendingIntent: SeekIntent = 'commit';
  #lastDispatchMs = -Infinity;
  #lastDispatchedLogicalTarget: number | null = null;
  #frameIntervalSeconds: number | undefined = undefined;
  #rateLimitTimer: ReturnType<typeof setTimeout> | null = null;
  #timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  #activeMedia: HTMLMediaElement | null = null;

  constructor(options: PreviewSeekSchedulerOptions = {}) {
    this.#epsilon = options.epsilonSeconds ?? DEFAULT_SEEK_EPSILON_SECONDS;
    this.#dragIntervalMs = options.dragIntervalMs ?? DEFAULT_DRAG_INTERVAL_MS;
    this.#seekTimeoutMs = options.seekTimeoutMs ?? DEFAULT_SEEK_TIMEOUT_MS;
    this.#now = options.now ?? (() => Date.now());
  }

  get generation(): number {
    return this.#generation;
  }

  get inFlight(): boolean {
    return this.#inFlight;
  }

  get pendingTarget(): number | null {
    return this.#pendingTarget;
  }

  /**
   * Advances the source generation when the active source URL changes (or is cleared),
   * cancelling any queued/in-flight work for the previous source.
   */
  setSource(url: string | undefined): number {
    if (url === this.#sourceUrl) return this.#generation;
    this.#sourceUrl = url;
    this.invalidate();
    return this.#generation;
  }

  /** Invalidates all queued and in-flight work and advances the generation ID. */
  invalidate(): number {
    this.#generation += 1;
    this.#inFlight = false;
    this.#pendingTarget = null;
    this.#pendingIntent = 'commit';
    this.#lastDispatchedLogicalTarget = null;
    this.#frameIntervalSeconds = undefined;
    this.#activeMedia = null;
    this.#clearTimers();
    return this.#generation;
  }

  /**
   * Submits a seek target for the current source.
   * When `immediate` is false, dispatches are rate-limited to `dragIntervalMs` (~15 Hz)
   * while always preserving the latest target.
   */
  requestSeek(
    media: HTMLMediaElement,
    rawOffsetSeconds: number,
    options: {
      readonly immediate?: boolean;
      readonly intent?: SeekIntent;
      readonly frameIntervalSeconds?: number | undefined;
    } = {},
  ): boolean {
    const intent: SeekIntent = options.intent ?? (options.immediate === false ? 'scrub' : 'commit');
    const immediate = intent === 'commit';
    if (options.frameIntervalSeconds !== undefined) {
      this.#frameIntervalSeconds = options.frameIntervalSeconds;
    }

    if (media.readyState < 1) {
      // Metadata not yet loaded; remember latest target so onLoadedMetadata can apply it.
      this.#pendingTarget = Math.max(0, rawOffsetSeconds);
      this.#pendingIntent = intent;
      this.#activeMedia = media;
      return false;
    }

    const target = clampMediaOffset(media, rawOffsetSeconds);
    this.#activeMedia = media;

    const effectiveTarget = computeBrowserVideoSeekTarget(media, target, {
      frameIntervalSeconds: this.#frameIntervalSeconds,
    });
    const belowIntendedBoundary =
      effectiveTarget > target &&
      intent === 'commit' &&
      target > 0 &&
      media.currentTime < target &&
      this.#lastDispatchedLogicalTarget !== target;
    if (
      !this.#inFlight &&
      !media.seeking &&
      !belowIntendedBoundary &&
      Math.abs(media.currentTime - target) <= this.#epsilon
    ) {
      this.#pendingTarget = null;
      this.#clearRateLimitTimer();
      return false;
    }

    if (this.#inFlight || media.seeking) {
      this.#pendingTarget = target;
      this.#pendingIntent = intent;
      return false;
    }

    const elapsed = this.#now() - this.#lastDispatchMs;
    if (!immediate && this.#dragIntervalMs > 0 && elapsed < this.#dragIntervalMs) {
      this.#pendingTarget = target;
      this.#pendingIntent = intent;
      if (this.#rateLimitTimer === null) {
        const delay = Math.max(0, this.#dragIntervalMs - elapsed);
        const gen = this.#generation;
        this.#rateLimitTimer = setTimeout(() => {
          this.#rateLimitTimer = null;
          if (gen !== this.#generation) return;
          const next = this.#pendingTarget;
          const el = this.#activeMedia;
          if (next !== null && el) {
            this.#pendingTarget = null;
            this.#dispatch(el, next, gen);
          }
        }, delay);
      }
      return false;
    }

    this.#clearRateLimitTimer();
    this.#pendingTarget = null;
    return this.#dispatch(media, target, this.#generation);
  }

  /**
   * Handles `loadedmetadata` for `generation`. Ignores stale generations and dispatches
   * the latest target (either pending or `fallbackOffsetSeconds`).
   */
  onLoadedMetadata(
    media: HTMLMediaElement,
    fallbackOffsetSeconds: number,
    generation = this.#generation,
  ): boolean {
    if (generation !== this.#generation) return false;
    const hasPending = this.#pendingTarget !== null;
    const target = this.#pendingTarget ?? fallbackOffsetSeconds;
    const intent: SeekIntent = hasPending ? this.#pendingIntent : 'commit';
    this.#pendingTarget = null;
    return this.requestSeek(media, target, { intent });
  }

  /**
   * Handles `seeked` for `generation`. Ignores stale generations; if a newer target
   * arrived while seeking, routes it through `requestSeek` with its preserved intent
   * so fast seek completion still respects the 66 ms scrub cadence.
   */
  onSeeked(media: HTMLMediaElement, generation = this.#generation): boolean {
    if (generation !== this.#generation) return false;
    this.#inFlight = false;
    this.#clearTimeoutTimer();
    const queued = this.#pendingTarget;
    if (queued === null) return false;
    const queuedIntent = this.#pendingIntent;
    this.#pendingTarget = null;
    return this.requestSeek(media, queued, { intent: queuedIntent });
  }

  /** Handles media error for `generation`, clearing in-flight state. */
  onError(generation = this.#generation): void {
    if (generation !== this.#generation) return;
    this.#inFlight = false;
    this.#pendingTarget = null;
    this.#lastDispatchedLogicalTarget = null;
    this.#clearTimers();
  }

  #dispatch(media: HTMLMediaElement, target: number, generation: number): boolean {
    if (generation !== this.#generation) return false;
    this.#inFlight = true;
    this.#lastDispatchMs = this.#now();
    this.#lastDispatchedLogicalTarget = target;
    this.#clearTimeoutTimer();
    if (this.#seekTimeoutMs > 0) {
      this.#timeoutTimer = setTimeout(() => {
        this.#timeoutTimer = null;
        if (generation !== this.#generation) return;
        this.#inFlight = false;
        const queued = this.#pendingTarget;
        const el = this.#activeMedia;
        if (queued !== null && el && el.readyState >= 1) {
          this.#pendingTarget = null;
          this.#dispatch(el, clampMediaOffset(el, queued), generation);
        }
      }, this.#seekTimeoutMs);
    }
    try {
      media.currentTime = computeBrowserVideoSeekTarget(media, target, {
        frameIntervalSeconds: this.#frameIntervalSeconds,
      });
      return true;
    } catch {
      this.#inFlight = false;
      this.#lastDispatchedLogicalTarget = null;
      this.#clearTimeoutTimer();
      return false;
    }
  }

  #clearRateLimitTimer(): void {
    if (this.#rateLimitTimer !== null) {
      clearTimeout(this.#rateLimitTimer);
      this.#rateLimitTimer = null;
    }
  }

  #clearTimeoutTimer(): void {
    if (this.#timeoutTimer !== null) {
      clearTimeout(this.#timeoutTimer);
      this.#timeoutTimer = null;
    }
  }

  #clearTimers(): void {
    this.#clearRateLimitTimer();
    this.#clearTimeoutTimer();
  }
}
