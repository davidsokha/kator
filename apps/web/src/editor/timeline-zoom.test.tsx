// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimelinePanel } from './TimelinePanel.js';
import type { WorkspaceProjectView } from './workspace-store.js';

const payloads = vi.hoisted(() => [] as unknown[]);

vi.mock('../ui/primitives.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../ui/primitives.js')>();
  return {
    ...original,
    ContextMenuTrigger: (props: Parameters<typeof original.ContextMenuTrigger>[0]) => {
      payloads.push(props.payload);
      return <original.ContextMenuTrigger {...props} />;
    },
  };
});

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.getAnimations = vi.fn(() => []);
  payloads.length = 0;
});

afterEach(() => cleanup());

const t = (frames: number) => createRationalTime(String(frames), 24, 1);

const project: WorkspaceProjectView = {
  projectId: 'proj-zoom',
  projectName: 'Timeline Zoom',
  revision: 'rev-0001',
  fpsNumerator: 24,
  fpsDenominator: 1,
  media: [],
  tracks: [{ id: 'subs', label: 'SUB', kind: 'captions', locked: false, muted: false }],
  clips: Array.from({ length: 12 }, (_, i) => ({
    id: `cue-${String(i)}`,
    mediaId: '',
    trackId: 'subs',
    label: `Line ${String(i)}`,
    startTime: t(i * 24),
    durationTime: t(24),
    lockedProperties: [],
    locked: false,
    missing: false,
    caption: { text: `Line ${String(i)}`, startMs: i * 1000, endMs: (i + 1) * 1000 },
  })),
};

function timeline(zoomPxPerSecond: number) {
  return (
    <TimelinePanel
      project={project}
      zoomPxPerSecond={zoomPxPerSecond}
      playhead={t(0)}
      selectedClipIds={[]}
      onZoomStep={() => undefined}
      onZoomChange={() => undefined}
      onZoomReset={() => undefined}
      onSeekTime={() => undefined}
      onSelectClip={() => undefined}
    />
  );
}

describe('TimelinePanel zoom', () => {
  it('zooms without rendering or restyling any clip that looks the same', () => {
    const { container, rerender } = render(timeline(48));
    const styles = () =>
      Array.from(container.querySelectorAll('.kator-timeline-clip'), (clip) =>
        clip.getAttribute('style'),
      );
    const box = () => container.querySelector<HTMLElement>('.kator-timeline-track-clips');
    const before = styles();
    const widthBefore = parseFloat(box()!.style.width);

    payloads.length = 0;
    rerender(timeline(60));
    // Only the track header and its lane render; the box the clips sit in does the scaling.
    expect(payloads).toHaveLength(2);
    expect(styles()).toEqual(before);
    expect(parseFloat(box()!.style.width)).toBeCloseTo((widthBefore * 60) / 48);
  });

  it('keeps every context-menu payload, since a new one makes ui-sdk recheck all triggers', () => {
    const { rerender } = render(timeline(48));
    const before = new Set(payloads);
    // One per clip, plus the track header and its lane.
    expect(before.size).toBe(project.clips.length + 2);

    // Narrow enough that every clip turns compact, so every trigger renders again.
    payloads.length = 0;
    rerender(timeline(6));
    expect(payloads).toHaveLength(before.size);
    expect(payloads.filter((payload) => !before.has(payload))).toEqual([]);
  });

  it('draws a subtitle clip bare while it is too narrow for its text, and in full once it fits', () => {
    const { container, rerender } = render(timeline(6));
    const clip = () => container.querySelector('[data-clip-id="cue-0"]');
    expect(clip()?.getAttribute('data-compact')).toBe('true');
    expect(clip()?.getAttribute('title')).toBe('Line 0');
    expect(clip()?.querySelector('.kator-timeline-clip__header')).toBeNull();
    expect(clip()?.querySelector('.kator-timeline-clip__body')).toBeNull();

    rerender(timeline(120));
    expect(clip()?.getAttribute('data-compact')).toBeNull();
    expect(clip()?.querySelector('.kator-timeline-clip__label')?.textContent).toBe('Line 0');
    expect(clip()?.querySelectorAll('.kator-timeline-clip__edge')).toHaveLength(2);
  });
});
