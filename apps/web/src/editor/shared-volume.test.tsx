// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, expect, it, vi } from 'vitest';
import { SharedVolumeSection, playsSound } from './SharedVolumeSection.js';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

afterEach(cleanup);

const clip = (id: string, extra: Partial<TimelineClipView> = {}) =>
  ({
    id,
    mediaId: 'voice',
    trackId: 'a1',
    label: id,
    startTime: createRationalTime('0', 30, 1),
    durationTime: createRationalTime('30', 30, 1),
    lockedProperties: [],
    locked: false,
    ...extra,
  }) as unknown as TimelineClipView;

it('sets one volume for every clip in one edit and keeps their ducking', () => {
  const onSend = vi.fn();
  render(
    <SharedVolumeSection
      clips={[clip('one', { volume: 80 }), clip('two', { duckOthers: 30 })]}
      disabled={false}
      onSend={onSend}
    />,
  );
  expect(screen.getByText(/different volumes/i)).toBeTruthy();
  const slider = screen.getByRole('slider', { name: 'Volume' });
  fireEvent.change(slider, { target: { value: '120' } });
  expect(onSend).not.toHaveBeenCalled();
  fireEvent.pointerUp(slider);
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(onSend.mock.calls[0]![0].commands).toEqual([
    { kind: 'setClipAudio', clipId: 'one', volume: 120, duckOthers: null },
    { kind: 'setClipAudio', clipId: 'two', volume: 120, duckOthers: 30 },
  ]);
});

it('offers volume only for clips that are heard themselves', () => {
  const project = {
    media: [
      { id: 'voice', kind: 'audio' },
      { id: 'silent', kind: 'video', hasAudio: false },
      { id: 'video', kind: 'video', hasAudio: true },
    ],
  } as unknown as WorkspaceProjectView;
  expect(playsSound(project, clip('a'))).toBe(true);
  expect(playsSound(project, clip('b', { mediaId: 'video' }))).toBe(true);
  expect(playsSound(project, clip('c', { mediaId: 'video', embeddedAudio: false }))).toBe(false);
  expect(playsSound(project, clip('d', { mediaId: 'silent' }))).toBe(false);
});
