// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime, parseFilmComposition } from '@kator/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);

const FILM_ONE = `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1">
<video id="clip-01" src="assets/originals/a.mkv#t=0,6" at="0"></video>
</section>
</body></html>`;

const FILM_TWO = `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1">
<video id="clip-02" src="assets/originals/b.mkv#t=0,6" at="0"></video>
</section>
</body></html>`;

function metaOne(rev: string, audioStreamIndex?: number): ProjectMetadata {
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
        aliasPath: 'assets/originals/a.mkv',
        locator: '/readonly/a.mkv',
        sha256: 'a'.repeat(64),
        duration: f(180),
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
        container: 'matroska',
        ...(audioStreamIndex !== undefined ? { audioStreamIndex } : {}),
      },
    ],
  };
}

function metaTwo(rev: string, audioStreamIndex?: number): ProjectMetadata {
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
        aliasPath: 'assets/originals/b.mkv',
        locator: '/readonly/b.mkv',
        sha256: 'b'.repeat(64),
        duration: f(180),
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
        container: 'matroska',
        ...(audioStreamIndex !== undefined ? { audioStreamIndex } : {}),
      },
    ],
  };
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
  let openName: 'one' | 'two' = 'one';
  let releaseAudio!: () => void;
  let rejectAudio = false;
  const audioPromise = new Promise<void>((resolve) => {
    releaseAudio = resolve;
  });
  let releaseProj2Audio!: () => void;
  const proj2AudioPromise = new Promise<void>((resolve) => {
    releaseProj2Audio = resolve;
  });
  let releaseProj2Cmd!: () => void;
  const proj2CmdPromise = new Promise<void>((resolve) => {
    releaseProj2Cmd = resolve;
  });
  let audioRequests = 0;
  let proj2AudioRequests = 0;
  let proj2Gets = 0;
  let proj2RefreshesAfterResolve = 0;
  let resolved = false;
  let proj1Rev = 'rev-0001';
  let proj1Stream = 0;
  let proj2Rev = 'rev-0001';
  let proj2Stream = 0;
  let proj1RefreshesAfterResolve = 0;
  let proj2CmdRequests = 0;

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
      if (resolved) proj1RefreshesAfterResolve += 1;
      return json({
        metadata: metaOne(proj1Rev, proj1Stream),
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
      if (resolved) proj2RefreshesAfterResolve += 1;
      return json({
        metadata: metaTwo(proj2Rev, proj2Stream),
        document: parseFilmComposition(FILM_TWO, TB),
        checkpoints: [],
        proposals: [],
        sessions: [],
        availableProviders: [],
        unreconciledJournals: [],
      });
    }
    if (url.includes('/api/projects/proj-2/audio-tracks')) {
      return json({
        state: 'selected',
        selectedIndex: proj2Stream,
        tracks: [
          {
            index: 0,
            codecName: 'aac',
            language: 'eng',
            channels: 2,
            sampleRate: 48000,
            isDefault: true,
          },
          {
            index: 1,
            codecName: 'aac',
            language: 'khm',
            channels: 2,
            sampleRate: 48000,
            isDefault: false,
          },
        ],
      });
    }
    if (url.endsWith('/api/projects/proj-2/audio-stream')) {
      proj2AudioRequests += 1;
      await proj2AudioPromise;
      proj2Rev = 'rev-0002';
      proj2Stream = 1;
      return json({
        result: {
          accepted: true,
          metadata: metaTwo('rev-0002', 1),
          document: parseFilmComposition(FILM_TWO, TB),
        },
      });
    }
    if (url.endsWith('/api/projects/proj-2/commands')) {
      proj2CmdRequests += 1;
      await proj2CmdPromise;
      return json({ error: 'STALE_REVISION', message: 'stopped' }, 409);
    }
    if (url.includes('/api/projects/proj-1/audio-tracks')) {
      return json({
        state: 'selected',
        selectedIndex: proj1Stream,
        tracks: [
          {
            index: 0,
            codecName: 'aac',
            language: 'eng',
            channels: 2,
            sampleRate: 48000,
            isDefault: true,
          },
          {
            index: 1,
            codecName: 'aac',
            language: 'khm',
            channels: 2,
            sampleRate: 48000,
            isDefault: false,
          },
        ],
      });
    }
    if (url.endsWith('/api/projects/proj-1/audio-stream')) {
      audioRequests += 1;
      await audioPromise;
      resolved = true;
      if (rejectAudio) {
        return json({ error: 'FAILED', message: 'OLD_AUDIO_FAILURE' }, 500);
      }
      proj1Rev = 'rev-0002';
      proj1Stream = 1;
      return json({
        result: {
          accepted: true,
          metadata: metaOne('rev-0002', 1),
          document: parseFilmComposition(FILM_ONE, TB),
        },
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
    releaseAudio: (shouldReject = false) => {
      rejectAudio = shouldReject;
      releaseAudio();
    },
    releaseProj2Audio,
    releaseProj2Cmd,
    getAudioRequests: () => audioRequests,
    getProj2AudioRequests: () => proj2AudioRequests,
    getProj2Gets: () => proj2Gets,
    getProj2CmdRequests: () => proj2CmdRequests,
    getProj2RefreshesAfterResolve: () => proj2RefreshesAfterResolve,
    getProj1RefreshesAfterResolve: () => proj1RefreshesAfterResolve,
  };
}

async function startProj1AudioChange(server: ReturnType<typeof setupServer>) {
  await screen.findByRole('button', { name: /Project One/ });
  const clipEl = await waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-clip-id="clip-01"]');
    if (!el) throw new Error('missing clip-01');
    return el;
  });
  fireEvent.click(clipEl);

  const select = await screen.findByRole('combobox', { name: 'Audio track' });
  fireEvent.click(select);
  const option2 = await screen.findByRole('option', { name: /Track 2/i, hidden: true });
  fireEvent.click(option2);

  await waitFor(() => expect(server.getAudioRequests()).toBe(1));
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

describe('project switch while audio track change is pending', () => {
  it('ignores late chooseAudioTrack response after switching to another project without overwriting project state or Undo stack', async () => {
    const server = setupServer();
    render(<App />);

    await startProj1AudioChange(server);
    await switchToProject('/p/two', /Project Two/);

    // Now resolve Project One's deferred audio-stream response.
    await act(async () => {
      server.releaseAudio();
      await new Promise((r) => setTimeout(r, 50));
    });

    // Project Two must stay on screen with its own revision and Undo disabled.
    expect(screen.getByRole('button', { name: /Project Two/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Project One/ })).toBeNull();
    expect((screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement).disabled).toBe(true);
    expect(server.getProj2RefreshesAfterResolve()).toBe(0);

    // Project Two must not be stuck busy after the abandoned request settles.
    const getsBefore = server.getProj2Gets();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(server.getProj2Gets()).toBeGreaterThan(getsBefore);
  });

  it('does not clear Project Two busy state when an abandoned Project One audio change finishes during Project Two edit', async () => {
    const server = setupServer();
    render(<App />);

    await startProj1AudioChange(server);
    await switchToProject('/p/two', /Project Two/);

    // Select clip-02 and submit a deferred edit on Project Two (Shift+Right / nudge).
    const clip2 = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-clip-id="clip-02"]');
      if (!el) throw new Error('missing clip-02');
      return el;
    });
    fireEvent.click(clip2);
    fireEvent.keyDown(window, { key: '.' });
    await waitFor(() => expect(server.getProj2CmdRequests()).toBe(1));

    // Resolve abandoned Project One audio-stream while Project Two's edit is still in flight.
    await act(async () => {
      server.releaseAudio();
      await new Promise((r) => setTimeout(r, 30));
    });

    // Focus refresh is suppressed while mutationInFlightRef.current is true.
    const getsBeforeFocus = server.getProj2Gets();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(server.getProj2Gets()).toBe(getsBeforeFocus);

    await act(async () => {
      server.releaseProj2Cmd();
      await new Promise((r) => setTimeout(r, 20));
    });
  });

  it('lets Project Two start its own audio change while Project One is unresolved and ignores late success without unlocking Project Two', async () => {
    const server = setupServer();
    render(<App />);

    await startProj1AudioChange(server);
    await switchToProject('/p/two', /Project Two/);

    // Project Two must be able to start its own audio selection immediately without waiting for Project One.
    const clip2 = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-clip-id="clip-02"]');
      if (!el) throw new Error('missing clip-02');
      return el;
    });
    fireEvent.click(clip2);
    const select2 = await screen.findByRole('combobox', { name: 'Audio track' });
    fireEvent.click(select2);
    const option2 = await screen.findByRole('option', { name: /Track 2/i, hidden: true });
    fireEvent.click(option2);
    await waitFor(() => expect(server.getProj2AudioRequests()).toBe(1));

    // Late Project One success must neither overwrite Project Two nor clear Project Two's busy flag.
    await act(async () => {
      server.releaseAudio(false);
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.getByRole('button', { name: /Project Two/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Project One/ })).toBeNull();
    expect((screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement).disabled).toBe(true);
    const getsBeforeFocus = server.getProj2Gets();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(server.getProj2Gets()).toBe(getsBeforeFocus);

    // Resolving Project Two updates Project Two normally and enables Undo.
    await act(async () => {
      server.releaseProj2Audio();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(await screen.findByRole('button', { name: /Project Tworev-0002/ })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('ignores late Project One audio rejection while Project Two audio change is pending without leaking errors or unlocking Project Two', async () => {
    const server = setupServer();
    render(<App />);

    await startProj1AudioChange(server);
    await switchToProject('/p/two', /Project Two/);

    const clip2 = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-clip-id="clip-02"]');
      if (!el) throw new Error('missing clip-02');
      return el;
    });
    fireEvent.click(clip2);
    const select2 = await screen.findByRole('combobox', { name: 'Audio track' });
    fireEvent.click(select2);
    const option2 = await screen.findByRole('option', { name: /Track 2/i, hidden: true });
    fireEvent.click(option2);
    await waitFor(() => expect(server.getProj2AudioRequests()).toBe(1));

    await act(async () => {
      server.releaseAudio(true);
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.queryByText(/OLD_AUDIO_FAILURE/)).toBeNull();
    const getsBeforeFocus = server.getProj2Gets();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(server.getProj2Gets()).toBe(getsBeforeFocus);

    await act(async () => {
      server.releaseProj2Audio();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(await screen.findByRole('button', { name: /Project Tworev-0002/ })).toBeTruthy();
  });

  it('ignores stale chooseAudioTrack response after switching A -> B -> A', async () => {
    const server = setupServer();
    render(<App />);

    await startProj1AudioChange(server);
    await switchToProject('/p/two', /Project Two/);
    await switchToProject('/p/one', /Project One/);

    await act(async () => {
      server.releaseAudio();
      await new Promise((r) => setTimeout(r, 50));
    });

    // Stale epoch-0 completion must not push onto epoch-2 Undo stack or trigger extra refresh.
    expect((screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement).disabled).toBe(true);
    expect(server.getProj1RefreshesAfterResolve()).toBe(0);
  });
});
