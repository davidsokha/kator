import {
  TELEMETRY_GRAPHICS_MEMORY_GB,
  TELEMETRY_MAX_GRAPHICS,
  TELEMETRY_MEMORY_GB,
  TELEMETRY_STORAGE_GB,
  isTelemetryModelName,
  type HardwareGraphics,
  type HardwareInfo,
  type TelemetryGpuVendor,
  type TelemetryHardware,
  type TelemetryStorageFree,
  type TelemetryVramBucket,
  type TelemetryWindowsEdition,
} from '@kator/contracts';

/**
 * Turns what Settings → Hardware shows into what telemetry may send: broad groups for every level
 * and, for Full, model names with rounded sizes. Exact sizes and full driver versions stay here.
 */

const GIB = 1024 ** 3;
const VENDOR_ORDER: readonly TelemetryGpuVendor[] = ['nvidia', 'amd', 'apple', 'intel'];

export function bucketVramBytes(bytes: number | null | undefined): TelemetryVramBucket {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return 'unknown';
  }
  if (bytes === 0) return 'none';
  const gib = bytes / GIB;
  if (gib <= 4.5) return '<=4gb';
  if (gib <= 10) return '6-8gb';
  return '12gb+';
}

export function bucketGpuVendor(names: readonly string[]): TelemetryGpuVendor {
  if (names.length === 0) return 'none';
  const joined = names.join(' ').toLowerCase();
  if (joined.includes('nvidia') || joined.includes('geforce') || joined.includes('rtx')) {
    return 'nvidia';
  }
  if (joined.includes('amd') || joined.includes('radeon')) return 'amd';
  if (joined.includes('apple')) return 'apple';
  if (joined.includes('intel')) return 'intel';
  return 'unknown';
}

/** The maker and memory group of the one card that matters most for Kator. */
export function graphicsGroups(graphics: readonly HardwareGraphics[] | null): {
  readonly gpuVendor: TelemetryGpuVendor;
  readonly vramBucket: TelemetryVramBucket;
} {
  if (graphics === null) return { gpuVendor: 'unknown', vramBucket: 'unknown' };
  const vendor = (item: HardwareGraphics) => bucketGpuVendor([item.name]);
  const rank = (item: HardwareGraphics) => {
    const index = VENDOR_ORDER.indexOf(vendor(item));
    return index < 0 ? VENDOR_ORDER.length : index;
  };
  const discrete = graphics
    .filter((item) => item.kind === 'discrete')
    .sort((a, b) => (b.memoryBytes ?? 0) - (a.memoryBytes ?? 0));
  const card = discrete[0] ?? [...graphics].sort((a, b) => rank(a) - rank(b))[0];
  if (!card) return { gpuVendor: 'none', vramBucket: 'none' };
  return {
    gpuVendor: vendor(card),
    vramBucket: card.kind === 'integrated' ? 'none' : bucketVramBytes(card.memoryBytes),
  };
}

/** The usual size closest to a measured one: 15.4 GB of memory is a 16 GB computer. */
function usualSize(bytes: number, sizes: readonly number[]): number {
  const gib = Math.max(bytes / GIB, 0.001);
  const distance = (size: number) => Math.abs(Math.log(size / gib));
  return sizes.reduce((best, size) => (distance(size) < distance(best) ? size : best));
}

/** A product name of a known maker. Anything else could be text a person wrote. */
function modelName(name: string | null): string {
  if (!name) return 'unknown';
  const plain = name
    .replace(/\([^)]*\)/g, ' ')
    .replace(/^\d+(?:st|nd|rd|th) Gen /i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return isTelemetryModelName(plain) ? plain : 'other';
}

function driverMajor(driver: string | null): number | null {
  const major = Number(/^\d{1,4}(?=\.|$)/.exec(driver ?? '')?.[0]);
  return major >= 1 ? major : null;
}

function storageFree(storage: HardwareInfo['storage']): TelemetryStorageFree {
  if (!storage) return 'unknown';
  const gib = storage.freeBytes / GIB;
  if (gib < 10) return '<10gb';
  if (gib < 50) return '10-50gb';
  if (gib < 100) return '50-100gb';
  if (gib < 250) return '100-250gb';
  return '250gb+';
}

function windowsEdition(system: string): TelemetryWindowsEdition {
  if (!/^Windows/i.test(system)) return 'none';
  if (/education/i.test(system)) return 'education';
  if (/enterprise/i.test(system)) return 'enterprise';
  if (/\bpro\b/i.test(system)) return 'pro';
  if (/\bhome\b/i.test(system)) return 'home';
  return 'other';
}

export function hardwareDetails(info: HardwareInfo): TelemetryHardware {
  return {
    processor: modelName(info.processor.name),
    threads: Math.min(Math.max(Math.round(info.processor.threads) || 1, 1), 1024),
    graphics: (info.graphics ?? []).slice(0, TELEMETRY_MAX_GRAPHICS).map((item) => ({
      model: modelName(item.name),
      kind: item.kind ?? 'unknown',
      memoryGb: item.memoryBytes ? usualSize(item.memoryBytes, TELEMETRY_GRAPHICS_MEMORY_GB) : null,
      driverMajor: driverMajor(item.driver),
    })),
    memoryGb: usualSize(info.memory.totalBytes, TELEMETRY_MEMORY_GB),
    storageGb: info.storage ? usualSize(info.storage.totalBytes, TELEMETRY_STORAGE_GB) : null,
    storageFree: storageFree(info.storage),
    windowsEdition: windowsEdition(info.system),
  };
}

export type ReadTelemetryHardware = () => Promise<HardwareInfo | null>;

/**
 * Asks the computer once while Kator runs. Null when that fails or takes too long; a slow answer
 * is kept for the next batch, and a failure is asked again.
 */
export function rememberHardware(
  read: () => Promise<HardwareInfo>,
  timeoutMs = 5000,
): ReadTelemetryHardware {
  let asked: Promise<HardwareInfo | null> | null = null;
  return async () => {
    asked ??= read()
      .catch(() => null)
      .then((info) => {
        if (!info?.graphics) asked = null;
        return info;
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
      timer.unref();
    });
    try {
      return await Promise.race([asked, late]);
    } finally {
      clearTimeout(timer);
    }
  };
}
