// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  BUILTIN_KHMER_VOICE_PRESETS,
  LOCAL_MODEL_INVENTORY,
  type UserVoicePreset,
} from '@kator/contracts';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/index.js';
import { AddVoiceDialog } from './AddVoiceDialog.js';
import { AssetBrowser } from './AssetBrowser.js';
import { localModelsStore, type LocalAiApi } from './local-models-store.js';
import { DubbingClient } from './dubbing-client.js';
import { ENGLISH_VOICE_MISSING, useVoiceList } from './voice-catalog.js';
import { resetPersistedVoicePanelState, VoicePanel } from './VoicePanel.js';

beforeAll(() => {
  Element.prototype.getAnimations = () => [];
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
});
afterEach(() => {
  cleanup();
  resetPersistedVoicePanelState();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const packVoice = {
  ...BUILTIN_KHMER_VOICE_PRESETS[0]!,
  id: 'km-drama-female-lead',
  label: 'Drama Female Lead',
};
const ownVoice = (id: string, label: string): UserVoicePreset => ({
  ...{ id, label, gender: 'neutral', style: '', pitchRatio: 1, referenceText: 'សួស្តី' },
  ...{ durationMs: 5000, createdAt: '2026-01-01T00:00:00Z' },
  ...{ authorized: true, provenance: 'user-local-voice' },
});

function Assets({
  client,
  onOpenVoice,
  onOpenModels,
  localAiApi,
  query = '',
  onLoadVoice = (id) => client.loadVoiceAudio(id),
}: {
  readonly client: DubbingClient;
  readonly onOpenVoice?: (id: string) => void;
  readonly onOpenModels?: () => void;
  readonly localAiApi?: LocalAiApi;
  readonly query?: string;
  readonly onLoadVoice?: (id: string) => Promise<Blob>;
}) {
  const voiceList = useVoiceList(client);
  return (
    <I18nProvider locale="en">
      <AssetBrowser
        project={null}
        allowedCategories={['voices']}
        query={query}
        viewMode="grid"
        favoritesOnly={false}
        timelineSelection={[]}
        playheadFrame={0}
        canEdit
        voiceList={voiceList}
        onOpenVoice={onOpenVoice}
        onLoadVoice={onLoadVoice}
        onOpenModels={onOpenModels}
        localAiApi={localAiApi}
        onDeleteVoice={(id) => client.deleteUserVoice(id)}
      />
    </I18nProvider>
  );
}

const names = () => screen.getAllByRole('option', { hidden: true }).map((o) => o.ariaLabel);

it('lists in Assets the voices Speak offers, and opens the one chosen', async () => {
  const client = new DubbingClient({ baseUrl: '' });
  vi.spyOn(client, 'listVoices').mockResolvedValue({
    presets: [packVoice],
    userPresets: [ownVoice('uv-1', 'Khmer Male Narrator')],
  });
  const open = vi.fn();
  const assets = render(<Assets client={client} onOpenVoice={open} />);
  expect(screen.queryByRole('option')).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('Loading voices…');
  await screen.findByText('Drama Female Lead');
  const inGroup = (name: string) =>
    within(screen.getByRole('listbox', { name }))
      .getAllByRole('option')
      .map((option) => option.querySelector('.kator-asset-card__name')?.textContent);
  expect(inGroup('Khmer')).toEqual(['Khmer Male Narrator', 'Drama Female Lead']);
  const english = inGroup('Kokoro - English');
  expect(english).toHaveLength(28);
  expect(english[0]).toBe('Heart');
  expect(english).toEqual(expect.arrayContaining(['Bella', 'Michael', 'Emma', 'George']));
  const listed = names().map((name) => name?.replace(/, .*$/, ''));
  fireEvent.click(screen.getByRole('option', { name: /Drama Female Lead/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Use in Speak' }));
  expect(open).toHaveBeenCalledExactlyOnceWith('km-drama-female-lead');
  assets.unmount();

  const api = {
    listFolder: vi.fn(),
    readiness: async () => ({
      ...{ modelInstalled: true, workerAvailable: true, workerProblem: null },
      experimental: true as const,
    }),
    generate: vi.fn(),
    fetchOutput: vi.fn(),
  };
  render(<VoicePanel api={api} dubbingClient={client} />);
  const offered: string[] = [];
  for (const language of ['Khmer', 'English']) {
    fireEvent.click(await screen.findByRole('button', { name: language }));
    fireEvent.click(screen.getByRole('combobox', { name: `${language} voice` }));
    offered.push(
      ...screen
        .getAllByRole('option', { hidden: true })
        .map((o) => o.textContent ?? '')
        .filter((name) => !name.startsWith('Custom WAV')),
    );
  }
  expect(listed).toEqual(offered);
});

it('folds a language away, remembers that, and opens it again for a search', async () => {
  const client = new DubbingClient({ baseUrl: '' });
  vi.spyOn(client, 'listVoices').mockResolvedValue({
    presets: [packVoice],
    userPresets: [ownVoice('uv-1', 'Mine')],
  });
  const first = render(<Assets client={client} />);
  const toggle = await screen.findByRole('button', { name: 'Khmer' });
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(toggle);
  expect(screen.queryByRole('option', { name: /Mine/ })).toBeNull();
  // The arrow keys skip what is folded away.
  const heart = screen.getByRole('option', { name: /Heart/ });
  heart.focus();
  fireEvent.keyDown(heart, { key: 'Home' });
  expect(document.activeElement).toBe(heart);
  first.unmount();

  const second = render(<Assets client={client} />);
  expect(screen.getByRole('button', { name: 'Khmer' }).getAttribute('aria-expanded')).toBe('false');
  second.rerender(<Assets client={client} query="mine" />);
  expect(screen.getByRole('option', { name: /Mine/ })).toBeTruthy();
});

it('shows a saved voice in an open list as soon as it is added', async () => {
  const saved = [ownVoice('uv-1', 'First')];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') saved.push(ownVoice('uv-2', 'Second'));
      return Response.json({ presets: [packVoice], userPresets: saved, preset: saved.at(-1) });
    }),
  );
  const client = new DubbingClient({ baseUrl: '' });
  render(<Assets client={client} />);
  await screen.findByText('First');
  expect(screen.queryByText('Second')).toBeNull();
  await client.createUserVoice({ label: 'Second', referenceText: 'សួស្តី', authorized: true });
  await waitFor(() => expect(screen.getByText('Second')).toBeTruthy());
});

it('says when the voices could not be read', async () => {
  const client = new DubbingClient({ baseUrl: '' });
  vi.spyOn(client, 'listVoices').mockRejectedValue(new Error('offline'));
  render(<Assets client={client} />);
  expect(await screen.findByText('Could not load the voices on this computer.')).toBeTruthy();
});

it('asks before it deletes a saved voice, and never offers that for the other voices', async () => {
  const client = new DubbingClient({ baseUrl: '' });
  vi.spyOn(client, 'listVoices').mockResolvedValue({
    presets: [packVoice],
    userPresets: [ownVoice('uv-1', 'Mine')],
  });
  const remove = vi.spyOn(client, 'deleteUserVoice').mockResolvedValue(true);
  render(<Assets client={client} />);
  fireEvent.click(await screen.findByRole('option', { name: /Drama Female Lead/ }));
  expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: /Mine/ }));
  expect(screen.getByRole('button', { name: 'Play My Voice: Mine' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Delete Mine' }));
  expect(remove).not.toHaveBeenCalled();
  const confirm = screen.getByRole('button', { name: 'Delete voice', hidden: true });
  expect(confirm.hasAttribute('data-agent-confirm')).toBe(true);
  fireEvent.click(confirm);
  expect(remove).toHaveBeenCalledExactlyOnceWith('uv-1');
});

it('lets the user listen to every voice, and says what the English one needs', async () => {
  const client = new DubbingClient({ baseUrl: '' });
  vi.spyOn(client, 'listVoices').mockResolvedValue({
    presets: [packVoice],
    userPresets: [ownVoice('uv-1', 'Mine')],
  });
  const load = vi.fn().mockRejectedValue(new Error(ENGLISH_VOICE_MISSING));
  const install = vi.fn();
  render(<Assets client={client} onLoadVoice={load} onOpenModels={install} />);
  await screen.findByText('Mine');
  for (const name of [/Mine/, /Drama Female Lead/, /Heart/]) {
    fireEvent.click(screen.getByRole('option', { name }));
    expect(screen.queryByText(/Download this voice/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Play/ }));
    // The reason is beside the button, and goes when another voice is selected.
    const reason = await screen.findByText(/Download this voice/);
    expect(
      reason.closest('.kator-asset-preview__footer')?.querySelector('button[aria-label^="Play"]'),
    ).toBeTruthy();
  }
  fireEvent.click(screen.getByRole('button', { name: 'Open Local AI' }));
  expect(install).toHaveBeenCalledOnce();
  expect(load.mock.calls.map(([id]) => id)).toEqual(['uv-1', packVoice.id, 'en-kokoro-heart']);
});

it('takes the error away when the model is installed, wherever it was downloaded', async () => {
  const client = new DubbingClient({ baseUrl: '' });
  vi.spyOn(client, 'listVoices').mockResolvedValue({ presets: [packVoice], userPresets: [] });
  let state = 'not-installed';
  const localAiApi = {
    list: async () => ({
      models: [
        {
          package: LOCAL_MODEL_INVENTORY.find(({ id }) => id === 'kokoro-82m'),
          ...{ state, owned: true, downloadable: true },
        },
      ],
      diskFreeBytes: null,
    }),
    downloadModel: vi.fn(),
  } as unknown as LocalAiApi;
  const load = vi.fn().mockRejectedValue(new Error(ENGLISH_VOICE_MISSING));
  render(<Assets client={client} onLoadVoice={load} localAiApi={localAiApi} />);
  fireEvent.click(await screen.findByRole('option', { name: /Heart/ }));
  fireEvent.click(screen.getByRole('button', { name: /^Play/ }));
  expect(await screen.findByRole('button', { name: /^Download Kokoro-82M/ })).toBeTruthy();
  expect(screen.getByText(/Download this voice/)).toBeTruthy();
  // Settings, or anything else on this connection, sees it installed.
  state = 'installed';
  await localModelsStore(localAiApi).load();
  await waitFor(() => expect(screen.queryByText(/Download this voice/)).toBeNull());
  expect(screen.getByRole('button', { name: /^Play/ })).toBeTruthy();
});

it('saves a voice only with permission, and keeps what was typed when saving fails', async () => {
  const client = new DubbingClient({ baseUrl: '' });
  const create = vi
    .spyOn(client, 'createUserVoice')
    .mockRejectedValueOnce(new Error('USER_VOICE_DURATION_OUT_OF_RANGE'))
    .mockResolvedValue(ownVoice('uv-1', 'Mine'));
  const close = vi.fn();
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL() {} }),
  );
  render(
    <I18nProvider locale="en">
      <AddVoiceDialog client={client} onClose={close} />
    </I18nProvider>,
  );
  const type = (label: string, value: string) => {
    const input = screen.getByLabelText(label);
    fireEvent.input(input, { target: { value } });
    fireEvent.change(input, { target: { value } });
  };
  type('Name', 'Mine');
  type('What the recording says', 'សួស្តី');
  fireEvent.change(screen.getByLabelText('Recording'), {
    target: { files: [new File(['wav'], 'mine.wav', { type: 'audio/wav' })] },
  });
  const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save voice', hidden: true });
  // Why it cannot be saved yet is said on the button, so it stays reachable.
  expect(save.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(save);
  expect(create).not.toHaveBeenCalled();
  expect(screen.getByText('mine.wav')).toBeTruthy();
  expect(save.hasAttribute('data-agent-confirm')).toBe(true);
  fireEvent.click(screen.getByRole('checkbox', { hidden: true }));
  fireEvent.click(save);
  expect(await screen.findByText('The recording must be 1 to 30 seconds long.')).toBeTruthy();
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Mine');
  fireEvent.click(save);
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(create).toHaveBeenLastCalledWith(
    expect.objectContaining({ label: 'Mine', referenceText: 'សួស្តី', authorized: true }),
  );
});

it('says at once that a recording is too long, and lets it be replaced', async () => {
  const players: { duration: number; onloadedmetadata?: () => void; pause: () => void }[] = [];
  vi.stubGlobal(
    'Audio',
    class {
      duration = players.length === 0 ? 42 : 7.24;
      pause() {}
      constructor() {
        players.push(this);
      }
    },
  );
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL() {} }),
  );
  render(
    <I18nProvider locale="en">
      <AddVoiceDialog client={new DubbingClient({ baseUrl: '' })} onClose={vi.fn()} />
    </I18nProvider>,
  );
  const choose = (name: string) =>
    fireEvent.drop(screen.getByLabelText('Recording').closest('.kator-voice-file')!, {
      dataTransfer: { files: [new File(['wav'], name, { type: 'audio/wav' })] },
    });
  choose('long.wav');
  act(() => players[0]!.onloadedmetadata?.());
  expect(screen.getByRole('alert', { hidden: true }).textContent).toContain('1 to 30 seconds');
  choose('short.wav');
  act(() => players[1]!.onloadedmetadata?.());
  expect(screen.queryByRole('alert', { hidden: true })).toBeNull();
  expect(screen.getByText('short.wav')).toBeTruthy();
  expect(screen.getByText(/^7\.2 s/)).toBeTruthy();
  vi.unstubAllGlobals();
});
