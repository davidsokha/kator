import { describe, expect, it } from 'vitest';
import { resolvePlaybackTarget, syncPlayingFollowerDrift } from './PreviewLayers.js';

const untrimmedClip = {
  clipStartSeconds: 0,
  clipDurationSeconds: 2,
  sourceInSeconds: 0,
} as const;

describe('resolvePlaybackTarget', () => {
  it('keeps the captured offset when no live master clock is available', () => {
    expect(
      resolvePlaybackTarget({
        capturedOffsetSeconds: 0.48,
        liveTimelineSeconds: null,
        ...untrimmedClip,
      }),
    ).toBe(0.48);
  });

  it('keeps the captured offset when the live position is not finite', () => {
    expect(
      resolvePlaybackTarget({
        capturedOffsetSeconds: 0.48,
        liveTimelineSeconds: Number.NaN,
        ...untrimmedClip,
      }),
    ).toBe(0.48);
  });

  it('maps the live master position onto the clip-relative offset', () => {
    // Captured before a 133.5 ms frame, decided while the master had reached 0.613440 s.
    expect(
      resolvePlaybackTarget({
        capturedOffsetSeconds: 0.48,
        liveTimelineSeconds: 0.61344,
        ...untrimmedClip,
      }),
    ).toBeCloseTo(0.61344, 6);
  });

  it('preserves clip-relative timing for a trimmed clip that starts later on the timeline', () => {
    expect(
      resolvePlaybackTarget({
        capturedOffsetSeconds: 7,
        liveTimelineSeconds: 12,
        clipStartSeconds: 10,
        clipDurationSeconds: 4,
        sourceInSeconds: 5,
      }),
    ).toBe(7);
  });

  it('clamps to the clip end instead of running past it', () => {
    expect(
      resolvePlaybackTarget({
        capturedOffsetSeconds: 1.9,
        liveTimelineSeconds: 2.5,
        ...untrimmedClip,
      }),
    ).toBe(2);
  });

  it('keeps the captured offset when the live position is before the clip', () => {
    expect(
      resolvePlaybackTarget({
        capturedOffsetSeconds: 0.1,
        liveTimelineSeconds: 9.5,
        clipStartSeconds: 10,
        clipDurationSeconds: 4,
        sourceInSeconds: 5,
      }),
    ).toBe(0.1);
  });
});

describe('stale-target correction regression', () => {
  // The controlled 133.5 ms delay reproduced this decision: the captured target was 0.480 s,
  // the live master was at 0.613440 s and the follower at 0.579444 s (33.996 ms behind).
  const staleCapturedTarget = 0.48;
  const liveMasterTimeline = 0.61344;
  const followerTime = 0.579444;

  it('slows a follower that is already behind the master when the stale target decides', () => {
    const follower = {
      currentTime: followerTime,
      playbackRate: 1.25,
    } as unknown as HTMLAudioElement;
    syncPlayingFollowerDrift(follower, staleCapturedTarget, 5000, { current: -Infinity });
    expect(follower.playbackRate).toBe(0.8);
  });

  it('keeps the follower catching up when the live master clock decides', () => {
    const follower = {
      currentTime: followerTime,
      playbackRate: 1.25,
    } as unknown as HTMLAudioElement;
    const liveTarget = resolvePlaybackTarget({
      capturedOffsetSeconds: staleCapturedTarget,
      liveTimelineSeconds: liveMasterTimeline,
      ...untrimmedClip,
    });
    syncPlayingFollowerDrift(follower, liveTarget, 5000, { current: -Infinity });
    expect(follower.playbackRate).toBe(1.25);
  });

  it('still corrects a live deficit beyond the resync threshold', () => {
    const follower = {
      currentTime: 0.5,
      playbackRate: 1,
    } as unknown as HTMLAudioElement;
    const liveTarget = resolvePlaybackTarget({
      capturedOffsetSeconds: staleCapturedTarget,
      liveTimelineSeconds: liveMasterTimeline,
      ...untrimmedClip,
    });
    syncPlayingFollowerDrift(follower, liveTarget, 5000, { current: -Infinity });
    expect(follower.playbackRate).toBe(1.25);
  });
});
