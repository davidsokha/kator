// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EditorShell } from './EditorShell.js';
import { TimelinePanel, type TimelinePanelProps } from './TimelinePanel.js';
import type { PlannedEdit } from './edit-planning.js';
import { resolveEditShortcut } from './shortcuts.js';
import type { WorkspaceProjectView } from './workspace-store.js';

beforeAll(() => {
  // jsdom has no PointerEvent; a MouseEvent subclass keeps clientX and pointerId.
  if (typeof window.PointerEvent === 'undefined') {
    class TestPointerEvent extends MouseEvent {
      readonly pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
      }
    }
    Object.defineProperty(window, 'PointerEvent', { configurable: true, value: TestPointerEvent });
  }
});

afterEach(() => cleanup());

const t = (frames: number) => createRationalTime(String(frames), 24, 1);

// 24 fps. clip-01 at 0-96 using source 0-96 of 120; clip-02 at 120-168 using source 24-72 of 96.
function project(lockedProperties: readonly string[] = []): WorkspaceProjectView {
  return {
    projectId: 'proj',
    projectName: 'Manual editing',
    revision: 'rev-0001',
    fpsNumerator: 24,
    fpsDenominator: 1,
    media: [],
    tracks: [{ id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false }],
    clips: [
      {
        id: 'clip-01',
        mediaId: 'm1',
        trackId: 'v1',
        label: 'one',
        startTime: t(0),
        durationTime: t(96),
        sourceIn: t(0),
        sourceOut: t(96),
        sourceDuration: t(120),
        lockedProperties,
        locked: lockedProperties.length > 0,
        missing: false,
      },
      {
        id: 'clip-02',
        mediaId: 'm2',
        trackId: 'v1',
        label: 'two',
        startTime: t(120),
        durationTime: t(48),
        sourceIn: t(24),
        sourceOut: t(72),
        sourceDuration: t(96),
        lockedProperties: [],
        locked: false,
        missing: false,
      },
    ],
  };
}

function renderTimeline(overrides: Partial<TimelinePanelProps> = {}) {
  const onSubmitEdit = vi.fn((_plan: PlannedEdit) => Promise.resolve());
  const onSelectClip = vi.fn();
  render(
    <TimelinePanel
      project={project()}
      zoomPxPerSecond={100}
      playhead={t(0)}
      selectedClipIds={[]}
      onZoomStep={() => undefined}
      onZoomChange={() => undefined}
      onZoomReset={() => undefined}
      onSeekTime={() => undefined}
      onSelectClip={onSelectClip}
      onSubmitEdit={onSubmitEdit}
      {...overrides}
    />,
  );
  return { onSubmitEdit, onSelectClip };
}

function clipButton(label: string): HTMLElement {
  return screen.getByRole('button', { name: new RegExp(`^${label} on V1`) });
}

function drag(target: Element, from: number, to: number) {
  const button = target.closest('button')!;
  fireEvent.pointerDown(target, { button: 0, clientX: from, pointerId: 7 });
  fireEvent.pointerMove(button, { clientX: to, pointerId: 7 });
  fireEvent.pointerUp(button, { clientX: to, pointerId: 7 });
  fireEvent.click(button);
}

describe('timeline drag editing', () => {
  it('moves a clip by whole frames and stops at its neighbour', async () => {
    const { onSubmitEdit, onSelectClip } = renderTimeline();
    // 100 px/s at 24 fps: -500 px asks for -120 frames; the previous clip ends at frame 96.
    await act(async () => drag(clipButton('two'), 600, 100));
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    expect(onSubmitEdit.mock.calls[0]![0].commands).toEqual([
      { kind: 'move', clipId: 'clip-02', trackId: 'v1', at: t(96) },
    ]);
    // A drag is not also a click.
    expect(onSelectClip).not.toHaveBeenCalled();
  });

  it('trims the end edge, limited by the source length', async () => {
    const { onSubmitEdit } = renderTimeline();
    const handle = clipButton('one').querySelector('[data-trim-edge="end"]')!;
    await act(async () => drag(handle, 400, 900));
    expect(onSubmitEdit.mock.calls[0]![0].commands).toEqual([
      { kind: 'trim', clipId: 'clip-01', sourceIn: t(0), sourceOut: t(120) },
    ]);
  });

  it('trims the start edge and keeps the rest of the clip in place', async () => {
    const { onSubmitEdit } = renderTimeline();
    const handle = clipButton('two').querySelector('[data-trim-edge="start"]')!;
    // +50 px = 12 frames.
    await act(async () => drag(handle, 500, 550));
    expect(onSubmitEdit.mock.calls[0]![0].commands).toEqual([
      { kind: 'trim', clipId: 'clip-02', sourceIn: t(36), sourceOut: t(72) },
      { kind: 'move', clipId: 'clip-02', trackId: 'v1', at: t(132) },
    ]);
  });

  it('cancels a drag on Escape without submitting or selecting', async () => {
    const { onSubmitEdit, onSelectClip } = renderTimeline();
    const button = clipButton('two');
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await act(async () => {
      fireEvent.pointerDown(button, { button: 0, clientX: 600, pointerId: 7 });
      fireEvent.pointerMove(button, { clientX: 300, pointerId: 7 });
      window.dispatchEvent(escape);
      fireEvent.pointerUp(button, { clientX: 300, pointerId: 7 });
      fireEvent.click(button);
    });
    expect(escape.defaultPrevented).toBe(true);
    expect(onSubmitEdit).not.toHaveBeenCalled();
    expect(onSelectClip).not.toHaveBeenCalled();
    expect(button.getAttribute('data-dragging')).toBeNull();
    // The next plain click selects again.
    await act(async () => drag(button, 600, 600));
    expect(onSelectClip).toHaveBeenCalledWith('clip-02', 'replace', ['clip-01', 'clip-02']);
  });

  it('treats a small movement as a click and sends nothing', async () => {
    const { onSubmitEdit, onSelectClip } = renderTimeline();
    await act(async () => drag(clipButton('two'), 600, 602));
    expect(onSubmitEdit).not.toHaveBeenCalled();
    expect(onSelectClip).toHaveBeenCalledWith('clip-02', 'replace', ['clip-01', 'clip-02']);
  });

  it('offers no trim handles or drag on locked clips, or while editing is disabled', async () => {
    const locked = renderTimeline({ project: project(['*']) });
    expect(clipButton('one').querySelector('[data-trim-edge]')).toBeNull();
    expect(clipButton('one').getAttribute('data-movable')).toBeNull();
    await act(async () => drag(clipButton('one'), 100, 300));
    expect(locked.onSubmitEdit).not.toHaveBeenCalled();
    cleanup();

    const disabled = renderTimeline({ editingDisabled: true });
    expect(clipButton('two').querySelector('[data-trim-edge]')).toBeNull();
    await act(async () => drag(clipButton('two'), 600, 700));
    expect(disabled.onSubmitEdit).not.toHaveBeenCalled();
  });

  it('draws short clips inside their own time span instead of over their neighbours', () => {
    const base = project();
    // Split leftovers: 15, 4, 1 and 20 frames, end to end, at a zoom where a frame is ~3 px.
    const lengths = [15, 4, 1, 20];
    let at = 0;
    const clips = lengths.map((length, index) => {
      const clip = {
        ...base.clips[0]!,
        id: `clip-${String(index + 1)}`,
        label: `part ${String(index + 1)}`,
        startTime: t(at),
        durationTime: t(length),
        sourceIn: t(at),
        sourceOut: t(at + length),
      };
      at += length;
      return clip;
    });
    renderTimeline({ project: { ...base, clips }, zoomPxPerSecond: 80 });
    const boxes = clips.map((clip) => {
      const element = screen.getByRole('button', { name: new RegExp(`^${clip.label} on V1`) });
      // Clips are placed in percent of their lane's clip box: resolve that to pixels.
      const box = element.closest<HTMLElement>('.kator-timeline-track-clips');
      const scale = parseFloat(box?.style.width ?? '') / 100;
      const left = parseFloat(element.style.left) * scale;
      const size = /calc\(([\d.]+)% - ([\d.]+)px\)/.exec(element.style.width);
      return {
        left,
        right: left + Math.max(1, Number(size?.[1]) * scale - Number(size?.[2])),
        compact: element.getAttribute('data-compact'),
      };
    });
    for (let i = 0; i + 1 < boxes.length; i += 1) {
      expect(boxes[i]!.right).toBeLessThanOrEqual(boxes[i + 1]!.left);
    }
    // The 4- and 1-frame clips are too narrow for a label.
    expect(boxes.map((box) => box.compact)).toEqual([null, 'true', 'true', null]);
  });

  it('clears selection from empty timeline space without clearing when a clip is clicked', () => {
    const onClearSelection = vi.fn();
    renderTimeline({ onClearSelection });
    fireEvent.click(clipButton('one'));
    expect(onClearSelection).not.toHaveBeenCalled();

    fireEvent.click(document.querySelector('.kator-timeline-canvas')!);
    fireEvent.click(document.querySelector('.kator-timeline-track-lane')!);
    expect(onClearSelection).toHaveBeenCalledTimes(2);
  });

  it('shows a refused edit on the timeline', () => {
    renderTimeline({ notice: 'The edit was not applied because a lock protects it.' });
    expect(document.querySelector('.kator-timeline-notice')?.textContent).toContain(
      'a lock protects it',
    );
  });
});

describe('keyboard and toolbar editing', () => {
  it('maps edit keys without taking over typing or system shortcuts', () => {
    expect(resolveEditShortcut({ key: 's' }, 24, 1)).toEqual({ kind: 'split' });
    expect(resolveEditShortcut({ key: 'q' }, 24, 1)).toEqual({
      kind: 'trim_to_playhead',
      edge: 'start',
    });
    // Caps lock gives an upper-case key without Shift; it is still the same shortcut.
    expect(resolveEditShortcut({ key: 'W' }, 24, 1)).toEqual({
      kind: 'trim_to_playhead',
      edge: 'end',
    });
    expect(resolveEditShortcut({ key: 'W', shiftKey: true }, 24, 1)).toEqual({
      kind: 'trim_to_playhead',
      edge: 'end',
      ripple: true,
    });
    expect(resolveEditShortcut({ key: 'S', shiftKey: true }, 24, 1)).toBeNull();
    expect(resolveEditShortcut({ key: '.' }, 24, 1)).toEqual({ kind: 'nudge', frames: 1 });
    expect(resolveEditShortcut({ key: '<', shiftKey: true }, 24, 1)).toEqual({
      kind: 'nudge',
      frames: -24,
    });
    // Alt+Arrow stays with the browser (back and forward).
    expect(resolveEditShortcut({ key: 'ArrowLeft', altKey: true }, 24, 1)).toBeNull();
    expect(resolveEditShortcut({ key: 's', ctrlKey: true }, 24, 1)).toBeNull();
    const input = document.createElement('input');
    expect(resolveEditShortcut({ key: 's', target: input }, 24, 1)).toBeNull();
  });

  it('splits from the toolbar and explains a split that cannot happen', async () => {
    const onSubmitEdit = vi.fn((_plan: PlannedEdit) => Promise.resolve());
    render(<EditorShell initialProject={project()} onSubmitEdit={onSubmitEdit} />);
    // The playhead starts at frame 0, which is the edge of a clip, not inside one.
    fireEvent.click(screen.getByRole('button', { name: 'Split clip at playhead' }));
    expect(onSubmitEdit).not.toHaveBeenCalled();
    expect(document.querySelector('.kator-timeline-notice')?.textContent).toContain(
      'Place the playhead inside a clip to split it.',
    );

    // Step the playhead 30 frames into clip-01, then split with the keyboard.
    for (let i = 0; i < 30; i += 1) fireEvent.keyDown(window, { key: 'ArrowRight' });
    await act(async () => {
      fireEvent.keyDown(window, { key: 's' });
    });
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    expect(onSubmitEdit.mock.calls[0]![0].commands).toEqual([
      { kind: 'split', clipId: 'clip-01', at: t(30), newClipId: 'clip-03' },
    ]);
    expect(document.querySelector('.kator-timeline-notice')).toBeNull();
  });

  it('does not send keyboard edits while editing is disabled', () => {
    const onSubmitEdit = vi.fn((_plan: PlannedEdit) => Promise.resolve());
    render(<EditorShell initialProject={project()} onSubmitEdit={onSubmitEdit} editingDisabled />);
    for (let i = 0; i < 30; i += 1) fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 's' });
    expect(onSubmitEdit).not.toHaveBeenCalled();
    expect(
      (screen.getByRole('button', { name: 'Split clip at playhead' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });
});
