// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_MODEL_INVENTORY, type HardwareInfo } from '@kator/contracts';
import { HardwareSettings } from './HardwareSettings.js';
import { SettingsDialog } from './SettingsDialog.js';

const GB = 1024 ** 3;
const INFO: HardwareInfo = {
  system: 'Windows 11 Pro',
  processor: { name: 'Intel Core i7-8750H', threads: 12 },
  memory: { totalBytes: 16 * GB, freeBytes: 6 * GB },
  graphics: [
    {
      name: 'NVIDIA GeForce RTX 3080',
      kind: 'discrete',
      memoryBytes: 8 * GB,
      driver: '580.1',
    },
    { name: 'Intel UHD Graphics 630', kind: 'integrated', memoryBytes: null, driver: null },
  ],
  storage: { totalBytes: 500 * GB, freeBytes: 120 * GB },
  uses: { transcription: 'gpu', voice: 'cuda', gpu: 'NVIDIA GeForce RTX 3080', canAddCuda: false },
};
const show = async (info: HardwareInfo) => {
  const api = { read: vi.fn(async () => info) };
  render(<HardwareSettings api={api} />);
  await screen.findByRole('list', { name: 'This computer' });
  return api;
};
const rows = (name: string) =>
  within(screen.getByRole('list', { name }))
    .getAllByRole('listitem')
    .map((item) => item.textContent);

afterEach(cleanup);

describe('HardwareSettings', () => {
  it('lists the computer and what local AI runs on', async () => {
    await show(INFO);
    expect(rows('This computer')).toEqual([
      'Intel Core i7-8750HProcessor12 threads',
      expect.stringMatching(/^NVIDIA GeForce RTX 3080Graphics card · Driver 580\.18(\.0)? GB$/),
      'Intel UHD Graphics 630Built-in graphics',
      expect.stringMatching(/^16(\.0)? GBMemory.*6(\.0)? GB free$/),
      expect.stringMatching(/^500(\.0)? GBStorage.*120(\.0)? GB free$/),
      'Windows 11 ProOperating system',
    ]);
    expect(rows('Local AI runs on')).toEqual([
      'NVIDIA GeForce RTX 3080TranscriptionGPU',
      'NVIDIA GeForce RTX 3080 · CUDAKhmer voicesCUDA',
    ]);
  });

  it('tells no graphics card apart from an unknown one, and says which engines are missing', async () => {
    const uses = { transcription: null, voice: null, gpu: null, canAddCuda: false };
    await show({ ...INFO, graphics: [], uses });
    expect(screen.getByText('No graphics card found')).toBeTruthy();
    expect(rows('Local AI runs on')).toEqual([
      'UnavailableTranscriptionEngine missing',
      'UnavailableKhmer voicesEngine missing',
    ]);
    cleanup();
    await show({ ...INFO, graphics: null, storage: null, uses: { ...uses, voice: 'cpu' } });
    expect(rows('This computer')[1]).toBe('Not knownGraphics');
    expect(rows('This computer')[3]).toBe('Not knownStorage');
    expect(rows('Local AI runs on')[1]).toBe('ProcessorKhmer voicesCPU');
  });

  it('checks again, and keeps the last answer when that fails', async () => {
    const api = await show(INFO);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy());
    api.read.mockRejectedValueOnce(
      new Error('INTERNAL_ERROR: Kator could not read this computer.'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Kator could not read this computer.',
    );
    expect(screen.getByText('Intel Core i7-8750H')).toBeTruthy();
  });

  it('leads from Khmer voices to NVIDIA acceleration in Local AI', async () => {
    const pkg = LOCAL_MODEL_INVENTORY.find((item) => item.id === 'voxpocket-cuda')!;
    const localAiApi = {
      list: async () => ({
        models: [
          {
            package: pkg,
            state: 'not-installed' as const,
            owned: false,
            installedBytes: null,
            installedAt: null,
            directory: '/models/voxpocket-cuda',
            problem: null,
            downloadable: true,
          },
        ],
        storageDir: '/models',
        diskFreeBytes: 40 * GB,
      }),
      downloadModel: vi.fn(),
      importPackage: vi.fn(),
      verify: vi.fn(),
      remove: vi.fn(),
      listFolder: vi.fn(),
    };
    const hardwareApi = {
      read: async () => ({
        ...INFO,
        uses: { ...INFO.uses, voice: 'vulkan' as const, canAddCuda: true },
      }),
    };
    render(
      <SettingsDialog
        open
        initialSection="hardware"
        onClose={() => {}}
        themePreference="dark"
        resolvedTheme="dark"
        onThemePreferenceChange={() => {}}
        localAiApi={localAiApi}
        hardwareApi={hardwareApi}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Speed up/, hidden: true }));
    const details = await screen.findByRole('button', {
      name: 'Details of NVIDIA acceleration',
      hidden: true,
    });
    expect(details.getAttribute('aria-expanded')).toBe('true');
    // It only leads there; the download is still the person's choice.
    expect(localAiApi.downloadModel).not.toHaveBeenCalled();
  });

  it('offers no shortcut when acceleration is installed or cannot be', async () => {
    render(<HardwareSettings api={{ read: async () => INFO }} onSpeedUpVoices={vi.fn()} />);
    await screen.findByRole('list', { name: 'Local AI runs on' });
    expect(screen.queryByRole('button', { name: /Speed up/ })).toBeNull();
  });
});
