// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { CaptionCue, ProjectMetadata } from '@kator/contracts';
import {
  DEFAULT_CAPTION_STYLE,
  createRationalTime,
  parseFilmComposition,
  serializeFilmComposition,
  validateAndCompileEditBatch,
} from '@kator/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/index.js';
import { App } from '../App.js';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);

const FILM = `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1">
<video id="clip-01" src="assets/originals/a.mp4#t=0,10" at="0"></video>
</section>
</body></html>`;

function makeMeta(rev: string, locks: ProjectMetadata['locks'] = []): ProjectMetadata {
  return {
    schemaVersion: 1,
    projectId: 'proj-1',
    name: 'Bulk Caption Draft Audit',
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

function compileCues(cues: readonly CaptionCue[], rev: string) {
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
          cues: [...cues],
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

function setupServer(initialCues: readonly CaptionCue[]) {
  const state = {
    rev: 'rev-0001',
    html: compileCues(initialCues, 'rev-0001'),
    locks: [] as ProjectMetadata['locks'],
    commands: [] as unknown[],
    acceptCommands: false,
    withProvider: false,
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
        availableProviders: state.withProvider ? ['codex'] : [],
        providerCatalog: state.withProvider
          ? [
              {
                provider: 'codex',
                models: [
                  { id: 'gpt-test', label: 'GPT Test', isDefault: true, reasoningEfforts: [] },
                ],
              },
            ]
          : [],
        unreconciledJournals: [],
      });
    }
    if (url.endsWith('/api/projects/proj-1/captions/translate')) {
      const body = JSON.parse(String(init?.body)) as {
        targetLanguage: 'km' | 'en';
        cues: readonly { id: string; text: string }[];
      };
      return json({
        sourceLanguage: 'en',
        targetLanguage: body.targetLanguage,
        provider: 'codex',
        model: 'gpt-test',
        cues: body.cues.map((c) => ({ id: c.id, text: `Translated: ${c.text}` })),
      });
    }
    if (url.endsWith('/api/projects/proj-1/commands')) {
      const body = JSON.parse(String(init?.body)) as {
        projectId: string;
        baseRevision: string;
        requestId: string;
        actor: 'human';
        commands: Parameters<typeof validateAndCompileEditBatch>[0]['request']['commands'];
      };
      state.commands.push(body);
      if (!state.acceptCommands) {
        return json({ error: 'STALE_REVISION', message: 'unexpected write' }, 409);
      }
      const nextRev = `rev-${String(Number(state.rev.slice(4)) + 1).padStart(4, '0')}`;
      const compiled = validateAndCompileEditBatch({
        html: state.html,
        metadata: makeMeta(state.rev, state.locks),
        currentRevision: state.rev,
        request: body,
      });
      state.rev = nextRev;
      state.html = compiled.nextHtml;
      return json({
        accepted: true,
        newRevision: nextRev,
        document: parseFilmComposition(state.html, TB),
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

  return state;
}

async function openSubtitles() {
  const tab = await screen.findByRole('button', { name: 'Subtitles' });
  if (tab.getAttribute('aria-pressed') !== 'true') fireEvent.click(tab);
  return screen.findByLabelText('Subtitle 1 text') as Promise<HTMLTextAreaElement>;
}

async function externalRefresh(
  server: ReturnType<typeof setupServer>,
  cues: readonly CaptionCue[],
) {
  server.rev = `rev-${String(Number(server.rev.slice(4)) + 1).padStart(4, '0')}`;
  server.html = compileCues(cues, server.rev);
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 20));
  });
}

function setInput(el: HTMLElement, value: string) {
  fireEvent.input(el, { target: { value } });
  fireEvent.change(el, { target: { value } });
}

describe('Caption bulk actions with dirty/conflicted CueRow drafts', () => {
  it('blocks Replace matches when a matching cue has a conflicted text draft, and recovers on Escape', async () => {
    const server = setupServer([
      { clipId: 'c1', startMs: 0, endMs: 1500, text: 'Hello world' },
      { clipId: 'c2', startMs: 2000, endMs: 3500, text: 'Hello friend' },
    ]);
    server.acceptCommands = true;
    render(<App />);

    const box1 = await openSubtitles();
    box1.focus();
    setInput(box1, 'My unsaved draft');

    await externalRefresh(server, [
      { clipId: 'c1', startMs: 0, endMs: 1500, text: 'Hello agent' },
      { clipId: 'c2', startMs: 2000, endMs: 3500, text: 'Hello friend' },
    ]);

    const findToggle = screen.getByRole('button', { name: 'Find and replace' });
    fireEvent.blur(box1);
    fireEvent.click(findToggle);

    setInput(screen.getByRole('textbox', { name: 'Find' }), 'Hello');
    setInput(screen.getByRole('textbox', { name: 'Replace with' }), 'Hi');
    const replaceBtn = screen.getByRole('button', { name: 'Replace 2' });
    expect((replaceBtn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(replaceBtn);
    expect(server.commands).toHaveLength(0);
    expect(box1.value).toBe('My unsaved draft');

    // Escape resolves the conflict and re-enables Replace matches.
    fireEvent.keyDown(box1, { key: 'Escape' });
    await waitFor(() => expect(box1.value).toBe('Hello agent'));
    await waitFor(() => expect((replaceBtn as HTMLButtonElement).disabled).toBe(false));
  });

  it('preserves dirty and conflicted drafts across Find filtering and chunk re-keying, and allows unrelated Replace matches', async () => {
    const server = setupServer([
      { clipId: 'c1', startMs: 0, endMs: 1500, text: 'Hello world' },
      { clipId: 'c2', startMs: 2000, endMs: 3500, text: 'Banana split' },
    ]);
    server.acceptCommands = true;
    render(<App />);

    const box1 = await openSubtitles();
    box1.focus();
    setInput(box1, 'My unsaved draft');

    await externalRefresh(server, [
      { clipId: 'c1', startMs: 0, endMs: 1500, text: 'Hello agent' },
      { clipId: 'c2', startMs: 2000, endMs: 3500, text: 'Banana split' },
    ]);

    // Filtering out c1 must not destroy c1's conflicted draft, and c2's unrelated replacement must succeed.
    fireEvent.blur(box1);
    fireEvent.click(screen.getByRole('button', { name: 'Find and replace' }));
    setInput(screen.getByRole('textbox', { name: 'Find' }), 'Banana');
    setInput(screen.getByRole('textbox', { name: 'Replace with' }), 'Mango');

    const replaceBtn = screen.getByRole('button', { name: 'Replace 1' });
    expect((replaceBtn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(replaceBtn);
    await waitFor(() => expect(server.commands).toHaveLength(1));

    const restored1 = (await screen.findByLabelText('Subtitle 1 text')) as HTMLTextAreaElement;
    expect(restored1.value).toBe('My unsaved draft');
    expect((screen.getByLabelText('Subtitle 2 text') as HTMLTextAreaElement).value).toBe(
      'Mango split',
    );
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('preserves a dirty unblurred sibling draft when Find filters out chunk[0]', async () => {
    const server = setupServer([
      { clipId: 'c1', startMs: 0, endMs: 1500, text: 'Alpha line' },
      { clipId: 'c2', startMs: 2000, endMs: 3500, text: 'Beta line' },
    ]);
    render(<App />);

    await openSubtitles();
    const box2 = screen.getByLabelText('Subtitle 2 text') as HTMLTextAreaElement;
    box2.focus();
    setInput(box2, 'Beta conflicted');

    await externalRefresh(server, [
      { clipId: 'c1', startMs: 0, endMs: 1500, text: 'Alpha line' },
      { clipId: 'c2', startMs: 2000, endMs: 3500, text: 'Beta agent' },
    ]);

    fireEvent.blur(box2);
    fireEvent.click(screen.getByRole('button', { name: 'Find and replace' }));
    setInput(screen.getByRole('textbox', { name: 'Find' }), 'Beta');

    const filteredBox2 = (await screen.findByLabelText('Subtitle 2 text')) as HTMLTextAreaElement;
    expect(filteredBox2.value).toBe('Beta conflicted');
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('blocks switching version directly via blur+click from a conflicted draft, while allowing unaffected version switches', async () => {
    const server = setupServer([
      {
        clipId: 'c1',
        startMs: 0,
        endMs: 1500,
        text: 'សួស្តី',
        originalText: 'Hello',
      },
      {
        clipId: 'c2',
        startMs: 2000,
        endMs: 3500,
        text: 'Line two',
        translatedText: 'បន្ទាត់ទីពីរ',
      },
    ]);
    server.acceptCommands = true;
    render(<App />);

    const box1 = await openSubtitles();
    box1.focus();
    fireEvent.change(box1, { target: { value: 'My unsaved draft' } });

    await externalRefresh(server, [
      {
        clipId: 'c1',
        startMs: 0,
        endMs: 1500,
        text: 'សួស្តី agent',
        originalText: 'Hello',
      },
      {
        clipId: 'c2',
        startMs: 2000,
        endMs: 3500,
        text: 'Line two',
        translatedText: 'បន្ទាត់ទីពីរ',
      },
    ]);

    const subtitles = screen.getByRole('region', { name: 'Subtitles' });
    const versionGroup = within(subtitles).getByRole('group', { name: 'Subtitle version' });
    const originalBtn = within(versionGroup).getByRole('button', {
      name: 'Original',
    }) as HTMLButtonElement;
    const translatedBtn = within(versionGroup).getByRole('button', {
      name: 'Translated',
    }) as HTMLButtonElement;

    // Real blur -> click sequence directly onto Original must not mutate c1 behind the kept draft.
    fireEvent.blur(box1);
    fireEvent.click(originalBtn);
    expect(server.commands).toHaveLength(0);
    expect(box1.value).toBe('My unsaved draft');
    expect(originalBtn.disabled).toBe(true);

    // Translated only touches c2 (clean), so it remains allowed and preserves c1's conflicted draft.
    expect(translatedBtn.disabled).toBe(false);
    fireEvent.click(translatedBtn);
    await waitFor(() => expect(server.commands).toHaveLength(1));
    expect((screen.getByLabelText('Subtitle 2 text') as HTMLTextAreaElement).value).toBe(
      'បន្ទាត់ទីពីរ',
    );
    expect(box1.value).toBe('My unsaved draft');

    // Escape resolves c1 and re-enables Original.
    fireEvent.keyDown(box1, { key: 'Escape' });
    await waitFor(() => expect(box1.value).toBe('សួស្តី agent'));
    await waitFor(() => expect(originalBtn.disabled).toBe(false));
  });

  it('shows localized Khmer feedback when Find and replace matches a conflicted draft', async () => {
    const server = setupServer([
      { clipId: 'c1', startMs: 0, endMs: 1500, text: 'សួស្តី ពិភពលោក' },
      { clipId: 'c2', startMs: 2000, endMs: 3500, text: 'សួស្តី មិត្តភក្តិ' },
    ]);
    render(
      <I18nProvider locale="km">
        <App />
      </I18nProvider>,
    );

    const tab = await screen.findByRole('button', { name: 'អក្សររត់' });
    if (tab.getAttribute('aria-pressed') !== 'true') fireEvent.click(tab);
    const box1 = (await screen.findByLabelText('អត្ថបទអក្សររត់ 1')) as HTMLTextAreaElement;
    box1.focus();
    setInput(box1, 'សេចក្តីព្រាងរបស់ខ្ញុំ');

    await externalRefresh(server, [
      { clipId: 'c1', startMs: 0, endMs: 1500, text: 'សួស្តី ភ្នាក់ងារ' },
      { clipId: 'c2', startMs: 2000, endMs: 3500, text: 'សួស្តី មិត្តភក្តិ' },
    ]);

    fireEvent.blur(box1);
    fireEvent.click(screen.getByRole('button', { name: 'ស្វែងរក និងជំនួស' }));
    setInput(screen.getByRole('textbox', { name: 'ស្វែងរក' }), 'សួស្តី');

    const replaceBtn = screen.getByRole('button', { name: 'ជំនួស 2' }) as HTMLButtonElement;
    expect(replaceBtn.disabled).toBe(true);
    const subtitles = screen.getByRole('region', { name: 'អក្សររត់' });
    expect(within(subtitles).getByRole('status').textContent).toBe(
      'សូមដោះស្រាយសេចក្តីព្រាងអក្សររត់ដែលមានជម្លោះសិន មុននឹងជំនួសបន្ទាត់ដែលត្រូវគ្នា។',
    );
  });

  it('blocks applying a translation initiated after an external refresh when a targeted cue has a conflicted draft, and recovers on Escape', async () => {
    const server = setupServer([{ clipId: 'c1', startMs: 0, endMs: 1500, text: 'Hello world' }]);
    server.acceptCommands = true;
    server.withProvider = true;
    render(<App />);

    const box1 = await openSubtitles();
    box1.focus();
    setInput(box1, 'My unsaved draft');

    await externalRefresh(server, [{ clipId: 'c1', startMs: 0, endMs: 1500, text: 'Hello agent' }]);

    fireEvent.blur(box1);
    const translateBtn = await screen.findByRole('button', { name: 'Translate to Khmer' });
    fireEvent.click(translateBtn);

    const applyBtn = (await screen.findByRole('button', {
      name: 'Apply translation',
    })) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);
    expect(
      screen.getByText('Resolve conflicting subtitle drafts before applying this translation.'),
    ).toBeTruthy();
    fireEvent.click(applyBtn);
    expect(server.commands).toHaveLength(0);
    expect(box1.value).toBe('My unsaved draft');

    // Resolving the conflict via Escape re-enables Apply translation without re-translating.
    fireEvent.keyDown(box1, { key: 'Escape' });
    await waitFor(() => expect(box1.value).toBe('Hello agent'));
    await waitFor(() => expect(applyBtn.disabled).toBe(false));
    fireEvent.click(applyBtn);
    await waitFor(() => expect(server.commands).toHaveLength(1));
    await waitFor(() => expect(box1.value).toBe('Translated: Hello agent'));
  });

  it('does not block switching version when the conflicted cue target text already equals current text', async () => {
    const server = setupServer([
      { clipId: 'c1', startMs: 0, endMs: 1500, text: 'Hello old', originalText: 'Hello' },
    ]);
    server.acceptCommands = true;
    render(<App />);

    const box1 = await openSubtitles();
    box1.focus();
    setInput(box1, 'My unsaved draft');

    await externalRefresh(server, [
      { clipId: 'c1', startMs: 0, endMs: 1500, text: 'Hello', originalText: 'Hello' },
    ]);

    fireEvent.blur(box1);
    const subtitles = screen.getByRole('region', { name: 'Subtitles' });
    const versionGroup = within(subtitles).getByRole('group', { name: 'Subtitle version' });
    const originalBtn = within(versionGroup).getByRole('button', {
      name: 'Original',
    }) as HTMLButtonElement;
    expect(originalBtn.disabled).toBe(false);
    fireEvent.click(originalBtn);
    await waitFor(() => expect(server.commands).toHaveLength(1));
  });
});
