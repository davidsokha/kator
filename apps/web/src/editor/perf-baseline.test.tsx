// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PreviewMonitor, type PreviewMonitorProps } from './PreviewMonitor.js';
import { TimelinePanel } from './TimelinePanel.js';
import type { WorkspaceProjectView } from './workspace-store.js';

/**
 * Gate 6 / Track A (PERF-01) deterministic preview seek & lifecycle harness.
 *
 * Exercises PreviewMonitor under seeded random seeks (intra-clip, same-asset discontinuity,
 * cross-asset switches), continuous drag bursts with in-flight seeks, and project open/close
 * cycles. Captures baseline metrics (video element mounts, preload="auto" count, currentTime
 * writes, teardown calls) so Track B1 can be compared directly against the pinned b1defdc base.
 */

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MULTI_CLIP_PROJECT: WorkspaceProjectView = {
  projectId: 'perf-proj',
  projectName: 'PERF-01 Baseline Fixture',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  media: [
    {
      id: 'm1',
      name: 'clip-1.mp4',
      kind: 'video',
      durationSeconds: 10,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
      previewUrl: 'http://127.0.0.1:4173/api/projects/perf-proj/media/m1?grant=g1',
    },
    {
      id: 'm2',
      name: 'clip-2.mp4',
      kind: 'video',
      durationSeconds: 10,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
      previewUrl: 'http://127.0.0.1:4173/api/projects/perf-proj/media/m2?grant=g2',
    },
    {
      id: 'm3',
      name: 'clip-3.mp4',
      kind: 'video',
      durationSeconds: 10,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
      previewUrl: 'http://127.0.0.1:4173/api/projects/perf-proj/media/m3?grant=g3',
    },
  ],
  tracks: [{ id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false }],
  clips: [
    {
      id: 'c1',
      mediaId: 'm1',
      trackId: 'v1',
      label: 'clip-1a',
      startTime: createRationalTime('0', 30, 1),
      durationTime: createRationalTime('300', 30, 1),
      locked: false,
      missing: false,
    },
    {
      id: 'c2',
      mediaId: 'm2',
      trackId: 'v1',
      label: 'clip-2',
      startTime: createRationalTime('300', 30, 1),
      durationTime: createRationalTime('300', 30, 1),
      locked: false,
      missing: false,
    },
    {
      id: 'c3',
      mediaId: 'm3',
      trackId: 'v1',
      label: 'clip-3',
      startTime: createRationalTime('600', 30, 1),
      durationTime: createRationalTime('300', 30, 1),
      locked: false,
      missing: false,
    },
  ],
};

function makeProps(overrides: Partial<PreviewMonitorProps> = {}): PreviewMonitorProps {
  return {
    project: MULTI_CLIP_PROJECT,
    playhead: createRationalTime('0', 30, 1),
    projectDuration: createRationalTime('900', 30, 1),
    isPlaying: false,
    zoom: 'fit',
    seekVersion: 0,
    onTogglePlay: vi.fn(),
    onStepFrames: vi.fn(),
    onSeekTime: vi.fn(),
    onJumpStart: vi.fn(),
    onJumpEnd: vi.fn(),
    onZoomChange: vi.fn(),
    onPlaybackStop: vi.fn(),
    ...overrides,
  };
}

beforeAll(() => {
  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: () => Promise.resolve(),
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'pause', {
    configurable: true,
    value: () => undefined,
  });
});

afterEach(() => cleanup());

describe('Gate 6 / PERF-01 deterministic preview harness', () => {
  it('measures baseline video mounts, preload="auto" elements, and seek writes across 500 seeded seeks', () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 404 }));
    const rand = mulberry32(0x6a70_0001);
    const seenVideos = new Set<HTMLVideoElement>();
    let currentTimeWrites = 0;
    let loadCalls = 0;

    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {
      loadCalls += 1;
    });

    const props = makeProps();
    const { container, rerender } = render(<PreviewMonitor {...props} />);

    const instrumentVideos = () => {
      const videos = container.querySelectorAll('video');
      for (const video of videos) {
        if (seenVideos.has(video)) continue;
        seenVideos.add(video);
        let currentTimeValue = 0;
        Object.defineProperty(video, 'readyState', { configurable: true, value: 4 });
        Object.defineProperty(video, 'duration', { configurable: true, value: 10 });
        Object.defineProperty(video, 'seeking', {
          configurable: true,
          writable: true,
          value: false,
        });
        Object.defineProperty(video, 'currentTime', {
          configurable: true,
          get: () => currentTimeValue,
          set: (next: number) => {
            currentTimeWrites += 1;
            currentTimeValue = next;
          },
        });
      }
    };

    instrumentVideos();
    let maxConcurrentVideos = container.querySelectorAll('video').length;
    let maxPreloadAutoVideos = container.querySelectorAll('video[preload="auto"]').length;

    const totalSeeks = 500;
    for (let i = 1; i <= totalSeeks; i += 1) {
      const frame = Math.floor(rand() * 899);
      rerender(
        <PreviewMonitor
          {...props}
          playhead={createRationalTime(String(frame), 30, 1)}
          seekVersion={i}
        />,
      );
      instrumentVideos();
      maxConcurrentVideos = Math.max(
        maxConcurrentVideos,
        container.querySelectorAll('video').length,
      );
      maxPreloadAutoVideos = Math.max(
        maxPreloadAutoVideos,
        container.querySelectorAll('video[preload="auto"]').length,
      );
    }

    loadSpy.mockRestore();
    fetchSpy.mockRestore();

    // Track B1 (PERF-02) invariants on low profile:
    // - Completes 500 seeded seeks without throwing.
    // - At most 1 concurrent <video> element (no speculative next-video preload).
    // - Zero preload="auto" video elements (uses preload="metadata").
    // - Explicit teardown (load()) runs on source switches.
    expect(seenVideos.size).toBeGreaterThan(0);
    expect(currentTimeWrites).toBeGreaterThan(0);
    expect(maxConcurrentVideos).toBe(1);
    expect(maxPreloadAutoVideos).toBe(0);
    expect(loadCalls).toBeGreaterThan(0);
  }, 15_000);

  it('converges to the latest target after a 200-step continuous drag burst with in-flight seeks', () => {
    const props = makeProps();
    const { container, rerender } = render(<PreviewMonitor {...props} />);
    const video = container.querySelector(
      'video:not([data-preview-preload="next"])',
    ) as HTMLVideoElement;
    expect(video).toBeTruthy();

    let currentTimeValue = 0;
    let seekingValue = false;
    let writes = 0;
    Object.defineProperty(video, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(video, 'duration', { configurable: true, value: 10 });
    Object.defineProperty(video, 'seeking', {
      configurable: true,
      get: () => seekingValue,
      set: (v: boolean) => {
        seekingValue = v;
      },
    });
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      get: () => currentTimeValue,
      set: (next: number) => {
        writes += 1;
        currentTimeValue = next;
        seekingValue = true;
      },
    });

    // Simulate 200 rapid intra-clip drag updates while decoder is busy seeking.
    for (let i = 1; i <= 200; i += 1) {
      const frame = Math.min(299, i);
      rerender(
        <PreviewMonitor
          {...props}
          playhead={createRationalTime(String(frame), 30, 1)}
          seekVersion={i}
        />,
      );
    }

    // Complete in-flight seek; queued latest target must be applied.
    seekingValue = false;
    fireEvent(video, new Event('seeked'));

    const expectedFinalSec = 200 / 30;
    expect(Math.abs(currentTimeValue - expectedFinalSec)).toBeLessThan(0.05);
    // Coalescing should keep actual writes far below 200.
    expect(writes).toBeLessThan(10);
  });

  it('accepts loadedmetadata and seeked callbacks immediately after switching source URLs', () => {
    const props = makeProps();
    const { container, rerender } = render(<PreviewMonitor {...props} />);

    // Switch playhead from clip-1 (m1, frames 0..299) to clip-2 (m2, frames 300..599) at frame 390 (3.0s into clip-2).
    rerender(
      <PreviewMonitor {...props} playhead={createRationalTime('390', 30, 1)} seekVersion={1} />,
    );

    const video2 = container.querySelector('video') as HTMLVideoElement;
    expect(video2).toBeTruthy();
    expect(video2.getAttribute('src')).toContain('/media/m2');

    let currentTimeValue = 0;
    let seekingValue = false;
    Object.defineProperty(video2, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(video2, 'duration', { configurable: true, value: 10 });
    Object.defineProperty(video2, 'seeking', {
      configurable: true,
      get: () => seekingValue,
      set: (v: boolean) => {
        seekingValue = v;
      },
    });
    Object.defineProperty(video2, 'currentTime', {
      configurable: true,
      get: () => currentTimeValue,
      set: (next: number) => {
        currentTimeValue = next;
        seekingValue = true;
      },
    });

    // loadedmetadata on the newly mounted source must NOT be rejected as stale.
    fireEvent(video2, new Event('loadedmetadata'));
    expect(Math.abs(currentTimeValue - 3.0)).toBeLessThan(0.05);

    // Queue a newer target while seeking, then fire seeked; it must also be accepted.
    rerender(
      <PreviewMonitor {...props} playhead={createRationalTime('450', 30, 1)} seekVersion={2} />,
    );
    seekingValue = false;
    fireEvent(video2, new Event('seeked'));
    expect(Math.abs(currentTimeValue - 5.0)).toBeLessThan(0.05);
  });

  it('does not micro-seek <audio> during normal playback ticks after an explicit seek', () => {
    const audioProject: WorkspaceProjectView = {
      ...MULTI_CLIP_PROJECT,
      media: [
        ...MULTI_CLIP_PROJECT.media,
        {
          id: 'a1',
          name: 'music.wav',
          kind: 'audio',
          durationSeconds: 30,
          timebaseNumerator: 30,
          timebaseDenominator: 1,
          status: 'ready',
          previewUrl: 'http://127.0.0.1:4173/api/projects/perf-proj/media/a1?grant=ga1',
        },
      ],
      tracks: [
        ...MULTI_CLIP_PROJECT.tracks,
        { id: 't-a1', label: 'A1', kind: 'audio', locked: false, muted: false },
      ],
      clips: [
        ...MULTI_CLIP_PROJECT.clips,
        {
          id: 'ca1',
          mediaId: 'a1',
          trackId: 't-a1',
          label: 'music',
          startTime: createRationalTime('0', 30, 1),
          durationTime: createRationalTime('900', 30, 1),
          locked: false,
          missing: false,
        },
      ],
    };

    const props = makeProps({ project: audioProject, isPlaying: false, seekVersion: 0 });
    const { container, rerender } = render(<PreviewMonitor {...props} />);
    const audio = container.querySelector('audio') as HTMLAudioElement;
    expect(audio).toBeTruthy();

    let audioTime = 0;
    let audioWrites = 0;
    Object.defineProperty(audio, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(audio, 'duration', { configurable: true, value: 30 });
    Object.defineProperty(audio, 'currentTime', {
      configurable: true,
      get: () => audioTime,
      set: (next: number) => {
        audioWrites += 1;
        audioTime = next;
      },
    });

    // Perform one explicit user seek while paused.
    rerender(
      <PreviewMonitor
        {...props}
        playhead={createRationalTime('60', 30, 1)}
        seekVersion={1}
        seekIntent="commit"
      />,
    );
    expect(audioWrites).toBe(1);

    // Start playback and advance playhead across 5 playback ticks without changing seekVersion.
    audioWrites = 0;
    for (let f = 63; f <= 75; f += 3) {
      rerender(
        <PreviewMonitor
          {...props}
          isPlaying={true}
          playhead={createRationalTime(String(f), 30, 1)}
          seekVersion={1}
          seekIntent="commit"
        />,
      );
    }
    expect(audioWrites).toBe(0);
  });

  it('emits scrub intent during timeline ruler drag and commit intent on pointer release', () => {
    const onSeekTime = vi.fn();
    const { container } = render(
      <TimelinePanel
        project={MULTI_CLIP_PROJECT}
        playhead={createRationalTime('0', 30, 1)}
        selectedClipIds={[]}
        zoomPxPerSecond={40}
        onSelectClip={vi.fn()}
        onSeekTime={onSeekTime}
        onZoomChange={vi.fn()}
        onZoomStep={vi.fn()}
        onZoomReset={vi.fn()}
      />,
    );

    const ruler = container.querySelector('.kator-timeline-ruler__lane') as HTMLDivElement;
    expect(ruler).toBeTruthy();
    vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 1200,
      bottom: 30,
      width: 1200,
      height: 30,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(ruler, { button: 0, clientX: 100, pointerId: 1 });
    expect(onSeekTime).toHaveBeenLastCalledWith(expect.anything(), 'scrub');

    fireEvent.pointerMove(ruler, { clientX: 220, pointerId: 1 });
    fireEvent.pointerUp(ruler, { clientX: 220, pointerId: 1 });
    expect(onSeekTime).toHaveBeenLastCalledWith(expect.anything(), 'commit');
  });

  it('survives 10 project open/close cycles without errors', () => {
    const props = makeProps();
    const { rerender } = render(<PreviewMonitor {...props} />);
    for (let i = 0; i < 10; i += 1) {
      rerender(<PreviewMonitor {...props} project={null} />);
      rerender(<PreviewMonitor {...props} project={MULTI_CLIP_PROJECT} />);
    }
    expect(true).toBe(true);
  });
});
