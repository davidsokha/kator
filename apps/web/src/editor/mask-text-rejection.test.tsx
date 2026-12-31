// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { EditCommand, EditRequest, ProjectMetadata } from '@kator/contracts';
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
</body></html>`;

function makeMeta(
  projectId: string,
  name: string,
  rev: string,
  locks: ProjectMetadata['locks'] = [],
): ProjectMetadata {
  return {
    schemaVersion: 1,
    projectId,
    name,
    defaultTimebase: TB,
    activeRevision: rev,
    locks,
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

function compile(
  projectId: string,
  name: string,
  html: string,
  commands: readonly EditCommand[],
  rev = 'rev-0001',
) {
  return validateAndCompileEditBatch({
    html: serializeFilmComposition(parseFilmComposition(html, TB)),
    metadata: makeMeta(projectId, name, rev),
    currentRevision: rev,
    request: {
      projectId,
      baseRevision: rev,
      requestId: `seed-${rev}-${Math.random()}`,
      actor: 'human',
      commands,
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

function setupServer(options?: {
  readonly locks?: ProjectMetadata['locks'];
  readonly secondProject?: boolean;
}) {
  const initialLocks = options?.locks ?? [];
  let revNum = 1;
  const rev = () => `rev-${String(revNum).padStart(4, '0')}`;
  let locks = initialLocks;
  let html1 = compile('proj-1', 'Project One', BASE_FILM, [
    {
      kind: 'setShape',
      clipId: 'clip-01',
      shape: {
        kind: 'text',
        x: 0.5,
        y: 0.5,
        width: 0.8,
        text: 'Original Mask',
        font: 'sans',
        weight: 'heavy',
      },
    },
  ]);
  const html2 = compile('proj-2', 'Project Two', BASE_FILM, [
    {
      kind: 'setShape',
      clipId: 'clip-01',
      shape: {
        kind: 'text',
        x: 0.5,
        y: 0.5,
        width: 0.8,
        text: 'Project Two Mask',
        font: 'sans',
        weight: 'heavy',
      },
    },
  ]);
  const checkpoints = new Map<string, string>([[rev(), html1]]);
  const queue: Array<() => Promise<void>> = [];
  let releaseOpen: (() => void) | null = null;
  let deferOpen = false;
  let refuseNext: string | null = null;
  const received: EditRequest[] = [];

  let openProject: 'proj-1' | 'proj-2' = 'proj-1';
  const projectsList = options?.secondProject
    ? [
        {
          path: '/p/one',
          name: 'Project One',
          openedAt: '2026-12-30T10:00:00Z',
          available: true,
        },
        {
          path: '/p/two',
          name: 'Project Two',
          openedAt: '2026-12-30T10:00:00Z',
          available: true,
        },
      ]
    : [];

  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/__kator-dev-server/connection.json')) {
      return json({ serverUrl: 'http://127.0.0.1:4173', projectId: 'proj-1', token: 't' });
    }
    if (url.endsWith('/api/library')) {
      return json({
        projectId: openProject,
        projectPath: openProject === 'proj-1' ? '/p/one' : '/p/two',
        projectsDir: '/p',
        projects: projectsList,
        backgroundAgents: [],
      });
    }
    if (url.endsWith('/api/library/open')) {
      const body = JSON.parse(String(init?.body)) as { path: string };
      const next = body.path.endsWith('/two') ? 'proj-2' : 'proj-1';
      if (deferOpen) {
        return new Promise<Response>((resolve) => {
          releaseOpen = () => {
            openProject = next;
            resolve(
              json({
                projectId: openProject,
                projectPath: openProject === 'proj-1' ? '/p/one' : '/p/two',
              }),
            );
          };
        });
      }
      openProject = next;
      return json({
        projectId: openProject,
        projectPath: openProject === 'proj-1' ? '/p/one' : '/p/two',
      });
    }
    if (url.endsWith('/api/projects/proj-1') && (init?.method ?? 'GET') === 'GET') {
      return json({
        metadata: makeMeta('proj-1', 'Project One', rev(), locks),
        document: parseFilmComposition(html1, TB),
        templateProps: {},
        checkpoints: [],
        proposals: [],
        sessions: [],
        availableProviders: [],
        unreconciledJournals: [],
      });
    }
    if (url.endsWith('/api/projects/proj-2') && (init?.method ?? 'GET') === 'GET') {
      return json({
        metadata: makeMeta('proj-2', 'Project Two', 'rev-0001'),
        document: parseFilmComposition(html2, TB),
        templateProps: {},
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
      return new Promise<Response>((resolve) => {
        queue.push(async () => {
          if (refuseNext) {
            const msg = refuseNext;
            refuseNext = null;
            resolve(json({ error: 'STALE_REVISION', message: msg }, 409));
            return;
          }
          const compiled = validateAndCompileEditBatch({
            html: html1,
            metadata: makeMeta('proj-1', 'Project One', rev(), locks),
            currentRevision: rev(),
            request: req,
          });
          revNum += 1;
          html1 = compiled.nextHtml;
          checkpoints.set(rev(), html1);
          resolve(
            json({
              revisionId: rev(),
              metadata: makeMeta('proj-1', 'Project One', rev(), locks),
              document: parseFilmComposition(html1, TB),
              templateProps: {},
            }),
          );
        });
      });
    }
    const restoreMatch = /\/api\/projects\/proj-1\/checkpoints\/([^/]+)\/restore$/.exec(url);
    if (restoreMatch) {
      const saved = checkpoints.get(restoreMatch[1]!);
      if (!saved) return json({ error: 'NOT_FOUND', message: 'missing checkpoint' }, 404);
      return new Promise<Response>((resolve) => {
        queue.push(async () => {
          revNum += 1;
          html1 = saved;
          checkpoints.set(rev(), html1);
          resolve(
            json({
              revisionId: rev(),
              metadata: makeMeta('proj-1', 'Project One', rev(), locks),
              document: parseFilmComposition(html1, TB),
              templateProps: {},
            }),
          );
        });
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
      return queue.length;
    },
    get received() {
      return received;
    },
    set refuseNext(msg: string | null) {
      refuseNext = msg;
    },
    setLocks(nextLocks: ProjectMetadata['locks']) {
      locks = nextLocks;
      revNum += 1;
    },
    applyExternal(commands: readonly EditCommand[]) {
      html1 = compile('proj-1', 'Project One', html1, commands, rev());
      revNum += 1;
      checkpoints.set(rev(), html1);
    },
    async triggerFocusRefresh() {
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
        await new Promise((r) => setTimeout(r, 40));
      });
    },
    set deferOpen(value: boolean) {
      deferOpen = value;
    },
    async releaseOpen() {
      await waitFor(() => expect(releaseOpen).not.toBeNull());
      const fn = releaseOpen!;
      releaseOpen = null;
      await act(async () => {
        fn();
        await new Promise((r) => setTimeout(r, 10));
      });
    },
    async releaseNext() {
      await waitFor(() => expect(queue.length).toBeGreaterThan(0));
      const fn = queue.shift()!;
      await act(async () => {
        await fn();
        await new Promise((r) => setTimeout(r, 10));
      });
    },
  };
}

async function selectClip() {
  const el = await waitFor(() => {
    const node = document.querySelector<HTMLElement>('[data-clip-id="clip-01"]');
    if (!node) throw new Error('missing clip-01');
    return node;
  });
  fireEvent.click(el);
  return (await screen.findByLabelText('Mask text')) as HTMLTextAreaElement;
}

describe('ShapeTextField rejection draft preservation via waitForCommit', () => {
  it('keeps draft while pending without flashing conflict, preserves draft and shows 409 error on rollback, retries cleanly, and syncs on Undo', async () => {
    const server = setupServer();
    render(<App />);

    const textarea = await selectClip();
    expect(textarea.value).toBe('Original Mask');

    fireEvent.change(textarea, { target: { value: 'My Mask Draft' } });
    server.refuseNext = 'Base revision "rev-0001" is stale';
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => expect(server.pending).toBe(1));
    expect(textarea.disabled).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
    // Duplicate blur while saving must not queue a second request.
    fireEvent.blur(textarea);
    expect(server.received).toHaveLength(1);

    await server.releaseNext();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('stale');
    expect((screen.getByLabelText('Mask text') as HTMLTextAreaElement).value).toBe('My Mask Draft');
    expect((screen.getByLabelText('Mask text') as HTMLTextAreaElement).disabled).toBe(false);

    // Retry commits cleanly and clears the error.
    fireEvent.keyDown(screen.getByLabelText('Mask text'), { key: 'Enter' });
    await waitFor(() => expect(server.pending).toBe(1));
    await server.releaseNext();
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByLabelText('Mask text') as HTMLTextAreaElement).value).toBe('My Mask Draft');

    // Undo reverts cleanly to Original Mask.
    const undoBtn = screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement;
    await waitFor(() => expect(undoBtn.disabled).toBe(false));
    fireEvent.click(undoBtn);
    await waitFor(() =>
      expect((screen.getByLabelText('Mask text') as HTMLTextAreaElement).value).toBe(
        'Original Mask',
      ),
    );
    await server.releaseNext();
  });

  it('preserves draft after 409 rejection when a competing external mask text arrives, refuses stale overwrite, and reloads on Escape', async () => {
    const server = setupServer();
    render(<App />);

    const textarea = await selectClip();
    fireEvent.change(textarea, { target: { value: 'My Mask Draft' } });
    server.refuseNext = 'Base revision "rev-0001" is stale';
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => expect(server.pending).toBe(1));

    // Competing external text lands before/around 409 release.
    server.applyExternal([
      {
        kind: 'setShape',
        clipId: 'clip-01',
        shape: {
          kind: 'text',
          x: 0.5,
          y: 0.5,
          width: 0.8,
          text: 'Agent Mask',
          font: 'sans',
          weight: 'heavy',
        },
      },
    ]);
    await server.releaseNext();
    await server.triggerFocusRefresh();

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'This mask text changed elsewhere while you were editing.',
      ),
    );
    expect(textarea.value).toBe('My Mask Draft');

    // Enter and blur refuse stale overwrite.
    fireEvent.keyDown(textarea, { key: 'Enter' });
    fireEvent.blur(textarea);
    expect(server.received).toHaveLength(1);

    // Escape reloads the latest mask text and clears the conflict alert.
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(textarea.value).toBe('Agent Mask');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores late 409 settlement after switching mask kind away from text', async () => {
    const server = setupServer();
    render(<App />);

    const textarea = await selectClip();
    fireEvent.change(textarea, { target: { value: 'Stale Mask Draft' } });
    server.refuseNext = 'Base revision "rev-0001" is stale';
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => expect(server.pending).toBe(1));

    // Switch mask kind to Circle while the text save is pending (other shape controls stay fire-and-forget).
    fireEvent.click(screen.getByRole('button', { name: 'Circle' }));
    await waitFor(() => expect(screen.queryByLabelText('Mask text')).toBeNull());

    // Release the pending text save 409 after ShapeTextField unmounted.
    await server.releaseNext();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores late 409 settlement after switching projects', async () => {
    const server = setupServer({ secondProject: true });
    render(<App />);

    const textarea = await selectClip();
    // Begin opening Project Two while Project One's queue is empty (passes assertCanSwitchProject).
    server.deferOpen = true;
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    const proj2Btn = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>('.kator-start__project[title="/p/two"]');
      if (!el) throw new Error('missing project button /p/two');
      return el;
    });
    fireEvent.click(proj2Btn);

    // Submit the mask text save on Project One while openProject is in flight.
    fireEvent.change(textarea, { target: { value: 'Project One Draft' } });
    server.refuseNext = 'Base revision "rev-0001" is stale';
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => expect(server.pending).toBe(1));

    // Complete openProject so Project Two opens while Project One's 409 save is still pending.
    await server.releaseOpen();
    await waitFor(() => expect(document.title).toContain('Project Two'));
    const twoTextarea = await selectClip();
    await waitFor(() => expect(twoTextarea.value).toBe('Project Two Mask'));

    // Late 409 from Project One must not show an alert or alter Project Two.
    await server.releaseNext();
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByLabelText('Mask text') as HTMLTextAreaElement).value).toBe(
      'Project Two Mask',
    );
  });

  it('refuses mask text commit when clip becomes locked while dirty', async () => {
    const server = setupServer();
    render(<App />);

    const textarea = await selectClip();
    fireEvent.change(textarea, { target: { value: 'Draft Before Lock' } });

    server.setLocks([{ clipId: 'clip-01', property: '*' }]);
    await server.triggerFocusRefresh();
    await waitFor(() => expect(textarea.disabled).toBe(true));

    fireEvent.keyDown(textarea, { key: 'Enter' });
    fireEvent.blur(textarea);
    expect(server.received).toHaveLength(0);
    expect(textarea.value).toBe('Draft Before Lock');
  });
});
