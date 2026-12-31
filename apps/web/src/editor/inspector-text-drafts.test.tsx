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
    name: 'Inspector Text Drafts',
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
  html: string,
  commands: readonly EditCommand[],
  rev = 'rev-0001',
  locks: ProjectMetadata['locks'] = [],
) {
  return validateAndCompileEditBatch({
    html: serializeFilmComposition(parseFilmComposition(html, TB)),
    metadata: makeMeta(rev, locks),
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

function setupServer(initialHtml: string, initialLocks: ProjectMetadata['locks'] = []) {
  let revNum = 1;
  const rev = () => `rev-${String(revNum).padStart(4, '0')}`;
  let html = initialHtml;
  let locks = initialLocks;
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
      const compiled = validateAndCompileEditBatch({
        html,
        metadata: makeMeta(rev(), locks),
        currentRevision: rev(),
        request: req,
      });
      revNum += 1;
      html = compiled.nextHtml;
      checkpoints.set(rev(), html);
      return json({
        revisionId: rev(),
        metadata: makeMeta(rev(), locks),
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
        metadata: makeMeta(rev(), locks),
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
    setLocks(nextLocks: ProjectMetadata['locks']) {
      locks = nextLocks;
      revNum += 1;
    },
    applyExternal(commands: readonly EditCommand[]) {
      html = compile(html, commands, rev(), locks);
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

async function selectClip(clipId: string) {
  const el = await waitFor(() => {
    const node = document.querySelector<HTMLElement>(`[data-clip-id="${clipId}"]`);
    if (!node) throw new Error(`missing ${clipId}`);
    return node;
  });
  fireEvent.click(el);
}

describe('Inspector text field dirty-draft protection', () => {
  it('protects dirty GroupSection name across external refresh, refuses blur/Enter, reloads on Escape, and preserves clean rename and undo', async () => {
    const startHtml = compile(BASE_FILM, [
      {
        kind: 'makeGroup',
        groupId: 'grp-01',
        clipIds: ['clip-01'],
        name: 'Initial Group',
        middle: { x: 0.5, y: 0.5 },
      },
    ]);
    const server = setupServer(startHtml);
    render(<App />);

    await selectClip('grp-01');
    const input = (await screen.findByLabelText('Group name')) as HTMLInputElement;
    expect(input.value).toBe('Initial Group');

    // Type unsent draft without submitting.
    fireEvent.change(input, { target: { value: 'My Draft Name' } });
    expect(input.value).toBe('My Draft Name');

    // External refresh renames the group.
    server.applyExternal([{ kind: 'nameGroup', groupId: 'grp-01', name: 'Agent Group' }]);
    await server.triggerFocusRefresh();

    // Must stay mounted, preserve draft, and show conflict alert.
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByLabelText('Group name')).toBe(input);
    expect(input.value).toBe('My Draft Name');
    expect(screen.getByRole('alert').textContent).toContain(
      'This group name changed elsewhere while you were editing.',
    );

    // Both Enter and blur must refuse stale writes while conflicted.
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    expect(server.received).toHaveLength(0);
    expect(input.value).toBe('My Draft Name');

    // Escape explicitly reloads the latest server value and clears conflict alert.
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('Agent Group');
    expect(screen.queryByRole('alert')).toBeNull();

    // Clean rename commits normally.
    fireEvent.change(input, { target: { value: 'Renamed Group' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(server.received).toHaveLength(1));

    // Undo reverts cleanly to the previous name.
    const undoBtn = screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement;
    await waitFor(() => expect(undoBtn.disabled).toBe(false));
    fireEvent.click(undoBtn);
    await waitFor(() =>
      expect((screen.getByLabelText('Group name') as HTMLInputElement).value).toBe('Agent Group'),
    );
  });

  it('keeps GroupSection name input disabled when the group is locked', async () => {
    const startHtml = compile(BASE_FILM, [
      {
        kind: 'makeGroup',
        groupId: 'grp-01',
        clipIds: ['clip-01'],
        name: 'Locked Group',
        middle: { x: 0.5, y: 0.5 },
      },
    ]);
    const locks: ProjectMetadata['locks'] = [{ clipId: 'grp-01', property: '*' }];
    setupServer(startHtml, locks);
    render(<App />);

    await selectClip('grp-01');
    const input = (await screen.findByLabelText('Group name')) as HTMLInputElement;
    expect(input.disabled).toBe(true);
    expect(input.value).toBe('Locked Group');
  });

  it('refuses GroupSection blur and Enter writes if the group becomes locked while dirty', async () => {
    const startHtml = compile(BASE_FILM, [
      {
        kind: 'makeGroup',
        groupId: 'grp-01',
        clipIds: ['clip-01'],
        name: 'Unlocked Group',
        middle: { x: 0.5, y: 0.5 },
      },
    ]);
    const server = setupServer(startHtml);
    render(<App />);

    await selectClip('grp-01');
    const input = (await screen.findByLabelText('Group name')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Draft Before Lock' } });

    server.setLocks([{ clipId: 'grp-01', property: '*' }]);
    await server.triggerFocusRefresh();
    await waitFor(() => expect(input.disabled).toBe(true));

    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    expect(server.received).toHaveLength(0);
    expect(input.value).toBe('Draft Before Lock');
  });

  it('protects dirty ShapeTextField mask text across external refresh, refuses blur/Enter, reloads on Escape, and preserves clean edit and undo', async () => {
    const startHtml = compile(BASE_FILM, [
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
    const server = setupServer(startHtml);
    render(<App />);

    await selectClip('clip-01');
    const textarea = (await screen.findByLabelText('Mask text')) as HTMLTextAreaElement;
    expect(textarea.value).toBe('Original Mask');

    // Type unsent draft without submitting.
    fireEvent.change(textarea, { target: { value: 'Draft Mask Text' } });
    expect(textarea.value).toBe('Draft Mask Text');

    // External refresh updates shape text.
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
    await server.triggerFocusRefresh();

    // Must stay mounted, preserve draft, and show conflict alert.
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByLabelText('Mask text')).toBe(textarea);
    expect(textarea.value).toBe('Draft Mask Text');
    expect(screen.getByRole('alert').textContent).toContain(
      'This mask text changed elsewhere while you were editing.',
    );

    // Both Enter and blur must refuse stale writes while conflicted.
    fireEvent.keyDown(textarea, { key: 'Enter' });
    fireEvent.blur(textarea);
    expect(server.received).toHaveLength(0);
    expect(textarea.value).toBe('Draft Mask Text');

    // Escape explicitly reloads the latest server value and clears conflict alert.
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(textarea.value).toBe('Agent Mask');
    expect(screen.queryByRole('alert')).toBeNull();

    // Clean edit commits normally.
    fireEvent.change(textarea, { target: { value: 'Updated Mask' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => expect(server.received).toHaveLength(1));

    // Undo reverts cleanly to the previous text.
    const undoBtn = screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement;
    await waitFor(() => expect(undoBtn.disabled).toBe(false));
    fireEvent.click(undoBtn);
    await waitFor(() =>
      expect((screen.getByLabelText('Mask text') as HTMLTextAreaElement).value).toBe('Agent Mask'),
    );
  });

  it('keeps ShapeTextField mask text textarea disabled when the clip is locked', async () => {
    const startHtml = compile(BASE_FILM, [
      {
        kind: 'setShape',
        clipId: 'clip-01',
        shape: {
          kind: 'text',
          x: 0.5,
          y: 0.5,
          width: 0.8,
          text: 'Locked Mask',
          font: 'sans',
          weight: 'heavy',
        },
      },
    ]);
    const locks: ProjectMetadata['locks'] = [{ clipId: 'clip-01', property: '*' }];
    setupServer(startHtml, locks);
    render(<App />);

    await selectClip('clip-01');
    const textarea = (await screen.findByLabelText('Mask text')) as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(true);
    expect(textarea.value).toBe('Locked Mask');
  });
});
