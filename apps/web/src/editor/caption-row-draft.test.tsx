// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProjectMetadata } from '@kator/contracts';
import {
  DEFAULT_CAPTION_STYLE,
  createRationalTime,
  parseFilmComposition,
  serializeFilmComposition,
  validateAndCompileEditBatch,
} from '@kator/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);

const FILM = `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1">
<video id="clip-01" src="assets/originals/a.mp4#t=0,6" at="0"></video>
</section>
</body></html>`;

function makeMeta(rev: string, locks: ProjectMetadata['locks'] = []): ProjectMetadata {
  return {
    schemaVersion: 1,
    projectId: 'proj-1',
    name: 'Caption Draft Audit',
    defaultTimebase: TB,
    activeRevision: rev,
    locks,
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
}

function compileCaptionHtml(
  text: string,
  rev: string,
  extraCues = false,
  overrides?: { startMs?: number; endMs?: number; speaker?: string },
) {
  return validateAndCompileEditBatch({
    html: serializeFilmComposition(parseFilmComposition(FILM, TB)),
    metadata: makeMeta(rev),
    currentRevision: rev,
    request: {
      projectId: 'proj-1',
      baseRevision: rev,
      requestId: `seed-${rev}`,
      actor: 'human',
      commands: [
        {
          kind: 'setCaptions',
          trackId: 't-captions',
          style: DEFAULT_CAPTION_STYLE,
          cues: [
            {
              clipId: 'c1',
              startMs: overrides?.startMs ?? 0,
              endMs: overrides?.endMs ?? 2000,
              text,
              ...(overrides?.speaker ? { speaker: overrides.speaker } : {}),
            },
            ...(extraCues
              ? [{ clipId: 'c2', startMs: 2200, endMs: 4000, text: 'Second line' }]
              : []),
          ],
        },
      ],
    },
  }).nextHtml;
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
  const state = {
    rev: 'rev-0001',
    html: compileCaptionHtml('Hello world', 'rev-0001'),
    locks: [] as ProjectMetadata['locks'],
    commands: [] as unknown[],
  };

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
        metadata: makeMeta(state.rev, state.locks),
        document: parseFilmComposition(state.html, TB),
        checkpoints: [],
        proposals: [],
        sessions: [],
        availableProviders: [],
        unreconciledJournals: [],
      });
    }
    if (url.endsWith('/api/projects/proj-1/commands')) {
      state.commands.push(JSON.parse(String(init?.body)));
      return json({ error: 'STALE_REVISION', message: 'unexpected write' }, 409);
    }
    if (url.endsWith('/media-grants')) return json({ grants: [] });
    if (/\/ui-clients$/.test(url)) return json({});
    if (/\/ui-clients\/[^/]+\/commands$/.test(url)) {
      await new Promise((r) => setTimeout(r, 50));
      return json({ commands: [] });
    }
    return new Response('{}', { status: 404 });
  });

  return state;
}

async function openSubtitles() {
  const tab = await screen.findByRole('button', { name: 'Subtitles' });
  if (tab.getAttribute('aria-pressed') !== 'true') fireEvent.click(tab);
  return screen.findByLabelText('Subtitle 1 text') as Promise<HTMLTextAreaElement>;
}

describe('CueRow dirty draft preservation through real App refresh', () => {
  it('preserves an unblurred dirty caption draft on external refresh, blocks stale overwrite on blur, and loads latest on Escape', async () => {
    const server = setupServer();
    render(<App />);

    const box = await openSubtitles();
    expect(box.value).toBe('Hello world');

    fireEvent.focus(box);
    fireEvent.input(box, { target: { value: 'My unsaved draft' } });
    fireEvent.change(box, { target: { value: 'My unsaved draft' } });
    expect(box.value).toBe('My unsaved draft');

    // External/agent edit updates the subtitle on the server and focus-return triggers background refresh.
    server.rev = 'rev-0002';
    server.html = compileCaptionHtml('Agent updated', 'rev-0002');
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 20));
    });

    // Draft must not be silently wiped out while editing.
    expect(box.value).toBe('My unsaved draft');

    // Blurring must not silently overwrite the newer external/agent text on the server.
    fireEvent.blur(box);
    expect(server.commands).toHaveLength(0);
    expect(box.value).toBe('My unsaved draft');
    expect(await screen.findByRole('alert')).toBeTruthy();

    // Pressing Escape discards the stale draft and adopts the latest server text.
    fireEvent.keyDown(box, { key: 'Escape' });
    await waitFor(() => expect(box.value).toBe('Agent updated'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('preserves lock enforcement when an external refresh locks the cue during editing', async () => {
    const server = setupServer();
    render(<App />);

    const box = await openSubtitles();
    fireEvent.focus(box);
    fireEvent.input(box, { target: { value: 'Draft on cue' } });
    fireEvent.change(box, { target: { value: 'Draft on cue' } });

    server.rev = 'rev-0002';
    server.locks = [{ clipId: 'c1', property: '*' }];
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 20));
    });

    await waitFor(() => expect(box.disabled).toBe(true));
    expect(box.value).toBe('Draft on cue');

    fireEvent.blur(box);
    expect(server.commands).toHaveLength(0);
  });

  it('keeps focus on a conflicted draft when pressing Enter so Escape resolves it without overwrite', async () => {
    const server = setupServer();
    server.html = compileCaptionHtml('Hello world', 'rev-0001', true);
    render(<App />);

    const box1 = await openSubtitles();
    box1.focus();
    fireEvent.input(box1, { target: { value: 'My unsaved draft' } });
    fireEvent.change(box1, { target: { value: 'My unsaved draft' } });

    server.rev = 'rev-0002';
    server.html = compileCaptionHtml('Agent updated', 'rev-0002', true);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 20));
    });

    fireEvent.keyDown(box1, { key: 'Enter' });
    expect(document.activeElement).toBe(box1);
    expect(server.commands).toHaveLength(0);
    expect(await screen.findByRole('alert')).toBeTruthy();

    fireEvent.keyDown(box1, { key: 'Escape' });
    await waitFor(() => expect(box1.value).toBe('Agent updated'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('rolls back CueRow text cleanly when the server rejects an optimistic cue edit', async () => {
    const server = setupServer();
    render(<App />);

    const box = await openSubtitles();
    fireEvent.focus(box);
    fireEvent.input(box, { target: { value: 'Optimistic edit' } });
    fireEvent.change(box, { target: { value: 'Optimistic edit' } });
    fireEvent.blur(box);

    await waitFor(() => expect(server.commands).toHaveLength(1));
    await waitFor(() => expect(box.value).toBe('Hello world'));
  });

  it('preserves an unblurred dirty speaker draft and focus on external refresh, blocks stale overwrite on blur and Enter, and loads latest on Escape', async () => {
    const server = setupServer();
    server.html = compileCaptionHtml('Hello world', 'rev-0001', true, { speaker: 'Sokha' });
    render(<App />);

    await openSubtitles();
    const speaker = (await screen.findByLabelText('Subtitle 1 speaker')) as HTMLInputElement;
    expect(speaker.value).toBe('Sokha');

    speaker.focus();
    fireEvent.input(speaker, { target: { value: 'Dara' } });
    fireEvent.change(speaker, { target: { value: 'Dara' } });
    expect(speaker.value).toBe('Dara');

    server.rev = 'rev-0002';
    server.html = compileCaptionHtml('Hello world', 'rev-0002', true, { speaker: 'AgentSpeaker' });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 20));
    });

    // Must not remount, lose focus, or wipe the draft.
    const afterRefresh = screen.getByLabelText('Subtitle 1 speaker') as HTMLInputElement;
    expect(afterRefresh).toBe(speaker);
    expect(document.activeElement).toBe(speaker);
    expect(speaker.value).toBe('Dara');

    // Enter must keep focus on the conflicted input instead of advancing to line 2.
    fireEvent.keyDown(speaker, { key: 'Enter' });
    expect(document.activeElement).toBe(speaker);
    expect(server.commands).toHaveLength(0);
    expect(await screen.findByRole('alert')).toBeTruthy();

    // Blur must not overwrite the newer external/agent speaker either.
    fireEvent.blur(speaker);
    expect(server.commands).toHaveLength(0);
    expect(speaker.value).toBe('Dara');

    // Escape discards the stale draft and adopts the latest server speaker.
    fireEvent.keyDown(speaker, { key: 'Escape' });
    await waitFor(() => expect(speaker.value).toBe('AgentSpeaker'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('preserves unblurred dirty start and end drafts and focus on external refresh, blocks stale overwrite, and loads latest on Escape', async () => {
    const server = setupServer();
    server.html = compileCaptionHtml('Hello world', 'rev-0001', true, {
      startMs: 0,
      endMs: 2000,
    });
    render(<App />);

    await openSubtitles();
    const start = (await screen.findByLabelText('Subtitle 1 start')) as HTMLInputElement;
    const end = screen.getByLabelText('Subtitle 1 end') as HTMLInputElement;
    expect(start.value).toBe('0:00.00');
    expect(end.value).toBe('0:02.00');

    start.focus();
    fireEvent.input(start, { target: { value: '0:00.50' } });
    fireEvent.change(start, { target: { value: '0:00.50' } });

    server.rev = 'rev-0002';
    server.html = compileCaptionHtml('Hello world', 'rev-0002', true, {
      startMs: 300,
      endMs: 2100,
    });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(screen.getByLabelText('Subtitle 1 start')).toBe(start);
    expect(document.activeElement).toBe(start);
    expect(start.value).toBe('0:00.50');
    // Clean end input still syncs to latest server value.
    expect(end.value).toBe('0:02.10');

    fireEvent.keyDown(start, { key: 'Enter' });
    expect(document.activeElement).toBe(start);
    expect(server.commands).toHaveLength(0);
    expect(await screen.findByRole('alert')).toBeTruthy();

    fireEvent.blur(start);
    expect(server.commands).toHaveLength(0);
    expect(start.value).toBe('0:00.50');

    fireEvent.keyDown(start, { key: 'Escape' });
    await waitFor(() => expect(start.value).toBe('0:00.30'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('preserves lock enforcement when an external refresh locks the cue while editing speaker or timing', async () => {
    const server = setupServer();
    server.html = compileCaptionHtml('Hello world', 'rev-0001', false, {
      startMs: 0,
      endMs: 2000,
      speaker: 'Sokha',
    });
    render(<App />);

    await openSubtitles();
    const speaker = (await screen.findByLabelText('Subtitle 1 speaker')) as HTMLInputElement;
    const start = screen.getByLabelText('Subtitle 1 start') as HTMLInputElement;

    fireEvent.focus(speaker);
    fireEvent.change(speaker, { target: { value: 'Dara' } });
    fireEvent.focus(start);
    fireEvent.change(start, { target: { value: '0:00.50' } });

    server.rev = 'rev-0002';
    server.locks = [{ clipId: 'c1', property: '*' }];
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 20));
    });

    await waitFor(() => expect(speaker.disabled).toBe(true));
    expect(start.disabled).toBe(true);
    expect(speaker.value).toBe('Dara');
    expect(start.value).toBe('0:00.50');

    fireEvent.blur(speaker);
    fireEvent.blur(start);
    expect(server.commands).toHaveLength(0);
  });

  it('rolls back speaker and timing cleanly when the server rejects optimistic cue edits', async () => {
    const server = setupServer();
    server.html = compileCaptionHtml('Hello world', 'rev-0001', false, {
      startMs: 0,
      endMs: 2000,
      speaker: 'Sokha',
    });
    render(<App />);

    await openSubtitles();
    const speaker = (await screen.findByLabelText('Subtitle 1 speaker')) as HTMLInputElement;
    fireEvent.focus(speaker);
    fireEvent.change(speaker, { target: { value: 'Dara' } });
    fireEvent.blur(speaker);

    await waitFor(() => expect(server.commands).toHaveLength(1));
    await waitFor(() => expect(speaker.value).toBe('Sokha'));

    const start = screen.getByLabelText('Subtitle 1 start') as HTMLInputElement;
    fireEvent.focus(start);
    fireEvent.change(start, { target: { value: '0:00.50' } });
    fireEvent.blur(start);

    await waitFor(() => expect(server.commands).toHaveLength(2));
    await waitFor(() => expect(start.value).toBe('0:00.00'));
  });

  it('keeps clean Enter navigation for speaker and bad-time validation for timing inputs', async () => {
    const server = setupServer();
    server.html = compileCaptionHtml('Hello world', 'rev-0001', true, {
      startMs: 0,
      endMs: 2000,
      speaker: 'Sokha',
    });
    render(<App />);

    await openSubtitles();
    const speaker1 = (await screen.findByLabelText('Subtitle 1 speaker')) as HTMLInputElement;
    const speaker2 = screen.getByLabelText('Subtitle 2 speaker') as HTMLInputElement;
    speaker1.focus();
    fireEvent.keyDown(speaker1, { key: 'Enter' });
    expect(document.activeElement).toBe(speaker2);

    const start1 = screen.getByLabelText('Subtitle 1 start') as HTMLInputElement;
    start1.focus();
    fireEvent.change(start1, { target: { value: 'not-a-time' } });
    fireEvent.blur(start1);
    expect(server.commands).toHaveLength(0);
    expect(start1.value).toBe('0:00.00');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Write times as minutes and seconds, such as 1:24.50.',
    );
  });

  it('settles sub-10ms timing input after optimistic rejection so it does not stay stale or resubmit on blur', async () => {
    const server = setupServer();
    server.html = compileCaptionHtml('Hello world', 'rev-0001', false, {
      startMs: 0,
      endMs: 2000,
    });
    render(<App />);

    await openSubtitles();
    const start = (await screen.findByLabelText('Subtitle 1 start')) as HTMLInputElement;
    expect(start.value).toBe('0:00.00');

    start.focus();
    fireEvent.change(start, { target: { value: '0:00.004' } });
    fireEvent.blur(start);

    await waitFor(() => expect(server.commands).toHaveLength(1));
    await waitFor(() => expect(start.value).toBe('0:00.00'));

    // Focusing and blurring again must not resubmit the rejected 4ms value.
    start.focus();
    fireEvent.blur(start);
    expect(server.commands).toHaveLength(1);
  });

  it('detects a sub-10ms external timing change as a conflict while dirty', async () => {
    const server = setupServer();
    server.html = compileCaptionHtml('Hello world', 'rev-0001', false, {
      startMs: 0,
      endMs: 2000,
    });
    render(<App />);

    await openSubtitles();
    const start = (await screen.findByLabelText('Subtitle 1 start')) as HTMLInputElement;
    start.focus();
    fireEvent.change(start, { target: { value: '0:00.50' } });

    server.rev = 'rev-0002';
    server.html = compileCaptionHtml('Hello world', 'rev-0002', false, {
      startMs: 4,
      endMs: 2000,
    });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 20));
    });

    fireEvent.blur(start);
    expect(server.commands).toHaveLength(0);
    expect(start.value).toBe('0:00.50');
    expect(await screen.findByRole('alert')).toBeTruthy();

    fireEvent.keyDown(start, { key: 'Escape' });
    await waitFor(() => expect(start.value).toBe('0:00.00'));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
