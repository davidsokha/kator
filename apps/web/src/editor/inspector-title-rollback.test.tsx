// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { EditRequest, ProjectMetadata } from '@kator/contracts';
import {
  createRationalTime,
  parseFilmComposition,
  serializeFilmComposition,
  validateAndCompileEditBatch,
} from '@kator/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);

const BASE_FILM = `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1">
<video id="clip-01" src="assets/originals/a.mp4#t=0,6" at="0"></video>
</section>
<section id="t-titles"></section>
</body></html>`;

function makeMeta(rev: string): ProjectMetadata {
  return {
    schemaVersion: 1,
    projectId: 'proj-1',
    name: 'Inspector Title Rollback',
    defaultTimebase: TB,
    activeRevision: rev,
    locks: [],
    assets: [
      {
        assetId: 'asset-a',
        aliasPath: 'assets/originals/a.mp4',
        locator: '/readonly/a.mp4',
        sha256: 'a'.repeat(64),
        duration: f(180),
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
      },
    ],
  };
}

function seedTitleHtml(text: string, rev = 'rev-0001', duration = f(90)) {
  return validateAndCompileEditBatch({
    html: serializeFilmComposition(parseFilmComposition(BASE_FILM, TB)),
    metadata: makeMeta(rev),
    currentRevision: rev,
    request: {
      projectId: 'proj-1',
      baseRevision: rev,
      requestId: `seed-${rev}`,
      actor: 'human',
      commands: [
        {
          kind: 'applyTemplate',
          templateId: 'free_text',
          version: 1,
          clipId: 'tpl-01',
          trackId: 't-titles',
          at: f(0),
          duration,
          props: { text },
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

beforeEach(() => {
  if (typeof Element.prototype.getAnimations !== 'function') {
    Element.prototype.getAnimations = () => [];
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function setupServer() {
  let revNum = 1;
  const rev = () => `rev-${String(revNum).padStart(4, '0')}`;
  let titleText = 'Original Title';
  let titleDuration = f(90);
  let html = seedTitleHtml(titleText, rev(), titleDuration);
  const checkpoints = new Map<string, { html: string; titleText: string }>([
    [rev(), { html, titleText }],
  ]);
  let pending = 0;
  let heldResolve: (() => Promise<void>) | null = null;
  let refuseNext: string | null = null;
  const received: EditRequest[] = [];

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
        metadata: makeMeta(rev()),
        document: parseFilmComposition(html, TB),
        templateProps: { 'tpl-01': { text: titleText } },
        checkpoints: [],
        proposals: [],
        sessions: [],
        availableProviders: [],
        unreconciledJournals: [],
      });
    }
    if (url.endsWith('/api/projects/proj-1/commands')) {
      const req = JSON.parse(String(init?.body)) as EditRequest;
      received.push(req);
      pending += 1;
      return new Promise<Response>((resolve) => {
        heldResolve = async () => {
          pending -= 1;
          if (refuseNext) {
            const msg = refuseNext;
            refuseNext = null;
            resolve(json({ error: 'STALE_REVISION', message: msg }, 409));
            return;
          }
          const compiled = validateAndCompileEditBatch({
            html,
            metadata: makeMeta(rev()),
            currentRevision: rev(),
            request: req,
          });
          const cmd = req.commands.find((c) => c.kind === 'applyTemplate');
          if (cmd && cmd.kind === 'applyTemplate' && typeof cmd.props['text'] === 'string') {
            titleText = cmd.props['text'];
          }
          revNum += 1;
          html = compiled.nextHtml;
          checkpoints.set(rev(), { html, titleText });
          resolve(
            json({
              revisionId: rev(),
              metadata: makeMeta(rev()),
              document: parseFilmComposition(html, TB),
              templateProps: { 'tpl-01': { text: titleText } },
            }),
          );
        };
      });
    }
    const restoreMatch = /\/api\/projects\/proj-1\/checkpoints\/([^/]+)\/restore$/.exec(url);
    if (restoreMatch) {
      const saved = checkpoints.get(restoreMatch[1]!);
      if (!saved) return json({ error: 'NOT_FOUND', message: 'missing checkpoint' }, 404);
      pending += 1;
      return new Promise<Response>((resolve) => {
        heldResolve = async () => {
          pending -= 1;
          revNum += 1;
          html = saved.html;
          titleText = saved.titleText;
          checkpoints.set(rev(), { html, titleText });
          resolve(
            json({
              revisionId: rev(),
              metadata: makeMeta(rev()),
              document: parseFilmComposition(html, TB),
              templateProps: { 'tpl-01': { text: titleText } },
            }),
          );
        };
      });
    }
    if (url.endsWith('/media-grants')) return json({ grants: [] });
    if (/\/ui-clients$/.test(url)) return json({});
    if (/\/ui-clients\/[^/]+\/commands$/.test(url)) {
      await new Promise((r) => setTimeout(r, 50));
      return json({ commands: [] });
    }
    return new Response('{}', { status: 404 });
  });

  return {
    get pending() {
      return pending;
    },
    get received() {
      return received;
    },
    set refuseNext(msg: string | null) {
      refuseNext = msg;
    },
    setServerTitle(text: string, duration = titleDuration) {
      titleText = text;
      titleDuration = duration;
      revNum += 1;
      html = seedTitleHtml(text, rev(), duration);
    },
    async release() {
      await waitFor(() => expect(heldResolve).not.toBeNull());
      const fn = heldResolve!;
      heldResolve = null;
      await act(async () => {
        await fn();
        await new Promise((r) => setTimeout(r, 10));
      });
    },
  };
}

async function selectTitleClip() {
  const el = await waitFor(() => {
    const node = document.querySelector<HTMLElement>('[data-clip-id="tpl-01"]');
    if (!node) throw new Error('missing tpl-01');
    return node;
  });
  fireEvent.click(el);
  return (await screen.findByLabelText('Title or subtitle text')) as HTMLInputElement;
}

describe('Inspector TemplateComposer edit across optimistic rollback', () => {
  it('stays mounted while pending, keeps draft and shows 409 error on rollback, and syncs cleanly on retry commit and undo', async () => {
    const server = setupServer();
    render(<App />);

    const input = await selectTitleClip();
    expect(input.value).toBe('Original Title');

    fireEvent.input(input, { target: { value: 'Edited Title' } });
    const updateBtn = screen.getByRole('button', { name: 'Update title' }) as HTMLButtonElement;

    server.refuseNext = 'Base revision "rev-0001" is stale';
    fireEvent.click(updateBtn);
    await waitFor(() => expect(server.pending).toBe(1));

    // Optimistic update must NOT remount the pending inspector composer or re-enable submit.
    expect(screen.getByLabelText('Title or subtitle text')).toBe(input);
    expect(
      (screen.getByRole('button', { name: 'Update title' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    // Server rejects with 409: draft must survive rollback and error alert must appear.
    await server.release();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect((screen.getByLabelText('Title or subtitle text') as HTMLInputElement).value).toBe(
      'Edited Title',
    );
    expect(
      (screen.getByRole('button', { name: 'Update title' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    // Retry commits cleanly and clears the error.
    fireEvent.click(screen.getByRole('button', { name: 'Update title' }));
    await waitFor(() => expect(server.pending).toBe(1));
    await server.release();
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByLabelText('Title or subtitle text') as HTMLInputElement).value).toBe(
      'Edited Title',
    );

    // Undo reverts the inspector composer back to Original Title.
    const undoBtn = screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement;
    await waitFor(() => expect(undoBtn.disabled).toBe(false));
    fireEvent.click(undoBtn);
    await waitFor(() =>
      expect((screen.getByLabelText('Title or subtitle text') as HTMLInputElement).value).toBe(
        'Original Title',
      ),
    );
    await server.release();

    // Clean external refresh still updates the inspector composer.
    server.setServerTitle('External Title');
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 30));
    });
    await waitFor(() =>
      expect((screen.getByLabelText('Title or subtitle text') as HTMLInputElement).value).toBe(
        'External Title',
      ),
    );
  });

  it('preserves dirty unsent text when an external refresh changes only duration, refuses silent overwrite, and allows explicit reload', async () => {
    const server = setupServer();
    render(<App />);

    const input = await selectTitleClip();
    expect(input.value).toBe('Original Title');

    fireEvent.input(input, { target: { value: 'Unsent Draft' } });
    expect(input.value).toBe('Unsent Draft');

    server.setServerTitle('Original Title', f(120));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 40));
    });

    // Wait for the refreshed project metadata (rev-0002) to be applied.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Load latest' })).toBeTruthy());

    // Dirty unsent draft must NOT be overwritten by a duration-only external change.
    const form = input.closest('form')!;
    expect((screen.getByLabelText('Title or subtitle text') as HTMLInputElement).value).toBe(
      'Unsent Draft',
    );
    expect(within(form).getByRole('status').textContent).toContain(
      'This title changed elsewhere while you were editing. Your draft was kept.',
    );

    // Submitting must refuse silent overwrite until the user explicitly reloads.
    fireEvent.click(screen.getByRole('button', { name: 'Update title' }));
    expect(server.received).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toContain(
      'This title changed elsewhere while you were editing. Your draft was kept.',
    );
    expect((screen.getByLabelText('Title or subtitle text') as HTMLInputElement).value).toBe(
      'Unsent Draft',
    );

    // Explicit reload loads the latest text and duration and clears the conflict.
    fireEvent.click(screen.getByRole('button', { name: 'Load latest' }));
    await waitFor(() =>
      expect((screen.getByLabelText('Title or subtitle text') as HTMLInputElement).value).toBe(
        'Original Title',
      ),
    );
    expect((screen.getByLabelText('Title duration') as HTMLInputElement).value).toMatch(
      /^4(\.0+)?$/,
    );
    expect(screen.queryByRole('button', { name: 'Load latest' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('preserves dirty draft after a stale 409 and subsequent refresh returning changed server text, refuses silent overwrite, and allows explicit reload', async () => {
    const server = setupServer();
    render(<App />);

    const input = await selectTitleClip();
    fireEvent.input(input, { target: { value: 'Edited Title' } });

    server.refuseNext = 'Base revision "rev-0001" is stale';
    fireEvent.click(screen.getByRole('button', { name: 'Update title' }));
    await waitFor(() => expect(server.pending).toBe(1));
    await server.release();

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect((screen.getByLabelText('Title or subtitle text') as HTMLInputElement).value).toBe(
      'Edited Title',
    );

    // Server advances with a different title before the user retries.
    server.setServerTitle('Agent Title');
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 40));
    });

    await waitFor(() => expect(screen.getByRole('button', { name: 'Load latest' })).toBeTruthy());

    // Draft and 409 error must survive the refresh.
    expect((screen.getByLabelText('Title or subtitle text') as HTMLInputElement).value).toBe(
      'Edited Title',
    );
    expect(screen.getByRole('alert').textContent).toContain('stale');

    // Clicking Update title must refuse silent overwrite (no second command sent).
    fireEvent.click(screen.getByRole('button', { name: 'Update title' }));
    expect(server.received).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain(
      'This title changed elsewhere while you were editing. Your draft was kept.',
    );

    // Explicit reload loads the server text and clears error and conflict notice.
    fireEvent.click(screen.getByRole('button', { name: 'Load latest' }));
    await waitFor(() =>
      expect((screen.getByLabelText('Title or subtitle text') as HTMLInputElement).value).toBe(
        'Agent Title',
      ),
    );
    expect(screen.queryByRole('button', { name: 'Load latest' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
