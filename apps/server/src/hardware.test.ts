import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { GpuDevice } from './gpu-selection.js';
import {
  parseLspci,
  parseMacDisplays,
  parseNvidiaSmi,
  processorName,
  readHardware,
} from './hardware.js';

const uses = { transcription: null, voice: null, gpu: null, canAddCuda: false };
const LSPCI = [
  '00:02.0 "VGA compatible controller" "Intel Corporation" "CoffeeLake-H GT2 [UHD Graphics 630]" -p00 "ASUSTeK Computer Inc." "Device 10c1"',
  '00:1f.3 "Audio device" "Intel Corporation" "Cannon Lake PCH cAVS" -r10',
  '01:00.0 "3D controller" "NVIDIA Corporation" "GP107M [GeForce GTX 1050 Mobile]" -ra1',
].join('\n');
const SMI = 'NVIDIA GeForce GTX 1050, 4096, 580.196.07\n';

const read = (
  platform: NodeJS.Platform,
  answers: Record<string, string>,
  devices: readonly GpuDevice[] = [],
) =>
  readHardware({
    // Not created yet: the drive is still known.
    storageDir: path.join(os.tmpdir(), 'kator-no-such-folder', 'models'),
    localAi: { devices, uses },
    platform,
    run: vi.fn(async (file: string) => answers[file] ?? null),
  });

describe('hardware', () => {
  it('shortens processor names', () => {
    expect(processorName('Intel(R) Core(TM) i7-8750H CPU @ 2.20GHz')).toBe('Intel Core i7-8750H');
    expect(processorName('AMD Ryzen 7 5800X 8-Core Processor')).toBe('AMD Ryzen 7 5800X');
    expect(processorName('Apple M2 Pro')).toBe('Apple M2 Pro');
    expect(processorName('')).toBeNull();
  });

  it('reads the reports of each system, and nothing from a bad one', () => {
    expect(parseLspci(LSPCI).map((item) => item.name)).toEqual([
      'Intel UHD Graphics 630',
      'NVIDIA GeForce GTX 1050 Mobile',
    ]);
    expect(parseNvidiaSmi(SMI)).toEqual([
      {
        name: 'NVIDIA GeForce GTX 1050',
        kind: 'discrete',
        memoryBytes: 4 * 1024 ** 3,
        driver: '580.196.07',
      },
    ]);
    expect(parseNvidiaSmi('NVIDIA T4, [N/A], [N/A]')[0]).toMatchObject({
      memoryBytes: null,
      driver: null,
    });
    expect(
      parseMacDisplays('{"SPDisplaysDataType":[{"sppci_model":"Apple M2"},null]}'),
    ).toMatchObject([{ name: 'Apple M2' }]);
    expect(parseMacDisplays('not json')).toEqual([]);
  });

  it('lists each graphics card once, with NVIDIA details', async () => {
    const info = await read('linux', { lspci: LSPCI, 'nvidia-smi': SMI });
    expect(info.graphics?.map((item) => item.name)).toEqual([
      'NVIDIA GeForce GTX 1050',
      'Intel UHD Graphics 630',
    ]);
    expect(info.processor.threads).toBeGreaterThan(0);
    expect(info.memory.totalBytes).toBeGreaterThan(info.memory.freeBytes);
    expect(info.storage!.totalBytes).toBeGreaterThan(0);
  });

  it("prefers the speech worker's devices and drops software ones", async () => {
    const device = (name: string, kind: GpuDevice['kind']): GpuDevice => ({
      index: 0,
      name,
      kind,
      apiVersion: '1.3',
      deviceLocalBytes: 1024 ** 3,
    });
    const info = await read('win32', { 'powershell.exe': 'Something else' }, [
      device('AMD Radeon RX 7900 XTX', 'discrete'),
      device('Intel(R) UHD Graphics 630', 'integrated'),
      device('llvmpipe', 'cpu'),
    ]);
    expect(info.graphics).toEqual([
      { name: 'AMD Radeon RX 7900 XTX', kind: 'discrete', memoryBytes: 1024 ** 3, driver: null },
      { name: 'Intel UHD Graphics 630', kind: 'integrated', memoryBytes: null, driver: null },
    ]);
  });

  it('says that graphics are unknown when nothing could be asked', async () => {
    expect((await read('win32', {})).graphics).toBeNull();
    expect((await read('win32', { 'powershell.exe': '' })).graphics).toEqual([]);
  });
});
