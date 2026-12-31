// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime, parseFilmComposition } from '@kator/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);

const FILM_ONE = `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1">
<video id="clip-01" src="assets/originals/a.mp4#t=0,6" at="0"></video>
</section>
</body></html>`;

const FILM_TWO = `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1">
<video id="clip-02" src="assets/originals/b.mp4#t=0,6" at="0"></video>
</section>
</body></html>`;

function metaOne(rev: string, extraAsset?: ProjectMetadata['assets'][number]): ProjectMetadata {
  return {
    schemaVersion: 1,
    projectId: 'proj-1',
    name: 'Project One',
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
      ...(extraAsset ? [extraAsset] : []),
    ],
  };
}

function metaTwo(rev: string, extraAsset?: ProjectMetadata['assets'][number]): ProjectMetadata {
  return {
    schemaVersion: 1,
    projectId: 'proj-2',
    name: 'Project Two',
    defaultTimebase: TB,
    activeRevision: rev,
    locks: [],
    assets: [
      {
        assetId: 'asset-b',
        aliasPath: 'assets/originals/b.mp4',
        locator: '/readonly/b.mp4',
        sha256: 'b'.repeat(64),
        duration: f(180),
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
      },
      ...(extraAsset ? [extraAsset] : []),
    ],
  };
}

const STILL_ASSET: ProjectMetadata['assets'][number] = {
  assetId: 'still-1',
  aliasPath: 'assets/originals/still-1.png',
  locator: '/readonly/still-1.png',
  sha256: 'c'.repeat(64),
  duration: f(1),
  codec: 'png',
  width: 1920,
  height: 1080,
  readOnly: true,
};

const SOUND_ASSET_1: ProjectMetadata['assets'][number] = {
  assetId: 'snd-1',
  aliasPath: 'assets/originals/whoosh-1.wav',
  locator: '/readonly/whoosh-1.wav',
  sha256: 'd'.repeat(64),
  duration: f(15),
  codec: 'pcm_s16le',
  width: 0,
  height: 0,
  readOnly: true,
};

const SOUND_ASSET_2: ProjectMetadata['assets'][number] = {
  assetId: 'snd-2',
  aliasPath: 'assets/originals/whoosh-2.wav',
  locator: '/readonly/whoosh-2.wav',
  sha256: 'e'.repeat(64),
  duration: f(15),
  codec: 'pcm_s16le',
  width: 0,
  height: 0,
  readOnly: true,
};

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
  let openName: 'one' | 'two' = 'one';
  let releaseProj1Still!: () => void;
  let rejectProj1Still = false;
  const proj1StillPromise = new Promise<void>((resolve) => {
    releaseProj1Still = resolve;
  });
  let releaseProj1Sound!: () => void;
  let rejectProj1Sound = false;
  const proj1SoundPromise = new Promise<void>((resolve) => {
    releaseProj1Sound = resolve;
  });
  let releaseProj2Sound!: () => void;
  const proj2SoundPromise = new Promise<void>((resolve) => {
    releaseProj2Sound = resolve;
  });

  let proj1StillRequests = 0;
  let proj1SoundRequests = 0;
  let proj2SoundRequests = 0;
  let proj1Commands = 0;
  let proj2Commands = 0;
  let proj2Gets = 0;

  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/__kator-dev-server/connection.json')) {
      return json({ serverUrl: 'http://127.0.0.1:4173', projectId: 'proj-1', token: 't' });
    }
    if (url.endsWith('/api/library/open')) {
      const body = JSON.parse(String(init?.body)) as { path: string };
      openName = body.path.endsWith('/two') ? 'two' : 'one';
      return json({ projectId: openName === 'one' ? 'proj-1' : 'proj-2' });
    }
    if (url.endsWith('/api/library')) {
      return json({
        projectId: openName === 'one' ? 'proj-1' : 'proj-2',
        projectPath: `/p/${openName}`,
        projectsDir: '/p',
        projects: ['one', 'two'].map((name) => ({
          path: `/p/${name}`,
          name,
          openedAt: '2026-12-30T10:00:00Z',
          available: true,
        })),
        backgroundAgents: [],
      });
    }
    if (url.endsWith('/api/projects/proj-1') && (init?.method ?? 'GET') === 'GET') {
      return json({
        metadata: metaOne('rev-0001'),
        document: parseFilmComposition(FILM_ONE, TB),
        checkpoints: [],
        proposals: [],
        sessions: [],
        availableProviders: [],
        unreconciledJournals: [],
      });
    }
    if (url.endsWith('/api/projects/proj-2') && (init?.method ?? 'GET') === 'GET') {
      proj2Gets += 1;
      return json({
        metadata: metaTwo('rev-0001'),
        document: parseFilmComposition(FILM_TWO, TB),
        checkpoints: [],
        proposals: [],
        sessions: [],
        availableProviders: [],
        unreconciledJournals: [],
      });
    }
    if (url.endsWith('/api/projects/proj-1/still-frame')) {
      proj1StillRequests += 1;
      await proj1StillPromise;
      if (rejectProj1Still) {
        return json({ error: 'FAILED', message: 'OLD_STILL_FAILURE' }, 500);
      }
      return json({
        importedIds: ['still-1'],
        existingIds: [],
        relinkedIds: [],
        unreadable: [],
        refusedLogos: [],
        logosWithText: [],
        result: {
          accepted: true,
          metadata: metaOne('rev-0002', STILL_ASSET),
          document: parseFilmComposition(FILM_ONE, TB),
        },
      });
    }
    if (url.endsWith('/api/projects/proj-1/sound-effect')) {
      proj1SoundRequests += 1;
      await proj1SoundPromise;
      if (rejectProj1Sound) {
        return json({ error: 'FAILED', message: 'OLD_SOUND_FAILURE' }, 500);
      }
      return json({
        importedIds: ['snd-1'],
        existingIds: [],
        relinkedIds: [],
        unreadable: [],
        refusedLogos: [],
        logosWithText: [],
        result: {
          accepted: true,
          metadata: metaOne('rev-0002', SOUND_ASSET_1),
          document: parseFilmComposition(FILM_ONE, TB),
        },
      });
    }
    if (url.endsWith('/api/projects/proj-2/sound-effect')) {
      proj2SoundRequests += 1;
      await proj2SoundPromise;
      return json({
        importedIds: ['snd-2'],
        existingIds: [],
        relinkedIds: [],
        unreadable: [],
        refusedLogos: [],
        logosWithText: [],
        result: {
          accepted: true,
          metadata: metaTwo('rev-0002', SOUND_ASSET_2),
          document: parseFilmComposition(FILM_TWO, TB),
        },
      });
    }
    if (url.endsWith('/api/projects/proj-1/commands')) {
      proj1Commands += 1;
      return json({ error: 'STALE_REVISION', message: 'unexpected write' }, 409);
    }
    if (url.endsWith('/api/projects/proj-2/commands')) {
      proj2Commands += 1;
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

  return {
    releaseProj1Still: (shouldReject = false) => {
      rejectProj1Still = shouldReject;
      releaseProj1Still();
    },
    releaseProj1Sound: (shouldReject = false) => {
      rejectProj1Sound = shouldReject;
      releaseProj1Sound();
    },
    releaseProj2Sound,
    getProj1StillRequests: () => proj1StillRequests,
    getProj1SoundRequests: () => proj1SoundRequests,
    getProj2SoundRequests: () => proj2SoundRequests,
    getProj1Commands: () => proj1Commands,
    getProj2Commands: () => proj2Commands,
    getProj2Gets: () => proj2Gets,
  };
}

async function switchToProject(path: '/p/one' | '/p/two', expectedName: RegExp) {
  const toggle = screen.getByRole('button', { name: 'Projects' });
  if (toggle.getAttribute('aria-pressed') !== 'true') fireEvent.click(toggle);
  const btn = await waitFor(() => {
    const el = document.querySelector<HTMLButtonElement>(`.kator-start__project[title="${path}"]`);
    if (!el) throw new Error(`missing project button ${path}`);
    return el;
  });
  fireEvent.click(btn);
  await screen.findByRole('button', { name: expectedName });
}

async function clickFirstAddSound() {
  const soundsTab = await screen.findByRole('button', { name: 'Sounds' });
  if (soundsTab.getAttribute('aria-pressed') !== 'true') fireEvent.click(soundsTab);
  const addButtons = await screen.findAllByRole('button', { name: /^Insert .+ at playhead$/i });
  const soundBtn = addButtons.find((btn) => !btn.getAttribute('aria-label')?.includes('.mp4'));
  if (!soundBtn) throw new Error('missing sound add button');
  fireEvent.click(soundBtn);
}

describe('project switch while addKatorMedia (freeze frame / sound) is pending', () => {
  it('ignores late freeze-frame response after switching to Project Two without overwriting state, placing on Project Two, or stranding busy state', async () => {
    const server = setupServer();
    render(<App />);

    await screen.findByRole('button', { name: /Project One/ });
    const clipEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-clip-id="clip-01"]');
      if (!el) throw new Error('missing clip-01');
      return el;
    });
    fireEvent.click(clipEl);
    fireEvent.keyDown(window, { key: 'f', shiftKey: true });
    await waitFor(() => expect(server.getProj1StillRequests()).toBe(1));

    await switchToProject('/p/two', /Project Two/);

    await act(async () => {
      server.releaseProj1Still(false);
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(screen.getByRole('button', { name: /Project Two/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Project One/ })).toBeNull();
    expect(server.getProj2Commands()).toBe(0);
    expect((screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement).disabled).toBe(true);

    const getsBefore = server.getProj2Gets();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(server.getProj2Gets()).toBeGreaterThan(getsBefore);
  });

  it('lets Project Two add a sound while Project One sound is unresolved, and ignores late Project One success and rejection', async () => {
    const server = setupServer();
    render(<App />);

    await screen.findByRole('button', { name: /Project One/ });
    await clickFirstAddSound();
    await waitFor(() => expect(server.getProj1SoundRequests()).toBe(1));

    await switchToProject('/p/two', /Project Two/);

    // Project Two must be able to start its own sound-effect import immediately.
    await clickFirstAddSound();
    await waitFor(() => expect(server.getProj2SoundRequests()).toBe(1));

    // Late Project One success must not overwrite Project Two, enqueue commands, or unlock Project Two.
    await act(async () => {
      server.releaseProj1Sound(false);
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(screen.getByRole('button', { name: /Project Two/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Project One/ })).toBeNull();
    expect(server.getProj2Commands()).toBe(0);
    const getsBeforeFocus = server.getProj2Gets();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(server.getProj2Gets()).toBe(getsBeforeFocus);

    await act(async () => {
      server.releaseProj2Sound();
      await new Promise((r) => setTimeout(r, 40));
    });
    await waitFor(() => expect(server.getProj2Commands()).toBe(1));
  });

  it('ignores late Project One sound rejection while Project Two sound is pending without leaking errors or unlocking Project Two', async () => {
    const server = setupServer();
    render(<App />);

    await screen.findByRole('button', { name: /Project One/ });
    await clickFirstAddSound();
    await waitFor(() => expect(server.getProj1SoundRequests()).toBe(1));

    await switchToProject('/p/two', /Project Two/);

    await clickFirstAddSound();
    await waitFor(() => expect(server.getProj2SoundRequests()).toBe(1));

    await act(async () => {
      server.releaseProj1Sound(true);
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(screen.queryByText(/OLD_SOUND_FAILURE/)).toBeNull();
    const getsBeforeFocus = server.getProj2Gets();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(server.getProj2Gets()).toBe(getsBeforeFocus);

    await act(async () => {
      server.releaseProj2Sound();
      await new Promise((r) => setTimeout(r, 40));
    });
    await waitFor(() => expect(server.getProj2Commands()).toBe(1));
  });

  it('ignores late freeze-frame rejection after switching to Project Two without leaking errors', async () => {
    const server = setupServer();
    render(<App />);

    await screen.findByRole('button', { name: /Project One/ });
    const clipEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-clip-id="clip-01"]');
      if (!el) throw new Error('missing clip-01');
      return el;
    });
    fireEvent.click(clipEl);
    fireEvent.keyDown(window, { key: 'f', shiftKey: true });
    await waitFor(() => expect(server.getProj1StillRequests()).toBe(1));

    await switchToProject('/p/two', /Project Two/);

    await act(async () => {
      server.releaseProj1Still(true);
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(screen.queryByText(/OLD_STILL_FAILURE/)).toBeNull();
    expect(screen.getByRole('button', { name: /Project Two/ })).toBeTruthy();
    expect(server.getProj2Commands()).toBe(0);
  });

  it('ignores stale sound-effect response after switching A -> B -> A', async () => {
    const server = setupServer();
    render(<App />);

    await screen.findByRole('button', { name: /Project One/ });
    await clickFirstAddSound();
    await waitFor(() => expect(server.getProj1SoundRequests()).toBe(1));

    await switchToProject('/p/two', /Project Two/);
    await switchToProject('/p/one', /Project One/);

    await act(async () => {
      server.releaseProj1Sound(false);
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(server.getProj1Commands()).toBe(0);
    expect(screen.queryByRole('button', { name: /Project Onerev-0002/ })).toBeNull();
  });
});
