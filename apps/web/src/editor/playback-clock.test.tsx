// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRationalTime } from '@kator/core';
import { LivePlayhead, PlaybackClock, usePlaybackTicks } from './playback-clock.js';

const t = (frames: number) => createRationalTime(frames, 30, 1);

afterEach(() => cleanup());

describe('PlaybackClock', () => {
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
