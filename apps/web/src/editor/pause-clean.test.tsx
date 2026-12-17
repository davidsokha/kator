// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import type { RationalTime } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackClock } from './playback-clock.js';
import type { WorkspaceProjectView } from './workspace-store.js';

interface PreviewRender {
  readonly playhead: RationalTime;
  readonly playbackClock: PlaybackClock | undefined;
  readonly isPlaying: boolean;
}

const previewRenders: PreviewRender[] = [];

vi.mock('./PreviewMonitor.js', () => ({
  PreviewMonitor: (props: {
    readonly playhead: RationalTime;
    readonly playbackClock?: PlaybackClock | undefined;
    readonly isPlaying: boolean;
  }) => {
    previewRenders.push({
      playhead: props.playhead,
      playbackClock: props.playbackClock,
      isPlaying: props.isPlaying,
    });
    return null;
  },
}));

const { EditorShell } = await import('./EditorShell.js');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  previewRenders.length = 0;
});

const PROJECT: WorkspaceProjectView = {
  projectId: 'proj-pause',
  projectName: 'Pause Cleanly',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  media: [
    {
      id: 'm1',
      name: 'clip.mp4',
      kind: 'video',
      durationSeconds: 6,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
    },
  ],
  tracks: [{ id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false }],
  clips: [
    {
      id: 'c1',
      mediaId: 'm1',
      trackId: 'v1',
      label: 'Clip',
      startTime: createRationalTime('0', 30, 1),
      durationTime: createRationalTime('180', 30, 1),
      locked: false,
      missing: false,
    },
  ],
};

const space = { key: ' ', code: 'Space' };

describe('clean pause', () => {
  it('renders the live clock position on the very first pause render, not the stale committed playhead', () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    let nextRaf = 1;
    const rafs = new Map<number, FrameRequestCallback>();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      const id = nextRaf;
      nextRaf += 1;
      rafs.set(id, callback);
      return id;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafs.delete(id);
    });
    const runFrame = (time: number) => {
      const callbacks = [...rafs.values()];
      rafs.clear();
      for (const callback of callbacks) callback(time);
    };

    render(<EditorShell initialProject={PROJECT} connected />);
    fireEvent.keyDown(document.body, space);
    const playing = previewRenders.at(-1)!;
    expect(playing.isPlaying).toBe(true);
    const clock = playing.playbackClock!;

    // The wall-clock loop advances the playhead without committing editor state.
    for (let tick = 1; tick <= 10; tick += 1) {
      now = 1000 + tick * 100;
      act(() => runFrame(now));
    }
    const liveTicks = clock.get().ticks;
    expect(liveTicks).not.toBe('0');

    previewRenders.length = 0;
    fireEvent.keyDown(document.body, space);
    const paused = previewRenders.filter((entry) => !entry.isPlaying);
    expect(paused.length).toBeGreaterThan(0);
    // Every stop render, including the first, shows the frame playback reached.
    expect(paused.map((entry) => entry.playhead.ticks)).toEqual(paused.map(() => liveTicks));
    // A later step starts from the committed pause position, not where playback began.
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(previewRenders.at(-1)!.playhead.ticks).toBe(String(Number(liveTicks) + 1));
  });
});
