// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIRST_FRAME_WAIT_MS, hideUntilFrame } from './first-frame.js';

/** A video whose frames the test presents. */
function fakeVideo() {
  const video = document.createElement('video');
  let waiting: ((now: number, meta: { mediaTime: number }) => void) | null = null;
  let seeking = false;
  Object.defineProperty(video, 'seeking', { get: () => seeking });
  Object.assign(video, {
    requestVideoFrameCallback: (callback: typeof waiting) => {
      waiting = callback;
      return 1;
    },
    cancelVideoFrameCallback: () => {
      waiting = null;
    },
  });
  return {
    video,
    present(mediaTime: number) {
      const callback = waiting;
      waiting = null;
      callback?.(0, { mediaTime });
    },
    seek(on: boolean) {
      seeking = on;
      video.dispatchEvent(new Event(on ? 'seeking' : 'seeked'));
    },
    isHidden: () => video.dataset.firstFrame !== undefined,
    isWatched: () => waiting !== null,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a video that just got its file', () => {
  it('is not seen until the wanted frame is there', () => {
    const fake = fakeVideo();
    hideUntilFrame(
      fake.video,
      () => 0.05,
      () => 0.04,
    );
    expect(fake.isHidden()).toBe(true);
    // The first frame, although the wanted one is the next.
    fake.present(0);
    expect(fake.isHidden()).toBe(true);
    fake.present(0.04);
    expect(fake.isHidden()).toBe(false);
    expect(fake.isWatched()).toBe(false);
  });

  it('is seen at once at its start, and follows a place that changes meanwhile', () => {
    const start = fakeVideo();
    hideUntilFrame(start.video, () => 0);
    start.present(0);
    expect(start.isHidden()).toBe(false);

    const moved = fakeVideo();
    let wanted = 3;
    hideUntilFrame(moved.video, () => wanted);
    wanted = 7;
    moved.present(3);
    expect(moved.isHidden()).toBe(true);
    moved.present(7);
    expect(moved.isHidden()).toBe(false);
  });

  it('does not stay hidden when the browser reports another frame, or none', () => {
    const fake = fakeVideo();
    hideUntilFrame(fake.video, () => 5);
    fake.video.dispatchEvent(new Event('loadeddata'));
    fake.seek(true);
    vi.advanceTimersByTime(FIRST_FRAME_WAIT_MS * 4);
    // Still on its way: what is there now would be the wrong picture.
    expect(fake.isHidden()).toBe(true);
    fake.seek(false);
    fake.present(4.2);
    vi.advanceTimersByTime(FIRST_FRAME_WAIT_MS - 1);
    expect(fake.isHidden()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(fake.isHidden()).toBe(false);
  });

  it('is shown when it fails, when it gets another file, and in browsers that report no frames', () => {
    const failed = fakeVideo();
    hideUntilFrame(failed.video, () => 5);
    failed.video.dispatchEvent(new Event('error'));
    expect(failed.isHidden()).toBe(false);

    const replaced = fakeVideo();
    hideUntilFrame(replaced.video, () => 5)();
    expect([replaced.isHidden(), replaced.isWatched()]).toEqual([false, false]);
    replaced.video.dispatchEvent(new Event('seeked'));
    expect(vi.getTimerCount()).toBe(0);

    const plain = document.createElement('video');
    hideUntilFrame(plain, () => 5)();
    expect(plain.dataset.firstFrame).toBeUndefined();
  });

  it('reveals a seeked frame during continuous scrubbing even after wanted moves ahead', () => {
    const fake = fakeVideo();
    let wanted = 5;
    hideUntilFrame(
      fake.video,
      () => wanted,
      () => 0.04,
      () => true,
    );
    expect(fake.isHidden()).toBe(true);
    // Initial frame 0 before any seek stays hidden.
    fake.present(0);
    expect(fake.isHidden()).toBe(true);
    // Browser finishes seeking to 5s, while the scrub pointer has already moved on to 5.4s.
    fake.video.currentTime = 5;
    wanted = 5.4;
    fake.seek(false);
    fake.present(5);
    expect(fake.isHidden()).toBe(false);
    expect(fake.isWatched()).toBe(false);
  });
});
