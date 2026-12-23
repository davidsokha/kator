// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CAPTION_STYLE, createRationalTime } from '@kator/core';
import { I18nProvider } from '../i18n/index.js';
import { CaptionsPanel } from './CaptionsPanel.js';
import type { WorkspaceProjectView } from './workspace-store.js';

afterEach(cleanup);

function makeProject(
  cues: readonly {
    clipId: string;
    startMs: number;
    endMs: number;
    text: string;
    speaker?: string;
    originalText?: string;
    translatedText?: string;
  }[],
): WorkspaceProjectView {
  return {
    projectId: 'proj-translate',
    projectName: 'Translate Test',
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
        locked: false,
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
      locked: false,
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

describe('one-click subtitle translation', () => {
  it('switches both ways offline, preserving edits, speakers and untranslated lines', async () => {
    const submit = vi.fn().mockResolvedValue(undefined);
    const translate = vi.fn().mockResolvedValue({
      targetLanguage: 'km',
      model: 'test',
      cues: [{ id: 'c2', text: 'សួស្តី' }],
    });
    const renderPanel = (project: WorkspaceProjectView) => (
      <I18nProvider locale="en">
        <CaptionsPanel
          project={project}
          playheadSeconds={0}
          mediaEndSeconds={10}
          selectedClipIds={[]}
          disabled={false}
          table
          onSeekSeconds={vi.fn()}
          onPlayLine={vi.fn()}
          onSelectClip={vi.fn()}
          onDraft={vi.fn()}
          onSubmitEdit={submit}
          onTranslate={translate}
        />
      </I18nProvider>
    );
    const first = {
      clipId: 'c1',
      startMs: 0,
      endMs: 1000,
      text: 'សួស្តី',
      originalText: 'Hello',
      speaker: 'A',
    };
    const second = { clipId: 'c2', startMs: 1200, endMs: 2000, text: 'Untranslated' };
    const view = render(renderPanel(makeProject([first, second])));
    const original = screen.getByRole('button', { name: 'Original' });
    expect(original.closest('[data-agent-confirm]')).toBeTruthy();
    fireEvent.click(original);
    const cues = submit.mock.calls[0]![0].commands[0].cues;
    expect(cues).toEqual([
      { clipId: 'c1', startMs: 0, endMs: 1000, text: 'Hello', translatedText: 'សួស្តី', speaker: 'A' },
      second,
    ]);
    view.rerender(renderPanel(makeProject([{ ...cues[0], text: 'Hi' }, second])));
    fireEvent.click(screen.getByRole('button', { name: 'Translated' }));
    expect(submit.mock.calls[1]![0].commands[0].cues).toEqual([
      { ...first, originalText: 'Hi' },
      second,
    ]);
    expect(translate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Translate to Khmer' }));
    expect(translate.mock.calls[0]![0].cues).toEqual([
      { id: 'c2', startMs: 1200, endMs: 2000, text: 'Untranslated' },
    ]);
    await screen.findByRole('button', { name: 'Apply translation' });
  });
  it('translates English lines to Khmer after review and preserves IDs, times, and speakers', async () => {
    const onSubmitEdit = vi.fn().mockResolvedValue(undefined);
    const onTranslate = vi.fn().mockResolvedValue({
      targetLanguage: 'km' as const,
      model: 'gpt-test',
      cues: [
        { id: 'c1', text: 'ព្រះរាជាមានបុត្រីបីអង្គ។' },
        { id: 'c2', text: 'ពួកគេទៅណារាល់យប់?' },
      ],
    });
    render(
      <I18nProvider locale="en">
        <CaptionsPanel
          project={makeProject([
            {
              clipId: 'c1',
              startMs: 0,
              endMs: 2000,
              text: 'The king had three daughters.',
              speaker: 'Narrator',
            },
            { clipId: 'c2', startMs: 2100, endMs: 4000, text: 'Where did they go every night?' },
          ])}
          playheadSeconds={0}
          mediaEndSeconds={10}
          selectedClipIds={[]}
          disabled={false}
          table
          onSeekSeconds={vi.fn()}
          onPlayLine={vi.fn()}
          onSelectClip={vi.fn()}
          onDraft={vi.fn()}
          onSubmitEdit={onSubmitEdit}
          onTranslate={onTranslate}
          translationModelLabel="GPT Test"
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Translate to Khmer' }));

    const apply = await screen.findByRole('button', { name: 'Apply translation' });
    expect(onSubmitEdit).not.toHaveBeenCalled();
    fireEvent.click(apply);
    await waitFor(() => expect(onSubmitEdit).toHaveBeenCalledTimes(1));
    expect(onTranslate).toHaveBeenCalledWith(
      {
        targetLanguage: 'km',
        cues: [
          { id: 'c1', startMs: 0, endMs: 2000, text: 'The king had three daughters.' },
          { id: 'c2', startMs: 2100, endMs: 4000, text: 'Where did they go every night?' },
        ],
      },
      expect.any(AbortSignal),
    );
    const edit = onSubmitEdit.mock.calls[0]![0];
    expect(edit.commands).toHaveLength(1);
    expect(edit.commands[0]).toMatchObject({
      kind: 'setCaptions',
      trackId: 't-captions',
      cues: [
        {
          clipId: 'c1',
          startMs: 0,
          endMs: 2000,
          originalText: 'The king had three daughters.',
          text: 'ព្រះរាជាមានបុត្រីបីអង្គ។',
          speaker: 'Narrator',
        },
        {
          clipId: 'c2',
          startMs: 2100,
          endMs: 4000,
          text: 'ពួកគេទៅណារាល់យប់?',
        },
      ],
    });
    expect(await screen.findByText(/Translated 2 lines to Khmer with gpt-test/i)).toBeTruthy();
  });

  it('offers Translate to English when the subtitles are already mostly Khmer', () => {
    render(
      <I18nProvider locale="en">
        <CaptionsPanel
          project={makeProject([
            { clipId: 'k1', startMs: 0, endMs: 2000, text: 'សួស្តីព្រះនាងទាំងបីអង្គ' },
          ])}
          playheadSeconds={0}
          mediaEndSeconds={5}
          selectedClipIds={[]}
          disabled={false}
          onSeekSeconds={vi.fn()}
          onPlayLine={vi.fn()}
          onSelectClip={vi.fn()}
          onDraft={vi.fn()}
          onSubmitEdit={vi.fn().mockResolvedValue(undefined)}
          onTranslate={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole('button', { name: 'Translate to English' })).toBeTruthy();
  });

  it('cancels an in-flight translation without submitting an edit', async () => {
    const onSubmitEdit = vi.fn().mockResolvedValue(undefined);
    let capturedSignal: AbortSignal | undefined;
    const onTranslate = vi.fn(
      (_input, signal?: AbortSignal) =>
        new Promise<never>(() => {
          capturedSignal = signal;
        }),
    );
    render(
      <I18nProvider locale="en">
        <CaptionsPanel
          project={makeProject([{ clipId: 'c1', startMs: 0, endMs: 2000, text: 'Hello world' }])}
          playheadSeconds={0}
          mediaEndSeconds={5}
          selectedClipIds={[]}
          disabled={false}
          onSeekSeconds={vi.fn()}
          onPlayLine={vi.fn()}
          onSelectClip={vi.fn()}
          onDraft={vi.fn()}
          onSubmitEdit={onSubmitEdit}
          onTranslate={onTranslate}
          translationModelLabel="GPT Test"
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Translate to Khmer' }));
    const cancel = await screen.findByRole('button', { name: 'Cancel' });
    fireEvent.click(cancel);
    expect(capturedSignal?.aborted).toBe(true);
    expect(onSubmitEdit).not.toHaveBeenCalled();
  });

  it('leaves subtitles untouched and shows a warning when translation fails', async () => {
    const onSubmitEdit = vi.fn().mockResolvedValue(undefined);
    render(
      <I18nProvider locale="en">
        <CaptionsPanel
          project={makeProject([{ clipId: 'c1', startMs: 0, endMs: 2000, text: 'Hello world' }])}
          playheadSeconds={0}
          mediaEndSeconds={5}
          selectedClipIds={[]}
          disabled={false}
          onSeekSeconds={vi.fn()}
          onPlayLine={vi.fn()}
          onSelectClip={vi.fn()}
          onDraft={vi.fn()}
          onSubmitEdit={onSubmitEdit}
          onTranslate={vi.fn().mockRejectedValue(new Error('No live translation provider'))}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Translate to Khmer' }));
    expect(await screen.findByText(/No live translation provider/)).toBeTruthy();
    expect(onSubmitEdit).not.toHaveBeenCalled();
  });
});
