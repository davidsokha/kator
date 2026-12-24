// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LOCAL_MODEL_INVENTORY,
  type LocalModelId,
  type LocalModelsResponse,
  type LocalModelStatus,
} from '@kator/contracts';
import { I18nProvider } from '../i18n/index.js';
import { LocalModelsSettings } from './LocalModelsSettings.js';
import { ModelDownloadButton } from './ModelDownloadButton.js';
import { localModelsStore, type LocalAiApi } from './local-models-store.js';

const MB = 1024 * 1024;
const GB = 1024 * MB;

function status(id: LocalModelId, change: Partial<LocalModelStatus> = {}): LocalModelStatus {
  const pkg = LOCAL_MODEL_INVENTORY.find((item) => item.id === id)!;
  const installed = change.state === 'installed';
  return {
    package: pkg,
    state: 'not-installed',
    owned: installed,
    installedBytes: installed ? pkg.totalBytes : null,
    installedAt: installed ? '2026-12-16T00:00:00.000Z' : null,
    directory: `/models/${id}`,
    problem: null,
    downloadable: true,
    requiredFreeBytes: 2 * pkg.totalBytes,
    ...change,
  };
}

const response = (...models: LocalModelStatus[]): LocalModelsResponse => ({
  models,
  storageDir: '/models',
  diskFreeBytes: 40 * GB,
});

/** A server whose list can be changed between calls. */
function server(first: LocalModelsResponse, change: Partial<LocalAiApi> = {}) {
  const state = { current: first };
  const answer = async () => state.current;
  const api = {
    list: vi.fn(answer),
    downloadModel: vi.fn<NonNullable<LocalAiApi['downloadModel']>>(answer),
    cancelDownload: vi.fn<NonNullable<LocalAiApi['cancelDownload']>>(answer),
    importPackage: vi.fn<LocalAiApi['importPackage']>(answer),
    verify: vi.fn<LocalAiApi['verify']>(answer),
    remove: vi.fn<LocalAiApi['remove']>(answer),
    listFolder: vi.fn<LocalAiApi['listFolder']>(),
    onChanged: vi.fn(),
  };
  return { state, api: Object.assign(api, change) as typeof api & LocalAiApi };
}

async function open(api: LocalAiApi) {
  await act(() => localModelsStore(api).load());
  return render(<LocalModelsSettings api={api} />);
}

const row = (model: string) =>
  screen.getAllByText((text) => text.startsWith(model))[0]!.closest('li')!;
const button = (name: string | RegExp) => screen.getByRole('button', { name });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(window, '__TAURI__');
});

describe('LocalModelsSettings', () => {
  it('groups models by purpose and says what each one does', async () => {
    const { api } = server(
      response(
        status('pp-ocrv6-small', { state: 'installed' }),
        status('whisper-large-v3-turbo'),
        status('voxpocket-v6.3'),
      ),
    );
    await open(api);
    const transcripts = screen.getByRole('list', { name: 'Transcripts and subtitles' });
    expect(within(transcripts).getAllByRole('listitem')).toHaveLength(2);
    expect(row('PP-OCRv6').textContent).toContain('Reads subtitles');
    expect(row('PP-OCRv6').textContent).toContain('Installed');
    // Name, purpose, size, one action and the details arrow; the rest is in the details.
    expect(row('VoxPocket').textContent).toBe('VoxPocket v6.3Faster Khmer voice984 MBDownload');
    fireEvent.click(button('Details of VoxPocket v6.3'));
    expect(row('VoxPocket').textContent).toContain('VoxPocket v6.3 Q8_0 · Experimental');
    expect(screen.getByText('/models')).toBeTruthy();
    expect(screen.getByText(/^(29\.7|30) MB used · 40(\.0)? GB free$/)).toBeTruthy();
  });

  it.each([
    ['whisper-large-v3-turbo', 'Whisper Large v3 Turbo', 'Hugging Face'],
    ['voxpocket-v6.3', 'VoxPocket v6.3', 'Hugging Face'],
    ['voxpocket-cuda', 'NVIDIA acceleration', 'Hugging Face, NVIDIA'],
    ['krama-km', 'Krama', 'Hugging Face, GitHub'],
  ] as const)('downloads %s with one click and names its source', async (id, name, hosts) => {
    const item =
      id === 'krama-km'
        ? {
            ...status('whisper-large-v3-turbo'),
            package: { ...LOCAL_MODEL_INVENTORY[0]!, id, model: 'Krama INT8' },
          }
        : status(id);
    const { api } = server(response(item));
    await open(api);
    expect(screen.getByText(/Downloads come from Hugging Face/)).toBeTruthy();
    if (hosts !== 'Hugging Face') expect(row(name).textContent).toContain(hosts);
    fireEvent.click(button(`Details of ${name}`));
    expect(row(name).textContent).toContain(`Downloads from${hosts}`);
    expect(row(name).textContent).toContain(`License${item.package.license}`);
    expect(row(name).textContent).toContain('Space needed');
    expect(api.downloadModel).not.toHaveBeenCalled();
    const start = button(`Download ${name}`);
    expect(start.getAttribute('data-agent-confirm')).toContain(hosts);
    fireEvent.click(start);
    await waitFor(() => expect(api.downloadModel).toHaveBeenCalledWith(id));
  });

  it('does not start a download that has no room', async () => {
    const { api } = server({ ...response(status('voxcpm2')), diskFreeBytes: GB });
    await open(api);
    expect(row('VoxCPM2').textContent).toMatch(/Not enough space. Needs 4.9 GB free/);
    expect(button('Download VoxCPM2')).toHaveProperty('disabled', true);
  });

  it('shows measured progress, survives closing Settings, and can cancel', async () => {
    vi.useFakeTimers();
    const { api, state } = server(response(status('whisper-large-v3-turbo')));
    const view = await open(api);
    const at = (receivedBytes: number) =>
      response(
        status('whisper-large-v3-turbo', {
          activity: { phase: 'downloading', receivedBytes, totalBytes: 400 * MB },
        }),
      );
    state.current = at(0);
    await act(async () => fireEvent.click(button(/^Download Whisper/)));
    state.current = at(100 * MB);
    await act(() => vi.advanceTimersByTimeAsync(800));
    expect(screen.getByText('100 MB of 400 MB')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25');

    // Closed: nothing is polled. Open again: the same download is still shown.
    view.unmount();
    api.list.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(api.list).not.toHaveBeenCalled();
    render(<LocalModelsSettings api={api} />);
    state.current = at(200 * MB);
    await act(() => vi.advanceTimersByTimeAsync(800));
    expect(screen.getByText('200 MB of 400 MB')).toBeTruthy();

    // A cancel that fails says so and leaves Cancel usable.
    api.cancelDownload.mockRejectedValueOnce(new Error('offline'));
    await act(async () => fireEvent.click(button(/^Cancel downloading/)));
    expect(screen.getByRole('alert').textContent).toContain('offline');
    await act(async () => fireEvent.click(button(/^Cancel downloading/)));
    expect(screen.getByText('Cancelling…')).toBeTruthy();
    state.current = response(status('whisper-large-v3-turbo'));
    await act(() => vi.advanceTimersByTimeAsync(800));
    expect(screen.getByText(/next download continues from here/)).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("shows the server's reason for a failed download until it is tried again", async () => {
    const { api, state } = server(
      response(status('voxcpm2', { downloadError: 'Model download interrupted.' })),
    );
    await open(api);
    expect(screen.getByRole('alert').textContent).toBe('Model download interrupted.');
    state.current = response(
      status('voxcpm2', { activity: { phase: 'downloading', receivedBytes: 0, totalBytes: 2 } }),
    );
    fireEvent.click(button('Download VoxCPM2'));
    await waitFor(() => expect(screen.getByRole('progressbar')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('cannot cancel while the downloaded files are checked', async () => {
    const { api } = server(
      response(
        status('whisper-large-v3-turbo', {
          activity: { phase: 'verifying', receivedBytes: MB, totalBytes: MB },
        }),
      ),
    );
    await open(api);
    expect(screen.getByText('Checking downloaded files…')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBeNull();
    expect(screen.queryByRole('button', { name: /Cancel/ })).toBeNull();
  });

  it.each([
    ['installed', 'Installed and checked.', 1],
    ['not-installed', 'The download stopped before it finished.', 0],
  ] as const)('notices a download ending as %s', async (end, text, changes) => {
    vi.useFakeTimers();
    const { api, state } = server(
      response(
        status('voxcpm2', {
          activity: { phase: 'downloading', receivedBytes: 1, totalBytes: 2 },
        }),
      ),
    );
    await open(api);
    state.current = response(status('voxcpm2', { state: end }));
    await act(() => vi.advanceTimersByTimeAsync(800));
    expect(screen.getByText(new RegExp(text))).toBeTruthy();
    expect(api.onChanged).toHaveBeenCalledTimes(changes);
  });

  it('queues a second model while one downloads, and can cancel it', async () => {
    const running = status('voxcpm2', {
      activity: { phase: 'downloading', receivedBytes: 1, totalBytes: 2 },
    });
    const { api, state } = server(response(running, status('voxpocket-v6.3')));
    await open(api);
    state.current = response(
      running,
      status('voxpocket-v6.3', { activity: { phase: 'queued', receivedBytes: 0, totalBytes: 2 } }),
    );
    fireEvent.click(button('Download VoxPocket v6.3'));
    await waitFor(() => expect(row('VoxPocket').textContent).toContain('Waiting.'));
    expect(screen.getAllByRole('progressbar')).toHaveLength(1);
    fireEvent.click(button('Cancel downloading VoxPocket v6.3'));
    await waitFor(() => expect(api.cancelDownload).toHaveBeenCalledWith('voxpocket-v6.3'));
  });

  it('checks and removes an installed model, keeping focus in its row', async () => {
    const { api, state } = server(response(status('voxcpm2', { state: 'installed' })));
    await open(api);
    fireEvent.click(button('Details of VoxCPM2'));
    fireEvent.click(button('Check files'));
    expect(await screen.findByText('Files checked. No problems found.')).toBeTruthy();
    expect(api.verify).toHaveBeenCalledWith('voxcpm2');

    fireEvent.click(button('Details of VoxCPM2'));
    const ask = button('Remove…');
    ask.focus();
    fireEvent.click(ask);
    expect(screen.getByText(/This frees 2.5 GB/)).toBeTruthy();
    expect(api.remove).not.toHaveBeenCalled();
    const confirm = button('Remove');
    expect(confirm.getAttribute('data-agent-confirm')).toBeTruthy();
    confirm.focus();
    state.current = response(status('voxcpm2'));
    fireEvent.click(confirm);
    expect(await screen.findByText('Removed from this computer.')).toBeTruthy();
    expect(row('VoxCPM2').contains(document.activeElement)).toBe(true);
    expect(button('Download VoxCPM2')).toBeTruthy();
  });

  it('shows a failed check in the row, with the new state', async () => {
    const { api, state } = server(response(status('voxcpm2', { state: 'installed' })));
    await open(api);
    fireEvent.click(button('Details of VoxCPM2'));
    api.verify.mockRejectedValueOnce(new Error('MODEL_HASH_MISMATCH: Files do not match.'));
    state.current = response(
      status('voxcpm2', { state: 'invalid', owned: true, problem: 'Files are not verified.' }),
    );
    fireEvent.click(button('Check files'));
    expect((await screen.findByRole('alert')).textContent).toBe('Files do not match.');
    expect(row('VoxCPM2').textContent).toContain('Files are not verified.');
    fireEvent.click(button('Details of VoxCPM2'));
    expect(screen.queryByRole('button', { name: 'Check files' })).toBeNull();
    expect(button('Remove…')).toBeTruthy();
  });

  it('installs from a folder when Kator has no download', async () => {
    const { api, state } = server(response(status('pyannote-campplus', { downloadable: false })));
    api.listFolder.mockResolvedValue({
      path: '/home/test/speakers',
      name: 'speakers',
      parent: '/home/test',
      entries: [],
      truncated: false,
      roots: [{ name: 'Test', path: '/home/test' }],
    });
    await open(api);
    fireEvent.click(button(/^Details of Pyannote/));
    expect(screen.getByText(/Kator cannot download this model/)).toBeTruthy();
    expect(screen.getByText('Files needed')).toBeTruthy();
    fireEvent.click(button(/^Install Pyannote/));
    const install = await screen.findByRole('button', { name: 'Install and verify', hidden: true });
    await waitFor(() => expect(install).toHaveProperty('disabled', false));
    state.current = response(status('pyannote-campplus', { state: 'installed' }));
    fireEvent.click(install);
    expect(await screen.findByText('Installed and checked.')).toBeTruthy();
    expect(api.importPackage).toHaveBeenCalledWith('pyannote-campplus', '/home/test/speakers');
  });

  it('uses the native folder picker in the desktop app', async () => {
    let picked = '/first';
    const invoke = vi.fn(async (_command: string, _args?: unknown) => picked);
    Object.defineProperty(window, '__TAURI__', {
      configurable: true,
      value: { core: { invoke }, event: { listen: vi.fn(async () => () => {}) } },
    });
    const { api } = server(response(status('pp-ocrv6-small')));
    await open(api);
    fireEvent.click(button('Details of PP-OCRv6 Small'));
    fireEvent.click(button('Install from folder…'));
    expect(await screen.findByText('Folder: /first')).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('pick_project_folder', {
      title: 'Choose a local model package folder',
    });
    picked = '/second';
    fireEvent.click(screen.getByRole('button', { name: 'Choose another folder…', hidden: true }));
    expect(await screen.findByText('Folder: /second')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Install and verify', hidden: true }));
    await waitFor(() =>
      expect(api.importPackage).toHaveBeenCalledWith('pp-ocrv6-small', '/second'),
    );
    expect(api.listFolder).not.toHaveBeenCalled();
  });

  it('leaves folders it did not install alone', async () => {
    const { api } = server(
      response(
        status('pp-ocrv6-small', { state: 'unmanaged', problem: 'Not installed by Kator.' }),
      ),
    );
    await open(api);
    expect(row('PP-OCRv6').textContent).toContain('Not installed by Kator.');
    fireEvent.click(button('Details of PP-OCRv6 Small'));
    expect(screen.getByText('/models/pp-ocrv6-small')).toBeTruthy();
    expect(within(row('PP-OCRv6')).getAllByRole('button')).toHaveLength(1);
  });

  it.each([
    ['windows', 'Needs Windows and an NVIDIA RTX or GTX 16 card', 'Unavailable'],
    ['gpu', 'Needs an NVIDIA RTX or GTX 16 card with 4 GB of memory', 'Unavailable'],
    ['runtime', 'Needs the installed Kator app', 'Unavailable'],
    ['included', 'Speeds up Khmer voices', 'Included'],
  ] as const)('says why NVIDIA acceleration has no download (%s)', async (why, text, state) => {
    const { api } = server(response(status('voxpocket-cuda', { unavailable: why })));
    await open(api);
    expect(row('NVIDIA acceleration').textContent).toBe(`NVIDIA acceleration${text}${state}`);
    fireEvent.click(button('Details of NVIDIA acceleration'));
    expect(within(row('NVIDIA acceleration')).getAllByRole('button')).toHaveLength(1);
  });

  it('lists Krama with the reason where its worker is missing', async () => {
    const { api } = server(
      response({
        ...status('whisper-large-v3-turbo', { unavailable: 'windows-app' }),
        package: { ...LOCAL_MODEL_INVENTORY[0]!, id: 'krama-km', model: 'Krama INT8' },
      }),
    );
    await open(api);
    expect(row('Krama').textContent).toBe('KramaNeeds the Kator app for WindowsUnavailable');
    expect(within(row('Krama')).getAllByRole('button')).toHaveLength(1);
  });

  it('opens and focuses the model another page leads to, once', async () => {
    const { api } = server(response(status('voxcpm2'), status('voxpocket-cuda')));
    await act(() => localModelsStore(api).load());
    render(<LocalModelsSettings api={api} showModel="voxpocket-cuda" />);
    expect(document.activeElement).toBe(row('NVIDIA acceleration'));
    expect(screen.getAllByText('License')).toHaveLength(1);
    button('Details of VoxCPM2').focus();
    await act(() => localModelsStore(api).load());
    expect(document.activeElement).toBe(button('Details of VoxCPM2'));
  });

  it('shows Krama from a source checkout without actions', async () => {
    const { api } = server(response(status('pp-ocrv6-small')), { kramaReady: async () => true });
    await open(api);
    const krama = screen.getByText('Khmer transcription').closest('li')!;
    expect(krama.textContent).toContain('Ready');
    expect(krama.querySelector('button')).toBeNull();
  });

  it('reports a failed read and keeps the last list', async () => {
    const { api } = server(response(status('pp-ocrv6-small')));
    await open(api);
    api.list.mockRejectedValueOnce(new Error('MODEL_INVALID: Bad package'));
    fireEvent.click(button('Check again'));
    expect((await screen.findByRole('alert')).textContent).toBe('Bad package');
    expect(row('PP-OCRv6')).toBeTruthy();
  });

  it('is translated to Khmer', async () => {
    const { api } = server(response(status('voxcpm2')));
    await act(() => localModelsStore(api).load());
    render(
      <I18nProvider locale="km">
        <LocalModelsSettings api={api} />
      </I18nProvider>,
    );
    expect(screen.getByText('សំឡេងខ្មែរល្អបំផុត')).toBeTruthy();
    expect(screen.queryByText('Best Khmer voice')).toBeNull();
  });
});

describe('ModelDownloadButton', () => {
  const downloading = (receivedBytes: number) =>
    status('voxcpm2', {
      activity: { phase: 'downloading', receivedBytes, totalBytes: 400 * MB },
    });
  const queued = status('htdemucs', {
    activity: { phase: 'queued', receivedBytes: 0, totalBytes: 2 },
  });
  const show = async (api: LocalAiApi, onOpen = vi.fn()) => {
    render(<ModelDownloadButton api={api} onOpen={onOpen} />);
    await act(async () => {});
    return onOpen;
  };

  it('stays away when nothing is downloading', async () => {
    const { api } = server(response(status('voxcpm2')));
    await show(api);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the current download and how many wait, then that it was installed', async () => {
    vi.useFakeTimers();
    const { api, state } = server(response(queued, downloading(100 * MB)));
    const onOpen = await show(api);
    expect(screen.getByRole('button').textContent).toBe('Model 25% +1');
    expect(screen.getByRole('button').getAttribute('title')).toBe(
      'VoxCPM2 · 100 MB of 400 MB · 1 waiting',
    );
    fireEvent.click(screen.getByRole('button'));
    expect(onOpen).toHaveBeenCalled();

    state.current = response(status('voxcpm2', { state: 'installed' }));
    await act(() => vi.advanceTimersByTimeAsync(800));
    expect(screen.getByRole('button').textContent).toBe('Model installed');
    expect(screen.getByRole('status').textContent).toBe('VoxCPM2: Model installed');
    expect(api.onChanged).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(8000));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps a failure until Local AI is opened, and says nothing about a cancelled one', async () => {
    vi.useFakeTimers();
    const { api, state } = server(response(downloading(1)));
    await show(api);
    state.current = response(status('voxcpm2', { downloadError: 'Interrupted.' }));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(screen.getByRole('button').textContent).toBe('Model download failed');
    const page = render(<LocalModelsSettings api={api} />);
    expect(screen.queryByText('Model download failed')).toBeNull();
    page.unmount();

    state.current = response(downloading(1));
    await act(() => localModelsStore(api).load());
    await act(() => localModelsStore(api).cancel('voxcpm2'));
    state.current = response(status('voxcpm2'));
    await act(() => vi.advanceTimersByTimeAsync(800));
    expect(screen.queryByRole('button')).toBeNull();
  });
});
