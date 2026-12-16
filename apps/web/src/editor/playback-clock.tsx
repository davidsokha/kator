import { useCallback, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { RationalTime } from '@kator/contracts';

/**
 * The playhead while the preview is playing. Playback advances it on every frame without touching
 * editor state, so only the parts that draw the moving playhead render again; the editor state
 * receives the position when playback stops or the person seeks.
 */
export class PlaybackClock {
  #time: RationalTime;
  readonly #listeners = new Set<() => void>();

  constructor(initial: RationalTime) {
    this.#time = initial;
  }

  readonly get = (): RationalTime => this.#time;

  set(time: RationalTime): void {
    const current = this.#time;
    if (
      current === time ||
      (current.ticks === time.ticks &&
        current.rateNumerator === time.rateNumerator &&
        current.rateDenominator === time.rateDenominator)
    ) {
      return;
    }
    this.#time = time;
    for (const listener of this.#listeners) listener();
  }

  /**
   * Takes a committed position while rendering, so components rendered after it read it at once;
   * `notify` then tells the listeners when the render commits.
   */
  prime(time: RationalTime): void {
    this.#time = time;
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
