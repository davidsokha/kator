// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CaptionCue } from '@kator/contracts';
import { DEFAULT_CAPTION_STYLE, createRationalTime } from '@kator/core';
import { I18nProvider } from '../i18n/index.js';
import { CaptionsPanel, type TranslateCaptionsFn } from './CaptionsPanel.js';
import {
  planReplaceCaptionCues,
  planReplaceCaptions,
  planReplaceText,
  planSetCaption,
  type PlannedEdit,
} from './edit-planning.js';
import type { WorkspaceProjectView } from './workspace-store.js';

afterEach(cleanup);

function makeProject(
  cues: readonly {
    clipId: string;
    startMs: number;
    endMs: number;
    text: string;
    locked?: boolean;
    speaker?: string;
    originalText?: string;
    translatedText?: string;
  }[],
  trackLocked = false,
): WorkspaceProjectView {
  return {
    projectId: 'proj-locks',
    projectName: 'Lock Test',
    revision: 'rev-0001',
    fpsNumerator: 30,
    fpsDenominator: 1,
    stage: { width: 1080, height: 1920 },
    media: [],
    tracks: [
      {
        id: 't-captions',
        label: 'Subtitles',
        kind: 'captions',
        locked: trackLocked,
        muted: false,
        captionStyle: DEFAULT_CAPTION_STYLE,
      },
    ],
    clips: cues.map((cue) => ({
      id: cue.clipId,
      mediaId: 'kator:caption',
      trackId: 't-captions',
      label: cue.text,
      startTime: createRationalTime(String(cue.startMs), 1000, 1),
      durationTime: createRationalTime(String(cue.endMs - cue.startMs), 1000, 1),
      sourceIn: createRationalTime('0', 1000, 1),
      sourceOut: createRationalTime(String(cue.endMs - cue.startMs), 1000, 1),
      locked: trackLocked || Boolean(cue.locked),
      lockedProperties: trackLocked ? ['*'] : cue.locked ? ['caption'] : [],
      missing: false,
      caption: {
        text: cue.text,
        ...(cue.originalText ? { originalText: cue.originalText } : {}),
        ...(cue.translatedText ? { translatedText: cue.translatedText } : {}),
        startMs: cue.startMs,
        endMs: cue.endMs,
        ...(cue.speaker ? { speaker: cue.speaker } : {}),
      },
    })),
  };
}

function renderPanel(
  project: WorkspaceProjectView,
  overrides: {
    locale?: 'en' | 'km';
    selectedClipIds?: readonly string[];
    onSubmitEdit?: (plan: PlannedEdit) => Promise<unknown>;
    onSelectClip?: (clipId: string) => void;
    onSeekSeconds?: (seconds: number) => void;
    onPlayLine?: (cue: CaptionCue) => void;
    onTranslate?: TranslateCaptionsFn;
    table?: boolean;
  } = {},
) {
  const onSubmitEdit =
    overrides.onSubmitEdit ??
    vi.fn<(plan: PlannedEdit) => Promise<unknown>>().mockResolvedValue(undefined);
  const onSelectClip = overrides.onSelectClip ?? vi.fn<(clipId: string) => void>();
  const onSeekSeconds = overrides.onSeekSeconds ?? vi.fn<(seconds: number) => void>();
  const onPlayLine = overrides.onPlayLine ?? vi.fn<(cue: CaptionCue) => void>();
  render(
    <I18nProvider locale={overrides.locale ?? 'en'}>
      <CaptionsPanel
        project={project}
        playheadSeconds={0}
        mediaEndSeconds={10}
        selectedClipIds={overrides.selectedClipIds ?? []}
        disabled={false}
        table={overrides.table ?? true}
        onSeekSeconds={onSeekSeconds}
        onPlayLine={onPlayLine}
        onSelectClip={onSelectClip}
        onDraft={vi.fn()}
        onSubmitEdit={onSubmitEdit}
        {...(overrides.onTranslate ? { onTranslate: overrides.onTranslate } : {})}
      />
    </I18nProvider>,
  );
  return { onSubmitEdit, onSelectClip, onSeekSeconds, onPlayLine };
}

describe('locked caption controls', () => {
  const mixed = makeProject([
    {
      clipId: 'cap-orig',
      startMs: 200,
      endMs: 1200,
      text: 'សួស្តី',
      originalText: 'Hello',
      speaker: 'A',
      locked: true,
    },
    {
      clipId: 'cap-trans',
      startMs: 1500,
      endMs: 2500,
      text: 'Line two',
      translatedText: 'បន្ទាត់ទីពីរ',
      locked: false,
    },
    {
      clipId: 'cap-plain',
      startMs: 3000,
      endMs: 4000,
      text: 'Editable line',
      locked: false,
    },
  ]);

  it('disables edit, timing, speaker and delete on locked rows while keeping navigation and unlocked edits enabled', () => {
    const { onSubmitEdit, onSelectClip, onSeekSeconds, onPlayLine } = renderPanel(mixed);

    // Locked row (subtitle 1)
    const row1 = screen.getByRole('textbox', { name: 'Subtitle 1 text' }).closest('li')!;
    expect(row1.getAttribute('data-locked')).toBe('true');
    expect(row1.textContent).toContain('locked');
    expect(
      (screen.getByRole('textbox', { name: 'Subtitle 1 start' }) as HTMLInputElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('textbox', { name: 'Subtitle 1 end' }) as HTMLInputElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('combobox', { name: 'Subtitle 1 speaker' }) as HTMLInputElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('textbox', { name: 'Subtitle 1 text' }) as HTMLTextAreaElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Delete subtitle 1' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    // Navigation and playback stay enabled on locked row.
    const goto1 = screen.getByRole('button', { name: 'Go to subtitle 1' }) as HTMLButtonElement;
    const play1 = screen.getByRole('button', { name: 'Play subtitle 1' }) as HTMLButtonElement;
    expect(goto1.disabled).toBe(false);
    expect(play1.disabled).toBe(false);
    fireEvent.click(goto1);
    fireEvent.click(play1);
    expect(onSelectClip).toHaveBeenCalledWith('cap-orig');
    expect(onSeekSeconds).toHaveBeenCalledWith(0.2);
    expect(onPlayLine).toHaveBeenCalledTimes(1);
    expect(onSubmitEdit).not.toHaveBeenCalled();

    // Unlocked row (subtitle 3) stays editable and deletable without lock marker.
    const row3 = screen.getByRole('textbox', { name: 'Subtitle 3 text' }).closest('li')!;
    expect(row3.getAttribute('data-locked')).toBeNull();
    const text3 = screen.getByRole('textbox', { name: 'Subtitle 3 text' }) as HTMLTextAreaElement;
    expect(text3.disabled).toBe(false);
    expect(
      (screen.getByRole('button', { name: 'Delete subtitle 3' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    // Add at playhead stays enabled when only individual captions are locked; Import is blocked.
    expect(
      (screen.getByRole('button', { name: 'Add at playhead' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    const importBtn = screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement;
    expect(importBtn.disabled).toBe(true);
    expect(importBtn.title).toMatch(/Unlock the locked subtitles/i);

    fireEvent.change(text3, { target: { value: 'Updated line' } });
    fireEvent.blur(text3);
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    expect((onSubmitEdit as ReturnType<typeof vi.fn>).mock.calls[0]![0].commands[0]).toMatchObject({
      kind: 'setCaption',
      cue: { clipId: 'cap-plain', text: 'Updated line' },
    });
  });

  it('disables only the version switch option that would change a locked caption', () => {
    const { onSubmitEdit } = renderPanel(mixed);
    const original = screen.getByRole('button', { name: 'Original' }) as HTMLButtonElement;
    const translated = screen.getByRole('button', { name: 'Translated' }) as HTMLButtonElement;

    // Switching to Original would modify locked cap-orig (has originalText).
    expect(original.disabled).toBe(true);
    expect(original.title).toMatch(/locked subtitle/i);
    // Switching to Translated affects only unlocked cap-trans (has translatedText).
    expect(translated.disabled).toBe(false);

    fireEvent.click(translated);
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    const cues = (onSubmitEdit as ReturnType<typeof vi.fn>).mock.calls[0]![0].commands[0].cues;
    expect(cues[0]).toEqual({
      clipId: 'cap-orig',
      startMs: 200,
      endMs: 1200,
      text: 'សួស្តី',
      originalText: 'Hello',
      speaker: 'A',
    });
    expect(cues[1]).toEqual({
      clipId: 'cap-trans',
      startMs: 1500,
      endMs: 2500,
      text: 'បន្ទាត់ទីពីរ',
      originalText: 'Line two',
    });
  });

  it('disables Find and replace submit for locked-only and mixed matches with localized text and allows unlocked-only', () => {
    const mixedReplace = makeProject([
      { clipId: 'cap-locked', startMs: 200, endMs: 1200, text: 'Hello OnlyLocked', locked: true },
      { clipId: 'cap-mixed', startMs: 1500, endMs: 2500, text: 'Hello unlocked', locked: false },
      { clipId: 'cap-plain', startMs: 3000, endMs: 4000, text: 'Editable line', locked: false },
    ]);
    const { onSubmitEdit } = renderPanel(mixedReplace);
    fireEvent.click(screen.getByRole('button', { name: 'Find and replace' }));
    const findInput = screen.getByRole('textbox', { name: 'Find' });
    const replaceInput = screen.getByRole('textbox', { name: 'Replace with' });

    // Locked-only match disables submit and shows localized explanation; search stays active.
    fireEvent.input(findInput, { target: { value: 'OnlyLocked' } });
    fireEvent.change(findInput, { target: { value: 'OnlyLocked' } });
    fireEvent.input(replaceInput, { target: { value: 'changed' } });
    fireEvent.change(replaceInput, { target: { value: 'changed' } });
    const lockedOnlyBtn = screen.getByRole('button', { name: 'Replace 1' }) as HTMLButtonElement;
    expect(lockedOnlyBtn.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe(
      'Unlock matching locked subtitles before replacing.',
    );
    fireEvent.submit(findInput.closest('form')!);
    expect(onSubmitEdit).not.toHaveBeenCalled();

    // Mixed match (1 locked + 1 unlocked) disables submit with zero partial writes.
    fireEvent.input(findInput, { target: { value: 'Hello' } });
    fireEvent.change(findInput, { target: { value: 'Hello' } });
    const mixedBtn = screen.getByRole('button', { name: 'Replace 2' }) as HTMLButtonElement;
    expect(mixedBtn.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe(
      'Unlock matching locked subtitles before replacing.',
    );
    fireEvent.submit(findInput.closest('form')!);
    expect(onSubmitEdit).not.toHaveBeenCalled();

    // Unlocked-only match re-enables submit and commits cleanly.
    fireEvent.input(findInput, { target: { value: 'Editable' } });
    fireEvent.change(findInput, { target: { value: 'Editable' } });
    fireEvent.input(replaceInput, { target: { value: 'Updated' } });
    fireEvent.change(replaceInput, { target: { value: 'Updated' } });
    const unlockedBtn = screen.getByRole('button', { name: 'Replace 1' }) as HTMLButtonElement;
    expect(unlockedBtn.disabled).toBe(false);
    fireEvent.click(unlockedBtn);
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    expect((onSubmitEdit as ReturnType<typeof vi.fn>).mock.calls[0]![0].commands[0].cues).toEqual([
      { clipId: 'cap-locked', startMs: 200, endMs: 1200, text: 'Hello OnlyLocked' },
      { clipId: 'cap-mixed', startMs: 1500, endMs: 2500, text: 'Hello unlocked' },
      { clipId: 'cap-plain', startMs: 3000, endMs: 4000, text: 'Updated line' },
    ]);
  });

  it('shows Khmer explanation when Find and replace matches a locked subtitle', () => {
    renderPanel(mixed, { locale: 'km' });
    fireEvent.click(screen.getByRole('button', { name: 'ស្វែងរក និងជំនួស' }));
    const findInput = screen.getByRole('textbox', { name: 'ស្វែងរក' });
    fireEvent.input(findInput, { target: { value: 'សួស្តី' } });
    fireEvent.change(findInput, { target: { value: 'សួស្តី' } });
    const btn = screen.getByRole('button', { name: 'ជំនួស 1' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('សូមដោះសោអក្សររត់ដែលត្រូវគ្នានិងជាប់សោសិន មុននឹងជំនួស។');
  });

  it('does not add per-row lock markers when the whole subtitle track is locked', () => {
    renderPanel(
      makeProject([{ clipId: 'c1', startMs: 0, endMs: 1000, text: 'Track locked' }], true),
    );
    const row = screen.getByRole('textbox', { name: 'Subtitle 1 text' }).closest('li')!;
    expect(row.getAttribute('data-locked')).toBeNull();
    expect(
      (screen.getByRole('textbox', { name: 'Subtitle 1 text' }) as HTMLTextAreaElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Add at playhead' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('renders Khmer lock labels and tooltips cleanly', () => {
    renderPanel(mixed, { locale: 'km' });
    const row1 = screen.getByRole('textbox', { name: 'អត្ថបទអក្សររត់ 1' }).closest('li')!;
    expect(row1.textContent).toContain('ជាប់សោ');
    const del1 = screen.getByRole('button', { name: 'លុបអក្សររត់ 1' }) as HTMLButtonElement;
    expect(del1.disabled).toBe(true);
    expect(del1.title).toContain('ជាប់សោ');
    const original = screen.getByRole('button', { name: 'អត្ថបទដើម' }) as HTMLButtonElement;
    expect(original.disabled).toBe(true);
    expect(original.title).toContain('ជាប់សោ');
  });

  it('excludes locked cues from translation scope without expanding a locked selection to unrelated cues', () => {
    const onTranslate = vi.fn<TranslateCaptionsFn>().mockResolvedValue({
      targetLanguage: 'km',
      model: 'test',
      cues: [{ id: 'cap-plain', text: 'បានកែ' }],
    });
    const pair = makeProject([
      { clipId: 'cap-locked', startMs: 0, endMs: 1000, text: 'Locked English', locked: true },
      { clipId: 'cap-plain', startMs: 1200, endMs: 2200, text: 'Unlocked English' },
    ]);

    // Selecting only the locked cue must not expand translation to cap-plain.
    renderPanel(pair, { onTranslate, selectedClipIds: ['cap-locked'] });
    expect(screen.queryByRole('button', { name: 'Translate to Khmer' })).toBeNull();
    cleanup();

    // Selecting both cues sends only the unlocked one.
    renderPanel(pair, { onTranslate, selectedClipIds: ['cap-locked', 'cap-plain'] });
    fireEvent.click(screen.getByRole('button', { name: 'Translate to Khmer' }));
    expect(onTranslate.mock.calls[0]![0].cues).toEqual([
      { id: 'cap-plain', startMs: 1200, endMs: 2200, text: 'Unlocked English' },
    ]);
  });

  it('enforces per-caption lock checks in edit planners while allowing untouched locked cues', () => {
    expect(
      planSetCaption(mixed, { clipId: 'cap-orig', startMs: 200, endMs: 1200, text: 'Changed' }),
    ).toEqual({ ok: false, reason: 'Unlock this subtitle before editing it.' });

    // Adding a brand-new unlocked caption still succeeds.
    expect(planSetCaption(mixed, { startMs: 5000, endMs: 6000, text: 'New caption' }).ok).toBe(
      true,
    );

    // Replacing all captions is refused when a caption is locked.
    expect(planReplaceCaptions(mixed, [{ startMs: 0, endMs: 1000, text: 'Fresh' }])).toEqual({
      ok: false,
      reason: 'Unlock the locked subtitles before replacing them.',
    });

    // Modifying a locked cue in planReplaceCaptionCues fails; leaving it unchanged succeeds.
    const untouched = mixed.clips.map((c) => ({ clipId: c.id, ...c.caption! }));
    expect(
      planReplaceCaptionCues(
        mixed,
        untouched.map((c) => (c.clipId === 'cap-plain' ? { ...c, text: 'OK' } : c)),
      ).ok,
    ).toBe(true);
    expect(
      planReplaceCaptionCues(
        mixed,
        untouched.map((c) => (c.clipId === 'cap-orig' ? { ...c, text: 'Nope' } : c)),
      ),
    ).toEqual({ ok: false, reason: 'Unlock the locked subtitles before changing them.' });
    expect(planReplaceCaptionCues(mixed, untouched.slice(1))).toEqual({
      ok: false,
      reason: 'Unlock the locked subtitles before changing them.',
    });

    // planReplaceText refuses matches inside locked cues and allows matches inside unlocked cues.
    expect(planReplaceText(mixed, 'សួស្តី', 'ជំរាបសួរ')).toEqual({
      ok: false,
      reason: 'Unlock the locked subtitles before changing them.',
    });
    expect(planReplaceText(mixed, 'Editable', 'Updated').ok).toBe(true);
  });
});
