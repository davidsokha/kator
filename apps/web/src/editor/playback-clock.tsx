import { useCallback, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { RationalTime } from '@kator/contracts';
import { rationalTimeToSeconds, secondsToRationalTime } from '@kator/core';

/** Moments the clock can tell apart within one project frame. */
const DRAWN_STEPS = 100;

/**
 * The playhead while the preview is playing. Playback advances it on every frame without touching
 * editor state, so only the parts that draw the moving playhead render again; the editor state
 * receives the position when playback stops or the person seeks.
 */
export class PlaybackClock {
  #time: RationalTime;
  #drawn: RationalTime;
  readonly #listeners = new Set<() => void>();
  readonly #drawnListeners = new Set<() => void>();

  constructor(initial: RationalTime) {
    this.#time = initial;
    this.#drawn = initial;
  }

  readonly get = (): RationalTime => this.#time;

  /** The moment itself, between two project frames, for what moves on screen. */
  readonly getDrawn = (): RationalTime => this.#drawn;

  /** `time` is a project frame; `seconds` the moment it was rounded from, when there is one. */
  set(time: RationalTime, seconds?: number): void {
    const drawn =
      seconds === undefined
        ? time
        : secondsToRationalTime(
            Math.max(0, seconds),
            time.rateNumerator * DRAWN_STEPS,
            time.rateDenominator,
          );
    const moved = !sameTime(this.#time, time);
    const drawnMoved = !sameTime(this.#drawn, drawn);
    if (moved) this.#time = time;
    if (drawnMoved) this.#drawn = drawn;
    if (moved) for (const listener of this.#listeners) listener();
    if (drawnMoved) for (const listener of this.#drawnListeners) listener();
  }

  /**
   * Takes a committed position while rendering, so components rendered after it read it at once;
   * `notify` then tells the listeners when the render commits.
   */
  prime(time: RationalTime): void {
    this.#time = time;
    this.#drawn = time;
  }

  notify(): void {
    for (const listener of this.#listeners) listener();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly subscribeDrawn = (listener: () => void): (() => void) => {
    this.#drawnListeners.add(listener);
    return () => {
      this.#drawnListeners.delete(listener);
    };
  };
}

function sameTime(a: RationalTime, b: RationalTime): boolean {
  return (
    a === b ||
    (a.ticks === b.ticks &&
      a.rateNumerator === b.rateNumerator &&
      a.rateDenominator === b.rateDenominator)
  );
}

/** Further off than this, the media really is somewhere else, so the estimate goes there. */
const SNAP_SECONDS = 0.1;
/** The part of the difference to the media's own time that is made up on each screen frame. */
const FOLLOW = 0.08;
/** Media time that stood still for this long has stopped, rather than not been updated yet. */
const STALLED_MS = 100;

/**
 * The time of playing media, moving evenly. Browsers report `currentTime` in uneven steps, such as
 * those of the sound buffers: 11 ms, then 21. Rounded to project frames, one was then on screen
 * for 17 ms and the next for 50. This runs on the screen's own time and follows the media's.
 */
export class SmoothMediaTime {
  #estimate: number | null = null;
  #lastNow = 0;
  #lastMedia = 0;
  #changedAt = 0;
  /** The media has moved since the start; until then it may still be starting. */
  #running = false;

  reset(): void {
    this.#estimate = null;
  }

  /** The time to show on the screen frame at `nowMs`, from what the media reports. */
  next(mediaSeconds: number, nowMs: number, rate: number): number {
    if (this.#estimate === null) {
      this.#running = false;
      this.#lastMedia = mediaSeconds;
      this.#lastNow = nowMs;
      return (this.#estimate = mediaSeconds);
    }
    const elapsed = Math.max(0, nowMs - this.#lastNow) / 1000;
    this.#lastNow = nowMs;
    if (mediaSeconds !== this.#lastMedia) {
      this.#lastMedia = mediaSeconds;
      this.#changedAt = nowMs;
      this.#running = true;
    } else if (!this.#running || nowMs - this.#changedAt > STALLED_MS) {
      return this.#estimate;
    }
    const expected = this.#estimate + elapsed * rate;
    const behind = mediaSeconds - expected;
    this.#estimate =
      Math.abs(behind) > SNAP_SECONDS * Math.max(1, rate)
        ? mediaSeconds
        : Math.max(this.#estimate, expected + behind * FOLLOW);
    return this.#estimate;
  }
}

/**
 * The moment to draw moving pictures at. Within `ranges` (timeline seconds) it follows the clock
 * between project frames too, so movement is as smooth as the screen; elsewhere it is `playhead`,
 * and nothing more is rendered than for the playhead.
 */
export function useDrawnTime(
  clock: PlaybackClock | undefined,
  playhead: RationalTime,
  live: boolean,
  ranges: readonly (readonly [number, number])[],
): RationalTime {
  const following = Boolean(clock && live && ranges.length);
  const subscribe = following && clock ? clock.subscribeDrawn : subscribeNothing;
  const getSnapshot = () => {
    if (!following || !clock) return playhead;
    const seconds = rationalTimeToSeconds(clock.get());
    return ranges.some(([from, to]) => seconds >= from && seconds <= to)
      ? clock.getDrawn()
      : playhead;
  };
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const subscribeNothing = () => () => {};

/**
 * The clock's time while `live`, otherwise `fallback` (the editor's committed playhead). A component
 * using it renders on every clock frame only while live.
 */
export function usePlaybackTime(
  clock: PlaybackClock | undefined,
  fallback: RationalTime,
  live: boolean,
): RationalTime {
  const following = Boolean(clock && live);
  const subscribe = following && clock ? clock.subscribe : subscribeNothing;
  const getSnapshot = useCallback(
    () => (following && clock ? clock.get() : fallback),
    [following, clock, fallback],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Calls `onTick` with each clock time while `live`, without rendering. */
export function usePlaybackTicks(
  clock: PlaybackClock | undefined,
  live: boolean,
  onTick: (time: RationalTime) => void,
): void {
  const onTickRef = useRef(onTick);
  onTickRef.current = onTick;
  useEffect(() => {
    if (!clock || !live) return undefined;
    onTickRef.current(clock.get());
    return clock.subscribe(() => onTickRef.current(clock.get()));
  }, [clock, live]);
}

/** Renders `children` with the live playhead, so only that subtree follows playback. */
export function LivePlayhead({
  clock,
  live,
  fallback,
  children,
}: {
  readonly clock: PlaybackClock | undefined;
  readonly live: boolean;
  readonly fallback: RationalTime;
  readonly children: (time: RationalTime) => ReactNode;
}) {
  return <>{children(usePlaybackTime(clock, fallback, live))}</>;
}
