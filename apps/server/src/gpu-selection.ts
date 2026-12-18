/**
 * Automatic GPU selection for local AI workers. The user never chooses a backend: the server asks
 * the speech worker which Vulkan devices the GPU driver exposes (`kator-speech-worker
 * gpu-devices`), picks one by the rules below, and falls back to the CPU build when there is no
 * suitable device or the GPU run fails (docs/research/gpu-backends/).
 */

export type GpuDeviceKind = 'discrete' | 'integrated' | 'virtual' | 'cpu' | 'other';

export interface GpuDevice {
  /** Vulkan enumeration index, the index `GGML_VK_VISIBLE_DEVICES` refers to. */
  readonly index: number;
  readonly name: string;
  readonly kind: GpuDeviceKind;
  readonly apiVersion: string;
  /** Size of the largest device-local heap; shared system memory on integrated GPUs. */
  readonly deviceLocalBytes: number;
}

const KINDS = new Set<GpuDeviceKind>(['discrete', 'integrated', 'virtual', 'cpu', 'other']);
const MAX_DEVICES = 64;

/**
 * Parses the worker's `kator-gpu-devices` report. Anything malformed means "no usable GPU": the
 * caller then uses the CPU build, so a bad report can only cost speed, never correctness.
 */
export function parseGpuDevicesReport(raw: string): readonly GpuDevice[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (typeof value !== 'object' || value === null) return [];
  const report = value as Record<string, unknown>;
  if (report['contract'] !== 'kator-gpu-devices' || report['vulkanAvailable'] !== true) return [];
  const devices = report['devices'];
  if (!Array.isArray(devices) || devices.length > MAX_DEVICES) return [];
  const parsed: GpuDevice[] = [];
  for (const entry of devices as unknown[]) {
    if (typeof entry !== 'object' || entry === null) return [];
    const device = entry as Record<string, unknown>;
    const { index, name, kind, apiVersion, deviceLocalBytes } = device;
    if (
      typeof index !== 'number' ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= MAX_DEVICES ||
      typeof name !== 'string' ||
      typeof kind !== 'string' ||
      !KINDS.has(kind as GpuDeviceKind) ||
      typeof apiVersion !== 'string' ||
      typeof deviceLocalBytes !== 'number' ||
      !Number.isFinite(deviceLocalBytes) ||
      deviceLocalBytes < 0
    ) {
      return [];
    }
    parsed.push({
      index,
      name: name.slice(0, 256),
      kind: kind as GpuDeviceKind,
      apiVersion,
      deviceLocalBytes,
    });
  }
  return parsed;
}

/** ggml's Vulkan backend needs Vulkan 1.2. */
function supportsVulkan12(apiVersion: string): boolean {
  const match = /^(\d+)\.(\d+)/.exec(apiVersion);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 1 || (major === 1 && minor >= 2);
}

/**
 * Whisper large-v3-turbo Q5_0 peaked at 912 MB of VRAM over baseline in the research; a discrete
 * GPU needs at least this much device-local memory to be chosen, leaving room for the display and
 * video decoding.
 */
export const WHISPER_MIN_DISCRETE_BYTES = 2 * 1024 ** 3;

/**
 * The Vulkan device to transcribe on, or null for the CPU build:
 * 1. the discrete GPU with the most device-local memory, if it has at least
 *    {@link WHISPER_MIN_DISCRETE_BYTES};
 * 2. otherwise an integrated GPU (measured 2.1–2.5× faster than the CPU for Whisper);
 * 3. otherwise none. Software (`cpu`), virtual and unknown devices are never chosen.
 */
export function selectWhisperVulkanDevice(devices: readonly GpuDevice[]): GpuDevice | null {
  const usable = devices.filter((device) => supportsVulkan12(device.apiVersion));
  const discrete = usable
    .filter(
      (device) =>
        device.kind === 'discrete' && device.deviceLocalBytes >= WHISPER_MIN_DISCRETE_BYTES,
    )
    .sort((a, b) => b.deviceLocalBytes - a.deviceLocalBytes || a.index - b.index);
  if (discrete[0]) return discrete[0];
  const integrated = usable
    .filter((device) => device.kind === 'integrated')
    .sort((a, b) => a.index - b.index);
  return integrated[0] ?? null;
}
