// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createRationalTime } from '@kator/core';
import type { WorkspaceProjectView } from './workspace-store.js';

const mediaPanelProps: unknown[] = [];
vi.mock('./MediaPanel.js', () => ({
  MediaPanel: (props: { onInsertMedia?: unknown; onImport?: unknown }) => {
    mediaPanelProps.push(props.onInsertMedia);
    return null;
  },
}));
// One icon, or one part, drawn exactly once by each area that should sit still during playback.
const draws = { tracks: 0, header: 0, sidebarTabs: 0, transport: 0, inspector: 0 };
const counted = (area: keyof typeof draws) => () => {
  draws[area] += 1;
  return null;
};
vi.mock('../ui/icons.js', async (original) => ({
  ...(await original<typeof import('../ui/icons.js')>()),
  UnlockIcon: counted('tracks'),
  GearIcon: counted('header'),
  TerminalIcon: counted('sidebarTabs'),
  SkipBackIcon: counted('transport'),
}));
vi.mock('./StageSettings.js', () => ({ StageSettings: counted('inspector') }));
const { EditorShell } = await import('./EditorShell.js');

const PROJECT: WorkspaceProjectView = {
  projectId: 'p',
  projectName: 'P',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  media: [],
  tracks: [{ id: 'v1', label: 'v1', kind: 'video', locked: false, muted: false }],
  clips: [
    {
      id: 'c1',
      mediaId: 'm1',
      trackId: 'v1',
      label: 'c1',
      startTime: createRationalTime('0', 30, 1),
      durationTime: createRationalTime('300', 30, 1),
      locked: false,
      missing: false,
    },
  ],
};

afterEach(cleanup);

// A new callback here redraws the whole media panel on every playback frame, which slows playback
// enough to pull video and sound layers apart.
it('keeps the media panel callbacks the same while the playhead moves', () => {
  const submit = vi.fn().mockResolvedValue(undefined);
  render(<EditorShell initialProject={PROJECT} onSubmitEdit={submit} />);
  const before = screen.getByText('00:00:00.000', { selector: '.kator-preview-timecode' });
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(before.textContent).not.toBe('00:00:00.000');
  expect(mediaPanelProps.length).toBeGreaterThan(1);
  expect(mediaPanelProps[0]).toBeTypeOf('function');
  expect(new Set(mediaPanelProps).size).toBe(1);
});

it('redraws only what shows the playhead while it moves', () => {
  render(
    <EditorShell initialProject={PROJECT} onSubmitEdit={vi.fn().mockResolvedValue(undefined)} />,
  );
  const timecode = screen.getByText('00:00:00.000', { selector: '.kator-preview-timecode' });
  for (const area of Object.keys(draws) as (keyof typeof draws)[]) {
    expect(draws[area], area).toBeGreaterThan(0);
    draws[area] = 0;
  }
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(timecode.textContent).not.toBe('00:00:00.000');
  expect(draws).toEqual({ tracks: 0, header: 0, sidebarTabs: 0, transport: 0, inspector: 0 });
});

it('does not redraw the shell, timeline tracks, or inspector on every scrub drag frame', () => {
  const rafQueue: FrameRequestCallback[] = [];
  const origRaf = window.requestAnimationFrame;
  const origCancelRaf = window.cancelAnimationFrame;
  const origElementFromPoint = document.elementFromPoint;
  document.elementFromPoint = () => null;
  window.requestAnimationFrame = (cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  };
  window.cancelAnimationFrame = () => {};
  try {
    const { container } = render(
      <EditorShell initialProject={PROJECT} onSubmitEdit={vi.fn().mockResolvedValue(undefined)} />,
    );
    const ruler = container.querySelector('.kator-timeline-ruler__lane')!;
    const timecode = screen.getByText('00:00:00.000', { selector: '.kator-preview-timecode' });
    ruler.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 800, bottom: 30, width: 800, height: 30 }) as DOMRect;

    // Start scrubbing (one state transition into scrub mode).
    fireEvent.pointerDown(ruler, { button: 0, clientX: 80, pointerId: 1 });
    for (const area of Object.keys(draws) as (keyof typeof draws)[]) {
      draws[area] = 0;
    }
    const mediaDrawsBefore = mediaPanelProps.length;

    // Drag across several frames: only PlaybackClock moves; shell/tracks/inspector/media stay idle.
    for (const x of [160, 260, 380, 500]) {
      fireEvent.pointerMove(ruler, { clientX: x, pointerId: 1 });
      act(() => {
        while (rafQueue.length > 0) rafQueue.shift()!(16);
      });
    }
    expect(timecode.textContent).not.toBe('00:00:00.000');
    expect(draws).toEqual({ tracks: 0, header: 0, sidebarTabs: 0, transport: 0, inspector: 0 });
    expect(mediaPanelProps.length).toBe(mediaDrawsBefore);

    fireEvent.pointerUp(ruler, { clientX: 500, pointerId: 1 });
  } finally {
    window.requestAnimationFrame = origRaf;
    window.cancelAnimationFrame = origCancelRaf;
    document.elementFromPoint = origElementFromPoint;
  }
});
