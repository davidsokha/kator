// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MANNEQUIN_PACK_ID, validateMotionSequence, type MotionSequenceStep } from '@kator/core';
import { I18nProvider } from '../i18n/index.js';
import { MotionComposer, type MotionComposerProps } from './MotionComposer.js';
import type { WorkspaceProjectView } from './workspace-store.js';

beforeAll(() => {
  Element.prototype.getAnimations ??= () => [];
});
afterEach(cleanup);

const sequence = validateMotionSequence({
  packId: MANNEQUIN_PACK_ID,
  moves: [
    { moveId: 'jab', speed: 1, pauseAfterMs: 0 },
    { moveId: 'cross', speed: 0.5, pauseAfterMs: 100 },
  ],
});

function project(): WorkspaceProjectView {
  return {
    projectId: 'proj',
    projectName: 'Motion composer',
    revision: 'rev-0001',
    fpsNumerator: 30,
    fpsDenominator: 1,
    media: [],
    tracks: [{ id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false }],
    clips: [
      {
        id: 'motion-picture',
        mediaId: 'motion-a',
        trackId: 'v1',
        label: 'Mannequin motion',
        startTime: { ticks: '0', rateNumerator: 30, rateDenominator: 1 },
        durationTime: { ticks: '30', rateNumerator: 30, rateDenominator: 1 },
        locked: false,
        missing: false,
        motion: { sequenceId: 'motion-1', sequence },
      },
    ],
  };
}

function show(overrides: Partial<MotionComposerProps> = {}) {
  const onSubmitMotionSequence =
    overrides.onSubmitMotionSequence ??
    vi.fn<MotionComposerProps['onSubmitMotionSequence']>(async () => undefined);
  render(
    <I18nProvider locale="en">
      <MotionComposer
        project={project()}
        startSeconds={2}
        submitLabel="Add at playhead"
        onSubmitMotionSequence={onSubmitMotionSequence}
        {...overrides}
      />
    </I18nProvider>,
  );
  return { onSubmitMotionSequence };
}

describe('MotionComposer', () => {
  it('adds a sequence with the next free ID at the playhead and reports the bake truthfully', async () => {
    let finish!: () => void;
    const onSubmitMotionSequence = vi.fn<MotionComposerProps['onSubmitMotionSequence']>(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const onCancel = vi.fn();
    render(
      <I18nProvider locale="en">
        <MotionComposer
          project={project()}
          startSeconds={2}
          submitLabel="Add at playhead"
          onSubmitMotionSequence={onSubmitMotionSequence}
          onCancel={onCancel}
        />
      </I18nProvider>,
    );
    const submit = screen.getByRole('button', { name: 'Add at playhead' });
    expect(submit).toHaveProperty('disabled', false);
    fireEvent.click(submit);
    await waitFor(() =>
      expect(onSubmitMotionSequence).toHaveBeenCalledWith({
        sequenceId: 'motion-2',
        moves: [{ moveId: 'jab', speed: 1, pauseAfterMs: 0 }],
        atSeconds: 2,
      }),
    );
    expect(screen.getByText('Baking the motion sequence. This may take a moment.')).toBeTruthy();
    expect(submit).toHaveProperty('disabled', true);
    expect(onCancel).not.toHaveBeenCalled();
    await act(async () => {
      finish();
    });
    await waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
  });

  it('edits move type, speed, pause and order for an existing sequence', async () => {
    const { onSubmitMotionSequence } = show({
      initialSequenceId: 'reel-1',
      initialMoves: sequence.moves,
      startSeconds: 1.5,
      trackId: 'v1',
      submitLabel: 'Update motion sequence',
    });
    expect(screen.getByRole('button', { name: 'Move step 1 up' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Remove move 1' })).toHaveProperty('disabled', false);

    // Put Cross first, then change the first row to Slip and retime it.
    fireEvent.click(screen.getByRole('button', { name: 'Move step 2 up' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Move 1 type' }));
    fireEvent.click(screen.getByRole('option', { name: 'Slip', hidden: true }));
    const speed = screen.getByRole('textbox', { name: 'Move 1 speed' });
    const pause = screen.getByRole('textbox', { name: 'Pause after move 2, milliseconds' });
    fireEvent.change(speed, { target: { value: '1.5' } });
    fireEvent.change(pause, { target: { value: '250' } });

    fireEvent.click(screen.getByRole('button', { name: 'Add move' }));
    expect(screen.getByRole('combobox', { name: 'Move 3 type' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove move 3' }));

    fireEvent.click(screen.getByRole('button', { name: 'Update motion sequence' }));
    await waitFor(() =>
      expect(onSubmitMotionSequence).toHaveBeenCalledWith({
        sequenceId: 'reel-1',
        moves: [
          { moveId: 'slip', speed: 1.5, pauseAfterMs: 100 },
          { moveId: 'jab', speed: 1, pauseAfterMs: 250 },
        ],
        atSeconds: 1.5,
        trackId: 'v1',
      }),
    );
  });

  it('keeps the draft and explains a refused bake', async () => {
    const refused = vi.fn<MotionComposerProps['onSubmitMotionSequence']>(async () => {
      throw new Error('PROVIDER_UNAVAILABLE: Install the clip browser first.');
    });
    const { onSubmitMotionSequence } = show({ onSubmitMotionSequence: refused });
    fireEvent.click(screen.getByRole('button', { name: 'Add at playhead' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Install the clip browser first.',
    );
    expect(onSubmitMotionSequence).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Add at playhead' })).toHaveProperty(
      'disabled',
      false,
    );
    expect(screen.queryByText('Baking the motion sequence. This may take a moment.')).toBeNull();
  });

  it('keeps a changed draft when the same sequence changes elsewhere', () => {
    const onSubmitMotionSequence = vi.fn<MotionComposerProps['onSubmitMotionSequence']>(
      async () => undefined,
    );
    const showWith = (moves: readonly MotionSequenceStep[]) => (
      <I18nProvider locale="en">
        <MotionComposer
          project={project()}
          initialSequenceId="reel-1"
          initialMoves={moves}
          startSeconds={1.5}
          trackId="v1"
          submitLabel="Update motion sequence"
          onSubmitMotionSequence={onSubmitMotionSequence}
        />
      </I18nProvider>
    );
    const { rerender } = render(showWith(sequence.moves));
    fireEvent.click(screen.getByRole('button', { name: 'Add move' }));
    expect(screen.getByText('Move 3')).toBeTruthy();
    rerender(showWith([{ moveId: 'slip', speed: 1, pauseAfterMs: 0 }]));
    expect(
      screen.getByText(
        'This motion sequence changed elsewhere while you were editing. Your draft was kept.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Move 3 type' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Update motion sequence' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Load latest' }));
    expect(screen.queryByRole('combobox', { name: 'Move 2 type' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Move 1 type' }).textContent).toContain('Slip');
  });
});
