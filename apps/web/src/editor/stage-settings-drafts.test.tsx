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
    name: 'Stage Settings Drafts',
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
      const compiled = validateAndCompileEditBatch({
        html,
        metadata: makeMeta(rev()),
        currentRevision: rev(),
        request: req,
      });
      revNum += 1;
      html = compiled.nextHtml;
      checkpoints.set(rev(), html);
      return json({
        revisionId: rev(),
        metadata: makeMeta(rev()),
        document: parseFilmComposition(html, TB),
        templateProps: {},
      });
    }
    const restoreMatch = /\/api\/projects\/proj-1\/checkpoints\/([^/]+)\/restore$/.exec(url);
    if (restoreMatch) {
      const saved = checkpoints.get(restoreMatch[1]!);
      if (!saved) return json({ error: 'NOT_FOUND', message: 'missing checkpoint' }, 404);
      revNum += 1;
      html = saved;
      checkpoints.set(rev(), html);
      return json({
        revisionId: rev(),
        metadata: makeMeta(rev()),
        document: parseFilmComposition(html, TB),
        templateProps: {},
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
    get received() {
      return received;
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
  };
}

describe('StageSettings dirty-draft protection', () => {
  it('keeps dirty width draft when external refresh changes only height, updates clean height, and submits the fresh pair', async () => {
    const server = setupServer();
    render(<App />);

    const widthInput = (await screen.findByLabelText('Stage width in pixels')) as HTMLInputElement;
    const heightInput = screen.getByLabelText('Stage height in pixels') as HTMLInputElement;
    expect(widthInput.value).toBe('1920');
    expect(heightInput.value).toBe('1080');

    // Edit width without submitting.
    fireEvent.change(widthInput, { target: { value: '1080' } });

    // External refresh changes ONLY height.
    server.applyExternal([{ kind: 'setStage', width: 1920, height: 1350 }]);
    await server.triggerFocusRefresh();

    await waitFor(() => expect(heightInput.value).toBe('1350'));
    // Dirty width draft must be preserved!
    expect(widthInput.value).toBe('1080');
    expect(screen.queryByRole('alert')).toBeNull();

    // Committing width must combine dirty width with the latest server height (1350), not stale 1080.
    fireEvent.keyDown(widthInput, { key: 'Enter' });
    await waitFor(() => expect(server.received).toHaveLength(1));
    expect(server.received[0]!.commands).toEqual([{ kind: 'setStage', width: 1080, height: 1350 }]);

    // Undo reverts cleanly to 1920x1350.
    const undoBtn = screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement;
    await waitFor(() => expect(undoBtn.disabled).toBe(false));
    fireEvent.click(undoBtn);
    await waitFor(() => expect(widthInput.value).toBe('1920'));
    expect(heightInput.value).toBe('1350');
  });

  it('protects dirty width draft when external refresh changes width, refuses stale blur/Enter pair submission, and reloads on Escape', async () => {
    const server = setupServer();
    render(<App />);

    const widthInput = (await screen.findByLabelText('Stage width in pixels')) as HTMLInputElement;
    const heightInput = screen.getByLabelText('Stage height in pixels') as HTMLInputElement;

    fireEvent.change(widthInput, { target: { value: '1080' } });

    // External refresh changes the same dimension the user is editing.
    server.applyExternal([{ kind: 'setStage', width: 1440, height: 1080 }]);
    await server.triggerFocusRefresh();

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(widthInput.value).toBe('1080');
    expect(heightInput.value).toBe('1080');
    expect(screen.getByRole('alert').textContent).toContain(
      'The stage size changed elsewhere while you were editing.',
    );

    // Both Enter and blur must refuse stale pair submission while conflicted.
    fireEvent.keyDown(widthInput, { key: 'Enter' });
    fireEvent.blur(widthInput);
    expect(server.received).toHaveLength(0);
    expect(widthInput.value).toBe('1080');

    // Choosing a preset while conflicted must refuse silently discarding the draft.
    fireEvent.click(screen.getByRole('combobox', { name: 'Stage size' }));
    fireEvent.click(screen.getByRole('option', { name: /Square 1:1/i, hidden: true }));
    expect(server.received).toHaveLength(0);
    expect(widthInput.value).toBe('1080');
    expect(heightInput.value).toBe('1080');
    expect(screen.getByRole('alert').textContent).toContain(
      'The stage size changed elsewhere while you were editing.',
    );

    // Escape reloads the latest stage size and clears the alert.
    fireEvent.keyDown(widthInput, { key: 'Escape' });
    expect(widthInput.value).toBe('1440');
    expect(heightInput.value).toBe('1080');
    expect(screen.queryByRole('alert')).toBeNull();

    // Choosing a preset works normally once the conflict is cleared.
    fireEvent.click(screen.getByRole('combobox', { name: 'Stage size' }));
    fireEvent.click(screen.getByRole('option', { name: /Square 1:1/i, hidden: true }));
    await waitFor(() => expect(server.received).toHaveLength(1));
    expect(server.received[0]!.commands).toEqual([{ kind: 'setStage', width: 1080, height: 1080 }]);
    await waitFor(() => expect(widthInput.value).toBe('1080'));
    expect(heightInput.value).toBe('1080');
  });

  it('keeps dirty height draft when external refresh changes only width and updates clean width', async () => {
    const server = setupServer();
    render(<App />);

    const widthInput = (await screen.findByLabelText('Stage width in pixels')) as HTMLInputElement;
    const heightInput = screen.getByLabelText('Stage height in pixels') as HTMLInputElement;

    fireEvent.change(heightInput, { target: { value: '1920' } });

    server.applyExternal([{ kind: 'setStage', width: 1440, height: 1080 }]);
    await server.triggerFocusRefresh();

    await waitFor(() => expect(widthInput.value).toBe('1440'));
    expect(heightInput.value).toBe('1920');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
