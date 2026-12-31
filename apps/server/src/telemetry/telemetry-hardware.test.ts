import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  projectTelemetryBatch,
  type HardwareGraphics,
  type HardwareInfo,
  type TelemetryBatch,
} from '@kator/contracts';
import { DiagnosticsStore } from '../diagnostics/diagnostics-store.js';
import { TelemetryClient } from './telemetry-client.js';
import { graphicsGroups, hardwareDetails, rememberHardware } from './telemetry-hardware.js';

const GIB = 1024 ** 3;
const DAILY_ID_RE = /^[0-9a-f]{32}$/;
const BASIC_FORBIDDEN_RE = /Ryzen|RTX|621/;
const FULL_FORBIDDEN_RE = /621\.01|15\.4|487|83\.5/;

const withoutDailyId = (batch: TelemetryBatch) => {
  expect(batch.dailyId).toMatch(DAILY_ID_RE);
  const { dailyId: _dailyId, ...rest } = batch;
  return rest;
};

const card = (
  name: string,
  kind: HardwareGraphics['kind'] = null,
  gib: number | null = null,
  driver: string | null = null,
): HardwareGraphics => ({ name, kind, memoryBytes: gib === null ? null : gib * GIB, driver });

/** The computer in the owner's request. */
const LAPTOP: HardwareInfo = {
  system: 'Windows 11 Home',
  processor: { name: 'AMD Ryzen 9 5900HS with Radeon Graphics', threads: 16 },
  memory: { totalBytes: 15.4 * GIB, freeBytes: 4.7 * GIB },
  graphics: [
    card('NVIDIA GeForce RTX 3080 Laptop GPU', 'discrete', 8, '621.01'),
    card('AMD Radeon Graphics', 'integrated'),
  ],
  storage: { totalBytes: 487.4 * GIB, freeBytes: 83.5 * GIB },
  uses: { transcription: 'gpu', voice: 'cuda', gpu: null, canAddCuda: false },
};

describe('graphicsGroups', () => {
  it.each([
    ['a failed check', null, 'unknown', 'unknown'],
    ['no graphics', [], 'none', 'none'],
    ['built-in graphics', [card('Intel UHD Graphics 630', 'integrated')], 'intel', 'none'],
    ['no size', [card('AMD Radeon RX 580')], 'amd', 'unknown'],
    ['an unknown maker', [card('Matrox G200')], 'unknown', 'unknown'],
    ['Apple', [card('Apple M2')], 'apple', 'unknown'],
    ['4.5 GiB', [card('NVIDIA A', 'discrete', 4.5)], 'nvidia', '<=4gb'],
    ['10 GiB', [card('NVIDIA A', 'discrete', 10)], 'nvidia', '6-8gb'],
    ['11 GiB', [card('NVIDIA A', 'discrete', 11)], 'nvidia', '12gb+'],
    [
      'the larger discrete card',
      [
        card('Intel UHD', 'integrated'),
        card('NVIDIA GTX', 'discrete', 4),
        card('AMD RX', 'discrete', 16),
      ],
      'amd',
      '12gb+',
    ],
    [
      'the maker when no kind is known',
      [card('Intel UHD'), card('NVIDIA GTX')],
      'nvidia',
      'unknown',
    ],
  ] as const)('reports %s', (_label, graphics, gpuVendor, vramBucket) => {
    expect(graphicsGroups(graphics)).toEqual({ gpuVendor, vramBucket });
  });
});

describe('hardwareDetails', () => {
  it('keeps model names and rounds everything else', () => {
    expect(hardwareDetails(LAPTOP)).toEqual({
      processor: 'AMD Ryzen 9 5900HS with Radeon Graphics',
      threads: 16,
      graphics: [
        {
          model: 'NVIDIA GeForce RTX 3080 Laptop GPU',
          kind: 'discrete',
          memoryGb: 8,
          driverMajor: 621,
        },
        { model: 'AMD Radeon Graphics', kind: 'integrated', memoryGb: null, driverMajor: null },
      ],
      memoryGb: 16,
      storageGb: 512,
      storageFree: '50-100gb',
      windowsEdition: 'home',
    });
  });

  it('never passes on a name that is not a product of a known maker', () => {
    const named = (name: string | null) =>
      hardwareDetails({ ...LAPTOP, processor: { name, threads: 4 } }).processor;
    expect(named('12th Gen Intel Core i7-12700H')).toBe('Intel Core i7-12700H');
    expect(named('AMD Radeon RX 6600 (RADV NAVI23)')).toBe('AMD Radeon RX 6600');
    expect(named("David's workstation")).toBe('other');
    expect(named('Intel C:\\Users\\david')).toBe('other');
    expect(named(`Intel ${'x'.repeat(70)}`)).toBe('other');
    expect(named(null)).toBe('unknown');
  });

  it.each([
    ['Windows 11 Home Single Language', 'home'],
    ['Windows 11 Pro Education', 'education'],
    ['Windows 11 Pro for Workstations', 'pro'],
    ['Windows 10 Enterprise', 'enterprise'],
    ['Windows Server 2025', 'other'],
    ['Ubuntu 26.04 LTS', 'none'],
  ])('reads the edition of %s', (system, edition) => {
    expect(hardwareDetails({ ...LAPTOP, system }).windowsEdition).toBe(edition);
  });
});

describe('rememberHardware', () => {
  it('asks once, and again after a failure', async () => {
    const read = vi
      .fn<() => Promise<HardwareInfo>>()
      .mockRejectedValueOnce(new Error('failed'))
      .mockResolvedValueOnce({ ...LAPTOP, graphics: null })
      .mockResolvedValue(LAPTOP);
    const ask = rememberHardware(read);
    expect(await ask()).toBeNull();
    expect((await ask())?.graphics).toBeNull();
    expect(await ask()).toBe(LAPTOP);
    expect(await ask()).toBe(LAPTOP);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('does not wait for a slow answer, and uses it later', async () => {
    let answer!: (info: HardwareInfo) => void;
    const read = vi.fn(() => new Promise<HardwareInfo>((resolve) => (answer = resolve)));
    const ask = rememberHardware(read, 10);
    expect(await ask()).toBeNull();
    answer(LAPTOP);
    expect(await ask()).toBe(LAPTOP);
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('hardware in a batch', () => {
  it('sends models with Full only, and broad groups with Basic', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-telemetry-hardware-'));
    try {
      const client = new TelemetryClient({
        diagnosticsDir: dir,
        diagnostics: new DiagnosticsStore({ diagnosticsDir: dir }),
        env: {},
        readHardware: async () => ({ computer: LAPTOP, cudaInstalled: true }),
      });
      const basic = await client.buildBatch('basic');
      expect(basic.env).toMatchObject({ gpuVendor: 'nvidia', vramBucket: '6-8gb' });
      expect(JSON.stringify(withoutDailyId(basic))).not.toMatch(BASIC_FORBIDDEN_RE);

      const full = await client.buildBatch('full');
      expect(full.fullOnly?.hardware).toEqual(hardwareDetails(LAPTOP));
      expect(JSON.stringify(withoutDailyId(full))).not.toMatch(FULL_FORBIDDEN_RE);

      const withHardware = (change: object): unknown => ({
        ...full,
        fullOnly: { ...full.fullOnly, hardware: { ...full.fullOnly?.hardware, ...change } },
      });
      expect(projectTelemetryBatch(withHardware({}))).toEqual<TelemetryBatch>(full);
      for (const change of [
        { hostname: 'david-pc' },
        { processor: "David's workstation" },
        { memoryGb: 15.4 },
        { storageGb: 487 },
        { storageFree: '83.5gb' },
        { graphics: [{ ...full.fullOnly!.hardware!.graphics[0], driver: '621.01' }] },
      ]) {
        expect(projectTelemetryBatch(withHardware(change))).toBeNull();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores random dailyId substring collisions while still catching leaked hardware elsewhere', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-telemetry-hardware-collision-'));
    try {
      const client = new TelemetryClient({
        diagnosticsDir: dir,
        diagnostics: new DiagnosticsStore({ diagnosticsDir: dir }),
        env: {},
        readHardware: async () => ({ computer: LAPTOP, cudaInstalled: true }),
      });
      const collidingDay = { utcDay: '2026-12-31', id: `${'0'.repeat(26)}621487` };

      const basic = await client.buildBatch('basic', collidingDay);
      expect(basic.dailyId).toMatch(BASIC_FORBIDDEN_RE);
      expect(JSON.stringify(withoutDailyId(basic))).not.toMatch(BASIC_FORBIDDEN_RE);

      const full = await client.buildBatch('full', collidingDay);
      expect(full.dailyId).toMatch(FULL_FORBIDDEN_RE);
      expect(JSON.stringify(withoutDailyId(full))).not.toMatch(FULL_FORBIDDEN_RE);

      // Negative checks: the same helper still catches leaked digits outside dailyId.
      expect(
        JSON.stringify(
          withoutDailyId({
            ...basic,
            env: { ...basic.env, leakedDriver: 621 } as TelemetryBatch['env'],
          }),
        ),
      ).toMatch(BASIC_FORBIDDEN_RE);
      expect(
        JSON.stringify(
          withoutDailyId({
            ...full,
            fullOnly: {
              ...full.fullOnly!,
              hardware: { ...full.fullOnly!.hardware!, storageGb: 487 },
            },
          }),
        ),
      ).toMatch(FULL_FORBIDDEN_RE);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
