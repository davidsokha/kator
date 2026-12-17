// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRationalTime, rationalTimeToSeconds } from '@kator/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TimelinePanel,
  computeFitTimelineZoom,
  computeRulerIntervals,
  formatZoomLabel,
} from './TimelinePanel.js';
import type { PlannedEdit } from './edit-planning.js';
import {
  LAYOUT_LIMITS,
  createInitialWorkspaceState,
  parseLayoutPrefs,
  serializeLayoutPrefs,
  workspaceReducer,
  type WorkspaceProjectView,
} from './workspace-store.js';

beforeAll(() => {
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

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.getAnimations = vi.fn(() => []);
});

afterEach(() => cleanup());

const t = (frames: number, num = 24, den = 1) => createRationalTime(String(frames), num, den);

function makeProject(durationSeconds: number, clipCount = 2): WorkspaceProjectView {
  const fpsNumerator = 24;
  const fpsDenominator = 1;
  const totalFrames = Math.round(durationSeconds * fpsNumerator);
  const segFrames = Math.floor(totalFrames / clipCount);
  const clips = Array.from({ length: clipCount }, (_, i) => {
    const start = i * segFrames;
    const len = i === clipCount - 1 ? totalFrames - start : segFrames;
    return {
      id: `clip-${String(i + 1).padStart(2, '0')}`,
      mediaId: `m${String(i + 1)}`,
      trackId: 'v1',
      label: `Clip ${String(i + 1)}`,
      startTime: t(start, fpsNumerator, fpsDenominator),
      durationTime: t(len, fpsNumerator, fpsDenominator),
      sourceIn: t(0, fpsNumerator, fpsDenominator),
      sourceOut: t(len, fpsNumerator, fpsDenominator),
      sourceDuration: t(len, fpsNumerator, fpsDenominator),
      lockedProperties: [],
      locked: false,
      missing: false,
    };
  });
  return {
    projectId: 'proj-fit',
    projectName: 'Timeline Fit',
    revision: 'rev-0001',
    fpsNumerator,
    fpsDenominator,
    media: [],
    tracks: [{ id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false }],
    clips,
  };
}

describe('workspaceReducer fractional timeline zoom', () => {
  it('supports fractional zoom persistence and smooth stepping below 12 px/s without changing normal steps', () => {
    let state = createInitialWorkspaceState('client-1');
    expect(state.timelineZoom).toBe(48);

    // Normal zoom steps by 12 px/s.
    state = workspaceReducer(state, { type: 'step_timeline_zoom', delta: 12 });
    expect(state.timelineZoom).toBe(60);
    state = workspaceReducer(state, { type: 'step_timeline_zoom', delta: -12 });
    expect(state.timelineZoom).toBe(48);

    // Setting fractional zoom preserves precision and survives preference round-trip.
    state = workspaceReducer(state, { type: 'set_timeline_zoom', pxPerSecond: 0.1884 });
    expect(state.timelineZoom).toBeCloseTo(0.1884, 6);
    const parsed = parseLayoutPrefs(serializeLayoutPrefs(state));
    expect(parsed.timelineZoom).toBeCloseTo(0.1884, 6);

    // Stepping up from fractional zoom scales smoothly and lands cleanly on 12 before +12 steps.
    const steppedUp = workspaceReducer(state, { type: 'step_timeline_zoom', delta: 12 });
    expect(steppedUp.timelineZoom).toBeGreaterThan(0.1884);
    expect(steppedUp.timelineZoom).toBeLessThan(1);

    state = workspaceReducer(state, { type: 'set_timeline_zoom', pxPerSecond: 10 });
    state = workspaceReducer(state, { type: 'step_timeline_zoom', delta: 12 });
    expect(state.timelineZoom).toBe(12);
    state = workspaceReducer(state, { type: 'step_timeline_zoom', delta: 12 });
    expect(state.timelineZoom).toBe(24);

    // Stepping down from 12 zooms smoothly below 12 instead of clamping straight to min.
    state = workspaceReducer(state, { type: 'set_timeline_zoom', pxPerSecond: 12 });
    state = workspaceReducer(state, { type: 'step_timeline_zoom', delta: -12 });
    expect(state.timelineZoom).toBe(8);
    expect(state.timelineZoom).toBeGreaterThan(LAYOUT_LIMITS.timelineZoom.min);
  });
});

describe('computeFitTimelineZoom, computeRulerIntervals, and formatZoomLabel', () => {
  it('preserves existing intervals for normal zoom and adapts cleanly for long timelines', () => {
    expect(computeRulerIntervals(72)).toEqual({ majorStep: 1, tickStep: 0.5 });
    expect(computeRulerIntervals(48)).toEqual({ majorStep: 2, tickStep: 1 });
    expect(computeRulerIntervals(24)).toEqual({ majorStep: 5, tickStep: 1 });
    expect(computeRulerIntervals(12)).toEqual({ majorStep: 5, tickStep: 1 });

    // 65-minute episode fitted into 900 px body (~0.188 px/s).
    const zoom65m = computeFitTimelineZoom(3907, 900)!;
    expect(zoom65m).toBeCloseTo(736 / 3911, 5);
    const intervals65m = computeRulerIntervals(zoom65m);
    expect(intervals65m.majorStep * zoom65m).toBeGreaterThanOrEqual(80);
    expect(intervals65m.tickStep * zoom65m).toBeGreaterThanOrEqual(16);
    expect(intervals65m.majorStep % intervals65m.tickStep).toBe(0);

    // 3-hour composition fitted into 900 px body (~0.068 px/s).
    const zoom3h = computeFitTimelineZoom(10800, 900)!;
    expect(zoom3h).toBeCloseTo(736 / 10804, 5);
    const intervals3h = computeRulerIntervals(zoom3h);
    expect(intervals3h.majorStep * zoom3h).toBeGreaterThanOrEqual(80);
    expect(intervals3h.tickStep * zoom3h).toBeGreaterThanOrEqual(16);
    expect(intervals3h.majorStep % intervals3h.tickStep).toBe(0);

    expect(formatZoomLabel(48)).toBe('48px/s');
    expect(formatZoomLabel(zoom65m)).toBe('0.19px/s');
    expect(formatZoomLabel(zoom3h)).toBe('0.07px/s');
    expect(formatZoomLabel(0.015)).toBe('0.015px/s');
  });
});

describe('TimelinePanel fit-to-view integration', () => {
  function mountFittedTimeline(durationSeconds: number, bodyWidth = 900, initialZoom = 48) {
    const project = makeProject(durationSeconds);
    const onZoomChange = vi.fn();
    const onZoomReset = vi.fn();
    const onSeekTime = vi.fn();
    const onSelectClip = vi.fn();
    const onSubmitEdit = vi.fn(async (_plan: PlannedEdit) => undefined);

    const { rerender, container } = render(
      <TimelinePanel
        project={project}
        zoomPxPerSecond={initialZoom}
        playhead={t(0)}
        selectedClipIds={[]}
        onZoomStep={() => undefined}
        onZoomChange={onZoomChange}
        onZoomReset={onZoomReset}
        onSeekTime={onSeekTime}
        onSelectClip={onSelectClip}
        onSubmitEdit={onSubmitEdit}
      />,
    );

    const body = container.querySelector('.kator-timeline-body') as HTMLDivElement;
    Object.defineProperty(body, 'clientWidth', { configurable: true, value: bodyWidth });

    const fitButton = screen.getByRole('button', { name: 'Fit timeline to view' });
    fireEvent.click(fitButton);
    expect(onZoomChange).toHaveBeenCalledTimes(1);
    const fittedZoom = onZoomChange.mock.calls[0]![0] as number;

    rerender(
      <TimelinePanel
        project={project}
        zoomPxPerSecond={fittedZoom}
        playhead={t(0)}
        selectedClipIds={[]}
        onZoomStep={() => undefined}
        onZoomChange={onZoomChange}
        onZoomReset={onZoomReset}
        onSeekTime={onSeekTime}
        onSelectClip={onSelectClip}
        onSubmitEdit={onSubmitEdit}
      />,
    );

    return {
      container,
      fittedZoom,
      onZoomChange,
      onZoomReset,
      onSeekTime,
      onSelectClip,
      onSubmitEdit,
    };
  }

  it('fits a short clip cleanly without horizontal overflow and preserves normal editing', () => {
    const short = mountFittedTimeline(10, 900);
    expect(short.fittedZoom).toBeCloseTo(736 / 18, 2);
    const lane = short.container.querySelector('.kator-timeline-ruler__lane') as HTMLDivElement;
    expect(parseFloat(lane.style.minWidth)).toBeLessThanOrEqual(764);
    // The changing zoom text is gone; the slider still exposes it to assistive tech.
    expect(
      screen.getByRole('slider', { name: 'Timeline zoom' }).getAttribute('aria-valuetext'),
    ).toBe('41px/s');
    expect(screen.queryByText('41px/s')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset timeline zoom' })).toBeNull();

    const clipOne = screen.getByRole('button', { name: /^Clip 1 on V1/ });
    fireEvent.click(clipOne);
    expect(short.onSelectClip).toHaveBeenCalledWith('clip-01', 'replace', ['clip-01', 'clip-02']);
    expect(short.onZoomReset).not.toHaveBeenCalled();
  });

  it('fits a 65-minute episode in the viewport with matching context menu and frame-accurate seeking', async () => {
    const ep = mountFittedTimeline(3907, 900, 12);
    expect(ep.fittedZoom).toBeLessThan(1);
    const lane = ep.container.querySelector('.kator-timeline-ruler__lane') as HTMLDivElement;
    expect(parseFloat(lane.style.minWidth)).toBeLessThanOrEqual(764);
    expect(
      screen.getByRole('slider', { name: 'Timeline zoom' }).getAttribute('aria-valuetext'),
    ).toBe('0.19px/s');

    const majorTicksEp = Array.from(
      ep.container.querySelectorAll('.kator-timeline-tick--major'),
    ).map((el) => ({
      left: parseFloat((el as HTMLElement).style.left),
      label: el.querySelector('.kator-timeline-tick__label')?.textContent ?? '',
    }));
    expect(majorTicksEp.length).toBeGreaterThanOrEqual(4);
    expect(majorTicksEp.length).toBeLessThanOrEqual(16);
    for (let i = 1; i < majorTicksEp.length; i += 1) {
      expect(majorTicksEp[i]!.left - majorTicksEp[i - 1]!.left).toBeGreaterThanOrEqual(80);
    }
    expect(majorTicksEp.some((tick) => tick.label === '01:00:00')).toBe(true);

    // Context-menu "Fit timeline" triggers the exact same calculation, not onZoomReset.
    const trackLane = ep.container.querySelector('.kator-timeline-track-lane') as HTMLDivElement;
    fireEvent.contextMenu(trackLane, { clientX: 200, clientY: 200 });
    const menu = screen.getByRole('menu', { hidden: true });
    const menuFit = within(menu).getByRole('menuitem', { hidden: true, name: 'Fit timeline' });
    fireEvent.click(menuFit);
    expect(ep.onZoomChange).toHaveBeenCalledTimes(2);
    expect(ep.onZoomChange.mock.calls[1]![0]).toBe(ep.fittedZoom);
    expect(ep.onZoomReset).not.toHaveBeenCalled();

    // Frame-accurate seeking at fractional zoom emits exact rational frame time.
    vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue({
      left: 136,
      top: 0,
      right: 900,
      bottom: 28,
      width: 764,
      height: 28,
      x: 136,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(lane, { button: 0, clientX: 516, pointerId: 1 });
    fireEvent.pointerUp(lane, { button: 0, clientX: 516, pointerId: 1 });
    expect(ep.onSeekTime).toHaveBeenCalled();
    const sought = ep.onSeekTime.mock.calls.at(-1)![0];
    expect(sought.rateNumerator).toBe(24);
    expect(sought.rateDenominator).toBe(1);
    expect(Math.abs(rationalTimeToSeconds(sought) - 368 / ep.fittedZoom)).toBeLessThan(
      1 / 24 + 1e-6,
    );

    // Clip editing via context menu remains functional while zoomed out.
    const clipTwo = screen.getByRole('button', { name: /^Clip 2 on V1/ });
    fireEvent.contextMenu(clipTwo);
    const clipMenu = screen.getByRole('menu', { hidden: true });
    const nudgeRight = within(clipMenu).getByRole('menuitem', {
      hidden: true,
      name: /Nudge right 1 frame/,
    });
    await act(async () => {
      fireEvent.click(nudgeRight);
    });
    expect(ep.onSubmitEdit).toHaveBeenCalledTimes(1);
  }, 15_000);

  it('fits a multi-hour composition with bounded readable ticks', () => {
    const multi = mountFittedTimeline(10800, 900, 12);
    expect(multi.fittedZoom).toBeCloseTo(736 / 10804, 5);
    const multiLane = multi.container.querySelector(
      '.kator-timeline-ruler__lane',
    ) as HTMLDivElement;
    expect(parseFloat(multiLane.style.minWidth)).toBeLessThanOrEqual(764);
    expect(
      screen.getByRole('slider', { name: 'Timeline zoom' }).getAttribute('aria-valuetext'),
    ).toBe('0.07px/s');
    const majorTicksMulti = Array.from(
      multi.container.querySelectorAll('.kator-timeline-tick--major'),
    ).map((el) => ({
      left: parseFloat((el as HTMLElement).style.left),
      label: el.querySelector('.kator-timeline-tick__label')?.textContent ?? '',
    }));
    expect(majorTicksMulti.length).toBeGreaterThanOrEqual(4);
    expect(majorTicksMulti.length).toBeLessThanOrEqual(16);
    expect(majorTicksMulti.some((tick) => tick.label === '03:00:00')).toBe(true);
    for (let i = 1; i < majorTicksMulti.length; i += 1) {
      expect(majorTicksMulti[i]!.left - majorTicksMulti[i - 1]!.left).toBeGreaterThanOrEqual(80);
    }
  }, 15_000);
});
