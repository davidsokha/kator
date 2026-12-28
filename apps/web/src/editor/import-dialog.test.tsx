// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { ImportDialog, type ImportOutcome } from './ImportDialog.js';
import type { LibraryProject } from '../agent-client.js';
import { ProjectStart } from './ProjectStart.js';
import { nearestShape } from './project-shapes.js';

beforeAll(() => {
  HTMLElement.prototype.showPopover ??= function () {};
  HTMLElement.prototype.hidePopover ??= function () {};
  Element.prototype.getAnimations ??= () => [];
  Element.prototype.scrollIntoView ??= () => {};
  document.head.append(
    Object.assign(document.createElement('style'), {
      textContent: '[popover] { display: block !important }',
    }),
  );
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  Reflect.deleteProperty(window, '__TAURI__');
});

it.each([[], ['C:/a.mp4', 'C:/b.wav']].map((paths) => ({ paths })))(
  'opens one desktop picker and handles $paths',
  async ({ paths }) => {
    const invoke = vi.fn(async () => paths);
    Object.defineProperty(window, '__TAURI__', {
      configurable: true,
      value: { core: { invoke }, event: { listen: vi.fn() } },
    });
    const onImport = vi.fn(async () => ({ unreadable: [], alreadyThere: 0 }));
    const onClose = vi.fn();
    const listFolder = vi.fn();
    render(
      <StrictMode>
        <ImportDialog
          open
          timelineEmpty
          progress={null}
          onClose={onClose}
          onImport={onImport}
          listFolder={listFolder}
        />
      </StrictMode>,
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(
      'pick_media_files',
      expect.objectContaining({ filterName: expect.any(String) }),
    );
    expect(listFolder).not.toHaveBeenCalled();
    if (paths.length) expect(onImport).toHaveBeenCalledWith(paths, true, false);
    else expect(onImport).not.toHaveBeenCalled();
  },
);

it('uploads dropped browser files at once, with measured progress and cancel', async () => {
  const files = [new File(['abcd'], 'a.mp4')];
  let finish!: (outcome: ImportOutcome) => void;
  const onUpload = vi.fn(() => new Promise<ImportOutcome>((resolve) => (finish = resolve)));
  const onCancelUpload = vi.fn();
  const onClose = vi.fn();
  const listFolder = vi.fn(async () => ({
    path: '/m',
    name: 'm',
    parent: null,
    entries: [],
    truncated: false,
    roots: [],
  }));
  const dialog = (sentBytes: number | null) => (
    <StrictMode>
      <ImportDialog
        open
        timelineEmpty
        progress={null}
        onClose={onClose}
        onImport={vi.fn()}
        listFolder={listFolder}
        onUpload={onUpload}
        onCancelUpload={onCancelUpload}
        initialMedia={initial}
        uploadProgress={
          sentBytes === null
            ? null
            : { name: 'a.mp4', index: 0, total: 1, sentBytes, totalBytes: 4 }
        }
      />
    </StrictMode>
  );
  const initial = { kind: 'files', files, place: false } as const;
  const { rerender } = render(dialog(null));
  await waitFor(() => expect(onUpload).toHaveBeenCalledWith(files, false, false));
  expect(onUpload).toHaveBeenCalledTimes(1);
  rerender(dialog(1));
  const bar = () => screen.getByRole('progressbar', { name: 'Uploading media', hidden: true });
  expect(bar().getAttribute('aria-valuenow')).toBe('25');
  // All bytes sent: the server is still reading the file, so no percentage is claimed.
  rerender(dialog(4));
  expect(bar().getAttribute('aria-valuenow')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel upload', hidden: true }));
  expect(onCancelUpload).toHaveBeenCalledTimes(1);
  finish({ unreadable: [], alreadyThere: 0, cancelled: true });
  expect(await screen.findByText(/Upload cancelled/)).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
});

it('says why a logo was left out, and which words to check', async () => {
  const onClose = vi.fn();
  const onUpload = vi.fn(async () => ({
    unreadable: [],
    refusedLogos: [{ name: 'old.svg', reason: 'script' } as const],
    logosWithText: ['new.svg'],
    alreadyThere: 0,
  }));
  render(
    <ImportDialog
      open
      timelineEmpty={false}
      progress={null}
      onClose={onClose}
      onImport={vi.fn()}
      onUpload={onUpload}
      listFolder={vi.fn(async () => ({
        path: '/m',
        name: 'm',
        parent: null,
        entries: [],
        truncated: false,
        roots: [],
      }))}
      initialMedia={{ kind: 'files', files: [new File(['a'], 'old.svg')], place: false }}
    />,
  );
  expect(
    await screen.findByText(/old\.svg was not imported, because it contains a script/),
  ).toBeTruthy();
  expect(screen.getByText(/Imported: new\.svg\. The words were drawn/)).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
});

it('creates a project from dropped media and hands the files over', async () => {
  const onCreate = vi.fn();
  const onCreateWithMedia = vi.fn(async () => {});
  const { container } = render(
    <ProjectStart
      library={null}
      listFolder={vi.fn()}
      onCreate={onCreate}
      onCreateWithMedia={onCreateWithMedia}
      onOpen={vi.fn()}
    />,
  );
  const target = container.querySelector('.kator-start')!;
  const drop = (files: File[]) =>
    fireEvent.drop(target, { dataTransfer: { files, types: ['Files'] } });
  drop([new File(['x'], 'notes.txt')]);
  expect(await screen.findByText(/cannot import this file type/)).toBeTruthy();
  expect(onCreateWithMedia).not.toHaveBeenCalled();
  const files = [new File(['x'], 'My clip.mp4'), new File(['y'], 'voice.wav')];
  drop(files);
  await waitFor(() =>
    expect(onCreateWithMedia).toHaveBeenCalledWith(
      { name: 'My clip', width: 1080, height: 1920 },
      { kind: 'files', files },
    ),
  );
  expect(onCreate).not.toHaveBeenCalled();
});

it('says when the recent projects could not be read', () => {
  const library = { projectId: null, projectPath: null, projectsDir: '/p', projects: [] };
  const props = {
    listFolder: vi.fn(),
    onCreate: vi.fn(),
    onCreateWithMedia: vi.fn(),
    onOpen: vi.fn(),
  };
  const view = render(<ProjectStart library={library} {...props} />);
  expect(screen.queryByText(/could not read the full list/)).toBeNull();
  view.rerender(<ProjectStart library={{ ...library, recentDamaged: true }} {...props} />);
  expect(screen.getByText(/could not read the full list/)).toBeTruthy();
});

it('shows each recent project as a card with its first picture', async () => {
  const project = (name: string, folder: string, available = true) => ({
    name,
    path: `C:\\Projects\\${folder}`,
    openedAt: '2026-12-24T00:00:00.000Z',
    available,
    ...(name === 'Room' ? { width: 1080, height: 1920, durationSeconds: 64.6 } : {}),
  });
  const projects = [
    project('Room', 'Room'),
    project('Trip', 'Trip'),
    project('Trip', 'Trip 2'),
    project('Gone', 'Gone', false),
  ];
  const image = 'data:image/jpeg;base64,AAAA';
  const loadCover = vi.fn(async (path: string) => {
    if (path.endsWith('Trip')) throw new Error('unreadable');
    return { image: path.endsWith('Room') ? image : null };
  });
  const onOpen = vi.fn(async () => {});
  const start = () => (
    <ProjectStart
      library={{ projectId: null, projectPath: null, projectsDir: 'C:\\Projects', projects }}
      listFolder={vi.fn()}
      loadCover={(path) => loadCover(path)}
      onCreate={vi.fn()}
      onCreateWithMedia={vi.fn()}
      onOpen={onOpen}
    />
  );
  const view = render(start());
  const room = screen.getByRole('button', { name: /^Room/ });
  await waitFor(() => expect(room.querySelector('img')?.getAttribute('src')).toBe(image));
  // No picture, a failed one and a missing folder keep the icon.
  expect(view.container.querySelectorAll('.kator-start__cover img')).toHaveLength(1);
  // Its shape and length come from the project, not from the picture.
  expect(room.textContent).toContain('1:05');
  // Projects with the same name are told apart by folder.
  expect(screen.getByRole('button', { name: /Trip 2/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: /^Gone/ }).hasAttribute('disabled')).toBe(true);
  // A new render does not load again, and a missing folder is never asked for.
  view.rerender(start());
  expect(loadCover).toHaveBeenCalledTimes(3);
  // The other view shows a loaded picture at once.
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  expect(view.container.querySelectorAll('.kator-start__cover img')).toHaveLength(1);
  expect(loadCover.mock.calls.filter(([path]) => path.endsWith('Room'))).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Cards' }));
  fireEvent.click(screen.getByRole('button', { name: /^Room/ }));
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith('C:\\Projects\\Room'));
});

const row = (name: string, more: Partial<LibraryProject>): LibraryProject => ({
  name,
  path: `/p/${name}`,
  openedAt: '2026-12-01T00:00:00.000Z',
  available: true,
  ...more,
});
const startProps = {
  listFolder: vi.fn(),
  onCreate: vi.fn(async () => {}),
  onCreateWithMedia: vi.fn(async () => {}),
  onOpen: vi.fn(async () => {}),
};
const names = () =>
  screen.getAllByRole('rowheader', { hidden: true }).map((cell) => cell.textContent);

it('lists projects, sorts them by column and remembers the view', () => {
  const projects = [
    row('Long', { width: 1920, height: 1080, durationSeconds: 72 }),
    row('Broken', {}),
    row('Short', { width: 1080, height: 1920, durationSeconds: 9 }),
  ];
  const library = { projectId: null, projectPath: null, projectsDir: '/p', projects };
  const view = render(<ProjectStart library={library} {...startProps} />);
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  fireEvent.click(screen.getByRole('button', { name: 'Length' }));
  expect(names()).toEqual(['Short', 'Long', 'Broken']);
  fireEvent.click(screen.getByRole('button', { name: 'Length' }));
  // A project that could not be read stays last either way.
  expect(names()).toEqual(['Long', 'Short', 'Broken']);
  expect(screen.getByRole('columnheader', { name: 'Length' }).getAttribute('aria-sort')).toBe(
    'descending',
  );
  expect(screen.getByText('Reel 9:16')).toBeTruthy();
  view.unmount();
  render(<ProjectStart library={library} {...startProps} search="sho" />);
  expect(names()).toEqual(['Short']);
});

it('lists the open project first, marked, and says when a project is empty', async () => {
  const projects = [
    row('Alpha', { durationSeconds: 5 }),
    row('Mine', { width: 1080, height: 1920, durationSeconds: 0 }),
  ];
  const library = { projectId: 'p', projectPath: '/p/Mine', projectsDir: '/p', projects };
  const { container } = render(<ProjectStart library={library} {...startProps} />);
  const cards = [...container.querySelectorAll('.kator-start__project')];
  expect(cards.map((card) => card.textContent)).toEqual([
    expect.stringMatching(/^MineOpenEmpty · /),
    expect.stringMatching(/^Alpha0:05 · /),
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  fireEvent.click(screen.getByRole('button', { name: 'Name' }));
  expect(names()).toEqual(['MineOpen', 'Alpha']);
  fireEvent.click(screen.getByRole('button', { name: /^Mine/ }));
  await waitFor(() => expect(startProps.onOpen).toHaveBeenCalledWith('/p/Mine'));
});

it('shortens a long file name to a project name without splitting a character', async () => {
  startProps.onCreateWithMedia.mockClear();
  const { container } = render(<ProjectStart library={null} {...startProps} />);
  const input = container.querySelector('input[type=file]')!;
  const drop = (name: string) =>
    fireEvent.change(input, { target: { files: [new File(['x'], name)] } });
  // 79 letters, then one Khmer character made of three code points.
  drop(`${'a'.repeat(79)}ខ្ញ.mp4`);
  await waitFor(() =>
    expect(startProps.onCreateWithMedia).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'a'.repeat(79) }),
      expect.anything(),
    ),
  );
});

it('opens the Start empty menu and creates an empty project in the chosen shape', async () => {
  startProps.onCreate.mockClear();
  render(<ProjectStart library={null} {...startProps} />);
  fireEvent.click(screen.getByRole('button', { name: 'Choose a blank video shape' }));
  fireEvent.click(screen.getByRole('menuitem', { name: /Square/ }));
  await waitFor(() =>
    expect(startProps.onCreate).toHaveBeenCalledWith({ name: 'Square', width: 1080, height: 1080 }),
  );
  // Menu labels include platform hints while new projects keep the short shape name.
  fireEvent.click(screen.getByRole('button', { name: 'Choose a blank video shape' }));
  fireEvent.click(screen.getByRole('menuitem', { name: /Vertical — TikTok, Reels/ }));
  await waitFor(() =>
    expect(startProps.onCreate).toHaveBeenCalledWith({ name: 'Reel', width: 1080, height: 1920 }),
  );
});

it('starts a project with a target panel when chosen from a task shortcut', async () => {
  startProps.onCreateWithMedia.mockClear();
  const { container } = render(<ProjectStart library={null} {...startProps} />);
  const input = container.querySelector('input[type=file]')!;
  fireEvent.click(screen.getByRole('button', { name: /Add subtitles/ }));
  const files = [new File(['x'], 'interview.mp4')];
  fireEvent.change(input, { target: { files } });
  await waitFor(() =>
    expect(startProps.onCreateWithMedia).toHaveBeenCalledWith(
      { name: 'interview', width: 1080, height: 1920 },
      { kind: 'files', files, targetPanel: 'transcript' },
    ),
  );
});

it('shows files dragged over the desktop window until they leave', async () => {
  const listeners = new Map<string, (event: { payload: unknown }) => void>();
  Object.defineProperty(window, '__TAURI__', {
    configurable: true,
    value: {
      core: { invoke: vi.fn() },
      event: {
        listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
          listeners.set(name, handler);
          return () => listeners.delete(name);
        },
      },
    },
  });
  const view = render(<ProjectStart library={null} {...startProps} />);
  act(() => listeners.get('kator://native-drag')!({ payload: true }));
  expect(screen.getByText('Let go to create the project.')).toBeTruthy();
  act(() => listeners.get('kator://native-drag')!({ payload: false }));
  expect(screen.queryByText('Let go to create the project.')).toBeNull();
  view.unmount();
  await waitFor(() => expect(listeners.size).toBe(0));
});

it('updates the AI task description when Auto edit is active', () => {
  const view = render(<ProjectStart library={null} editMode="propose" {...startProps} />);
  expect(screen.getByText('You review changes before they apply.')).toBeTruthy();
  view.rerender(<ProjectStart library={null} editMode="auto" {...startProps} />);
  expect(screen.getByText('Describe the video you want.')).toBeTruthy();
});

it('picks the nearest shape for footage', () => {
  const ids = [
    [2160, 3840],
    [1080, 1440],
    [720, 720],
    [1440, 1080],
    [3840, 1606],
  ].map(([width, height]) => nearestShape(width!, height!).id);
  expect(ids).toEqual(['reel', 'portrait', 'square', 'wide', 'wide']);
});

it('keeps the Projects header fixed outside the scrollable card and list container', () => {
  const library = {
    projectId: null,
    projectPath: null,
    projectsDir: '/p',
    projects: [row('Alpha', { durationSeconds: 5 }), row('Beta', { durationSeconds: 12 })],
  };
  const { container } = render(<ProjectStart library={library} {...startProps} />);
  const head = container.querySelector('.kator-start__recent-head');
  const scrollBody = container.querySelector('.kator-start__recent-body');
  expect(head).toBeTruthy();
  expect(scrollBody).toBeTruthy();
  expect(scrollBody!.contains(head)).toBe(false);
  expect(scrollBody!.querySelector('.kator-start__list')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  expect(scrollBody!.querySelector('.kator-start__table')).toBeTruthy();
});
