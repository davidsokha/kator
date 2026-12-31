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

function makeMeta(rev: string, locks: ProjectMetadata['locks'] = []): ProjectMetadata {
  return {
    schemaVersion: 1,
    projectId: 'proj-1',
    name: 'Group Name Rejection',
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

function compile(html: string, commands: readonly EditCommand[], rev = 'rev-0001') {
  return validateAndCompileEditBatch({
    html: serializeFilmComposition(parseFilmComposition(html, TB)),
    metadata: makeMeta(rev),
    currentRevision: rev,
    request: {
      projectId: 'proj-1',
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

function setupServer(locks: ProjectMetadata['locks'] = []) {
  let revNum = 1;
  const rev = () => `rev-${String(revNum).padStart(4, '0')}`;
  let html = compile(BASE_FILM, [
    {
      kind: 'makeGroup',
      groupId: 'grp-01',
      clipIds: ['clip-01'],
      name: 'Initial Group',
      middle: { x: 0.5, y: 0.5 },
    },
  ]);
  const checkpoints = new Map<string, string>([[rev(), html]]);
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
        metadata: makeMeta(rev(), locks),
        document: parseFilmComposition(html, TB),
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
            metadata: makeMeta(rev(), locks),
            currentRevision: rev(),
            request: req,
          });
          revNum += 1;
          html = compiled.nextHtml;
          checkpoints.set(rev(), html);
          resolve(
            json({
              revisionId: rev(),
              metadata: makeMeta(rev(), locks),
              document: parseFilmComposition(html, TB),
              templateProps: {},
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
          html = saved;
          checkpoints.set(rev(), html);
          resolve(
            json({
              revisionId: rev(),
              metadata: makeMeta(rev(), locks),
              document: parseFilmComposition(html, TB),
              templateProps: {},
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
    applyExternal(commands: readonly EditCommand[]) {
      html = compile(html, commands, rev());
      revNum += 1;
      checkpoints.set(rev(), html);
    },
    async triggerFocusRefresh() {
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
        await new Promise((r) => setTimeout(r, 40));
      });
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

async function selectGroup() {
  const el = await waitFor(() => {
    const node = document.querySelector<HTMLElement>('[data-clip-id="grp-01"]');
    if (!node) throw new Error('missing grp-01');
    return node;
  });
  fireEvent.click(el);
  return (await screen.findByLabelText('Group name')) as HTMLInputElement;
}

describe('GroupSection rejection draft preservation via waitForCommit', () => {
  it('keeps draft while pending without flashing conflict, preserves draft and shows 409 error on rollback, retries cleanly, and syncs on Undo', async () => {
    const server = setupServer();
    render(<App />);

    const input = await selectGroup();
    expect(input.value).toBe('Initial Group');

    fireEvent.change(input, { target: { value: 'Rejected Rename' } });
    server.refuseNext = 'Base revision "rev-0001" is stale';
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(server.pending).toBe(1));
    // Must stay disabled and NOT flash a conflict alert during the optimistic update.
    expect(input.disabled).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
    // Duplicate blur while saving must not queue a second request.
    fireEvent.blur(input);
    expect(server.received).toHaveLength(1);

    // Server rejects with 409: draft must survive rollback and error alert must appear.
    await server.release();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('stale');
    expect((screen.getByLabelText('Group name') as HTMLInputElement).value).toBe('Rejected Rename');
    expect((screen.getByLabelText('Group name') as HTMLInputElement).disabled).toBe(false);

    // Retry commits cleanly and clears the error.
    fireEvent.keyDown(screen.getByLabelText('Group name'), { key: 'Enter' });
    await waitFor(() => expect(server.pending).toBe(1));
    await server.release();
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByLabelText('Group name') as HTMLInputElement).value).toBe('Rejected Rename');

    // Undo reverts cleanly to Initial Group.
    const undoBtn = screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement;
    await waitFor(() => expect(undoBtn.disabled).toBe(false));
    fireEvent.click(undoBtn);
    await waitFor(() =>
      expect((screen.getByLabelText('Group name') as HTMLInputElement).value).toBe('Initial Group'),
    );
    await server.release();

    // Clean external refresh still updates the input.
    server.applyExternal([{ kind: 'nameGroup', groupId: 'grp-01', name: 'External Group' }]);
    await server.triggerFocusRefresh();
    await waitFor(() =>
      expect((screen.getByLabelText('Group name') as HTMLInputElement).value).toBe(
        'External Group',
      ),
    );
  });

  it('preserves draft after 409 rollback when a subsequent refresh returns a changed server name, refuses stale overwrite, and reloads on Escape', async () => {
    const server = setupServer();
    render(<App />);

    const input = await selectGroup();
    fireEvent.change(input, { target: { value: 'My Rename' } });
    server.refuseNext = 'Base revision "rev-0001" is stale';
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(server.pending).toBe(1));
    await server.release();

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(input.value).toBe('My Rename');

    // External refresh renames the group before the user retries.
    server.applyExternal([{ kind: 'nameGroup', groupId: 'grp-01', name: 'Agent Group' }]);
    await server.triggerFocusRefresh();

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'This group name changed elsewhere while you were editing.',
      ),
    );
    expect(input.value).toBe('My Rename');

    // Enter and blur must refuse stale overwrite.
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    expect(server.received).toHaveLength(1);

    // Escape discards draft and loads the latest server name.
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('Agent Group');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
