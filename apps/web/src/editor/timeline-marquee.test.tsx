// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorShell } from './EditorShell.js';
import type { WorkspaceProjectView } from './workspace-store.js';

function clip(id: string, label: string, start: number, trackId = 'v1') {
  return {
    id,
    mediaId: 'm1',
    trackId,
    label,
    startTime: createRationalTime(String(start * 30), 30, 1),
    durationTime: createRationalTime('60', 30, 1),
    locked: false,
    missing: false,
  };
}

const PROJECT: WorkspaceProjectView = {
  projectId: 'proj-marquee',
  projectName: 'Marquee Cut',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  media: [
    {
      id: 'm1',
      name: 'intro.mp4',
      kind: 'video',
      durationSeconds: 20,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
    },
  ],
  tracks: [{ id: 'v1', label: 'V1 Video', kind: 'video', locked: false, muted: false }],
  clips: [clip('c1', 'First', 0), clip('c2', 'Second', 4), clip('c3', 'Third', 8)],
};

/** Gives each clip a fixed on-screen box so the drag rectangle can be hit-tested in jsdom. */
function layoutClips(): void {
  const boxes: Record<string, [number, number]> = {
    c1: [100, 160],
    c2: [200, 260],
    c3: [300, 360],
  };
  document.querySelectorAll<HTMLElement>('[data-clip-id]').forEach((element) => {
    const [left, right] = boxes[element.dataset.clipId!]!;
    element.getBoundingClientRect = () =>
      ({
        left,
        right,
        top: 40,
        bottom: 80,
        width: right - left,
        height: 40,
        x: left,
        y: 40,
      }) as DOMRect;
  });
}

function drag(from: [number, number], to: [number, number], init: PointerEventInit = {}) {
  const lane = document.querySelector('.kator-timeline-track-lane')!;
  const canvas = document.querySelector('.kator-timeline-canvas')!;
  fireEvent.pointerDown(lane, {
    button: 0,
    pointerId: 1,
    clientX: from[0],
    clientY: from[1],
    ...init,
  });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(canvas, { pointerId: 1, clientX: to[0], clientY: to[1] });
  fireEvent.click(lane);
}

const selected = (label: string) =>
  screen.getByRole('button', { name: new RegExp(label) }).getAttribute('aria-selected');

describe('Timeline drag selection', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.getAnimations = vi.fn(() => []);
    document.elementFromPoint = vi.fn(() => null);
  });
  afterEach(() => cleanup());

  it('selects every clip the dragged box touches and keeps it after release', () => {
    render(<EditorShell initialProject={PROJECT} onSubmitEdit={vi.fn(async () => {})} />);
    layoutClips();
    drag([150, 20], [250, 100]);
    expect(selected('First')).toBe('true');
    expect(selected('Second')).toBe('true');
    expect(selected('Third')).not.toBe('true');
    expect(document.querySelector('.kator-timeline-marquee')).toBeNull();
  });

  it('adds to the selection with Shift held', () => {
    render(<EditorShell initialProject={PROJECT} onSubmitEdit={vi.fn(async () => {})} />);
    layoutClips();
    drag([90, 20], [120, 100]);
    drag([290, 20], [320, 100], { shiftKey: true });
    expect(selected('First')).toBe('true');
    expect(selected('Second')).not.toBe('true');
    expect(selected('Third')).toBe('true');
  });

  it('treats a plain click on empty lane space as clearing, not dragging', () => {
    render(<EditorShell initialProject={PROJECT} onSubmitEdit={vi.fn(async () => {})} />);
    layoutClips();
    drag([150, 20], [250, 100]);
    drag([400, 20], [401, 20]);
    expect(selected('First')).not.toBe('true');
    expect(selected('Second')).not.toBe('true');
  });
});
