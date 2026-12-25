// @vitest-environment jsdom
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ImportDialog, type ImportOutcome } from './ImportDialog.js';
import { ProjectStart } from './ProjectStart.js';

afterEach(() => {
  cleanup();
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
    if (paths.length) expect(onImport).toHaveBeenCalledWith(paths, true);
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
  await waitFor(() => expect(onUpload).toHaveBeenCalledWith(files, false));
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
  const target = container.querySelector('.kator-start-shell')!;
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
  // Projects with the same name are told apart by folder.
  expect(screen.getByRole('button', { name: /Trip 2/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: /^Gone/ }).hasAttribute('disabled')).toBe(true);
  // A new render does not load again, and a missing folder is never asked for.
  view.rerender(start());
  expect(loadCover).toHaveBeenCalledTimes(3);
  fireEvent.click(room);
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith('C:\\Projects\\Room'));
});
