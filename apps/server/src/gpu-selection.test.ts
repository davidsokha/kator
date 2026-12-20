import { describe, expect, it } from 'vitest';
import {
  parseGpuDevicesReport,
  selectWhisperVulkanDevice,
  WHISPER_MIN_DISCRETE_BYTES,
  type GpuDevice,
} from './gpu-selection.js';

const GiB = 1024 ** 3;

function device(overrides: Partial<GpuDevice> & Pick<GpuDevice, 'index' | 'kind'>): GpuDevice {
  return {
    name: `GPU ${overrides.index}`,
    apiVersion: '1.3.260',
    deviceLocalBytes: 8 * GiB,
    ...overrides,
  };
}

function report(devices: readonly unknown[], vulkanAvailable = true): string {
  return JSON.stringify({ contract: 'kator-gpu-devices', vulkanAvailable, devices });
}

describe('selectWhisperVulkanDevice', () => {
  it('prefers the discrete GPU of a hybrid laptop over the integrated GPU listed first', () => {
    // Measured layout: ggml-vulkan enumerates the AMD integrated GPU as device 0.
    const chosen = selectWhisperVulkanDevice([
      device({ index: 0, kind: 'integrated', deviceLocalBytes: 0.5 * GiB }),
      device({ index: 1, kind: 'discrete', deviceLocalBytes: 8 * GiB }),
    ]);
    expect(chosen?.index).toBe(1);
  });

  it('picks the discrete GPU with the most memory, then the lowest index', () => {
    expect(
      selectWhisperVulkanDevice([
        device({ index: 0, kind: 'discrete', deviceLocalBytes: 4 * GiB }),
        device({ index: 1, kind: 'discrete', deviceLocalBytes: 12 * GiB }),
        device({ index: 2, kind: 'discrete', deviceLocalBytes: 12 * GiB }),
      ])?.index,
    ).toBe(1);
  });

  it('uses an integrated GPU when no discrete GPU has enough memory', () => {
    expect(
      selectWhisperVulkanDevice([
        device({ index: 0, kind: 'discrete', deviceLocalBytes: WHISPER_MIN_DISCRETE_BYTES - 1 }),
        device({ index: 1, kind: 'integrated', deviceLocalBytes: 0.5 * GiB }),
      ])?.index,
    ).toBe(1);
  });

  it('never chooses software, virtual or unknown devices, or Vulkan older than 1.2', () => {
    expect(
      selectWhisperVulkanDevice([
        device({ index: 0, kind: 'cpu' }),
        device({ index: 1, kind: 'virtual' }),
        device({ index: 2, kind: 'other' }),
        device({ index: 3, kind: 'discrete', apiVersion: '1.1.130' }),
      ]),
    ).toBeNull();
    expect(selectWhisperVulkanDevice([])).toBeNull();
  });
});

describe('parseGpuDevicesReport', () => {
  it('reads the worker report', () => {
    const devices = parseGpuDevicesReport(
      report([
        {
          index: 1,
          name: 'NVIDIA GeForce RTX 3080 Laptop GPU',
          kind: 'discrete',
          vendorId: 4318,
          apiVersion: '1.4.357',
          deviceLocalBytes: 8405385216,
        },
      ]),
    );
    expect(devices).toEqual([
      {
        index: 1,
        name: 'NVIDIA GeForce RTX 3080 Laptop GPU',
        kind: 'discrete',
        apiVersion: '1.4.357',
        deviceLocalBytes: 8405385216,
      },
    ]);
  });

  it('treats a missing driver or any malformed report as no GPU', () => {
    expect(parseGpuDevicesReport(report([device({ index: 0, kind: 'discrete' })], false))).toEqual(
      [],
    );
    expect(parseGpuDevicesReport('not json')).toEqual([]);
    expect(parseGpuDevicesReport(JSON.stringify({ contract: 'other', devices: [] }))).toEqual([]);
    expect(parseGpuDevicesReport(report([{ index: -1, kind: 'discrete' }]))).toEqual([]);
    expect(
      parseGpuDevicesReport(report([{ ...device({ index: 0, kind: 'discrete' }), kind: 'gpu' }])),
    ).toEqual([]);
  });
});
