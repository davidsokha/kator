import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SourceTranscript, TranscriptReview } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { MockProviderAdapter } from './agent/mock-adapter.js';
import { SessionManager } from './agent/session-manager.js';
import {
  createDefaultServerConfig,
  startLocalServer,
  type LocalServerHandle,
  type ProjectManager,
} from './index.js';
import { ProjectLibrary } from './project-library.js';
import {
  TranscriptReviewError,
  TranscriptReviewStore,
  parseReviewEdits,
} from './transcript-review.js';

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const ms = (value: number) => createRationalTime(String(value), 1000, 1);

function transcript(overrides: Partial<SourceTranscript> = {}): SourceTranscript {
  return {
    schemaVersion: 'kator.source-transcript.v1',
    transcriptId: 'tr-0123456789abcdef0123456789abcdef',
    supersedes: null,
    asset: { assetId: 'asset-01', sha256: 'a'.repeat(64) },
    origin: {
      kind: 'external-file',
      fileSha256: 'b'.repeat(64),
      format: 'srt',
      offset: null,
      parserVersion: 'kator-subtitle-parser-v1',
    },
    language: { tag: 'zh', basis: 'user' },
    timePrecision: { rateNumerator: 1000, rateDenominator: 1 },
    cues: [
      { cueId: 'c0001', ordinal: 1, start: ms(1000), end: ms(2000), text: '你好', speaker: null },
      { cueId: 'c0002', ordinal: 2, start: ms(2500), end: ms(3500), text: 'second', speaker: 'A' },
    ],
    report: { dropped: 0, ignoredConstructs: {}, warnings: [], truncated: false },
    contentHash: 'd'.repeat(64),
    ...overrides,
  } as SourceTranscript;
}

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});
function newStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-review-'));
  dirs.push(root);
  const dir = path.join(root, 'review');
  return { root, dir, store: new TranscriptReviewStore({ dir }) };
}
const reasonOf = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(TranscriptReviewError);
    return (error as TranscriptReviewError).code;
  }
  return undefined;
};

describe('TranscriptReviewStore', () => {
  it('starts empty at version 0 without writing anything', () => {
    const { dir, store } = newStore();
    expect(store.get(transcript())).toEqual({
      schemaVersion: 'kator.transcript-review.v1',
      transcriptId: 'tr-0123456789abcdef0123456789abcdef',
      baseContentHash: 'd'.repeat(64),
      version: 0,
      cues: {},
    });
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('records edits, raises the version once per accepted change and persists them', () => {
    const { dir, store } = newStore();
    const t = transcript();
    const first = store.update(t, 0, [
      { cueId: 'c0001', text: 'សួស្តី', status: 'reviewed', note: 'checked with Mei' },
      { cueId: 'c0002', speaker: null },
    ]);
    expect(first.version).toBe(1);
    expect(first.cues['c0001']).toEqual({
      text: 'សួស្តី',
      status: 'reviewed',
      note: 'checked with Mei',
    });
    expect(first.cues['c0002']).toEqual({ speaker: null, status: 'unreviewed' });
    // The acquired transcript is never changed.
    expect(t.cues[0]!.text).toBe('你好');
    // A fresh store (a restart) reads the same review back.
    expect(new TranscriptReviewStore({ dir }).get(t)).toEqual(first);
    expect(fs.readdirSync(dir)).toEqual(['tr-0123456789abcdef0123456789abcdef.json']);
  });

  it('does not raise the version for a change that changes nothing', () => {
    const { store } = newStore();
    const t = transcript();
    const one = store.update(t, 0, [{ cueId: 'c0001', status: 'reviewed' }]);
    expect(store.update(t, 1, [{ cueId: 'c0001', status: 'reviewed' }])).toEqual(one);
    expect(store.update(t, 1, [{ cueId: 'c0002', status: 'unreviewed' }]).version).toBe(1);
  });

  it('resets a cue to the acquired state and drops its entry', () => {
    const { store } = newStore();
    const t = transcript();
    store.update(t, 0, [{ cueId: 'c0001', text: 'x', status: 'rejected', note: 'n' }]);
    const reset = store.update(t, 1, [
      { cueId: 'c0001', text: null, status: 'unreviewed', note: null },
    ]);
    expect(reset.cues).toEqual({});
    expect(reset.version).toBe(2);
  });

  it('refuses a write made from a stale version and changes nothing', () => {
    const { store } = newStore();
    const t = transcript();
    store.update(t, 0, [{ cueId: 'c0001', text: 'mine' }]);
    let conflict: TranscriptReviewError | null = null;
    try {
      store.update(t, 0, [{ cueId: 'c0001', text: 'theirs' }]);
    } catch (error) {
      conflict = error as TranscriptReviewError;
    }
    expect(conflict?.code).toBe('REVIEW_VERSION_CONFLICT');
    expect(conflict?.currentVersion).toBe(1);
    expect(store.get(t).cues['c0001']?.text).toBe('mine');
  });

  it('lets exactly one of two writers with the same version win', () => {
    const { store } = newStore();
    const t = transcript();
    const outcomes = [store, new TranscriptReviewStore({ dir: path.join(dirs[0]!, 'review') })].map(
      (s, i) => reasonOf(() => s.update(t, 0, [{ cueId: 'c0001', text: `writer ${String(i)}` }])),
    );
    expect(outcomes.filter((code) => code === undefined)).toHaveLength(1);
    expect(outcomes.filter((code) => code === 'REVIEW_VERSION_CONFLICT')).toHaveLength(1);
  });

  it('applies all edits of a request or none', () => {
    const { store } = newStore();
    const t = transcript();
    expect(
      reasonOf(() =>
        store.update(t, 0, [
          { cueId: 'c0001', text: 'good' },
          { cueId: 'nope', text: 'unknown cue' },
        ]),
      ),
    ).toBe('REVIEW_INVALID');
    expect(
      reasonOf(() =>
        store.update(t, 0, [
          { cueId: 'c0001', text: 'good' },
          { cueId: 'c0002', text: 'x'.repeat(2001) },
        ]),
      ),
    ).toBe('REVIEW_INVALID');
    expect(store.get(t)).toMatchObject({ version: 0, cues: {} });
  });

  it('strips control characters and normalizes line endings but keeps the person’s text', () => {
    const { store } = newStore();
    const review = store.update(transcript(), 0, [
      { cueId: 'c0001', text: 'a\u0000b\r\nc‮សួស្តី', speaker: 'Mei\u0007' },
    ]);
    expect(review.cues['c0001']!.text).toBe('ab\nc‮សួស្តី');
    expect(review.cues['c0001']!.speaker).toBe('Mei');
  });

  it('refuses a review written for different transcript content', () => {
    const { store } = newStore();
    store.update(transcript(), 0, [{ cueId: 'c0001', text: 'x' }]);
    const other = transcript({ contentHash: 'e'.repeat(64) });
    expect(reasonOf(() => store.get(other))).toBe('REVIEW_BASE_MISMATCH');
    expect(reasonOf(() => store.update(other, 1, [{ cueId: 'c0001', text: 'y' }]))).toBe(
      'REVIEW_BASE_MISMATCH',
    );
  });

  it('neither reads nor overwrites a review from a newer version', () => {
    const { dir, store } = newStore();
    const t = transcript();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${t.transcriptId}.json`);
    const future = JSON.stringify({ schemaVersion: 'kator.transcript-review.v2', cues: 'new' });
    fs.writeFileSync(file, future);
    expect(reasonOf(() => store.get(t))).toBe('REVIEW_UNSUPPORTED_VERSION');
    expect(reasonOf(() => store.update(t, 0, [{ cueId: 'c0001', text: 'x' }]))).toBe(
      'REVIEW_UNSUPPORTED_VERSION',
    );
    expect(fs.readFileSync(file, 'utf8')).toBe(future);
  });

  it('keeps a corrupt file for the person instead of replacing it', () => {
    const { dir, store } = newStore();
    const t = transcript();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${t.transcriptId}.json`);
    fs.writeFileSync(file, '{broken');
    expect(reasonOf(() => store.get(t))).toBe('REVIEW_STORAGE_UNAVAILABLE');
    expect(reasonOf(() => store.update(t, 0, [{ cueId: 'c0001', text: 'x' }]))).toBe(
      'REVIEW_STORAGE_UNAVAILABLE',
    );
    expect(fs.readFileSync(file, 'utf8')).toBe('{broken');
  });

  it('reports a storage failure instead of pretending to save, and leaves no temp file', () => {
    const { root, store } = newStore();
    // The review directory path is occupied by a file, so nothing can be written.
    fs.writeFileSync(path.join(root, 'review'), 'in the way');
    expect(reasonOf(() => store.update(transcript(), 0, [{ cueId: 'c0001', text: 'x' }]))).toBe(
      'REVIEW_STORAGE_UNAVAILABLE',
    );
    expect(fs.readdirSync(root)).toEqual(['review']);
  });

  it('rejects unsafe transcript ids before touching the filesystem', () => {
    const { root, store } = newStore();
    const bad = transcript({ transcriptId: '../../escape' });
    expect(reasonOf(() => store.get(bad))).toBe('REVIEW_INVALID');
    expect(reasonOf(() => store.update(bad, 0, [{ cueId: 'c0001', text: 'x' }]))).toBe(
      'REVIEW_INVALID',
    );
    expect(fs.readdirSync(root)).toEqual([]);
  });
});

describe('parseReviewEdits', () => {
  it('accepts well-formed edits and refuses everything else', () => {
    expect(parseReviewEdits([{ cueId: 'c1', text: 'x', status: 'reviewed' }])).toHaveLength(1);
    for (const bad of [
      [],
      'edits',
      [null],
      [{ cueId: 'c1', extra: 1 }],
      [{ cueId: '../x' }],
      [{ cueId: 'c1', status: 'done' }],
      [{ cueId: 'c1', text: 5 }],
      Array.from({ length: 2001 }, () => ({ cueId: 'c1' })),
    ]) {
      expect(reasonOf(() => parseReviewEdits(bad))).toBe('REVIEW_INVALID');
    }
  });
});

describe.skipIf(!hasFfmpeg())('transcript review routes', () => {
  const TOKEN = 'test-token-for-review-0123456789abcdef0123456789';
  const SRT =
    '1\n00:00:01,000 --> 00:00:02,000\n你好\n\n2\n00:00:02,500 --> 00:00:03,500\nsecond\n';
  let root: string;
  let handle: LocalServerHandle;
  let base: string;
  let srtPath: string;
  let transcriptId: string;

  async function api<T>(route: string, method = 'GET', body?: unknown, auth = true) {
    const response = await fetch(`${handle.url}${route}`, {
      method,
      headers: {
        ...(auth ? { authorization: `Bearer ${TOKEN}` } : {}),
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as T };
  }

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kator-rroutes-')));
    fs.mkdirSync(path.join(root, 'media'));
    srtPath = path.join(root, 'media', 'cues.srt');
    fs.writeFileSync(srtPath, SRT);
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-nostdin',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=64x36:rate=10:duration=5',
        '-pix_fmt',
        'yuv420p',
        path.join(root, 'media', 'drama.mp4'),
      ],
      { stdio: 'ignore' },
    );
    const library = new ProjectLibrary({
      stateDir: path.join(root, 'state'),
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      createSessionManager: (manager: ProjectManager) =>
        new SessionManager(manager, { adapters: [new MockProviderAdapter()] }),
    });
    const created = await api<{ projectId: string }>('/api/library/create', 'POST', {
      name: 'Review',
      width: 540,
      height: 960,
    });
    base = `/api/projects/${created.body.projectId}`;
    await api(`${base}/media`, 'POST', {
      requestId: 'import-1',
      baseRevision: 'rev-0001',
      paths: [path.join(root, 'media', 'drama.mp4')],
    });
    const acquired = await api<{ transcript: SourceTranscript }>(`${base}/transcripts`, 'POST', {
      assetId: 'asset-01',
      source: { kind: 'external-file', path: srtPath },
    });
    transcriptId = acquired.body.transcript.transcriptId;
  });

  afterAll(async () => {
    await handle.close();
    handle.currentRuntime()?.projectManager.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const reviewUrl = () => `${base}/transcripts/${transcriptId}/review`;

  it('requires the capability token', async () => {
    expect((await api(reviewUrl(), 'GET', undefined, false)).status).toBe(401);
    expect((await api(reviewUrl(), 'PUT', { expectedVersion: 0, edits: [] }, false)).status).toBe(
      401,
    );
  });

  it('reads an empty review, writes edits with versions, and reports conflicts by code', async () => {
    const empty = await api<{ review: TranscriptReview; status: string }>(reviewUrl());
    expect(empty.status).toBe(200);
    expect(empty.body.review.version).toBe(0);
    expect(empty.body.status).toBe('current');

    const saved = await api<{ review: TranscriptReview }>(reviewUrl(), 'PUT', {
      expectedVersion: 0,
      edits: [{ cueId: 'cue-00001', text: 'សួស្តី', status: 'reviewed' }],
    });
    expect(saved.status).toBe(200);
    expect(saved.body.review.version).toBe(1);
    // The first saved correction pins the acquired transcript beside the review, so cache
    // cleanup can never leave a review without the cues it refers to.
    const pinned = path.join(
      handle.currentRuntime()!.projectManager.runtimeDir,
      'review',
      'acquired',
      `${transcriptId}.json`,
    );
    expect(fs.existsSync(pinned)).toBe(true);
    expect(JSON.parse(fs.readFileSync(pinned, 'utf8')).transcript.cues[0].text).toBe('你好');

    const stale = await api<{ error: string; currentVersion: number }>(reviewUrl(), 'PUT', {
      expectedVersion: 0,
      edits: [{ cueId: 'cue-00001', text: 'lost' }],
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ error: 'REVIEW_VERSION_CONFLICT', currentVersion: 1 });

    const invalid = await api<{ error: string }>(reviewUrl(), 'PUT', {
      expectedVersion: 1,
      edits: [{ cueId: 'missing', text: 'x' }],
    });
    expect(invalid).toEqual({ status: 400, body: { error: 'REVIEW_INVALID' } });
    expect((await api(reviewUrl(), 'PUT', { edits: [{ cueId: 'cue-00001' }] })).status).toBe(400);
    expect((await api(reviewUrl(), 'DELETE')).status).toBe(405);
  });

  it('leaves the acquired transcript exactly as acquired', async () => {
    const one = await api<{ transcript: SourceTranscript }>(`${base}/transcripts/${transcriptId}`);
    expect(one.body.transcript.cues[0]!.text).toBe('你好');
    expect(JSON.stringify(one.body)).not.toContain('សួស្តី');
  });

  it('answers 404 for an unknown transcript', async () => {
    const missing = `${base}/transcripts/tr-${'0'.repeat(32)}/review`;
    expect((await api(missing)).status).toBe(404);
    expect(
      (await api(missing, 'PUT', { expectedVersion: 0, edits: [{ cueId: 'c1' }] })).status,
    ).toBe(404);
  });

  it('survives cache cleanup and a re-acquisition of the same file', async () => {
    const runtimeDir = handle.currentRuntime()!.projectManager.runtimeDir;
    expect(fs.existsSync(path.join(runtimeDir, 'derived'))).toBe(true);
    const before = await api<{ review: TranscriptReview }>(reviewUrl());
    // Cleanup of everything derived removes the transcript cache but never the review.
    fs.rmSync(path.join(runtimeDir, 'derived'), { recursive: true, force: true });
    expect(fs.existsSync(path.join(runtimeDir, 'review'))).toBe(true);
    const again = await api<{ transcript: SourceTranscript }>(`${base}/transcripts`, 'POST', {
      assetId: 'asset-01',
      source: { kind: 'external-file', path: srtPath },
    });
    expect(again.body.transcript.transcriptId).toBe(transcriptId);
    expect((await api<{ review: TranscriptReview }>(reviewUrl())).body).toEqual({
      ...before.body,
      status: 'current',
    });
  });

  it('makes a transcript read-only once its subtitle file changed', async () => {
    fs.writeFileSync(srtPath, `${SRT}\n3\n00:00:04,000 --> 00:00:04,500\nnew line\n`);
    const read = await api<{ status: string; review: TranscriptReview }>(reviewUrl());
    expect(read.status).toBe(200);
    expect(read.body.status).toBe('source-file-changed');
    expect(read.body.review.version).toBe(1);
    const write = await api<{ error: string }>(reviewUrl(), 'PUT', {
      expectedVersion: 1,
      edits: [{ cueId: 'cue-00001', text: 'blocked' }],
    });
    expect(write).toEqual({ status: 409, body: { error: 'REVIEW_TRANSCRIPT_STALE' } });
    // The work already done is still there to read.
    expect(read.body.review.cues['cue-00001']?.text).toBe('សួស្តី');
  });

  it('deletes the transcript, its pinned copy and its review overlay explicitly', async () => {
    const runtimeDir = handle.currentRuntime()!.projectManager.runtimeDir;
    const reviewFile = path.join(runtimeDir, 'review', `${transcriptId}.json`);
    const pinnedFile = path.join(runtimeDir, 'review', 'acquired', `${transcriptId}.json`);
    expect(fs.existsSync(reviewFile)).toBe(true);
    expect(fs.existsSync(pinnedFile)).toBe(true);

    const removed = await api<{ transcripts: unknown[] }>(
      `${base}/transcripts/${transcriptId}`,
      'DELETE',
    );
    expect(removed.status).toBe(200);
    expect(removed.body.transcripts).toEqual([]);
    expect(fs.existsSync(reviewFile)).toBe(false);
    expect(fs.existsSync(pinnedFile)).toBe(false);
    expect(fs.existsSync(srtPath)).toBe(true);
    expect((await api(`${base}/transcripts/${transcriptId}`)).status).toBe(404);
    expect((await api(`${base}/transcripts/${transcriptId}`, 'DELETE')).status).toBe(404);
  });
});
