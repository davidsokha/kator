// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeBrowserVideoSeekTarget,
  PreviewSeekScheduler,
  teardownMediaElement,
} from './preview-seek-scheduler.js';

function createMockVideo(initial: { readyState?: number; duration?: number } = {}) {
  const video = document.createElement('video');
  let currentTime = 0;
  let seeking = false;
  const writes: number[] = [];

  Object.defineProperty(video, 'readyState', {
    configurable: true,
    writable: true,
    value: initial.readyState ?? 4,
  });
  Object.defineProperty(video, 'duration', {
    configurable: true,
    writable: true,
    value: initial.duration ?? 10,
  });
  Object.defineProperty(video, 'seeking', {
    configurable: true,
    get: () => seeking,
    set: (v: boolean) => {
      seeking = v;
    },
  });
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get: () => currentTime,
    set: (next: number) => {
      writes.push(next);
      currentTime = next;
      seeking = true;
    },
  });

  return {
    video,
    writes,
    completeSeek: () => {
      seeking = false;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('PreviewSeekScheduler', () => {
  it('enforces one in-flight seek and replaces pending target with the latest request', () => {
    const scheduler = new PreviewSeekScheduler({ dragIntervalMs: 0 });
    const { video, writes, completeSeek } = createMockVideo();
    const gen = scheduler.setSource('/clip-1.mp4');

    expect(scheduler.requestSeek(video, 1.0)).toBe(true);
    expect(scheduler.inFlight).toBe(true);
    expect(writes).toEqual([1.001]);

    // While in-flight, multiple targets replace pendingTarget without extra writes.
    expect(scheduler.requestSeek(video, 2.0)).toBe(false);
    expect(scheduler.requestSeek(video, 3.5)).toBe(false);
    expect(scheduler.requestSeek(video, 5.25)).toBe(false);
    expect(writes).toEqual([1.001]);
    expect(scheduler.pendingTarget).toBeCloseTo(5.25);

    completeSeek();
    expect(scheduler.onSeeked(video, gen)).toBe(true);
    expect(writes).toEqual([1.001, 5.251]);
  });

  it('ignores stale onSeeked and onLoadedMetadata callbacks after source switches', () => {
    const scheduler = new PreviewSeekScheduler({ dragIntervalMs: 0 });
    const { video, writes, completeSeek } = createMockVideo();

    const gen1 = scheduler.setSource('/clip-1.mp4');
    scheduler.requestSeek(video, 2.0);
    scheduler.requestSeek(video, 4.0);

    const gen2 = scheduler.setSource('/clip-2.mp4');
    expect(gen2).toBeGreaterThan(gen1);
    expect(scheduler.inFlight).toBe(false);
    expect(scheduler.pendingTarget).toBeNull();

    completeSeek();
    expect(scheduler.onSeeked(video, gen1)).toBe(false);
    expect(scheduler.onLoadedMetadata(video, 1.0, gen1)).toBe(false);
    expect(writes).toEqual([2.001]);
  });

  it('recovers from a stuck seek after timeout and flushes the latest pending target', () => {
    vi.useFakeTimers();
    const scheduler = new PreviewSeekScheduler({ dragIntervalMs: 0, seekTimeoutMs: 500 });
    const { video, writes } = createMockVideo();
    scheduler.setSource('/clip-1.mp4');

    scheduler.requestSeek(video, 1.0);
    scheduler.requestSeek(video, 6.0);
    expect(writes).toEqual([1.001]);

    vi.advanceTimersByTime(500);
    expect(writes).toEqual([1.001, 6.001]);
  });

  it('enforces 66 ms scrub cadence even when seeked completes quickly, and flushes immediately on commit', () => {
    vi.useFakeTimers();
    let nowMs = 1000;
    const scheduler = new PreviewSeekScheduler({
      dragIntervalMs: 66,
      now: () => nowMs,
    });
    const { video, writes, completeSeek } = createMockVideo();
    const gen = scheduler.setSource('/clip-1.mp4');

    // Initial scrub dispatches immediately at t=1000.
    expect(scheduler.requestSeek(video, 1.0, { intent: 'scrub' })).toBe(true);
    expect(writes).toEqual([1.001]);

    // A newer scrub target arrives while in-flight, then seeked finishes quickly at t=1005 (5ms later).
    nowMs = 1005;
    scheduler.requestSeek(video, 2.5, { intent: 'scrub' });
    completeSeek();
    expect(scheduler.onSeeked(video, gen)).toBe(false);
    // Must NOT bypass the 66 ms interval!
    expect(writes).toEqual([1.001]);

    // Advancing past the remaining 61 ms dispatches the pending scrub target.
    nowMs = 1066;
    vi.advanceTimersByTime(61);
    expect(writes).toEqual([1.001, 2.501]);

    // Complete seek at t=1070, then pointer release ('commit') at t=1075 must flush immediately.
    nowMs = 1070;
    completeSeek();
    scheduler.onSeeked(video, gen);
    nowMs = 1075;
    expect(scheduler.requestSeek(video, 4.0, { intent: 'commit' })).toBe(true);
    expect(writes).toEqual([1.001, 2.501, 4.001]);
  });

  it('teardownMediaElement pauses, removes src and child sources, and calls load()', () => {
    const video = document.createElement('video');
    video.setAttribute('src', '/clip-1.mp4');
    const source = document.createElement('source');
    source.setAttribute('src', '/clip-1.mp4');
    video.appendChild(source);

    const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => undefined);
    const loadSpy = vi.spyOn(video, 'load').mockImplementation(() => undefined);

    teardownMediaElement(video);

    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(video.hasAttribute('src')).toBe(false);
    expect(video.querySelectorAll('source').length).toBe(0);
    expect(loadSpy).toHaveBeenCalledTimes(1);
  });

  it('applies bounded +1 ms boundary offset once at dispatch without EOF overshoot or cumulative drift', () => {
    const { video } = createMockVideo({ duration: 10 });
    expect(computeBrowserVideoSeekTarget(video, 0)).toBe(0);
    expect(computeBrowserVideoSeekTarget(video, 8.36)).toBeCloseTo(8.361, 6);
    expect(computeBrowserVideoSeekTarget(video, 9.999)).toBeCloseTo(9.999, 6);
    expect(computeBrowserVideoSeekTarget(video, 10.5)).toBeCloseTo(9.999, 6);
  });

  it('does not let 15 ms deduplication suppress a commit seek when currentTime sits 1 us below target', () => {
    const scheduler = new PreviewSeekScheduler({ dragIntervalMs: 0 });
    const { video, writes, completeSeek } = createMockVideo({ duration: 10 });
    const gen = scheduler.setSource('/clip-2.mp4');

    // Simulate browser settling 1 us below 8.360 before scheduler dispatched 8.360.
    video.currentTime = 8.359999;
    completeSeek();
    writes.length = 0;
    expect(scheduler.requestSeek(video, 8.36, { intent: 'commit' })).toBe(true);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toBeCloseTo(8.361, 6);

    completeSeek();
    scheduler.onSeeked(video, gen);

    // Subsequent identical commit after 8.361 is already dispatched is deduplicated.
    expect(scheduler.requestSeek(video, 8.36, { intent: 'commit' })).toBe(false);
    expect(writes).toHaveLength(1);
  });
});
