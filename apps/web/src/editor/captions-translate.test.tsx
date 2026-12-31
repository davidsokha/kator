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
    expect(submit.mock.calls[0]![1]).toBeUndefined();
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
    expect(onSubmitEdit.mock.calls[0]![1]).toEqual({ waitForCommit: true });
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

  it('blocks applying a translation review if a previewed cue becomes locked without a revision bump', async () => {
    let resolveDeferred!: (value: {
      targetLanguage: 'km';
      model: string;
      cues: { id: string; text: string }[];
    }) => void;
    const onTranslate = vi.fn(
      () =>
        new Promise<{
          targetLanguage: 'km';
          model: string;
          cues: { id: string; text: string }[];
        }>((resolve) => {
          resolveDeferred = resolve;
        }),
    );
    const onSubmitEdit = vi.fn().mockResolvedValue(undefined);
    const base = makeProject([
      { clipId: 'c1', startMs: 0, endMs: 1000, text: 'Hello' },
      { clipId: 'c2', startMs: 1200, endMs: 2200, text: 'World' },
    ]);
    const renderView = (project: WorkspaceProjectView) => (
      <I18nProvider locale="en">
        <CaptionsPanel
          project={project}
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
        />
      </I18nProvider>
    );

    const view = render(renderView(base));
    fireEvent.click(screen.getByRole('button', { name: 'Translate to Khmer' }));

    // Same revision (rev-0001), but c1 becomes locked while translation is in flight.
    const lockedSameRev: WorkspaceProjectView = {
      ...base,
      clips: base.clips.map((clip) =>
        clip.id === 'c1' ? { ...clip, locked: true, lockedProperties: ['caption'] } : clip,
      ),
    };
    view.rerender(renderView(lockedSameRev));

    resolveDeferred({
      targetLanguage: 'km',
      model: 'mock',
      cues: [
        { id: 'c1', text: 'សួស្តី' },
        { id: 'c2', text: 'ពិភពលោក' },
      ],
    });
    expect(
      await screen.findByText(
        'A subtitle in this translation was locked. Discard this preview and translate again.',
      ),
    ).toBeTruthy();
    const applyBtn = screen.getByRole('button', { name: 'Apply translation' }) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);
    fireEvent.click(applyBtn);
    expect(onSubmitEdit).not.toHaveBeenCalled();
  });

  it('keeps captured request count and scope when selection changes mid-flight', async () => {
    let resolveDeferred!: (value: {
      targetLanguage: 'km';
      model: string;
      cues: { id: string; text: string }[];
    }) => void;
    const onTranslate = vi.fn(
      () =>
        new Promise<{
          targetLanguage: 'km';
          model: string;
          cues: { id: string; text: string }[];
        }>((resolve) => {
          resolveDeferred = resolve;
        }),
    );
    const onSubmitEdit = vi.fn().mockResolvedValue(undefined);
    const project = makeProject([
      { clipId: 'c1', startMs: 0, endMs: 1000, text: 'First' },
      { clipId: 'c2', startMs: 1200, endMs: 2200, text: 'Second' },
      { clipId: 'c3', startMs: 2400, endMs: 3400, text: 'សួស្តី' },
    ]);
    const renderView = (selectedClipIds: readonly string[], modelLabel = 'Model A') => (
      <I18nProvider locale="en">
        <CaptionsPanel
          project={project}
          playheadSeconds={0}
          mediaEndSeconds={5}
          selectedClipIds={selectedClipIds}
          disabled={false}
          onSeekSeconds={vi.fn()}
          onPlayLine={vi.fn()}
          onSelectClip={vi.fn()}
          onDraft={vi.fn()}
          onSubmitEdit={onSubmitEdit}
          onTranslate={onTranslate}
          translationModelLabel={modelLabel}
        />
      </I18nProvider>
    );

    const view = render(renderView(['c1', 'c2'], 'Model A'));
    fireEvent.click(screen.getByRole('button', { name: 'Translate to Khmer' }));
    expect(await screen.findByText('Translating 2 lines to Khmer with Model A…')).toBeTruthy();

    // Switching selection to an opposite-language cue and changing model mid-flight must leave the banner accurate.
    view.rerender(renderView(['c3'], 'Model B'));
    expect(screen.getByText('Translating 2 lines to Khmer with Model A…')).toBeTruthy();

    resolveDeferred({
      targetLanguage: 'km',
      model: 'Model A',
      cues: [
        { id: 'c1', text: 'ទីមួយ' },
        { id: 'c2', text: 'ទីពីរ' },
      ],
    });
    const firstPreview = await screen.findByText('ទីមួយ');
    const review = firstPreview.closest('.kator-translation-review')!;
    expect(review.textContent).toContain('ទីពីរ');
    expect(review.textContent).not.toContain('សួស្តី');

    fireEvent.click(screen.getByRole('button', { name: 'Apply translation' }));
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    const updatedCues = onSubmitEdit.mock.calls[0]![0].commands[0].cues;
    expect(updatedCues.find((c: { clipId: string }) => c.clipId === 'c3')).toEqual({
      clipId: 'c3',
      startMs: 2400,
      endMs: 3400,
      text: 'សួស្តី',
    });
  });

  it('aborts and discards late translation responses across project switches on an unkeyed panel', async () => {
    let signalA: AbortSignal | undefined;
    let resolveA!: (value: {
      targetLanguage: 'km';
      model: string;
      cues: { id: string; text: string }[];
    }) => void;
    const onTranslate = vi.fn(
      (_input: unknown, signal?: AbortSignal) =>
        new Promise<{
          targetLanguage: 'km';
          model: string;
          cues: { id: string; text: string }[];
        }>((resolve) => {
          signalA = signal;
          resolveA = resolve;
        }),
    );
    const onSubmitEdit = vi.fn().mockResolvedValue(undefined);
    const projectA = makeProject([{ clipId: 'c1', startMs: 0, endMs: 1000, text: 'Proj A' }]);
    const projectB: WorkspaceProjectView = {
      ...makeProject([{ clipId: 'c1', startMs: 0, endMs: 1000, text: 'Proj B' }]),
      projectId: 'proj-b',
    };
    const renderView = (project: WorkspaceProjectView) => (
      <I18nProvider locale="en">
        <CaptionsPanel
          project={project}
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
        />
      </I18nProvider>
    );

    const view = render(renderView(projectA));
    fireEvent.click(screen.getByRole('button', { name: 'Translate to Khmer' }));
    await screen.findByRole('button', { name: 'Cancel' });

    view.rerender(renderView(projectB));
    expect(signalA?.aborted).toBe(true);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();

    // Late resolution from project A must never show up in project B.
    resolveA({
      targetLanguage: 'km',
      model: 'mock',
      cues: [{ id: 'c1', text: 'WRONG PROJECT' }],
    });
    await waitFor(() => expect(onTranslate).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('WRONG PROJECT')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apply translation' })).toBeNull();
    expect(onSubmitEdit).not.toHaveBeenCalled();
  });

  it('exits translating state immediately on Cancel and ignores a late superseded resolution', async () => {
    const resolvers: Array<
      (value: { targetLanguage: 'km'; model: string; cues: { id: string; text: string }[] }) => void
    > = [];
    const onTranslate = vi.fn(
      () =>
        new Promise<{
          targetLanguage: 'km';
          model: string;
          cues: { id: string; text: string }[];
        }>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    render(
      <I18nProvider locale="en">
        <CaptionsPanel
          project={makeProject([{ clipId: 'c1', startMs: 0, endMs: 1000, text: 'Hello' }])}
          playheadSeconds={0}
          mediaEndSeconds={5}
          selectedClipIds={[]}
          disabled={false}
          onSeekSeconds={vi.fn()}
          onPlayLine={vi.fn()}
          onSelectClip={vi.fn()}
          onDraft={vi.fn()}
          onSubmitEdit={vi.fn().mockResolvedValue(undefined)}
          onTranslate={onTranslate}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Translate to Khmer' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();

    // Start a fresh request while the cancelled provider promise is still unresolved.
    fireEvent.click(screen.getByRole('button', { name: 'Translate to Khmer' }));
    expect(await screen.findByRole('button', { name: 'Cancel' })).toBeTruthy();

    // Resolving the cancelled first promise must not close the second request or show stale text.
    resolvers[0]!({
      targetLanguage: 'km',
      model: 'mock',
      cues: [{ id: 'c1', text: 'STALE FIRST' }],
    });
    await waitFor(() => expect(onTranslate).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('STALE FIRST')).toBeNull();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();

    resolvers[1]!({
      targetLanguage: 'km',
      model: 'mock',
      cues: [{ id: 'c1', text: 'FRESH SECOND' }],
    });
    expect(await screen.findByText('FRESH SECOND')).toBeTruthy();
  });

  it('waits for Apply translation commit, prevents duplicates, preserves preview on rejection, and supports retry', async () => {
    let call = 0;
    let rejectFirst!: (err: Error) => void;
    let resolveSecond!: () => void;
    const onSubmitEdit = vi.fn(() => {
      call += 1;
      if (call === 1) {
        return new Promise<void>((_resolve, reject) => {
          rejectFirst = reject;
        });
      }
      return new Promise<void>((resolve) => {
        resolveSecond = resolve;
      });
    });
    const onTranslate = vi.fn().mockResolvedValue({
      targetLanguage: 'km',
      model: 'mock-model',
      cues: [{ id: 'c1', text: 'សួស្តីពិភពលោក' }],
    });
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
          translationModelLabel="mock-model"
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Translate to Khmer' }));
    const apply = (await screen.findByRole('button', {
      name: 'Apply translation',
    })) as HTMLButtonElement;

    // Double-clicking sends only once and shows no premature success.
    fireEvent.click(apply);
    fireEvent.click(apply);
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    expect(apply.disabled).toBe(true);
    expect(screen.queryByText(/Translated 1/)).toBeNull();

    // Rejection preserves the reviewed preview, surfaces the real error, and allows retry.
    rejectFirst(new Error('STALE_REVISION: Revision changed elsewhere.'));
    expect(await screen.findByText('Revision changed elsewhere.')).toBeTruthy();
    expect(screen.queryByText(/Translated 1/)).toBeNull();
    expect(screen.getByText('សួស្តីពិភពលោក')).toBeTruthy();
    expect(apply.disabled).toBe(false);

    // Retry succeeds and clears the preview only after resolution.
    fireEvent.click(apply);
    expect(onSubmitEdit).toHaveBeenCalledTimes(2);
    expect(apply.disabled).toBe(true);
    expect(screen.queryByText(/Translated 1/)).toBeNull();
    resolveSecond();
    expect(await screen.findByText(/Translated 1 lines to Khmer with mock-model/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Apply translation' })).toBeNull();
  });

  it('invalidates pending Apply translation identity across A -> B -> A project switches', async () => {
    const editResolvers: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
    const onSubmitEdit = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          editResolvers.push({ resolve, reject });
        }),
    );
    const onTranslate = vi.fn().mockResolvedValue({
      targetLanguage: 'km',
      model: 'mock-model',
      cues: [{ id: 'c1', text: 'សួស្តី' }],
    });
    const projectA = makeProject([{ clipId: 'c1', startMs: 0, endMs: 1000, text: 'Proj A' }]);
    const projectB: WorkspaceProjectView = {
      ...makeProject([{ clipId: 'c1', startMs: 0, endMs: 1000, text: 'Proj B' }]),
      projectId: 'proj-b',
    };
    const renderView = (project: WorkspaceProjectView) => (
      <I18nProvider locale="en">
        <CaptionsPanel
          project={project}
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
          translationModelLabel="mock-model"
        />
      </I18nProvider>
    );

    // Start apply #1 on project A.
    const view = render(renderView(projectA));
    fireEvent.click(screen.getByRole('button', { name: 'Translate to Khmer' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply translation' }));
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);

    // Switch A -> B -> A while apply #1 is still pending.
    view.rerender(renderView(projectB));
    view.rerender(renderView(projectA));

    // Start apply #2 on returned project A.
    fireEvent.click(screen.getByRole('button', { name: 'Translate to Khmer' }));
    const apply2 = (await screen.findByRole('button', {
      name: 'Apply translation',
    })) as HTMLButtonElement;
    fireEvent.click(apply2);
    expect(onSubmitEdit).toHaveBeenCalledTimes(2);
    expect(apply2.disabled).toBe(true);

    // Late rejection of apply #1 must not clear apply #2's pending state or show an error.
    editResolvers[0]!.reject(new Error('OLD_PROJECT_FAILURE'));
    await waitFor(() => expect(onSubmitEdit).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('OLD_PROJECT_FAILURE')).toBeNull();
    expect(apply2.disabled).toBe(true);

    // Resolving apply #2 clears preview and shows the success banner.
    editResolvers[1]!.resolve();
    expect(await screen.findByText(/Translated 1 lines to Khmer with mock-model/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Apply translation' })).toBeNull();
  });
});
