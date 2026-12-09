// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreviewMonitor } from './PreviewMonitor.js';
import { TimelinePanel } from './TimelinePanel.js';
import { planTrackFlag, type PlannedEdit } from './edit-planning.js';
import type { TimelineTrackView, WorkspaceProjectView } from './workspace-store.js';

afterEach(() => cleanup());
beforeEach(() => window.localStorage.clear());

const t = (frames: number) => createRationalTime(String(frames), 24, 1);

function project(v1: Partial<TimelineTrackView> = {}): WorkspaceProjectView {
  return {
    projectId: 'proj',
    projectName: 'Tracks',
    revision: 'rev-0001',
    fpsNumerator: 24,
    fpsDenominator: 1,
    media: [
      {
        id: 'm1',
        name: 'a.mp4',
        kind: 'video',
        durationSeconds: 8,
        timebaseNumerator: 24,
        timebaseDenominator: 1,
        status: 'ready',
        previewUrl: 'http://127.0.0.1:4173/media/m1?grant=g',
      },
    ],
    tracks: [
      { id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false, ...v1 },
      { id: 'a1', label: 'A1', kind: 'audio', locked: false, muted: false },
    ],
    clips: [
      {
        id: 'clip-01',
        mediaId: 'm1',
        trackId: 'v1',
        label: 'one',
        startTime: t(0),
        durationTime: t(96),
        locked: false,
        missing: false,
      },
    ],
  };
}

function renderTimeline(view: WorkspaceProjectView, editingDisabled = false) {
  const onSubmitEdit = vi.fn((_plan: PlannedEdit) => Promise.resolve());
  render(
    <TimelinePanel
      project={view}
      zoomPxPerSecond={100}
      playhead={t(0)}
      selectedClipIds={[]}
      onZoomStep={() => undefined}
      onZoomChange={() => undefined}
      onZoomReset={() => undefined}
      onSeekTime={() => undefined}
      onSelectClip={() => undefined}
      onSubmitEdit={onSubmitEdit}
      editingDisabled={editingDisabled}
    />,
  );
  return { onSubmitEdit };
}

describe('track controls', () => {
  it('plans one flag change and refuses no-ops and unknown tracks', () => {
    expect(planTrackFlag(project(), 'v1', 'muted', true)).toMatchObject({
      ok: true,
      commands: [{ kind: 'setTrack', trackId: 'v1', muted: true }],
      summary: 'Mute V1',
    });
    expect(planTrackFlag(project({ hidden: true }), 'v1', 'hidden', false)).toMatchObject({
      ok: true,
      summary: 'Show V1',
    });
    expect(planTrackFlag(project(), 'v1', 'locked', false).ok).toBe(false);
    expect(planTrackFlag(project(), 'zz', 'muted', true).ok).toBe(false);
  });

  it('submits lock, hide and mute as edits and shows their state', () => {
    const { onSubmitEdit } = renderTimeline(project({ muted: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Lock V1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide V1' }));
    const mute = screen.getByRole('button', { name: 'Mute V1' });
    expect(mute.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(mute);
    expect(onSubmitEdit.mock.calls.map(([plan]) => plan.commands[0])).toEqual([
      { kind: 'setTrack', trackId: 'v1', locked: true },
      { kind: 'setTrack', trackId: 'v1', hidden: true },
      { kind: 'setTrack', trackId: 'v1', muted: false },
    ]);
    // Audio tracks have no picture to hide.
    expect(screen.queryByRole('button', { name: 'Hide A1' })).toBeNull();
  });

  it('disables the toggles when editing is unavailable', () => {
    const { onSubmitEdit } = renderTimeline(project(), true);
    const lock = screen.getByRole('button', { name: 'Lock V1' });
    expect((lock as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(lock);
    expect(onSubmitEdit).not.toHaveBeenCalled();
  });

  it('resizes a row from the keyboard without creating an edit, and remembers it', () => {
    const { onSubmitEdit } = renderTimeline(project());
    const handle = screen.getByRole('separator', { name: 'Resize V1 track height' });
    expect(handle.getAttribute('aria-valuenow')).toBe('72');
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    fireEvent.keyDown(handle, { key: 'ArrowDown', shiftKey: true });
    expect(handle.getAttribute('aria-valuenow')).toBe('104');
    expect(handle.closest<HTMLElement>('.kator-timeline-track-row')?.style.height).toBe('104px');
    for (let i = 0; i < 20; i += 1) fireEvent.keyDown(handle, { key: 'ArrowUp', shiftKey: true });
    expect(handle.getAttribute('aria-valuenow')).toBe('32');
    expect(onSubmitEdit).not.toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem('kator.timeline.trackHeights')!)).toEqual({
      v1: 32,
    });

    cleanup();
    renderTimeline(project());
    expect(
      screen
        .getByRole('separator', { name: 'Resize V1 track height' })
        .getAttribute('aria-valuenow'),
    ).toBe('32');
    fireEvent.doubleClick(screen.getByRole('separator', { name: 'Resize V1 track height' }));
    expect(
      screen
        .getByRole('separator', { name: 'Resize V1 track height' })
        .getAttribute('aria-valuenow'),
    ).toBe('72');
  });

  it('mutes and hides the preview picture for a muted, hidden track', () => {
    const { container } = render(
      <PreviewMonitor
        project={project({ muted: true, hidden: true })}
        playhead={t(0)}
        projectDuration={t(96)}
        isPlaying={false}
        zoom="fit"
        onTogglePlay={() => undefined}
        onStepFrames={() => undefined}
        onSeekTime={() => undefined}
        onJumpStart={() => undefined}
        onJumpEnd={() => undefined}
        onZoomChange={() => undefined}
      />,
    );
    const video = container.querySelector('video')!;
    expect(video.muted).toBe(true);
    expect(video.getAttribute('data-hidden')).toBe('true');
  });
});
