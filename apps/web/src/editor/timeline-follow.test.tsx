// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlaybackClock } from './playback-clock.js';
import { TimelinePanel, computePlayheadFollowScrollLeft } from './TimelinePanel.js';
import type { WorkspaceProjectView } from './workspace-store.js';

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.getAnimations = vi.fn(() => []);
});

afterEach(() => cleanup());

const t = (frames: number, num = 24, den = 1) => createRationalTime(String(frames), num, den);

function makeProject(durationSeconds: number): WorkspaceProjectView {
  const fpsNumerator = 24;
  const fpsDenominator = 1;
  const totalFrames = Math.round(durationSeconds * fpsNumerator);
  return {
    projectId: 'proj-follow',
    projectName: 'Timeline Follow',
    revision: 'rev-0001',
    fpsNumerator,
    fpsDenominator,
    media: [],
    tracks: [{ id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false }],
    clips: [
      {
        id: 'clip-01',
        mediaId: 'm1',
        trackId: 'v1',
        label: 'Clip 1',
        startTime: t(0, fpsNumerator, fpsDenominator),
        durationTime: t(totalFrames, fpsNumerator, fpsDenominator),
        sourceIn: t(0, fpsNumerator, fpsDenominator),
        sourceOut: t(totalFrames, fpsNumerator, fpsDenominator),
        sourceDuration: t(totalFrames, fpsNumerator, fpsDenominator),
        lockedProperties: [],
        locked: false,
        missing: false,
      },
    ],
  };
}

const project = makeProject(120);
const zoom = 48;
// Canvas x = sticky track headers (136) + lane lead (12) + seconds * zoom.
const canvasX = (seconds: number) => 136 + 12 + seconds * zoom;

function renderTimeline(playheadFrames: number, playbackClock?: PlaybackClock) {
  const handlers = {
    onZoomStep: vi.fn(),
    onZoomChange: vi.fn(),
    onZoomReset: vi.fn(),
    onSeekTime: vi.fn(),
    onSelectClip: vi.fn(),
  };
  const view = render(
    <TimelinePanel
      project={project}
      zoomPxPerSecond={zoom}
      playhead={t(playheadFrames)}
      playbackClock={playbackClock}
      isPlaying={Boolean(playbackClock)}
      selectedClipIds={[]}
      {...handlers}
    />,
  );
  const body = view.container.querySelector('.kator-timeline-body') as HTMLDivElement;
  Object.defineProperty(body, 'clientWidth', { configurable: true, value: 600 });
  Object.defineProperty(body, 'scrollWidth', { configurable: true, value: 4000 });
  return { ...view, body, handlers };
}

function rerenderAt(
  view: ReturnType<typeof renderTimeline>,
  playheadFrames: number,
  playbackClock?: PlaybackClock,
) {
  view.rerender(
    <TimelinePanel
      project={project}
      zoomPxPerSecond={zoom}
      playhead={t(playheadFrames)}
      playbackClock={playbackClock}
      isPlaying={Boolean(playbackClock)}
      selectedClipIds={[]}
      {...view.handlers}
    />,
  );
}

describe('computePlayheadFollowScrollLeft', () => {
  const base = { clientWidth: 600, scrollWidth: 4000, stickyLeftPx: 136, marginPx: 24 };

  it('does nothing without measured horizontal overflow or when the playhead is visible', () => {
    expect(
      computePlayheadFollowScrollLeft({
        ...base,
        scrollWidth: 600,
        scrollLeft: 0,
        playheadX: 3000,
      }),
    ).toBe(0);
    expect(
      computePlayheadFollowScrollLeft({ ...base, clientWidth: 0, scrollLeft: 0, playheadX: 3000 }),
    ).toBe(0);
    expect(computePlayheadFollowScrollLeft({ ...base, scrollLeft: 200, playheadX: 500 })).toBe(200);
  });

  it('scrolls just enough to keep the playhead clear of both edges and clamps to the canvas', () => {
    // Right edge: pin 24 px inside the viewport.
    expect(computePlayheadFollowScrollLeft({ ...base, scrollLeft: 0, playheadX: 900 })).toBe(324);
    // Still visible after that scroll: unchanged.
    expect(computePlayheadFollowScrollLeft({ ...base, scrollLeft: 324, playheadX: 900 })).toBe(324);
    // Left edge: pin 24 px after the sticky headers.
    expect(computePlayheadFollowScrollLeft({ ...base, scrollLeft: 1000, playheadX: 800 })).toBe(
      640,
    );
    // Never beyond the maximum horizontal scroll.
    expect(computePlayheadFollowScrollLeft({ ...base, scrollLeft: 0, playheadX: 5908 })).toBe(3400);
  });
});

describe('TimelinePanel horizontal playhead follow', () => {
  it('scrolls the timeline when a seek or step moves the playhead out of view', () => {
    const view = renderTimeline(0);
    expect(view.body.scrollLeft).toBe(0);

    // 30 s -> canvas x 1588, beyond the 600 px viewport.
    rerenderAt(view, 30 * 24);
    expect(view.body.scrollLeft).toBe(canvasX(30) - 600 + 24);

    // 5 s is behind the visible time area after that scroll.
    rerenderAt(view, 5 * 24);
    expect(view.body.scrollLeft).toBe(canvasX(5) - 136 - 24);

    // A nearby playhead does not steal the user's scroll position.
    const before = view.body.scrollLeft;
    rerenderAt(view, 6 * 24);
    expect(view.body.scrollLeft).toBe(before);
  });

  it('follows the playback clock on every tick without a React render', () => {
    const clock = new PlaybackClock(t(0));
    const view = renderTimeline(0, clock);
    expect(view.body.scrollLeft).toBe(0);

    act(() => {
      clock.set(t(30 * 24));
    });
    expect(view.body.scrollLeft).toBe(canvasX(30) - 600 + 24);

    act(() => {
      clock.set(t(5 * 24));
    });
    expect(view.body.scrollLeft).toBe(canvasX(5) - 136 - 24);
  });

  it('follows the playhead even when the body was measured after mount', () => {
    const clock = new PlaybackClock(t(0));
    const view = renderTimeline(0, clock);
    Object.defineProperty(view.body, 'clientWidth', { configurable: true, value: 600 });
    Object.defineProperty(view.body, 'scrollWidth', { configurable: true, value: 4000 });

    act(() => {
      clock.set(t(40 * 24));
    });
    expect(view.body.scrollLeft).toBe(canvasX(40) - 600 + 24);
  });
});
