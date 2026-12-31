// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function flush() {
  await act(async () => {
    await new Promise((done) => setImmediate(done));
  });
}

async function advancePoll(list: ReturnType<typeof vi.fn>) {
  await flush();
  const before = list.mock.calls.length;
  expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(750);
  });
  await flush();
  expect(list.mock.calls.length).toBe(before + 1);
}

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
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let now = answer();
  const list = vi.fn(async () => now);
  const downloadModel = vi.fn(async () => {
    now = answer({
      activity: { phase: 'downloading', receivedBytes: 50, totalBytes: 100 },
    } as Partial<LocalModelStatus>);
    return now;
  });
  const { onInstalled } = show({
    list,
    downloadModel,
    cancelDownload: async () => now,
  });
  await flush();
  const button = screen.getByRole('button', { name: /^Download Kokoro-82M \(.+\)$/ });
  expect(button.getAttribute('data-agent-confirm')).toContain('Hugging Face');
  expect(downloadModel).not.toHaveBeenCalled();
  fireEvent.click(button);
  await flush();
  const bar = screen.getByRole('progressbar');
  expect(bar.getAttribute('aria-valuenow')).toBe('50');
  expect(screen.getByRole('button', { name: 'Cancel downloading Kokoro-82M' })).toBeTruthy();
  expect(onInstalled).not.toHaveBeenCalled();
  now = answer({ state: 'installed' });
  await advancePoll(list);
  expect(onInstalled).toHaveBeenCalled();
});

it('downloads everything a voice needs with one button, and waits for all of it', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const model = (id: LocalModelId, change: Partial<LocalModelStatus> = {}) => ({
    ...answer(change).models[0]!,
    package: LOCAL_MODEL_INVENTORY.find((item) => item.id === id)!,
  });
  let now = [model('kokoro-82m'), model('kokoro-voices-en')];
  const list = vi.fn(async () => ({ ...answer(), models: now }));
  const downloadModel = vi.fn(async (id: string) => {
    now = now.map((item) =>
      item.package.id === id
        ? { ...item, activity: { phase: 'queued', receivedBytes: 0, totalBytes: 1 } }
        : item,
    ) as typeof now;
    return { ...answer(), models: now };
  });
  const { onInstalled } = show({ list, downloadModel }, undefined, undefined, [
    'kokoro-82m',
    'kokoro-voices-en',
  ]);
  await flush();
  fireEvent.click(
    screen.getByRole('button', { name: /^Download Kokoro-82M \+ Kokoro English voices/ }),
  );
  await flush();
  expect(downloadModel.mock.calls.map(([id]) => id)).toEqual(['kokoro-82m', 'kokoro-voices-en']);
  now = [model('kokoro-82m', { state: 'installed' }), now[1]!];
  await advancePoll(list);
  expect(onInstalled).not.toHaveBeenCalled();
  now = [now[0]!, model('kokoro-voices-en', { state: 'installed' })];
  await advancePoll(list);
  expect(onInstalled).toHaveBeenCalled();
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
