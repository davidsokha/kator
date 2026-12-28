// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  LOCAL_MODEL_INVENTORY,
  type LocalModelId,
  type LocalModelsResponse,
  type LocalModelStatus,
} from '@kator/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/index.js';
import type { LocalAiApi } from './local-models-store.js';
import { MissingModel } from './MissingModel.js';

afterEach(cleanup);

const answer = (change: Partial<LocalModelStatus> = {}, free = 1e12) =>
  ({
    models: [
      {
        package: LOCAL_MODEL_INVENTORY.find(({ id }) => id === 'kokoro-82m')!,
        ...{ state: 'not-installed', owned: false, installedBytes: null, installedAt: null },
        ...{ directory: '', problem: null, downloadable: true, requiredFreeBytes: 2e8 },
        ...change,
      },
    ],
    diskFreeBytes: free,
  }) as unknown as LocalModelsResponse;

function show(
  api: Partial<LocalAiApi>,
  onInstalled = vi.fn(),
  onOpenModels = vi.fn(),
  ids: LocalModelId[] = ['kokoro-82m'],
) {
  render(
    <I18nProvider locale="en">
      <MissingModel
        api={api as LocalAiApi}
        ids={ids}
        message="Install it."
        onInstalled={onInstalled}
        onOpenModels={onOpenModels}
      />
    </I18nProvider>,
  );
  return { onInstalled, onOpenModels };
}

it('downloads in place, shows measured progress, and says when it is installed', async () => {
  let now = answer();
  const downloadModel = vi.fn(async () => {
    now = answer({
      activity: { phase: 'downloading', receivedBytes: 50, totalBytes: 100 },
    } as Partial<LocalModelStatus>);
    return now;
  });
  const { onInstalled } = show({
    list: async () => now,
    downloadModel,
    cancelDownload: async () => now,
  });
  const button = await screen.findByRole('button', { name: /^Download Kokoro-82M \(.+\)$/ });
  expect(button.getAttribute('data-agent-confirm')).toContain('Hugging Face');
  expect(downloadModel).not.toHaveBeenCalled();
  fireEvent.click(button);
  const bar = await screen.findByRole('progressbar');
  await waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('50'));
  expect(screen.getByRole('button', { name: 'Cancel downloading Kokoro-82M' })).toBeTruthy();
  expect(onInstalled).not.toHaveBeenCalled();
  now = answer({ state: 'installed' });
  await waitFor(() => expect(onInstalled).toHaveBeenCalled(), { timeout: 3000 });
});

it('downloads everything a voice needs with one button, and waits for all of it', async () => {
  const model = (id: LocalModelId, change: Partial<LocalModelStatus> = {}) => ({
    ...answer(change).models[0]!,
    package: LOCAL_MODEL_INVENTORY.find((item) => item.id === id)!,
  });
  let now = [model('kokoro-82m'), model('kokoro-voices-en')];
  const list = async () => ({ ...answer(), models: now });
  const downloadModel = vi.fn(async (id: string) => {
    now = now.map((item) =>
      item.package.id === id
        ? { ...item, activity: { phase: 'queued', receivedBytes: 0, totalBytes: 1 } }
        : item,
    ) as typeof now;
    return list();
  });
  const { onInstalled } = show({ list, downloadModel }, undefined, undefined, [
    'kokoro-82m',
    'kokoro-voices-en',
  ]);
  fireEvent.click(
    await screen.findByRole('button', { name: /^Download Kokoro-82M \+ Kokoro English voices/ }),
  );
  await waitFor(() =>
    expect(downloadModel.mock.calls.map(([id]) => id)).toEqual(['kokoro-82m', 'kokoro-voices-en']),
  );
  now = [model('kokoro-82m', { state: 'installed' }), now[1]!];
  await new Promise((done) => setTimeout(done, 900));
  expect(onInstalled).not.toHaveBeenCalled();
  now = [now[0]!, model('kokoro-voices-en', { state: 'installed' })];
  await waitFor(() => expect(onInstalled).toHaveBeenCalled(), { timeout: 3000 });
});

it('says why a download failed and offers it again', async () => {
  show({ list: async () => answer({ downloadError: 'No connection.' }), downloadModel: vi.fn() });
  expect(await screen.findByText('No connection.')).toBeTruthy();
  expect(screen.getByRole('button', { name: /^Download/ })).toBeTruthy();
});

it('does not start a download that has no room', async () => {
  show({ list: async () => answer({}, 10), downloadModel: vi.fn() });
  const button = await screen.findByRole<HTMLButtonElement>('button', { name: /^Download/ });
  expect(button.disabled).toBe(true);
  expect(screen.getByText(/Not enough space/)).toBeTruthy();
});

it('opens Local AI for a model this build cannot download', async () => {
  const { onOpenModels } = show({ list: async () => answer({ downloadable: false }) });
  fireEvent.click(await screen.findByRole('button', { name: 'Open Local AI' }));
  expect(onOpenModels).toHaveBeenCalledOnce();
});
