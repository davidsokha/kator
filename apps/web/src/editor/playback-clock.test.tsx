// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRationalTime, rationalTimeToSeconds } from '@kator/core';
import {
  LivePlayhead,
  PlaybackClock,
  SmoothMediaTime,
  useDrawnTime,
  usePlaybackTicks,
} from './playback-clock.js';

const t = (frames: number) => createRationalTime(frames, 30, 1);

afterEach(() => cleanup());

describe('SmoothMediaTime', () => {
  const FRAME_MS = 1000 / 60;

  it('shows each project frame equally long while the media reports uneven steps', () => {
    const smooth = new SmoothMediaTime();
    const shownFor: number[] = [];
    let last = -1;
    for (let i = 0; i < 300; i += 1) {
      const now = i * FRAME_MS;
      // Sound buffers of 1024 samples at 48 kHz: the time moves in steps of 21 ms.
      const media = Math.floor(now / 21.333) * 0.021333;
      const time = smooth.next(media, now, 1);
      expect(Math.abs(time - now / 1000)).toBeLessThan(0.03);
      const frame = Math.round(time * 30);
      if (frame === last) shownFor[shownFor.length - 1]! += 1;
      else shownFor.push(1);
      last = frame;
    }
    // Once settled, two screen frames for each. Sampling right on the edge may move a change once.
    const settled = shownFor.slice(15, -1);
    expect(settled.filter((count) => count !== 2).length).toBeLessThanOrEqual(2);
  });

  it('waits for media that is starting or has stalled, and follows a jump', () => {
    const smooth = new SmoothMediaTime();
    for (let i = 0; i < 20; i += 1) expect(smooth.next(2, i * FRAME_MS, 1)).toBe(2);
    smooth.next(2.01, 20 * FRAME_MS, 1);
    for (let i = 21; i < 80; i += 1) smooth.next(2.01, i * FRAME_MS, 1);
    expect(smooth.next(2.01, 80 * FRAME_MS, 1)).toBeLessThan(2.12);
    expect(smooth.next(5, 81 * FRAME_MS, 1)).toBe(5);
  });
});

describe('PlaybackClock', () => {
  it('draws between project frames only where something moves', () => {
    const clock = new PlaybackClock(t(0));
    let renders = 0;
    const seen: number[] = [];
    const ranges = [[1, 2]] as const;
    function Probe() {
      renders += 1;
      const drawn = useDrawnTime(clock, t(0), true, ranges);
      seen.push(rationalTimeToSeconds(drawn));
      return null;
    }
    render(<Probe />);
    renders = 0;
    act(() => clock.set(t(3), 0.103));
    act(() => clock.set(t(3), 0.111));
    expect(renders).toBe(0);
    act(() => clock.set(t(45), 1.493));
    act(() => clock.set(t(45), 1.51));
    expect(seen.slice(-2)).toEqual([expect.closeTo(1.493, 3), expect.closeTo(1.51, 3)]);
    // The playhead itself stays on the frame.
    expect(clock.get().ticks).toBe('45');
  });

  it('notifies only when the time changes', () => {
    const clock = new PlaybackClock(t(0));
    const listener = vi.fn();
    clock.subscribe(listener);
    clock.set(t(0));
    expect(listener).not.toHaveBeenCalled();
    clock.set(t(1));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(clock.get().ticks).toBe('1');
  });

  it('primes silently and notifies on request', () => {
    const clock = new PlaybackClock(t(0));
    const listener = vi.fn();
    clock.subscribe(listener);
    clock.prime(t(5));
    expect(clock.get().ticks).toBe('5');
    expect(listener).not.toHaveBeenCalled();
    clock.notify();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('renders the live time only while live, and the committed time otherwise', () => {
    const clock = new PlaybackClock(t(0));
    const renders = vi.fn();
    const view = (live: boolean) => (
      <LivePlayhead clock={clock} live={live} fallback={t(2)}>
        {(time) => {
          renders(time.ticks);
          return <span data-testid="time">{time.ticks}</span>;
        }}
      </LivePlayhead>
    );
    const { getByTestId, rerender } = render(view(false));
    expect(getByTestId('time').textContent).toBe('2');
    act(() => clock.set(t(9)));
    // Not following the clock while paused: no render for its frames.
    expect(getByTestId('time').textContent).toBe('2');
    rerender(view(true));
    expect(getByTestId('time').textContent).toBe('9');
    act(() => clock.set(t(10)));
    expect(getByTestId('time').textContent).toBe('10');
  });

  it('delivers ticks without rendering while live', () => {
    const clock = new PlaybackClock(t(0));
    const ticks: string[] = [];
    let renders = 0;
    function Probe({ live }: { readonly live: boolean }) {
      renders += 1;
      usePlaybackTicks(clock, live, (time) => ticks.push(time.ticks));
      return null;
    }
    const { rerender } = render(<Probe live={false} />);
    act(() => clock.set(t(1)));
    expect(ticks).toEqual([]);
    rerender(<Probe live />);
    const rendersBefore = renders;
    act(() => clock.set(t(2)));
    act(() => clock.set(t(3)));
    expect(ticks).toEqual(['1', '2', '3']);
    expect(renders).toBe(rendersBefore);
  });
});
