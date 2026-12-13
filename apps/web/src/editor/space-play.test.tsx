// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EditorShell } from './EditorShell.js';
import { isPlayPauseKey, isTextEntryTarget } from './shortcuts.js';
import type { WorkspaceProjectView } from './workspace-store.js';

beforeAll(() => {
  if (typeof document.elementFromPoint !== 'function') {
    document.elementFromPoint = () => null;
  }
});

afterEach(() => cleanup());

const PROJECT: WorkspaceProjectView = {
  projectId: 'proj-1',
  projectName: 'Harbour Cut',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  media: [
    {
      id: 'm1',
      name: 'intro.mp4',
      kind: 'video',
      durationSeconds: 6,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
    },
  ],
  tracks: [{ id: 'v1', label: 'V1 Video', kind: 'video', locked: false, muted: false }],
  clips: [
    {
      id: 'c1',
      mediaId: 'm1',
      trackId: 'v1',
      label: 'Intro Clip',
      startTime: createRationalTime('0', 30, 1),
      durationTime: createRationalTime('180', 30, 1),
      locked: false,
      missing: false,
    },
  ],
};

const space = { key: ' ', code: 'Space' };

function playButton() {
  return screen.getByRole('button', { name: /^(Play|Pause) preview$/ });
}

describe('Space plays and pauses from anywhere but text fields', () => {
  it('toggles playback while a toolbar button has focus, without pressing that button', () => {
    const onSubmitEdit = vi.fn();
    render(<EditorShell initialProject={PROJECT} connected onSubmitEdit={onSubmitEdit} />);
    const split = screen.getByRole('button', { name: 'Split clip at playhead' });
    split.focus();

    const down = fireEvent.keyDown(split, space);
    fireEvent.keyUp(split, space);
    expect(down).toBe(false); // default prevented, so the button does not activate
    expect(playButton().getAttribute('aria-label')).toBe('Pause preview');
    expect(onSubmitEdit).not.toHaveBeenCalled();
    expect(document.querySelector('.kator-timeline-notice')).toBeNull();

    fireEvent.keyDown(split, space);
    expect(playButton().getAttribute('aria-label')).toBe('Play preview');
  });

  it('toggles once while Space is held down', () => {
    render(<EditorShell initialProject={PROJECT} connected />);
    fireEvent.keyDown(document.body, space);
    fireEvent.keyDown(document.body, { ...space, repeat: true });
    fireEvent.keyDown(document.body, { ...space, repeat: true });
    expect(playButton().getAttribute('aria-label')).toBe('Pause preview');
  });

  it('leaves Space to text fields', () => {
    render(
      <EditorShell
        initialProject={PROJECT}
        connected
        agentSlot={<textarea aria-label="Message the agent" />}
      />,
    );
    fireEvent.click(screen.getByRole('tab', { name: /^Agent/ }));
    const box = screen.getByRole('textbox', { name: 'Message the agent' });
    const down = fireEvent.keyDown(box, space);
    expect(down).toBe(true);
    expect(playButton().getAttribute('aria-label')).toBe('Play preview');
  });

  it('classifies targets', () => {
    const attrs = (map: Record<string, string>) => (name: string) => map[name] ?? null;
    expect(isTextEntryTarget({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTextEntryTarget({ tagName: 'INPUT', getAttribute: attrs({}) })).toBe(true);
    expect(isTextEntryTarget({ tagName: 'INPUT', getAttribute: attrs({ type: 'search' }) })).toBe(
      true,
    );
    expect(isTextEntryTarget({ tagName: 'INPUT', getAttribute: attrs({ type: 'range' }) })).toBe(
      false,
    );
    expect(isTextEntryTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isPlayPauseKey({ ...space, target: { tagName: 'BUTTON' } })).toBe(true);
    expect(isPlayPauseKey({ ...space, shiftKey: true })).toBe(false);
    expect(isPlayPauseKey({ ...space, repeat: true })).toBe(false);
    expect(
      isPlayPauseKey({
        ...space,
        target: {
          tagName: 'BUTTON',
          closest: (sel: string) => (sel.includes('aria-modal') ? {} : null),
        },
      }),
    ).toBe(false);
  });

  it('pauses playback while dragging the playhead on the ruler and resumes on release', () => {
    const { container } = render(<EditorShell initialProject={PROJECT} />);
    const rulerLane = container.querySelector('.kator-timeline-ruler__lane')!;

    // Start paused: scrubbing and releasing stays paused.
    fireEvent.pointerDown(rulerLane, { button: 0, clientX: 60, pointerId: 1 });
    expect(playButton().getAttribute('aria-label')).toBe('Play preview');
    fireEvent.pointerUp(rulerLane, { button: 0, clientX: 90, pointerId: 1 });
    expect(playButton().getAttribute('aria-label')).toBe('Play preview');

    // Start playing: scrubbing pauses, releasing resumes.
    fireEvent.click(playButton());
    expect(playButton().getAttribute('aria-label')).toBe('Pause preview');

    fireEvent.pointerDown(rulerLane, { button: 0, clientX: 60, pointerId: 2 });
    expect(playButton().getAttribute('aria-label')).toBe('Play preview');
    fireEvent.pointerMove(rulerLane, { clientX: 120, pointerId: 2 });
    expect(playButton().getAttribute('aria-label')).toBe('Play preview');

    fireEvent.pointerUp(rulerLane, { button: 0, clientX: 120, pointerId: 2 });
    expect(playButton().getAttribute('aria-label')).toBe('Pause preview');
  });
});
