// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRationalTime } from '@kator/core';
import type { PlannedEdit } from './edit-planning.js';
import { TimingSection } from './TimingSection.js';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

const ntsc = (ticks: number) => createRationalTime(String(ticks), 24000, 1001);

// 28:02 at 24000/1001 is frame 40328 (~1682.0137s).
const START_28_02 = 40328;
const DURATION_76S = 1822;

function makeProject(overrides: Partial<WorkspaceProjectView> = {}): WorkspaceProjectView {
  const videoClip: TimelineClipView = {
    id: 'v-late',
    mediaId: 'm1',
    trackId: 'v1',
    label: 'Episode part 2',
    startTime: ntsc(START_28_02),
    durationTime: ntsc(DURATION_76S),
    sourceIn: ntsc(START_28_02),
    sourceOut: ntsc(START_28_02 + DURATION_76S),
    locked: false,
    missing: false,
  };
  return {
    projectId: 'p1',
    projectName: 'Trial 1A',
    revision: 'rev-0002',
    fpsNumerator: 24000,
    fpsDenominator: 1001,
    media: [
      {
        id: 'm1',
        name: 'episode.mp4',
        kind: 'video',
        durationSeconds: 3900,
        timebaseNumerator: 24000,
        timebaseDenominator: 1001,
        status: 'ready',
      },
    ],
    tracks: [
      { id: 'v1', label: 'V1', kind: 'video', locked: false, hidden: false, muted: false },
      { id: 'a1', label: 'A1', kind: 'audio', locked: false, hidden: false, muted: false },
    ],
    clips: [videoClip],
    ...overrides,
  };
}

afterEach(() => cleanup());

describe('TimingSection Start field (#115)', () => {
  it('moves a mid-episode 23.976fps clip from 28:02 to 0:00 in one command', () => {
    const project = makeProject();
    const onSubmitEdit = vi.fn<(plan: PlannedEdit) => Promise<unknown>>(() => Promise.resolve({}));
    render(
      <TimingSection
        project={project}
        clip={project.clips[0]!}
        disabled={false}
        onSubmitEdit={onSubmitEdit}
      />,
    );

    const startInput = screen.getByLabelText(
      'Clip start on the timeline, seconds',
    ) as HTMLInputElement;
    expect(startInput.value).toBe('1682.01');

    fireEvent.change(startInput, { target: { value: '0' } });
    fireEvent.keyDown(startInput, { key: 'Enter' });

    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    const plan = onSubmitEdit.mock.calls[0]![0];
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.commands).toEqual([
      {
        kind: 'move',
        clipId: 'v-late',
        trackId: 'v1',
        at: ntsc(0),
      },
    ]);
  });

  it('moves linked video and audio clips together when editing Start', () => {
    const base = makeProject();
    const videoClip: TimelineClipView = { ...base.clips[0]!, linkId: 'link-1' };
    const audioClip: TimelineClipView = {
      ...videoClip,
      id: 'a-late',
      trackId: 'a1',
      label: 'Episode part 2 audio',
    };
    const project = makeProject({ clips: [videoClip, audioClip] });
    const onSubmitEdit = vi.fn<(plan: PlannedEdit) => Promise<unknown>>(() => Promise.resolve({}));
    render(
      <TimingSection
        project={project}
        clip={videoClip}
        disabled={false}
        onSubmitEdit={onSubmitEdit}
      />,
    );

    const startInput = screen.getByLabelText('Clip start on the timeline, seconds');
    fireEvent.change(startInput, { target: { value: '0' } });
    fireEvent.keyDown(startInput, { key: 'Enter' });

    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    const plan = onSubmitEdit.mock.calls[0]![0];
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.commands).toEqual([
      { kind: 'move', clipId: 'v-late', trackId: 'v1', at: ntsc(0) },
      { kind: 'move', clipId: 'a-late', trackId: 'a1', at: ntsc(0) },
    ]);
  });

  it('clamps negative Start values to 0, cancels on Escape, and ignores blur without change', () => {
    const project = makeProject();
    const onSubmitEdit = vi.fn<(plan: PlannedEdit) => Promise<unknown>>(() => Promise.resolve({}));
    render(
      <TimingSection
        project={project}
        clip={project.clips[0]!}
        disabled={false}
        onSubmitEdit={onSubmitEdit}
      />,
    );

    const startInput = screen.getByLabelText(
      'Clip start on the timeline, seconds',
    ) as HTMLInputElement;
    fireEvent.focus(startInput);
    fireEvent.blur(startInput);
    expect(onSubmitEdit).not.toHaveBeenCalled();

    fireEvent.change(startInput, { target: { value: '120' } });
    fireEvent.keyDown(startInput, { key: 'Escape' });
    expect(startInput.value).toBe('1682.01');
    expect(onSubmitEdit).not.toHaveBeenCalled();

    fireEvent.change(startInput, { target: { value: '-5' } });
    fireEvent.keyDown(startInput, { key: 'Enter' });
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    const plan = onSubmitEdit.mock.calls[0]![0];
    expect(plan.ok && plan.commands[0]).toMatchObject({ kind: 'move', at: ntsc(0) });
  });

  it('shows an inline error when a linked partner is locked against moving', () => {
    const base = makeProject();
    const videoClip: TimelineClipView = { ...base.clips[0]!, linkId: 'link-1' };
    const lockedAudio: TimelineClipView = {
      ...videoClip,
      id: 'a-late',
      trackId: 'a1',
      locked: true,
      lockedProperties: ['move'],
    };
    const project = makeProject({ clips: [videoClip, lockedAudio] });
    const onSubmitEdit = vi.fn<(plan: PlannedEdit) => Promise<unknown>>(() => Promise.resolve({}));
    render(
      <TimingSection
        project={project}
        clip={videoClip}
        disabled={false}
        onSubmitEdit={onSubmitEdit}
      />,
    );

    const startInput = screen.getByLabelText('Clip start on the timeline, seconds');
    fireEvent.change(startInput, { target: { value: '0' } });
    fireEvent.keyDown(startInput, { key: 'Enter' });

    expect(onSubmitEdit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/locked/i);
  });

  it('ignores non-numeric mm:ss text without submitting an edit', () => {
    const project = makeProject();
    const onSubmitEdit = vi.fn<(plan: PlannedEdit) => Promise<unknown>>(() => Promise.resolve({}));
    render(
      <TimingSection
        project={project}
        clip={project.clips[0]!}
        disabled={false}
        onSubmitEdit={onSubmitEdit}
      />,
    );

    const startInput = screen.getByLabelText(
      'Clip start on the timeline, seconds',
    ) as HTMLInputElement;
    fireEvent.change(startInput, { target: { value: '28:02' } });
    fireEvent.keyDown(startInput, { key: 'Enter' });

    expect(onSubmitEdit).not.toHaveBeenCalled();
    expect(startInput.value).toBe('1682.01');
  });

  it('disables the Start field when the clip or track is locked', () => {
    const project = makeProject();
    render(
      <TimingSection
        project={project}
        clip={project.clips[0]!}
        disabled={true}
        onSubmitEdit={vi.fn()}
      />,
    );
    expect(
      (screen.getByLabelText('Clip start on the timeline, seconds') as HTMLInputElement).disabled,
    ).toBe(true);
  });
});
