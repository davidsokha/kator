// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  CueReviewEdit,
  ProjectMetadata,
  SourceTranscript,
  TranscriptReview,
} from '@kator/contracts';
import { createRationalTime, parseFilmComposition, serializeFilmComposition } from '@kator/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import { TranscriptPanel, type TranscriptApi } from './TranscriptPanel.js';
import type { WorkspaceProjectView } from './workspace-store.js';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);
const ms = (value: number) => createRationalTime(String(value), 1000, 1);

const FILM = `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1">
<video id="clip-01" src="assets/originals/a.mp4#t=0,6" at="0"></video>
</section>
</body></html>`;

const META: ProjectMetadata = {
  schemaVersion: 1,
  projectId: 'proj-1',
  name: 'Review Save Race',
  defaultTimebase: TB,
  activeRevision: 'rev-0001',
  locks: [],
  assets: [
    {
      assetId: 'asset-a',
      aliasPath: 'assets/originals/a.mp4',
      locator: '/readonly/a.mp4',
      sha256: 'a'.repeat(64),
      duration: f(300),
      codec: 'h264',
      width: 1920,
      height: 1080,
      readOnly: true,
    },
  ],
};

const TR_A = 'tr-0123456789abcdea';
const TR_B = 'tr-0123456789abcdeb';

function makeTranscript(id: string, cueId: string, text: string): SourceTranscript {
  return {
    schemaVersion: 'kator.source-transcript.v1',
    transcriptId: id,
    supersedes: null,
    asset: { assetId: 'asset-a', sha256: 'a'.repeat(64) },
    origin: {
      kind: 'external-file',
      fileSha256: 'b'.repeat(64),
      format: 'srt',
      offset: null,
      parserVersion: 'p1',
    },
    language: { tag: 'en', basis: 'user' },
    timePrecision: { rateNumerator: 1000, rateDenominator: 1 },
    cues: [
      {
        cueId,
        ordinal: 0,
        start: ms(1000),
        end: ms(2000),
        text,
        speaker: null,
      },
    ],
    report: { dropped: 0, ignoredConstructs: {}, warnings: [], truncated: false },
    contentHash: 'c'.repeat(64),
  };
}

function makeReview(
  id: string,
  version: number,
  cues: TranscriptReview['cues'] = {},
): TranscriptReview {
  return {
    schemaVersion: 'kator.transcript-review.v1',
    transcriptId: id,
    baseContentHash: 'c'.repeat(64),
    version,
    cues,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function setupServer() {
  const html = serializeFilmComposition(parseFilmComposition(FILM, TB));
  const reviews = new Map<string, TranscriptReview>([
    [TR_A, makeReview(TR_A, 0)],
    [TR_B, makeReview(TR_B, 0)],
  ]);
  const getCounts = new Map<string, number>();
  let forceStaleReviewA: TranscriptReview | null = null;
  let holdNextGetReviewA: (() => void) | null = null;
  let getReviewAGate: Promise<void> | null = null;
  const puts: Array<{
    transcriptId: string;
    expectedVersion: number;
    edits: readonly CueReviewEdit[];
    resolve: (status?: number) => void;
  }> = [];

  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/__kator-dev-server/connection.json')) {
      return json({ serverUrl: 'http://127.0.0.1:4173', projectId: 'proj-1', token: 't' });
    }
    if (url.endsWith('/api/library')) {
      return json({ projectId: 'proj-1', projectPath: '/p/one', projectsDir: '/p', projects: [] });
    }
    if (url.endsWith('/api/projects/proj-1') && (init?.method ?? 'GET') === 'GET') {
      return json({
        metadata: META,
        document: parseFilmComposition(html, TB),
        checkpoints: [],
        proposals: [],
        sessions: [],
        availableProviders: [],
        unreconciledJournals: [],
      });
    }
    if (url.endsWith('/media-grants')) return json({ grants: [] });
    if (/\/ui-clients$/.test(url)) return json({});
    if (/\/ui-clients\/[^/]+\/commands$/.test(url)) {
      await new Promise((r) => setTimeout(r, 50));
      return json({ commands: [] });
    }
    if (url.endsWith('/api/projects/proj-1/transcripts')) {
      return json({
        transcripts: [
          {
            transcriptId: TR_A,
            assetId: 'asset-a',
            origin: { kind: 'external-file', format: 'srt', sourceName: 'ep1.srt' },
            language: { tag: 'en', basis: 'user' },
            cueCount: 1,
            dropped: 0,
            supersedes: null,
            status: 'current',
            acquiredAt: '2026-12-14T00:00:00.000Z',
          },
          {
            transcriptId: TR_B,
            assetId: 'asset-a',
            origin: { kind: 'external-file', format: 'srt', sourceName: 'ep2.srt' },
            language: { tag: 'en', basis: 'user' },
            cueCount: 1,
            dropped: 0,
            supersedes: null,
            status: 'current',
            acquiredAt: '2026-12-14T00:01:00.000Z',
          },
        ],
      });
    }
    const reviewMatch = /\/transcripts\/([^/]+)\/review$/.exec(url);
    if (reviewMatch?.[1]) {
      const id = reviewMatch[1];
      if ((init?.method ?? 'GET') === 'PUT') {
        const body = JSON.parse(String(init?.body)) as {
          expectedVersion: number;
          edits: readonly CueReviewEdit[];
        };
        let resolveReq!: (status?: number) => void;
        const gate = new Promise<number>((resolve) => {
          resolveReq = (status = 200) => resolve(status);
        });
        puts.push({
          transcriptId: id,
          expectedVersion: body.expectedVersion,
          edits: body.edits,
          resolve: resolveReq,
        });
        const status = await gate;
        if (status >= 400) {
          return json({ error: 'REVIEW_CONFLICT', message: 'Review conflict' }, status);
        }
        const prev = reviews.get(id)!;
        const nextCues = { ...prev.cues };
        for (const edit of body.edits) {
          const cur = nextCues[edit.cueId] ?? { status: 'unreviewed' as const };
          const { text: _prevText, ...rest } = cur;
          nextCues[edit.cueId] = {
            ...rest,
            ...(edit.status !== undefined ? { status: edit.status } : {}),
            ...(edit.text === undefined
              ? cur.text !== undefined
                ? { text: cur.text }
                : {}
              : edit.text === null
                ? {}
                : { text: edit.text }),
          };
        }
        const next = makeReview(id, prev.version + 1, nextCues);
        reviews.set(id, next);
        return json({ review: next });
      }
      if (id === TR_A && forceStaleReviewA) {
        const stale = forceStaleReviewA;
        forceStaleReviewA = null;
        if (getReviewAGate) {
          const gate = getReviewAGate;
          getReviewAGate = null;
          await gate;
        }
        return json({ status: 'current', review: stale });
      }
      return json({ status: 'current', review: reviews.get(id)! });
    }
    if (url.endsWith(`/transcripts/${TR_A}`)) {
      getCounts.set(TR_A, (getCounts.get(TR_A) ?? 0) + 1);
      return json({ status: 'current', transcript: makeTranscript(TR_A, 'cue-a', 'Line A') });
    }
    if (url.endsWith(`/transcripts/${TR_B}`)) {
      getCounts.set(TR_B, (getCounts.get(TR_B) ?? 0) + 1);
      return json({ status: 'current', transcript: makeTranscript(TR_B, 'cue-b', 'Line B') });
    }
    return new Response('{}', { status: 404 });
  });

  return {
    puts,
    reviews,
    getCounts,
    setForceStaleReviewA: (next: TranscriptReview | null) => {
      forceStaleReviewA = next;
    },
    holdNextGetReviewA: () => {
      getReviewAGate = new Promise<void>((resolve) => {
        holdNextGetReviewA = resolve;
      });
    },
    releaseGetReviewA: () => {
      holdNextGetReviewA?.();
      holdNextGetReviewA = null;
    },
  };
}

async function openTranscript(name: RegExp) {
  const tab = await screen.findByRole('button', { name: 'Transcript' });
  if (tab.getAttribute('aria-pressed') !== 'true') fireEvent.click(tab);
  const list = await screen.findByRole('list', { name: 'Transcripts' });
  fireEvent.click(within(list).getByRole('button', { name }));
  const reviewToggle = await screen.findByRole('button', { name: 'Review (optional)' });
  if (reviewToggle.getAttribute('aria-expanded') === 'false') fireEvent.click(reviewToggle);
  return screen.findByLabelText('Text at 0:01.00') as Promise<HTMLTextAreaElement>;
}

describe('TranscriptPanel review save races through real App', () => {
  it('does not overwrite transcript B when transcript A saveReview resolves or fails late', async () => {
    const server = setupServer();
    render(<App />);

    const boxA = await openTranscript(/^ep1\.srt/);
    expect(boxA.value).toBe('Line A');
    fireEvent.input(boxA, { target: { value: 'Line A edited' } });
    fireEvent.blur(boxA);
    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0]!.transcriptId).toBe(TR_A);

    // Switch to transcript B while A's PUT /review is still in flight.
    const list = screen.getByRole('list', { name: 'Transcripts' });
    fireEvent.click(within(list).getByRole('button', { name: /^ep2\.srt/ }));
    await waitFor(() =>
      expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).value).toBe(
        'Line B',
      ),
    );

    // Late resolution of A must not overwrite B's loaded transcript or review.
    await act(async () => {
      server.puts[0]!.resolve(200);
      await new Promise((r) => setTimeout(r, 20));
    });
    expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).value).toBe('Line B');

    // Editing B while a failed A request settles must also stay isolated to B.
    const boxB = screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement;
    fireEvent.input(boxB, { target: { value: 'Line B edited' } });
    fireEvent.blur(boxB);
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1]!.transcriptId).toBe(TR_B);

    // Switch back to A -> B's late failure must not reload B over A.
    fireEvent.click(within(list).getByRole('button', { name: /^ep1\.srt/ }));
    await waitFor(() =>
      expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).value).toBe(
        'Line A edited',
      ),
    );
    await act(async () => {
      server.puts[1]!.resolve(409);
      await new Promise((r) => setTimeout(r, 20));
    });
    expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).value).toBe(
      'Line A edited',
    );
  });

  it('queues Reviewed status change instead of dropping it when blur save is still in flight', async () => {
    const server = setupServer();
    render(<App />);

    const box = await openTranscript(/^ep1\.srt/);
    fireEvent.input(box, { target: { value: 'Line A edited' } });
    fireEvent.blur(box);
    fireEvent.click(screen.getByRole('button', { name: 'Reviewed' }));

    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0]!.edits).toEqual([{ cueId: 'cue-a', text: 'Line A edited' }]);

    await act(async () => {
      server.puts[0]!.resolve(200);
    });
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1]!.expectedVersion).toBe(1);
    expect(server.puts[1]!.edits).toEqual([{ cueId: 'cue-a', status: 'reviewed' }]);

    await act(async () => {
      server.puts[1]!.resolve(200);
    });
    await waitFor(() =>
      expect(server.reviews.get(TR_A)?.cues['cue-a']).toEqual({
        text: 'Line A edited',
        status: 'reviewed',
      }),
    );
  });

  it('does not reload A or show an error over B when a queued second batch for A rejects after switching to B', async () => {
    const server = setupServer();
    render(<App />);

    const boxA = await openTranscript(/^ep1\.srt/);
    fireEvent.input(boxA, { target: { value: 'Line A edited' } });
    fireEvent.blur(boxA);
    fireEvent.click(screen.getByRole('button', { name: 'Reviewed' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));

    // Switch to B while A's first save is pending and second (Reviewed) batch is queued.
    const list = screen.getByRole('list', { name: 'Transcripts' });
    fireEvent.click(within(list).getByRole('button', { name: /^ep2\.srt/ }));
    await waitFor(() =>
      expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).value).toBe(
        'Line B',
      ),
    );
    const getABefore = server.getCounts.get(TR_A) ?? 0;

    // Resolve batch 1 (triggers batch 2 dispatch while viewing B), then reject batch 2.
    await act(async () => {
      server.puts[0]!.resolve(200);
    });
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1]!.transcriptId).toBe(TR_A);

    await act(async () => {
      server.puts[1]!.resolve(409);
      await new Promise((r) => setTimeout(r, 20));
    });

    // Must not reload A over B or flash A's conflict notice on B.
    expect(server.getCounts.get(TR_A) ?? 0).toBe(getABefore);
    expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).value).toBe('Line B');
    expect(screen.queryByText(/conflict|changed/i)).toBeNull();
  });

  it('upgrades reloaded stale A on late save success after A -> B -> A and coalesces duplicate cueId edits', async () => {
    const server = setupServer();
    render(<App />);

    const boxA = await openTranscript(/^ep1\.srt/);
    fireEvent.input(boxA, { target: { value: 'Line A v1' } });
    fireEvent.blur(boxA);
    // Queue two more edits for the same cue while PUT 1 is pending (tests duplicate cueId coalescing).
    fireEvent.input(boxA, { target: { value: 'Line A v2' } });
    fireEvent.blur(boxA);
    fireEvent.click(screen.getByRole('button', { name: 'Reviewed' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));

    // Switch A -> B -> A where returning to A receives stale version 0 from GET.
    const list = screen.getByRole('list', { name: 'Transcripts' });
    fireEvent.click(within(list).getByRole('button', { name: /^ep2\.srt/ }));
    await waitFor(() =>
      expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).value).toBe(
        'Line B',
      ),
    );
    server.setForceStaleReviewA(makeReview(TR_A, 0));
    fireEvent.click(within(list).getByRole('button', { name: /^ep1\.srt/ }));
    await waitFor(() =>
      expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).value).toBe(
        'Line A',
      ),
    );

    // Late resolution of batch 1 upgrades stale reloaded A to v1 and dispatches one coalesced batch 2.
    await act(async () => {
      server.puts[0]!.resolve(200);
    });
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1]!.edits).toEqual([
      { cueId: 'cue-a', text: 'Line A v2', status: 'reviewed' },
    ]);
    await waitFor(() =>
      expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).value).toBe(
        'Line A v1',
      ),
    );

    await act(async () => {
      server.puts[1]!.resolve(200);
    });
    await waitFor(() =>
      expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).value).toBe(
        'Line A v2',
      ),
    );
    expect(server.reviews.get(TR_A)?.cues['cue-a']).toEqual({
      text: 'Line A v2',
      status: 'reviewed',
    });
  });

  it('drops unsent queued batches on unmount without dispatching a second PUT', async () => {
    const server = setupServer();
    const { unmount } = render(<App />);

    const boxA = await openTranscript(/^ep1\.srt/);
    fireEvent.input(boxA, { target: { value: 'Line A edited' } });
    fireEvent.blur(boxA);
    fireEvent.click(screen.getByRole('button', { name: 'Reviewed' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));

    unmount();
    await act(async () => {
      server.puts[0]!.resolve(200);
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(server.puts).toHaveLength(1);
  });

  it('keeps late save success when it resolves during A reload before stale GET /review resolves', async () => {
    const server = setupServer();
    render(<App />);

    const boxA = await openTranscript(/^ep1\.srt/);
    fireEvent.input(boxA, { target: { value: 'Line A committed' } });
    fireEvent.blur(boxA);
    await waitFor(() => expect(server.puts).toHaveLength(1));

    // Switch A -> B, then return to A with a deferred stale GET /review (version 0).
    const list = screen.getByRole('list', { name: 'Transcripts' });
    fireEvent.click(within(list).getByRole('button', { name: /^ep2\.srt/ }));
    await waitFor(() =>
      expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).value).toBe(
        'Line B',
      ),
    );
    server.setForceStaleReviewA(makeReview(TR_A, 0));
    server.holdNextGetReviewA();
    fireEvent.click(within(list).getByRole('button', { name: /^ep1\.srt/ }));

    // Resolve PUT 1 (v1) BEFORE the stale GET /review (v0) returns.
    await act(async () => {
      server.puts[0]!.resolve(200);
      await new Promise((r) => setTimeout(r, 10));
    });
    // Now release the stale GET /review (v0); UI must show v1, not stale v0.
    await act(async () => {
      server.releaseGetReviewA();
    });
    await waitFor(() =>
      expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).value).toBe(
        'Line A committed',
      ),
    );
  });

  it('isolates queue instances across unkeyed project A -> B -> A while original save is outstanding', async () => {
    const calls: Array<{
      transcriptId: string;
      edits: readonly CueReviewEdit[];
      resolve: (review: TranscriptReview) => void;
      reject: (err: Error) => void;
    }> = [];
    const api: TranscriptApi = {
      listFolder: vi.fn(),
      sources: vi.fn(() => Promise.resolve([])),
      list: vi.fn(() =>
        Promise.resolve([
          {
            transcriptId: TR_A,
            assetId: 'asset-a',
            origin: { kind: 'external-file' as const, format: 'srt', sourceName: 'ep1.srt' },
            language: { tag: 'en', basis: 'user' },
            cueCount: 1,
            dropped: 0,
            supersedes: null,
            status: 'current' as const,
            acquiredAt: '2026-12-14T00:00:00.000Z',
          },
        ]),
      ),
      get: vi.fn(() =>
        Promise.resolve({
          transcript: makeTranscript(TR_A, 'cue-a', 'Line A'),
          status: 'current' as const,
        }),
      ),
      acquire: vi.fn(),
      ocrSample: vi.fn(),
      getReview: vi.fn(() =>
        Promise.resolve({ review: makeReview(TR_A, 0), status: 'current' as const }),
      ),
      saveReview: vi.fn(
        (transcriptId, _expected, edits) =>
          new Promise<{ review: TranscriptReview }>((resolve, reject) => {
            calls.push({
              transcriptId,
              edits,
              resolve: (review) => resolve({ review }),
              reject,
            });
          }),
      ),
    };
    const makeProj = (projectId: string): WorkspaceProjectView => ({
      projectId,
      projectName: projectId,
      revision: 'rev-0001',
      fpsNumerator: 30,
      fpsDenominator: 1,
      media: [],
      tracks: [
        { id: 'v1', label: 'V1', kind: 'video', locked: false, hidden: false, muted: false },
      ],
      clips: [],
    });
    const renderView = (projectId: string) => (
      <TranscriptPanel
        project={makeProj(projectId)}
        api={api}
        disabled={false}
        onSubmitEdit={vi.fn(() => Promise.resolve())}
      />
    );

    const view = render(renderView('proj-1'));
    const list = await screen.findByRole('list', { name: 'Transcripts' });
    fireEvent.click(within(list).getByRole('button', { name: /^ep1\.srt/ }));
    const reviewToggle = await screen.findByRole('button', { name: 'Review (optional)' });
    if (reviewToggle.getAttribute('aria-expanded') === 'false') fireEvent.click(reviewToggle);
    const box = (await screen.findByLabelText('Text at 0:01.00')) as HTMLTextAreaElement;

    // Start PUT 1 on proj-1.
    fireEvent.input(box, { target: { value: 'Old proj-1 edit' } });
    fireEvent.blur(box);
    await waitFor(() => expect(calls).toHaveLength(1));

    // Switch proj-1 -> proj-2 -> proj-1 while PUT 1 is still in flight.
    view.rerender(renderView('proj-2'));
    view.rerender(renderView('proj-1'));

    // New edit on returned proj-1 must start its own queue instance (not wait behind or be wiped by PUT 1).
    const box2 = screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement;
    fireEvent.input(box2, { target: { value: 'Fresh proj-1 edit' } });
    fireEvent.blur(box2);
    await waitFor(() => expect(calls).toHaveLength(2));

    // Late rejection of old PUT 1 must not wipe out or disturb PUT 2.
    await act(async () => {
      calls[0]!.reject(new Error('OLD_PROJECT_FAILURE'));
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(screen.queryByText(/OLD_PROJECT_FAILURE/i)).toBeNull();

    // Resolving fresh PUT 2 commits and displays the new edit cleanly.
    await act(async () => {
      calls[1]!.resolve(
        makeReview(TR_A, 1, { 'cue-a': { status: 'unreviewed', text: 'Fresh proj-1 edit' } }),
      );
    });
    await waitFor(() =>
      expect((screen.getByLabelText('Text at 0:01.00') as HTMLTextAreaElement).value).toBe(
        'Fresh proj-1 edit',
      ),
    );
  });
});
