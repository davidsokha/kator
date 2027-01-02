// @vitest-environment jsdom
import { SUBTITLE_ACQUISITION_ERROR_CODES } from '@kator/contracts';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_OCR_REGION } from '@kator/contracts';
import type {
  LocalTaskStatus,
  OcrReadiness,
  OcrSampleResult,
  SourceTranscript,
  TranscriptReview,
  TranscriptStatus,
} from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { KatorRpcError } from '../agent-client.js';
import { I18nProvider } from '../i18n/index.js';
import type { PlannedEdit } from './edit-planning.js';
import {
  describeTranscriptError,
  ocrSampleTimeMs,
  TranscriptPanel,
  type TranscriptApi,
} from './TranscriptPanel.js';
import type { WorkspaceProjectView } from './workspace-store.js';

const ms = (value: number) => createRationalTime(String(value), 1000, 1);
const frames = (value: number) => createRationalTime(String(value), 30, 1);
const TRANSCRIPT_ID = 'tr-0123456789abcdef';

const PROJECT: WorkspaceProjectView = {
  projectId: 'p1',
  projectName: 'P',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  media: [
    {
      id: 'm1',
      name: 'drama.mp4',
      kind: 'video',
      durationSeconds: 60,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
    },
  ],
  tracks: [
    { id: 'v1', label: 'V1', kind: 'video', locked: false, hidden: false, muted: false },
    { id: 't1', label: 'Subs', kind: 'captions', locked: false, hidden: false, muted: false },
  ],
  clips: [
    {
      id: 'c1',
      mediaId: 'm1',
      trackId: 'v1',
      label: 'Ep 1',
      startTime: frames(0),
      durationTime: frames(300),
      sourceIn: frames(0),
      sourceOut: frames(300),
      locked: false,
      missing: false,
    },
  ],
};

function transcript(cues: readonly [string, number, number, string][]): SourceTranscript {
  return {
    schemaVersion: 'kator.source-transcript.v1',
    transcriptId: TRANSCRIPT_ID,
    supersedes: null,
    asset: { assetId: 'm1', sha256: 'a'.repeat(64) },
    origin: {
      kind: 'external-file',
      fileSha256: 'b'.repeat(64),
      format: 'srt',
      offset: null,
      parserVersion: 'p1',
    },
    language: { tag: 'en', basis: 'user' },
    timePrecision: { rateNumerator: 1000, rateDenominator: 1 },
    cues: cues.map(([cueId, start, end, text], ordinal) => ({
      cueId,
      ordinal,
      start: ms(start),
      end: ms(end),
      text,
      speaker: null,
    })),
    report: { dropped: 0, ignoredConstructs: {}, warnings: [], truncated: false },
    contentHash: 'c'.repeat(64),
  };
}

function review(version: number, cues: TranscriptReview['cues'] = {}): TranscriptReview {
  return {
    schemaVersion: 'kator.transcript-review.v1',
    transcriptId: TRANSCRIPT_ID,
    baseContentHash: 'c'.repeat(64),
    version,
    cues,
  };
}

function fakeApi(
  options: {
    cues?: readonly [string, number, number, string][];
    status?: TranscriptStatus;
    /** Cue ids already marked reviewed in the stored review. Default: every line. */
    reviewed?: readonly string[];
    saveReview?: TranscriptApi['saveReview'];
    ocrReadiness?: OcrReadiness;
    ocrSample?: TranscriptApi['ocrSample'];
    tasks?: TranscriptApi['tasks'];
    cancelTask?: TranscriptApi['cancelTask'];
    removeTranscript?: TranscriptApi['removeTranscript'];
  } = {},
): TranscriptApi & {
  saveReview: ReturnType<typeof vi.fn>;
  ocrSample: ReturnType<typeof vi.fn>;
} {
  const cues = options.cues ?? [
    ['cue-00001', 1000, 2000, 'Hello'],
    ['cue-00002', 3000, 4000, 'World'],
  ];
  const status = options.status ?? 'current';
  const reviewedIds = options.reviewed ?? cues.map(([cueId]) => cueId);
  const reviewedCues = Object.fromEntries(
    reviewedIds.map((cueId) => [cueId, { status: 'reviewed' as const }]),
  ) as TranscriptReview['cues'];
  const saveReview = vi.fn(
    options.saveReview ??
      ((_id: string, expected: number) => Promise.resolve({ review: review(expected + 1) })),
  );
  return {
    listFolder: vi.fn(() =>
      Promise.resolve({ path: '/subs', parent: null, entries: [], roots: [] } as never),
    ),
    sources: vi.fn(() => Promise.resolve([])),
    list: vi.fn(() =>
      Promise.resolve([
        {
          transcriptId: TRANSCRIPT_ID,
          assetId: 'm1',
          origin: { kind: 'external-file' as const, format: 'srt', sourceName: 'ep1.srt' },
          language: { tag: 'en', basis: 'user' },
          cueCount: cues.length,
          dropped: 0,
          supersedes: null,
          status,
          acquiredAt: '2026-12-14T00:00:00.000Z',
        },
      ]),
    ),
    get: vi.fn(() => Promise.resolve({ transcript: transcript(cues), status })),
    acquire: vi.fn(),
    getReview: vi.fn(() =>
      Promise.resolve({ review: review(reviewedIds.length ? 1 : 0, reviewedCues), status }),
    ),
    saveReview,
    ocrSample: vi.fn(
      options.ocrSample ??
        (() =>
          Promise.resolve({
            atMs: 0,
            region: DEFAULT_OCR_REGION,
            text: 'Sample line',
            confidence: 0.9,
          })),
    ),
    ...(options.ocrReadiness === undefined
      ? {}
      : {
          ocrReadiness: vi.fn(() => Promise.resolve(options.ocrReadiness!)),
        }),
    ...(options.tasks === undefined ? {} : { tasks: options.tasks }),
    ...(options.cancelTask === undefined ? {} : { cancelTask: options.cancelTask }),
    ...(options.removeTranscript === undefined
      ? {}
      : { removeTranscript: options.removeTranscript }),
  };
}

async function open(
  api: TranscriptApi,
  onSubmitEdit = vi.fn(() => Promise.resolve({})),
  disabled = false,
) {
  render(
    <TranscriptPanel
      project={PROJECT}
      api={api}
      disabled={disabled}
      onSubmitEdit={onSubmitEdit as (plan: PlannedEdit) => Promise<unknown>}
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: /ep1\.srt/ }));
  const reviewToggle = await screen.findByRole('button', { name: 'Review (optional)' });
  if (reviewToggle.getAttribute('aria-expanded') === 'false') fireEvent.click(reviewToggle);
  await screen.findByLabelText('Text at 0:01.00');
  return onSubmitEdit;
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('TranscriptPanel', () => {
  it('offers explicit Whisper repair and rechecks without starting transcription', async () => {
    Element.prototype.getAnimations ??= () => [];
    const ready = { workerAvailable: true, modelInstalled: true, workerProblem: null };
    const missing = {
      ...ready,
      workerAvailable: false,
      workerProblem: 'whisper-cli-missing' as const,
    };
    const repair = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    const api = {
      ...fakeApi(),
      asrReadiness: vi
        .fn()
        .mockResolvedValueOnce({ fast: ready, accurate: missing })
        .mockResolvedValue({ fast: ready, accurate: ready }),
      acquire: vi.fn(),
    };
    render(
      <TranscriptPanel
        project={PROJECT}
        api={api}
        disabled={false}
        onSubmitEdit={vi.fn()}
        onRepairWhisper={repair}
      />,
    );
    fireEvent.click(await screen.findByRole('combobox', { name: 'Transcription mode' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Accurate', hidden: true }));
    const button = await screen.findByRole('button', { name: 'Repair Whisper' });
    expect(button.hasAttribute('data-agent-confirm')).toBe(true);
    expect(repair).not.toHaveBeenCalled();
    fireEvent.click(button);
    await screen.findByText(/Repair failed/);
    fireEvent.click(button);
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Transcribe speech' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect(api.acquire).not.toHaveBeenCalled();
  });
  it('selects Krama as soon as Khmer is chosen, at either speed and without Whisper', async () => {
    Element.prototype.getAnimations ??= () => [];
    const missing = { workerAvailable: false, modelInstalled: false, workerProblem: null };
    const api = {
      ...fakeApi(),
      asrReadiness: async () => ({ fast: missing, accurate: missing, kramaAvailable: true }),
      acquire: vi.fn().mockRejectedValue(new Error('unavailable')),
    };
    render(<TranscriptPanel project={PROJECT} api={api} disabled={false} onSubmitEdit={vi.fn()} />);
    const action = (await screen.findByRole('button', {
      name: 'Transcribe speech',
    })) as HTMLButtonElement;
    expect(action.disabled).toBe(true);
    await screen.findByText('Model · Cohere Transcribe 2 Nano Q8_0');
    expect(screen.getByText(/For Khmer speech, choose Khmer/)).toBeTruthy();
    fireEvent.click(screen.getByRole('combobox', { name: 'Speech language' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Khmer', hidden: true }));
    await screen.findByText('Model · Krama INT8');
    expect(screen.queryByText(/For Khmer speech, choose Khmer/)).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Transcription mode' }).textContent).toContain(
      'Accurate',
    );
    expect(action.hasAttribute('data-agent-confirm')).toBe(true);
    expect(action.disabled).toBe(false);
    fireEvent.click(action);
    expect(api.acquire).toHaveBeenCalledWith('m1', {
      kind: 'asr',
      mode: 'accurate',
      language: 'km',
    });
    // The next video starts with the same language.
    cleanup();
    render(<TranscriptPanel project={PROJECT} api={api} disabled={false} onSubmitEdit={vi.fn()} />);
    await screen.findByText('Model · Krama INT8');
  });
  it('shows an empty state and no review before anything is read', async () => {
    const api = fakeApi();
    (api.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    render(<TranscriptPanel project={PROJECT} api={api} disabled={false} onSubmitEdit={vi.fn()} />);
    expect(await screen.findByText('No transcripts yet')).toBeTruthy();
    expect(screen.getByText('Read subtitles to get started.')).toBeTruthy();
    expect(screen.queryByText('Add to subtitles')).toBeNull();
    expect(screen.queryByText('Tracks inside the video')).toBeNull();
  });

  it('lists the lines of a transcript and counts review progress', async () => {
    await open(fakeApi({ reviewed: [] }));
    expect(screen.getByText('0 of 2 reviewed')).toBeTruthy();
    expect((screen.getByLabelText('Text at 0:03.00') as HTMLTextAreaElement).value).toBe('World');
  });

  it('saves a status change against the loaded review version', async () => {
    const api = fakeApi({ reviewed: [] });
    await open(api);
    const row = screen.getByLabelText('Text at 0:01.00').closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Reviewed' }));
    await waitFor(() => expect(api.saveReview).toHaveBeenCalledTimes(1));
    expect(api.saveReview).toHaveBeenCalledWith(TRANSCRIPT_ID, 0, [
      { cueId: 'cue-00001', status: 'reviewed' },
    ]);
  });

  it('saves a corrected text on blur, and an unchanged text saves nothing', async () => {
    const api = fakeApi({ reviewed: [] });
    await open(api);
    const box = screen.getByLabelText('Text at 0:01.00');
    fireEvent.blur(box);
    expect(api.saveReview).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: 'Hello there' } });
    fireEvent.blur(box);
    await waitFor(() => expect(api.saveReview).toHaveBeenCalledTimes(1));
    expect(api.saveReview).toHaveBeenCalledWith(TRANSCRIPT_ID, 0, [
      { cueId: 'cue-00001', text: 'Hello there' },
    ]);
  });

  it('reloads and says so when the review changed somewhere else', async () => {
    const api = fakeApi({
      saveReview: () =>
        Promise.reject(new KatorRpcError('REVIEW_VERSION_CONFLICT', 409, 'conflict /secret/path')),
    });
    await open(api);
    const row = screen.getByLabelText('Text at 0:01.00').closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Skip' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('changed somewhere else');
    expect(alert.textContent).not.toContain('/secret');
    await waitFor(() => expect(api.getReview).toHaveBeenCalledTimes(2));
  });

  it('is read-only with a warning when the source changed', async () => {
    const api = fakeApi({ status: 'source-file-changed' });
    await open(api);
    expect(screen.getByText(/subtitle file changed or moved/)).toBeTruthy();
    expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.getByText('File changed')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Add \d/ })).toBeNull();
    expect(screen.getByText('Read the transcript again to add its lines.')).toBeTruthy();
  });

  it('adds the lines as one subtitle edit', async () => {
    const onSubmitEdit = await open(fakeApi());
    const button = await screen.findByRole('button', { name: 'Add 2 subtitles' });
    fireEvent.click(button);
    await waitFor(() => expect(onSubmitEdit).toHaveBeenCalledTimes(1));
    const plan = (onSubmitEdit.mock.calls as unknown as [PlannedEdit][])[0]![0];
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.commands).toHaveLength(1);
    expect(plan.commands[0]).toMatchObject({
      kind: 'setCaptions',
      trackId: 't1',
      cues: [
        { startMs: 1000, endMs: 2000, text: 'Hello' },
        { startMs: 3000, endMs: 4000, text: 'World' },
      ],
    });
    expect(await screen.findByText('2 subtitles added')).toBeTruthy();
  });

  it('offers Open Subtitles and Undo after adding', async () => {
    const api = fakeApi();
    const onOpenSubtitles = vi.fn();
    const onUndo = vi.fn();
    render(
      <TranscriptPanel
        project={PROJECT}
        api={api}
        disabled={false}
        onSubmitEdit={vi.fn(() => Promise.resolve({}))}
        onOpenSubtitles={onOpenSubtitles}
        onUndo={onUndo}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /ep1\.srt/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add 2 subtitles' }));
    expect(await screen.findByText('2 subtitles added')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open Subtitles' }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onOpenSubtitles).toHaveBeenCalledTimes(1);
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it('adds all lines by default without requiring review', async () => {
    const api = fakeApi({ reviewed: [] });
    const onSubmitEdit = await open(api);
    const section = screen.getByRole('region', { name: 'Add to subtitles' });
    expect(within(section).getByText(/2 subtitles would be added/)).toBeTruthy();
    expect(within(section).queryByText(/not reviewed yet/)).toBeNull();
    expect(within(section).getByText('2 subtitles would be added')).toBeTruthy();
    const action = section.querySelector('.kator-btn--primary') as HTMLButtonElement;
    expect(action.textContent).toBe('Add 2 subtitles');
    expect(action.disabled).toBe(false);
    fireEvent.click(action);
    await waitFor(() => expect(onSubmitEdit).toHaveBeenCalledTimes(1));
    const plan = (onSubmitEdit.mock.calls as unknown as [PlannedEdit][])[0]![0];
    expect(plan.ok && plan.commands[0]).toMatchObject({
      cues: [{ text: 'Hello' }, { text: 'World' }],
    });
  });

  it('collapses optional review by default and keeps reviewing optional in add counts', async () => {
    window.localStorage.clear();
    const api = fakeApi({ reviewed: [] });
    render(<TranscriptPanel project={PROJECT} api={api} disabled={false} onSubmitEdit={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /ep1\.srt/ }));
    const reviewToggle = await screen.findByRole('button', { name: 'Review (optional)' });
    expect(reviewToggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('0 of 2 reviewed')).toBeTruthy();
    fireEvent.click(reviewToggle);
    expect(reviewToggle.getAttribute('aria-expanded')).toBe('true');
    api.saveReview.mockResolvedValueOnce({
      review: review(1, { 'cue-00001': { status: 'reviewed' } } as never),
    });
    const row = screen.getByLabelText('Text at 0:01.00').closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Reviewed' }));
    expect(await screen.findByText('1 of 2 reviewed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add 2 subtitles' })).toBeTruthy();
  });

  it('deletes a transcript after confirmation and clears the open transcript', async () => {
    const removeTranscript = vi
      .fn<NonNullable<TranscriptApi['removeTranscript']>>()
      .mockResolvedValue([]);
    const api = fakeApi({ removeTranscript });
    render(<TranscriptPanel project={PROJECT} api={api} disabled={false} onSubmitEdit={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /^ep1\.srt/ }));
    await screen.findByLabelText('Text at 0:01.00');
    fireEvent.click(screen.getByRole('button', { name: 'Delete ep1.srt transcript' }));
    await screen.findByText('Delete transcript?');
    const dialog = screen.getAllByRole('dialog', { hidden: true }).at(-1)!;
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Delete transcript', hidden: true }),
    );
    await waitFor(() => expect(removeTranscript).toHaveBeenCalledWith(TRANSCRIPT_ID));
    expect(await screen.findByText('No transcripts yet')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Add to subtitles' })).toBeNull();
  });

  it('does not add lines skipped in review', async () => {
    const api = fakeApi();
    await open(api);
    // The server replies with the skip applied.
    api.saveReview.mockResolvedValueOnce({
      review: review(2, {
        'cue-00001': { status: 'reviewed' },
        'cue-00002': { status: 'rejected' },
      } as never),
    });
    const row = screen.getByLabelText('Text at 0:03.00').closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Skip' }));
    expect(await screen.findByRole('button', { name: 'Add 1 subtitle' })).toBeTruthy();
    expect(screen.getByText(/1 skipped in review/)).toBeTruthy();
  });

  it('fits overlapping lines automatically instead of asking per overlap', async () => {
    const api = fakeApi({
      cues: [
        ['cue-00001', 1000, 3000, 'First line'],
        ['cue-00002', 2000, 4000, 'Second line'],
      ],
    });
    const onSubmitEdit = await open(api);
    expect(await screen.findByText(/1 overlap will be fitted automatically/)).toBeTruthy();
    expect(screen.queryByText('1 overlap to decide')).toBeNull();
    expect(screen.queryByLabelText(/How to resolve the overlap/)).toBeNull();
    const section = screen.getByRole('region', { name: 'Add to subtitles' });
    const add = within(section).getByRole('button', { name: 'Add 2 subtitles' });
    expect((add as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(add);
    await waitFor(() => expect(onSubmitEdit).toHaveBeenCalledTimes(1));
    const plan = (onSubmitEdit.mock.calls as unknown as [PlannedEdit][])[0]![0];
    expect(plan.ok && plan.commands[0]).toMatchObject({
      cues: [
        { text: 'First line', startMs: 1000, endMs: 2000 },
        { text: 'Second line', startMs: 2000, endMs: 4000 },
      ],
    });
    expect(await screen.findByText('2 subtitles added · 1 overlap fitted')).toBeTruthy();
  });

  it('cannot be used while edits are disabled', async () => {
    const api = fakeApi();
    await open(
      api,
      vi.fn(() => Promise.resolve({})),
      true,
    );
    expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).disabled).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Add 2 subtitles' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('tells the person to install the OCR model when it is missing', async () => {
    const api = fakeApi({
      ocrReadiness: { modelInstalled: false, workerAvailable: true, workerProblem: null },
    });
    render(<TranscriptPanel project={PROJECT} api={api} disabled={false} onSubmitEdit={vi.fn()} />);
    expect(await screen.findByText(/PP-OCRv6 Small is not installed/)).toBeTruthy();
    expect(screen.getByText(/Settings → Local AI/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Read burned-in subtitles' })).toBeNull();
  });

  it('explains missing worker dependencies before enabling OCR', async () => {
    const api = fakeApi({
      ocrReadiness: {
        modelInstalled: true,
        workerAvailable: false,
        workerProblem: 'worker-missing',
      },
    });
    render(<TranscriptPanel project={PROJECT} api={api} disabled={false} onSubmitEdit={vi.fn()} />);
    expect(await screen.findByText(/local OCR worker is missing/)).toBeTruthy();
    expect(screen.getByText(/Install or repair Kator with OCR support/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Read burned-in subtitles' })).toBeNull();
  });

  it('refreshes OCR readiness after a model install or removal without reopening', async () => {
    const api = fakeApi({
      ocrReadiness: { modelInstalled: false, workerAvailable: true, workerProblem: null },
    });
    const readiness = api.ocrReadiness as ReturnType<typeof vi.fn>;
    const { rerender } = render(
      <TranscriptPanel
        project={PROJECT}
        api={api}
        disabled={false}
        onSubmitEdit={vi.fn()}
        modelRevision={0}
      />,
    );
    expect(await screen.findByText(/PP-OCRv6 Small is not installed/)).toBeTruthy();
    expect(readiness).toHaveBeenCalledTimes(1);
    readiness.mockResolvedValueOnce({
      modelInstalled: true,
      workerAvailable: true,
      workerProblem: null,
    });
    rerender(
      <TranscriptPanel
        project={PROJECT}
        api={api}
        disabled={false}
        onSubmitEdit={vi.fn()}
        modelRevision={1}
      />,
    );
    expect(await screen.findByRole('button', { name: 'Read burned-in subtitles' })).toBeTruthy();
    expect(readiness).toHaveBeenCalledTimes(2);
  });

  it('reads burned-in subtitles through the local OCR task', async () => {
    const api = fakeApi({
      ocrReadiness: { modelInstalled: true, workerAvailable: true, workerProblem: null },
    });
    const ocrTranscript: SourceTranscript = {
      ...transcript([['cue-00001', 1200, 2400, '你好']]),
      origin: {
        kind: 'ocr',
        engine: 'kator-ppocrv6-worker',
        engineVersion: 'kator-ppocrv6-worker-v1',
        parserVersion: 'kator-ocr-transcript-v1',
        model: {
          id: 'pp-ocrv6-small',
          detSha256: 'd'.repeat(64),
          recSha256: 'e'.repeat(64),
          dictSha256: 'f'.repeat(64),
        },
      },
      language: { tag: 'zh', basis: 'user' },
    };
    (api.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      transcript: ocrTranscript,
      status: 'current',
    });
    (api.acquire as ReturnType<typeof vi.fn>).mockResolvedValue({
      transcript: ocrTranscript,
      status: 'current',
    });
    render(<TranscriptPanel project={PROJECT} api={api} disabled={false} onSubmitEdit={vi.fn()} />);
    const button = await screen.findByRole('button', { name: 'Read burned-in subtitles' });
    // The area size shows until the person starts setting the area on the preview.
    expect(screen.getByText('Area: 42% × 19%')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set area' })).toBeTruthy();
    const languageInput = screen.getByLabelText('OCR language');
    fireEvent.input(languageInput, { target: { value: 'zh' } });
    fireEvent.change(languageInput, { target: { value: 'zh' } });
    fireEvent.click(button);
    await waitFor(() =>
      expect(api.acquire).toHaveBeenCalledWith('m1', {
        kind: 'ocr',
        language: 'zh',
        region: DEFAULT_OCR_REGION,
      }),
    );
    expect(await screen.findByLabelText('Text at 0:01.20')).toBeTruthy();
  });

  it('selects a video added after the panel opened and enables OCR reading', async () => {
    const api = fakeApi({
      ocrReadiness: { modelInstalled: true, workerAvailable: true, workerProblem: null },
    });
    const emptyProject: WorkspaceProjectView = { ...PROJECT, media: [], clips: [] };
    const { rerender } = render(
      <TranscriptPanel project={emptyProject} api={api} disabled={false} onSubmitEdit={vi.fn()} />,
    );
    expect(screen.getByText('Import a video first, then read its subtitles here.')).toBeTruthy();
    rerender(
      <TranscriptPanel project={PROJECT} api={api} disabled={false} onSubmitEdit={vi.fn()} />,
    );
    const read = (await screen.findByRole('button', {
      name: 'Read burned-in subtitles',
    })) as HTMLButtonElement;
    expect(read.disabled).toBe(false);
    expect(
      (screen.getByRole('button', { name: 'Test at playhead' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(screen.getByRole('combobox', { name: 'For this video' }).textContent).toContain(
      PROJECT.media.find((item) => item.id === 'm1')!.name,
    );
    fireEvent.click(read);
    await waitFor(() =>
      expect(api.acquire).toHaveBeenCalledWith('m1', {
        kind: 'ocr',
        region: DEFAULT_OCR_REGION,
      }),
    );
  });

  it('shows live OCR task progress, dynamic ETA text and a cancel action while reading', async () => {
    let resolveAcquire: (value: {
      readonly transcript: SourceTranscript;
      readonly status: TranscriptStatus;
    }) => void = () => {};
    const startedAt = new Date(Date.now() - 10_000).toISOString();
    const running: LocalTaskStatus = {
      taskId: 'task-1234567890abcdef',
      kind: 'ocr',
      assetId: 'm1',
      state: 'running',
      progress: 0.5,
      errorCode: null,
      createdAt: startedAt,
      startedAt,
      finishedAt: null,
    };
    const api = fakeApi({
      ocrReadiness: { modelInstalled: true, workerAvailable: true, workerProblem: null },
      tasks: vi.fn(() => Promise.resolve({ tasks: [running] })),
      cancelTask: vi.fn(() => Promise.resolve({ ...running, state: 'cancelling' as const })),
    });
    (api.acquire as ReturnType<typeof vi.fn>).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveAcquire = resolve;
        }),
    );
    render(<TranscriptPanel project={PROJECT} api={api} disabled={false} onSubmitEdit={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Read burned-in subtitles' }));
    const progress = await screen.findByRole('progressbar', {
      name: 'Burned-in subtitle reading progress',
    });
    await waitFor(() => expect(progress.getAttribute('aria-valuenow')).toBe('50'));
    expect(screen.getByText('Scanning 0:30 of 1:00')).toBeTruthy();
    expect(screen.getByText(/About \d+s left\. You can keep working\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(api.cancelTask).toHaveBeenCalledWith(running.taskId));
    expect(await screen.findByText('Stopping subtitle reading')).toBeTruthy();
    expect(screen.getByText('Stopping the local OCR worker.')).toBeTruthy();

    resolveAcquire({
      transcript: transcript([['cue-00001', 1000, 2000, 'Hello']]),
      status: 'current',
    });
    await waitFor(() => expect(screen.queryByRole('progressbar')).toBeNull());
  });

  it('tests one OCR sample at the playhead from the chosen area without acquiring', async () => {
    const customRegion = { x: 12, y: 60, w: 50, h: 20 };
    const sample: OcrSampleResult = {
      atMs: 1800,
      region: customRegion,
      text: 'Burned line',
      confidence: 0.875,
    };
    const api = fakeApi({
      ocrReadiness: { modelInstalled: true, workerAvailable: true, workerProblem: null },
      ocrSample: async () => sample,
    });
    render(
      <TranscriptPanel
        project={PROJECT}
        api={api}
        disabled={false}
        onSubmitEdit={vi.fn()}
        ocrRegion={customRegion}
        onOcrRegionChange={vi.fn()}
        previewSeconds={1.8}
      />,
    );
    expect(await screen.findByText('Area: 50% × 20%')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Test at playhead' }));
    await waitFor(() =>
      expect(api.ocrSample).toHaveBeenCalledWith('m1', {
        atMs: 1800,
        region: customRegion,
      }),
    );
    expect(screen.getByText('Burned line')).toBeTruthy();
    expect(screen.getByText('Confidence 88%')).toBeTruthy();
    expect(screen.getByText('Sample at 0:01.8')).toBeTruthy();
    expect(api.acquire).not.toHaveBeenCalled();
  });

  it('shows closed sample errors and resets the area through the shared region callback', async () => {
    const onRegion = vi.fn();
    const api = fakeApi({
      ocrReadiness: { modelInstalled: true, workerAvailable: true, workerProblem: null },
      ocrSample: async () => {
        throw new KatorRpcError('OCR_SAMPLE_TIME_INVALID', 400, 'secret path');
      },
    });
    render(
      <TranscriptPanel
        project={PROJECT}
        api={api}
        disabled={false}
        onSubmitEdit={vi.fn()}
        ocrRegion={{ x: 5, y: 55, w: 40, h: 20 }}
        onOcrRegionChange={onRegion}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Test at playhead' }));
    expect(await screen.findByText(/playhead is outside this video/)).toBeTruthy();
    expect(screen.queryByText(/secret path/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reset area' }));
    expect(onRegion).toHaveBeenCalledWith(DEFAULT_OCR_REGION);
  });

  it('maps the preview playhead through a clip source-in for OCR sample time', () => {
    const withSourceIn: WorkspaceProjectView = {
      ...PROJECT,
      clips: [
        {
          ...PROJECT.clips[0]!,
          startTime: frames(30),
          durationTime: frames(120),
          sourceIn: frames(60),
          sourceOut: frames(180),
        },
      ],
    };
    expect(ocrSampleTimeMs(withSourceIn, 'm1', 2)).toBe(3000);
    expect(ocrSampleTimeMs(PROJECT, 'm1', 0)).toBe(0);
    expect(ocrSampleTimeMs(PROJECT, 'missing', 2)).toBe(0);
  });

  it('says when a video has no subtitle tracks, and when Kator could not look', async () => {
    const api = fakeApi();
    const file = async () => {
      render(
        <TranscriptPanel project={PROJECT} api={api} disabled={false} onSubmitEdit={vi.fn()} />,
      );
      fireEvent.click(await screen.findByRole('button', { name: 'File' }));
    };
    await file();
    expect(await screen.findByText('This video has no subtitle tracks.')).toBeTruthy();
    cleanup();
    (api.sources as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('offline'));
    await file();
    expect(
      await screen.findByText('Could not look for subtitle tracks in this video.'),
    ).toBeTruthy();
  });

  it('says that Whisper replaces Krama for Khmer where Krama cannot run', async () => {
    Element.prototype.getAnimations ??= () => [];
    const ready = { workerAvailable: true, modelInstalled: true, workerProblem: null };
    const api = { ...fakeApi(), asrReadiness: async () => ({ fast: ready, accurate: ready }) };
    render(<TranscriptPanel project={PROJECT} api={api} disabled={false} onSubmitEdit={vi.fn()} />);
    await screen.findByText('Model · Cohere Transcribe 2 Nano Q8_0');
    for (const [name, label] of [
      ['Transcription mode', 'Accurate'],
      ['Speech language', 'Khmer'],
    ] as const) {
      expect(screen.queryByText(/Whisper is used instead/)).toBeNull();
      fireEvent.click(screen.getByRole('combobox', { name }));
      fireEvent.click(await screen.findByRole('option', { name: label, hidden: true }));
    }
    expect(await screen.findByText(/Whisper is used instead/)).toBeTruthy();
  });

  it('reads an embedded track and opens its transcript', async () => {
    const api = fakeApi();
    (api.sources as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        index: 2,
        codecName: 'subrip',
        language: 'eng',
        supported: true,
        class: 'textual',
        default: true,
        forced: false,
      },
      {
        index: 3,
        codecName: 'hdmv_pgs_subtitle',
        language: 'jpn',
        supported: false,
        class: 'bitmap',
        default: false,
        forced: false,
      },
    ]);
    (api.acquire as ReturnType<typeof vi.fn>).mockResolvedValue({
      transcript: transcript([['cue-00001', 1000, 2000, 'Hello']]),
      status: 'current',
    });
    render(<TranscriptPanel project={PROJECT} api={api} disabled={false} onSubmitEdit={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'File' }));
    expect(await screen.findByText('Pictures of text')).toBeTruthy();
    const radios = screen.getAllByRole('radio') as HTMLInputElement[];
    expect(radios[1]!.disabled).toBe(true);
    // The one readable track is chosen for the person, who still presses the button.
    expect(radios[0]!.checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Read this track' }));
    await waitFor(() =>
      expect(api.acquire).toHaveBeenCalledWith('m1', { kind: 'embedded', streamIndex: 2 }),
    );
    expect(await screen.findByLabelText('Text at 0:01.00')).toBeTruthy();
  });

  it('filters to placed timeline clips with trim, repeated sources, speed and boundary overlap without creating revisions', async () => {
    const cues: [string, number, number, string][] = [
      ['c-before', 8_000, 10_000, 'Touching start'],
      ['c-in-trim', 9_500, 10_500, 'Overlaps start'],
      ['c-inside', 12_000, 14_000, 'Inside trimmed'],
      ['c-after-trim', 20_000, 21_000, 'Touching end'],
      ['c-repeated', 1_683_000, 1_685_000, 'At 28:03'],
      ['c-speed', 1_705_000, 1_708_000, 'In 2x clip'],
    ];
    const project: WorkspaceProjectView = {
      ...PROJECT,
      clips: [
        {
          id: 'c1',
          mediaId: 'm1',
          trackId: 'v1',
          label: 'Part 1',
          startTime: frames(0),
          durationTime: frames(300),
          sourceIn: frames(300), // 10s
          sourceOut: frames(600), // 20s
          locked: false,
          missing: false,
        },
        {
          id: 'c2',
          mediaId: 'm1',
          trackId: 'v1',
          label: 'Part 2',
          startTime: frames(300),
          durationTime: frames(300),
          sourceIn: frames(50_400), // 28:00
          sourceOut: frames(51_300), // 28:30
          locked: false,
          missing: false,
        },
        {
          id: 'c3',
          mediaId: 'm1',
          trackId: 'v1',
          label: 'Part 3 fast',
          startTime: frames(600),
          durationTime: frames(300), // 10s timeline @ 2x playing source 28:20..28:40
          sourceIn: frames(51_000),
          sourceOut: frames(51_600),
          speed: 2,
          locked: false,
          missing: false,
        },
      ],
    };
    const api = fakeApi({ cues, reviewed: ['c-inside'] });
    const onSubmitEdit = vi.fn(() => Promise.resolve({}));
    render(
      <TranscriptPanel
        project={project}
        api={api}
        disabled={false}
        onSubmitEdit={onSubmitEdit as (plan: PlannedEdit) => Promise<unknown>}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /ep1\.srt/ }));
    const reviewToggle = await screen.findByRole('button', { name: 'Review (optional)' });
    if (reviewToggle.getAttribute('aria-expanded') === 'false') fireEvent.click(reviewToggle);
    await screen.findByLabelText('Text at 0:08.00');

    const toggle = screen.getByRole('button', { name: 'In timeline 4' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    // Overall review progress stays intact while filter counts reflect the placed subset.
    expect(screen.getByText('1 of 6 reviewed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All 4' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '3 unreviewed' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '0 skipped' })).toBeTruthy();

    expect(screen.queryByLabelText('Text at 0:08.00')).toBeNull();
    expect(screen.queryByLabelText('Text at 0:20.00')).toBeNull();
    expect(screen.getByLabelText('Text at 0:09.50')).toBeTruthy();
    expect(screen.getByLabelText('Text at 0:12.00')).toBeTruthy();
    expect(screen.getAllByLabelText('Text at 28:03.00')).toHaveLength(1);
    expect(screen.getAllByLabelText('Text at 28:25.00')).toHaveLength(1);

    // Composes with the unreviewed filter.
    fireEvent.click(screen.getByRole('button', { name: '3 unreviewed' }));
    expect(screen.queryByLabelText('Text at 0:12.00')).toBeNull();
    expect(screen.getByLabelText('Text at 28:03.00')).toBeTruthy();

    // Pure transient state: never mutates the project or saves review state.
    expect(onSubmitEdit).not.toHaveBeenCalled();
    expect(api.saveReview).not.toHaveBeenCalled();
  });

  it('resets pagination when toggling In timeline and reaches cues past page 1 immediately', async () => {
    const cues: [string, number, number, string][] = Array.from({ length: 250 }, (_, i) => [
      `cue-${String(i).padStart(5, '0')}`,
      i * 10_000,
      i * 10_000 + 2_000,
      `Line ${i}`,
    ]);
    const project: WorkspaceProjectView = {
      ...PROJECT,
      clips: [
        {
          id: 'c-late',
          mediaId: 'm1',
          trackId: 'v1',
          label: 'Late clip',
          startTime: frames(0),
          durationTime: frames(3600),
          sourceIn: frames(38_400), // 1280s -> 21:20
          sourceOut: frames(81_600), // 2720s -> 45:20 (122 cues overlap: i=128..249, > PAGE=100)
          locked: false,
          missing: false,
        },
      ],
    };
    const api = fakeApi({ cues, reviewed: [] });
    render(<TranscriptPanel project={project} api={api} disabled={false} onSubmitEdit={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /ep1\.srt/ }));
    const reviewToggle = await screen.findByRole('button', { name: 'Review (optional)' });
    if (reviewToggle.getAttribute('aria-expanded') === 'false') fireEvent.click(reviewToggle);
    await screen.findByLabelText('Text at 0:00.00');
    fireEvent.click(screen.getByRole('button', { name: 'Show 100 more of 150' }));
    expect(screen.getByText('Show 50 more of 50')).toBeTruthy();

    // Filtering resets page size to 100 and brings 21:20 straight to the top.
    fireEvent.click(screen.getByRole('button', { name: /In timeline 122/ }));
    expect(screen.getByLabelText('Text at 21:20.00')).toBeTruthy();
    expect(screen.queryByLabelText('Text at 0:00.00')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show 22 more of 22' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show 22 more of 22' }));
    expect(screen.queryByRole('button', { name: /Show .* more/ })).toBeNull();
  });

  it('shows distinct empty states, restores focus on Show all lines, and supports Khmer', async () => {
    const api = fakeApi({
      cues: [['cue-00001', 20_000, 22_000, 'Outside']],
      reviewed: [],
    });
    const noClips: WorkspaceProjectView = { ...PROJECT, clips: [] };
    const { rerender } = render(
      <TranscriptPanel project={noClips} api={api} disabled={false} onSubmitEdit={vi.fn()} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /ep1\.srt/ }));
    const reviewToggle = await screen.findByRole('button', { name: 'Review (optional)' });
    if (reviewToggle.getAttribute('aria-expanded') === 'false') fireEvent.click(reviewToggle);
    const toggle = await screen.findByRole('button', { name: 'In timeline 0' });
    fireEvent.click(toggle);
    expect(screen.getByText('This source isn’t on the timeline yet.')).toBeTruthy();
    const showAll = screen.getByRole('button', { name: 'Show all lines' });
    fireEvent.click(showAll);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(document.activeElement).toBe(toggle);
    expect(screen.getByLabelText('Text at 0:20.00')).toBeTruthy();

    // Placed clip that overlaps no cues.
    rerender(
      <TranscriptPanel project={PROJECT} api={api} disabled={false} onSubmitEdit={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'In timeline 0' }));
    expect(screen.getByText('No lines overlap the clips on the timeline.')).toBeTruthy();

    // Localized Khmer copy.
    cleanup();
    render(
      <I18nProvider locale="km">
        <TranscriptPanel project={PROJECT} api={api} disabled={false} onSubmitEdit={vi.fn()} />
      </I18nProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /ep1\.srt/ }));
    const kmReviewToggle = await screen.findByRole('button', { name: 'ពិនិត្យ (ស្រេចចិត្ត)' });
    if (kmReviewToggle.getAttribute('aria-expanded') === 'false') fireEvent.click(kmReviewToggle);
    const kmToggle = await screen.findByRole('button', { name: 'លើបន្ទាត់ពេល 0' });
    fireEvent.click(kmToggle);
    expect(screen.getByText('គ្មានបន្ទាត់ណាត្រួតលើឈុតនៅលើបន្ទាត់ពេលទេ។')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'បង្ហាញបន្ទាត់ទាំងអស់' })).toBeTruthy();
  });

  it('stays available on stale transcripts without enabling edits', async () => {
    const api = fakeApi({
      status: 'source-file-changed',
      cues: [
        ['cue-00001', 1_000, 2_000, 'Inside'],
        ['cue-00002', 30_000, 31_000, 'Outside'],
      ],
    });
    await open(api);
    const toggle = screen.getByRole('button', { name: 'In timeline 1' });
    expect((toggle as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(toggle);
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle.getAttribute('type')).toBe('button');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('Text at 0:01.00')).toBeTruthy();
    expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.queryByLabelText('Text at 0:30.00')).toBeNull();
  });
});

describe('describeTranscriptError', () => {
  it.each(SUBTITLE_ACQUISITION_ERROR_CODES)('explains %s in its own words', (code) => {
    expect(describeTranscriptError(new KatorRpcError(code, 422, 'x'))).not.toBe(
      'That did not work. Try again.',
    );
  });

  it('uses plain wording and never the server message or a path', () => {
    const text = describeTranscriptError(
      new KatorRpcError('SUBTITLE_ENCODING_UNSUPPORTED', 422, '/home/me/secret.srt is bad'),
    );
    expect(text).toContain('UTF-8');
    expect(text).not.toContain('/home');
    expect(
      describeTranscriptError(
        new KatorRpcError('OCR_MODEL_NOT_INSTALLED', 409, '/private/model path'),
      ),
    ).toContain('Settings → Local AI');
    expect(describeTranscriptError(new KatorRpcError('SOMETHING_NEW', 500, 'x'))).toBe(
      'That did not work. Try again.',
    );
    expect(describeTranscriptError(new Error('boom'))).toBe('That did not work. Try again.');
  });
});
