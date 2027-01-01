import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { HardwareGraphics, HardwareInfo } from '@kator/contracts';
import type { GpuDevice } from './gpu-selection.js';

/**
 * Read-only facts about this computer for Settings → Hardware. Nothing is stored or logged, and no
 * serial number, host name or user name is read. Opt-in telemetry sends only what
 * `telemetry-hardware.ts` makes of them.
 */

const TIMEOUT_MS = 5000;

export type RunCommand = (file: string, args: readonly string[]) => Promise<string | null>;

/** Output of a fixed system command, or null when it is missing or fails. */
const runCommand: RunCommand = (file, args) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      { windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024, encoding: 'utf8' },
      (error, stdout) => resolve(error ? null : stdout),
    );
  });

const lines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

/** "Intel(R) Core(TM) i7-8750H CPU @ 2.20GHz" is an Intel Core i7-8750H. */
export function processorName(model: string | undefined): string | null {
  const name = (model ?? '')
    .replace(/\((?:R|TM|C)\)/gi, '')
    .replace(/\s+@.*$/, '')
    .replace(/\s+(?:CPU|(?:\d+|[a-z]+)-Core Processor|Processor)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return name || null;
}

/** `nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader,nounits` */
export function parseNvidiaSmi(output: string): HardwareGraphics[] {
  return lines(output).flatMap((line) => {
    const [name, memory, driver] = line.split(',').map((part) => part.trim());
    if (!name) return [];
    const mebibytes = Number(memory);
    return [
      {
        name,
        kind: 'discrete' as const,
        memoryBytes: Number.isFinite(mebibytes) && mebibytes > 0 ? mebibytes * 1024 ** 2 : null,
        driver: driver && /^[\d.]+$/.test(driver) ? driver : null,
      },
    ];
  });
}

export const graphicsName = (name: string) => name.replace(/\((?:R|TM)\)/gi, '').trim();

const unknownGraphics = (name: string): HardwareGraphics => ({
  name: graphicsName(name),
  kind: null,
  memoryBytes: null,
  driver: null,
});

/** `lspci -mm`: quoted class, vendor and device; the product name is in the device's brackets. */
export function parseLspci(output: string): HardwareGraphics[] {
  return lines(output).flatMap((line) => {
    const [kind, vendor, device] = [...line.matchAll(/"([^"]*)"/g)].map((match) => match[1]!);
    if (!kind || !vendor || !device || !/VGA|3D|Display/i.test(kind)) return [];
    const brand = /nvidia/i.test(vendor)
      ? 'NVIDIA'
      : /AMD|Advanced Micro/i.test(vendor)
        ? 'AMD'
        : /intel/i.test(vendor)
          ? 'Intel'
          : vendor;
    return [unknownGraphics(`${brand} ${/\[(.+)\]/.exec(device)?.[1] ?? device}`)];
  });
}

export function parseMacDisplays(output: string): HardwareGraphics[] {
  try {
    const found = (JSON.parse(output) as { SPDisplaysDataType?: unknown }).SPDisplaysDataType;
    return (Array.isArray(found) ? found : []).flatMap((item: unknown) => {
      const name = (item as { sppci_model?: unknown } | null)?.sppci_model;
      return typeof name === 'string' && name ? [unknownGraphics(name)] : [];
    });
  } catch {
    return [];
  }
}

/** Graphics cards from the operating system, for when Kator's speech worker is not installed. */
async function systemGraphics(
  platform: NodeJS.Platform,
  run: RunCommand,
): Promise<HardwareGraphics[] | null> {
  if (platform === 'linux') {
    const output = await run('lspci', ['-mm']);
    return output === null ? null : parseLspci(output);
  }
  if (platform === 'win32') {
    const output = await run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(Get-CimInstance Win32_VideoController).Name',
    ]);
    return output === null ? null : lines(output).map(unknownGraphics);
  }
  if (platform === 'darwin') {
    const output = await run('system_profiler', ['SPDisplaysDataType', '-json']);
    return output === null ? null : parseMacDisplays(output);
  }
  return null;
}

async function readGraphics(
  platform: NodeJS.Platform,
  run: RunCommand,
  devices: readonly GpuDevice[],
): Promise<readonly HardwareGraphics[] | null> {
  const real = devices.filter((item) => item.kind === 'discrete' || item.kind === 'integrated');
  const [found, smi] = await Promise.all([
    real.length > 0
      ? real.map((item): HardwareGraphics => ({
          name: graphicsName(item.name),
          kind: item.kind === 'discrete' ? 'discrete' : 'integrated',
          memoryBytes: item.kind === 'discrete' ? item.deviceLocalBytes : null,
          driver: null,
        }))
      : systemGraphics(platform, run),
    platform === 'darwin'
      ? null
      : run('nvidia-smi', [
          '--query-gpu=name,memory.total,driver_version',
          '--format=csv,noheader,nounits',
        ]),
  ]);
  // NVIDIA's own tool also knows the memory and driver of its cards.
  const nvidia = smi === null ? [] : parseNvidiaSmi(smi);
  if (nvidia.length === 0) return found;
  return [...nvidia, ...(found ?? []).filter((item) => !/nvidia/i.test(item.name))];
}

async function systemName(platform: NodeJS.Platform, run: RunCommand): Promise<string> {
  if (platform === 'linux') {
    const release = await fs.readFile('/etc/os-release', 'utf8').catch(() => '');
    return /^PRETTY_NAME="?([^"\n]+)"?$/m.exec(release)?.[1] ?? 'Linux';
  }
  if (platform === 'darwin') {
    const version = (await run('sw_vers', ['-productVersion']))?.trim();
    return version ? `macOS ${version}` : 'macOS';
  }
  // "Windows 11 Pro"
  return os.version();
}

async function readStorage(directory: string): Promise<HardwareInfo['storage']> {
  // The model folder is created with the first model; its drive exists before that.
  for (let current = path.resolve(directory); ; current = path.dirname(current)) {
    const stats = await fs.statfs(current).catch(() => null);
    if (stats)
      return { totalBytes: stats.blocks * stats.bsize, freeBytes: stats.bavail * stats.bsize };
    if (path.dirname(current) === current) return null;
  }
}

export interface LocalAiHardware {
  readonly devices: readonly GpuDevice[];
  readonly uses: HardwareInfo['uses'];
}

const SMBIOS_MEMORY_TYPE: Readonly<Record<number, string>> = {
  20: 'DDR',
  21: 'DDR2',
  24: 'DDR3',
  26: 'DDR4',
  27: 'LPDDR',
  28: 'LPDDR2',
  29: 'LPDDR3',
  30: 'LPDDR4',
  34: 'DDR5',
  35: 'LPDDR5',
};

const MEMORY_FORM_FACTOR: Readonly<Record<number, string>> = {
  8: 'DIMM',
  12: 'SODIMM',
};

interface MemoryDetails {
  readonly type: string | null;
  readonly speedMts: number | null;
  readonly formFactor: string | null;
  readonly slotsUsed: number | null;
  readonly slotsTotal: number | null;
}

export function parseWindowsMemoryJson(output: string): MemoryDetails | null {
  try {
    const parsed = JSON.parse(output) as {
      sticks?: unknown;
      slotsTotal?: unknown;
    };
    const rawSticks = Array.isArray(parsed.sticks)
      ? parsed.sticks
      : parsed.sticks
        ? [parsed.sticks]
        : [];
    const sticks = rawSticks.filter(
      (item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object',
    );
    if (sticks.length === 0) return null;
    const first = sticks[0]!;
    const smbios = Number(first.SMBIOSMemoryType);
    const speed = Number(first.ConfiguredClockSpeed || first.Speed);
    const ff = Number(first.FormFactor);
    const slotsTotal = Number(parsed.slotsTotal);
    return {
      type: SMBIOS_MEMORY_TYPE[smbios] ?? null,
      speedMts: Number.isFinite(speed) && speed > 0 ? speed : null,
      formFactor: MEMORY_FORM_FACTOR[ff] ?? null,
      slotsUsed: sticks.length,
      slotsTotal: Number.isFinite(slotsTotal) && slotsTotal > 0 ? slotsTotal : null,
    };
  } catch {
    return null;
  }
}

async function readMemoryDetails(
  platform: NodeJS.Platform,
  run: RunCommand,
): Promise<MemoryDetails | null> {
  if (platform !== 'win32') return null;
  const output = await run('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    '$s = @(Get-CimInstance Win32_PhysicalMemory | Select-Object SMBIOSMemoryType,ConfiguredClockSpeed,Speed,FormFactor); $a = (Get-CimInstance Win32_PhysicalMemoryArray | Measure-Object -Property MemoryDevices -Sum).Sum; @{ sticks = $s; slotsTotal = $a } | ConvertTo-Json -Compress',
  ]);
  return output === null ? null : parseWindowsMemoryJson(output);
}

export async function readHardware(options: {
  readonly storageDir: string;
  readonly localAi: LocalAiHardware;
  /** Test seams. */
  readonly platform?: NodeJS.Platform;
  readonly run?: RunCommand;
}): Promise<HardwareInfo> {
  const { platform = process.platform, run = runCommand, localAi } = options;
  const [system, graphics, storage, memoryDetails] = await Promise.all([
    systemName(platform, run),
    readGraphics(platform, run, localAi.devices),
    readStorage(options.storageDir),
    readMemoryDetails(platform, run),
  ]);
  const cpus = os.cpus();
  const speedMhz = cpus[0]?.speed && cpus[0].speed > 0 ? cpus[0].speed : null;
  return {
    system,
    processor: {
      name: processorName(cpus[0]?.model),
      threads: cpus.length || os.availableParallelism(),
      ...(speedMhz !== null ? { speedMhz } : {}),
    },
    memory: {
      totalBytes: os.totalmem(),
      freeBytes: os.freemem(),
      ...(memoryDetails ?? {}),
    },
    graphics,
    storage,
    uses: localAi.uses,
  };
}
