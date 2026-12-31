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

function makeMeta(rev: string): ProjectMetadata {
  return {
    schemaVersion: 1,
    projectId: 'proj-1',
    name: 'Stage Settings Rejection',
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

function setupServer() {
  let revNum = 1;
  const rev = () => `rev-${String(revNum).padStart(4, '0')}`;
  let html = BASE_FILM;
  const checkpoints = new Map<string, string>([[rev(), html]]);
  const queue: Array<() => Promise<void>> = [];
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
            html,
            metadata: makeMeta(rev()),
            currentRevision: rev(),
            request: req,
          });
          revNum += 1;
          html = compiled.nextHtml;
          checkpoints.set(rev(), html);
          resolve(
            json({
              revisionId: rev(),
              metadata: makeMeta(rev()),
              document: parseFilmComposition(html, TB),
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
          html = saved;
          checkpoints.set(rev(), html);
          resolve(
            json({
              revisionId: rev(),
              metadata: makeMeta(rev()),
              document: parseFilmComposition(html, TB),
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

describe('StageSettings rejection draft preservation via waitForCommit', () => {
  it('keeps draft while pending without flashing conflict, preserves draft and shows 409 error on rollback, retries cleanly, and syncs on Undo', async () => {
    const server = setupServer();
    render(<App />);

    const widthInput = (await screen.findByLabelText('Stage width in pixels')) as HTMLInputElement;
    const heightInput = screen.getByLabelText('Stage height in pixels') as HTMLInputElement;
    expect(widthInput.value).toBe('1920');
    expect(heightInput.value).toBe('1080');

    fireEvent.change(widthInput, { target: { value: '1080' } });
    server.refuseNext = 'Base revision "rev-0001" is stale';
    fireEvent.keyDown(widthInput, { key: 'Enter' });

    await waitFor(() => expect(server.pending).toBe(1));
    // Disabled while saving, no false conflict flash, duplicate blur refused.
    expect(widthInput.disabled).toBe(true);
    expect(heightInput.disabled).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.blur(widthInput);
    expect(server.received).toHaveLength(1);

    // 409 rollback keeps rejected width draft and surfaces error alert.
    await server.releaseNext();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('stale');
    expect(widthInput.value).toBe('1080');
    expect(heightInput.value).toBe('1080');
    expect(widthInput.disabled).toBe(false);

    // Retry commits cleanly and clears error.
    fireEvent.keyDown(widthInput, { key: 'Enter' });
    await waitFor(() => expect(server.pending).toBe(1));
    await server.releaseNext();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(widthInput.value).toBe('1080');

    // Undo reverts cleanly to 1920x1080.
    const undoBtn = screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement;
    await waitFor(() => expect(undoBtn.disabled).toBe(false));
    fireEvent.click(undoBtn);
    await waitFor(() => expect(widthInput.value).toBe('1920'));
    expect(heightInput.value).toBe('1080');
    await server.releaseNext();
  });

  it('preserves draft after 409 rollback when competing external dimension arrives, blocks stale Enter/blur and preset until Escape, then allows preset', async () => {
    const server = setupServer();
    render(<App />);

    const widthInput = (await screen.findByLabelText('Stage width in pixels')) as HTMLInputElement;
    const heightInput = screen.getByLabelText('Stage height in pixels') as HTMLInputElement;

    fireEvent.change(widthInput, { target: { value: '1080' } });
    server.refuseNext = 'Base revision "rev-0001" is stale';
    fireEvent.keyDown(widthInput, { key: 'Enter' });
    await waitFor(() => expect(server.pending).toBe(1));

    // Competing external stage width arrives around the 409 rejection.
    server.applyExternal([{ kind: 'setStage', width: 1440, height: 1080 }]);
    await server.releaseNext();
    await server.triggerFocusRefresh();

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'The stage size changed elsewhere while you were editing.',
      ),
    );
    expect(widthInput.value).toBe('1080');
    expect(heightInput.value).toBe('1080');

    // Enter, blur, and preset changes must all be refused while conflicted.
    fireEvent.keyDown(widthInput, { key: 'Enter' });
    fireEvent.blur(widthInput);
    fireEvent.click(screen.getByRole('combobox', { name: 'Stage size' }));
    fireEvent.click(screen.getByRole('option', { name: /Square 1:1/i, hidden: true }));
    expect(server.received).toHaveLength(1);
    expect(widthInput.value).toBe('1080');

    // Escape reloads the latest stage size and clears the alert.
    fireEvent.keyDown(widthInput, { key: 'Escape' });
    expect(widthInput.value).toBe('1440');
    expect(heightInput.value).toBe('1080');
    expect(screen.queryByRole('alert')).toBeNull();

    // Preset works cleanly once conflict is cleared.
    fireEvent.click(screen.getByRole('combobox', { name: 'Stage size' }));
    fireEvent.click(screen.getByRole('option', { name: /Square 1:1/i, hidden: true }));
    await waitFor(() => expect(server.pending).toBe(1));
    await server.releaseNext();
    expect(server.received[1]!.commands).toEqual([{ kind: 'setStage', width: 1080, height: 1080 }]);
    await waitFor(() => expect(widthInput.value).toBe('1080'));
    expect(heightInput.value).toBe('1080');
  });
});
