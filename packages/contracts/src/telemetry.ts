import {
  DIAGNOSTIC_ASPECT_BUCKETS,
  DIAGNOSTIC_EXPORT_ENCODERS,
  DIAGNOSTIC_LOCAL_TASK_BACKENDS,
  DIAGNOSTIC_LOCAL_TASK_ERROR_CODES,
  DIAGNOSTIC_LOCAL_TASK_KINDS,
  DIAGNOSTIC_RESOLUTION_BUCKETS,
  type DiagnosticAspectBucket,
  type DiagnosticExportEncoder,
  type DiagnosticLocalTaskBackend,
  type DiagnosticLocalTaskErrorCode,
  type DiagnosticLocalTaskKind,
  type DiagnosticResolutionBucket,
} from './diagnostics.js';
import { KATOR_ERROR_CODES, type KatorErrorCode } from './error-codes.js';
import { PROVIDER_KINDS, type ProviderKind } from './gate3.js';
import { LOCAL_MODEL_IDS, type LocalModelId } from './local-models.js';

export const TELEMETRY_SCHEMA_VERSION = 'kator.telemetry.v1' as const;
export const DEFAULT_TELEMETRY_ENDPOINT = 'https://telemetry.kator.app/v1/ingest' as const;
export const TELEMETRY_MAX_PAYLOAD_BYTES = 16 * 1024;

export const TELEMETRY_LEVELS = ['off', 'basic', 'full'] as const;
export type TelemetryLevel = (typeof TELEMETRY_LEVELS)[number];
/** Used until the user chooses a level; nothing is sent before the first-run notice was shown. */
export const DEFAULT_TELEMETRY_LEVEL = 'basic' satisfies TelemetryLevel;

export const TELEMETRY_CHANNELS = ['stable', 'test', 'source'] as const;
export type TelemetryChannel = (typeof TELEMETRY_CHANNELS)[number];

export const TELEMETRY_OS_KINDS = ['win11', 'win10', 'linux', 'macos', 'other'] as const;
export type TelemetryOsKind = (typeof TELEMETRY_OS_KINDS)[number];

export const TELEMETRY_ARCH_KINDS = ['x64', 'arm64', 'other'] as const;
export type TelemetryArchKind = (typeof TELEMETRY_ARCH_KINDS)[number];

export const TELEMETRY_LOCALES = ['en', 'km'] as const;
export type TelemetryLocale = (typeof TELEMETRY_LOCALES)[number];

export const TELEMETRY_RAM_BUCKETS = ['<=8gb', '16gb', '32gb+', 'unknown'] as const;
export type TelemetryRamBucket = (typeof TELEMETRY_RAM_BUCKETS)[number];

export const TELEMETRY_GPU_VENDORS = [
  'nvidia',
  'amd',
  'intel',
  'apple',
  'none',
  'unknown',
] as const;
export type TelemetryGpuVendor = (typeof TELEMETRY_GPU_VENDORS)[number];

export const TELEMETRY_VRAM_BUCKETS = ['none', '<=4gb', '6-8gb', '12gb+', 'unknown'] as const;
export type TelemetryVramBucket = (typeof TELEMETRY_VRAM_BUCKETS)[number];

export const TELEMETRY_DURATION_BUCKETS = ['<1s', '1-5s', '5-30s', '30s-2m', '2m+'] as const;
export type TelemetryDurationBucket = (typeof TELEMETRY_DURATION_BUCKETS)[number];

export const TELEMETRY_CRASH_CODES = [
  'server_exit_nonzero',
  'server_timeout',
  'shell_panic',
  'unknown',
] as const;
export type TelemetryCrashCode = (typeof TELEMETRY_CRASH_CODES)[number];

export const TELEMETRY_MAX_GRAPHICS = 4;
export const TELEMETRY_GRAPHICS_KINDS = ['discrete', 'integrated', 'unknown'] as const;
export type TelemetryGraphicsKind = (typeof TELEMETRY_GRAPHICS_KINDS)[number];

/** Sizes that computers are sold with. Only these are sent, never a measured size. */
export const TELEMETRY_MEMORY_GB: readonly number[] = [
  2, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 512, 1024,
];
export const TELEMETRY_GRAPHICS_MEMORY_GB: readonly number[] = [
  1, 2, 3, 4, 6, 8, 10, 11, 12, 16, 20, 24, 32, 48, 64, 80, 96, 128,
];
export const TELEMETRY_STORAGE_GB: readonly number[] = [
  64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384,
];
export const TELEMETRY_STORAGE_FREE = [
  '<10gb',
  '10-50gb',
  '50-100gb',
  '100-250gb',
  '250gb+',
  'unknown',
] as const;
export type TelemetryStorageFree = (typeof TELEMETRY_STORAGE_FREE)[number];

export const TELEMETRY_WINDOWS_EDITIONS = [
  'home',
  'pro',
  'enterprise',
  'education',
  'other',
  'none',
] as const;
export type TelemetryWindowsEdition = (typeof TELEMETRY_WINDOWS_EDITIONS)[number];

const MODEL_NAME_RE =
  /^(?:Intel|AMD|Apple|Qualcomm|Snapdragon|NVIDIA|GeForce|Quadro|Tesla|Radeon)(?: [A-Za-z0-9.+/-]+)*$/;

/** A product name that starts with a known maker, or `other` / `unknown`. */
export function isTelemetryModelName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (value === 'other' || value === 'unknown' || (value.length <= 64 && MODEL_NAME_RE.test(value)))
  );
}

export interface TelemetryEnvironment {
  readonly appVersion: string;
  readonly channel: TelemetryChannel;
  readonly os: TelemetryOsKind;
  readonly arch: TelemetryArchKind;
  readonly locale: TelemetryLocale;
  readonly ramBucket: TelemetryRamBucket;
  readonly gpuVendor: TelemetryGpuVendor;
  readonly vramBucket: TelemetryVramBucket;
  readonly cudaInstalled: boolean;
}

export interface TelemetryOutcomeCounts {
  readonly completed: number;
  readonly failed: number;
  readonly cancelled: number;
}

export interface TelemetryLocalAiCounts extends TelemetryOutcomeCounts {
  readonly byKind: Readonly<Partial<Record<DiagnosticLocalTaskKind, number>>>;
  readonly byBackend: Readonly<Partial<Record<DiagnosticLocalTaskBackend, number>>>;
  readonly errorsByCode: Readonly<Partial<Record<DiagnosticLocalTaskErrorCode, number>>>;
}

export interface TelemetryExportBreakdown {
  readonly byEncoder: Readonly<Partial<Record<DiagnosticExportEncoder, number>>>;
  readonly byResolution: Readonly<Partial<Record<DiagnosticResolutionBucket, number>>>;
  readonly byAspect: Readonly<Partial<Record<DiagnosticAspectBucket, number>>>;
  readonly splitCount: number;
  readonly captionedCount: number;
  readonly loudnessWarningCount: number;
}

export interface TelemetryCounts {
  readonly exports: TelemetryOutcomeCounts;
  readonly modelDownloads: TelemetryOutcomeCounts & {
    readonly byModel: Readonly<Partial<Record<LocalModelId, number>>>;
  };
  readonly agentTurns: {
    readonly total: number;
    readonly byProvider: Readonly<Partial<Record<ProviderKind, number>>>;
    readonly byOrigin: {
      readonly builtin: number;
      readonly mcp: number;
    };
  };
  readonly proposals: {
    readonly staged: number;
    readonly applied: number;
    readonly rejected: number;
    readonly stale: number;
  };
  readonly toolCalls: {
    readonly total: number;
    readonly failed: number;
  };
  readonly errorsByCode: Readonly<Partial<Record<KatorErrorCode, number>>>;
  readonly localAiTasks?: TelemetryLocalAiCounts;
  readonly exportBreakdown?: TelemetryExportBreakdown;
}

export type TelemetryDurationHistogram = Readonly<Record<TelemetryDurationBucket, number>>;

/** Model names and rounded sizes of the computer. Sent with Full only. */
export interface TelemetryHardware {
  readonly processor: string;
  readonly threads: number;
  readonly graphics: readonly {
    readonly model: string;
    readonly kind: TelemetryGraphicsKind;
    readonly memoryGb: number | null;
    readonly driverMajor: number | null;
  }[];
  readonly memoryGb: number;
  readonly storageGb: number | null;
  readonly storageFree: TelemetryStorageFree;
  readonly windowsEdition: TelemetryWindowsEdition;
}

export interface TelemetryFullDetails {
  readonly crashes: readonly {
    readonly code: TelemetryCrashCode;
    readonly count: number;
  }[];
  readonly durationBuckets: {
    readonly exports: TelemetryDurationHistogram;
    readonly turns: TelemetryDurationHistogram;
  };
  /** Missing when Kator could not read the computer in time. */
  readonly hardware?: TelemetryHardware;
}

/**
 * Closed, allowlisted daily aggregate batch sent only when the user opts in
 * (`level` is `basic` or `full`). Never contains prompts, responses, media,
 * paths, filenames, project names, custom model/voice names, or stable IDs.
 */
export interface TelemetryBatch {
  readonly schemaVersion: typeof TELEMETRY_SCHEMA_VERSION;
  readonly utcDay: string;
  /** Random 16-byte hex token rotated every UTC day, saved only until the day's final totals are sent. */
  readonly dailyId: string;
  readonly level: Exclude<TelemetryLevel, 'off'>;
  readonly env: TelemetryEnvironment;
  readonly counts: TelemetryCounts;
  readonly fullOnly?: TelemetryFullDetails;
}

export type TelemetryEnvLockReason = 'KATOR_TELEMETRY_ENABLED' | 'DO_NOT_TRACK' | null;

export interface TelemetryStatusResponse {
  readonly level: TelemetryLevel;
  readonly effectiveLevel: TelemetryLevel;
  readonly lockedByEnv: boolean;
  readonly envReason: TelemetryEnvLockReason;
  readonly endpoint: string;
  readonly lastSentUtcDay: string | null;
  /** Live preview of what would be sent today (shown as `basic` when level is `off`). */
  readonly preview: TelemetryBatch;
}

export interface TelemetryNoticeResponse {
  /** True until the user chooses a level, unless the environment turns telemetry off. */
  readonly pending: boolean;
}

export interface TelemetrySettingsResponse {
  readonly level: TelemetryLevel;
  readonly effectiveLevel: TelemetryLevel;
  readonly lockedByEnv: boolean;
  readonly persisted: boolean;
}

const UTC_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAILY_ID_RE = /^[0-9a-f]{32}$/;
const APP_VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.]+)?$/;

const ALLOWED_BATCH_KEYS = new Set([
  'schemaVersion',
  'utcDay',
  'dailyId',
  'level',
  'env',
  'counts',
  'fullOnly',
]);
const ALLOWED_ENV_KEYS = new Set([
  'appVersion',
  'channel',
  'os',
  'arch',
  'locale',
  'ramBucket',
  'gpuVendor',
  'vramBucket',
  'cudaInstalled',
]);
const ALLOWED_COUNTS_KEYS = new Set([
  'exports',
  'modelDownloads',
  'agentTurns',
  'proposals',
  'toolCalls',
  'errorsByCode',
  'localAiTasks',
  'exportBreakdown',
]);
const ALLOWED_OUTCOME_KEYS = new Set(['completed', 'failed', 'cancelled']);
const ALLOWED_MODEL_DL_KEYS = new Set(['completed', 'failed', 'cancelled', 'byModel']);
const ALLOWED_TURNS_KEYS = new Set(['total', 'byProvider', 'byOrigin']);
const ALLOWED_ORIGIN_KEYS = new Set(['builtin', 'mcp']);
const ALLOWED_PROPOSAL_KEYS = new Set(['staged', 'applied', 'rejected', 'stale']);
const ALLOWED_TOOL_KEYS = new Set(['total', 'failed']);
const ALLOWED_LOCAL_AI_TASKS_KEYS = new Set([
  'completed',
  'failed',
  'cancelled',
  'byKind',
  'byBackend',
  'errorsByCode',
]);
const ALLOWED_EXPORT_BREAKDOWN_KEYS = new Set([
  'byEncoder',
  'byResolution',
  'byAspect',
  'splitCount',
  'captionedCount',
  'loudnessWarningCount',
]);
const ALLOWED_FULL_KEYS = new Set(['crashes', 'durationBuckets', 'hardware']);
const HARDWARE_KEYS = new Set([
  'processor',
  'threads',
  'graphics',
  'memoryGb',
  'storageGb',
  'storageFree',
  'windowsEdition',
]);
const GRAPHICS_KEYS = new Set(['model', 'kind', 'memoryGb', 'driverMajor']);
const ALLOWED_CRASH_ENTRY_KEYS = new Set(['code', 'count']);
const ALLOWED_DURATION_GROUP_KEYS = new Set(['exports', 'turns']);

const CHANNELS = new Set<string>(TELEMETRY_CHANNELS);
const OS_KINDS = new Set<string>(TELEMETRY_OS_KINDS);
const ARCH_KINDS = new Set<string>(TELEMETRY_ARCH_KINDS);
const LOCALES = new Set<string>(TELEMETRY_LOCALES);
const RAM_BUCKETS = new Set<string>(TELEMETRY_RAM_BUCKETS);
const GPU_VENDORS = new Set<string>(TELEMETRY_GPU_VENDORS);
const VRAM_BUCKETS = new Set<string>(TELEMETRY_VRAM_BUCKETS);
const DURATION_BUCKETS = new Set<string>(TELEMETRY_DURATION_BUCKETS);
const CRASH_CODES = new Set<string>(TELEMETRY_CRASH_CODES);
const PROVIDERS = new Set<string>(PROVIDER_KINDS);
const MODEL_IDS = new Set<string>(LOCAL_MODEL_IDS);
const ERROR_CODES = new Set<string>(KATOR_ERROR_CODES);
const LOCAL_TASK_KINDS = new Set<string>(DIAGNOSTIC_LOCAL_TASK_KINDS);
const LOCAL_TASK_BACKENDS = new Set<string>(DIAGNOSTIC_LOCAL_TASK_BACKENDS);
const LOCAL_TASK_ERROR_CODES = new Set<string>(DIAGNOSTIC_LOCAL_TASK_ERROR_CODES);
const EXPORT_ENCODERS = new Set<string>(DIAGNOSTIC_EXPORT_ENCODERS);
const RESOLUTION_BUCKETS = new Set<string>(DIAGNOSTIC_RESOLUTION_BUCKETS);
const ASPECT_BUCKETS = new Set<string>(DIAGNOSTIC_ASPECT_BUCKETS);

function asPlainObject(
  raw: unknown,
  allowedKeys: ReadonlySet<string>,
): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) return null;
  }
  return obj;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function projectCounterMap<K extends string>(
  raw: unknown,
  allowedKeys: ReadonlySet<string>,
): Partial<Record<K, number>> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const out: Partial<Record<K, number>> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (!allowedKeys.has(key) || !isNonNegativeInt(value)) return null;
    out[key as K] = value;
  }
  return out;
}

function projectHistogram(raw: unknown): TelemetryDurationHistogram | null {
  const obj = asPlainObject(raw, DURATION_BUCKETS);
  if (!obj) return null;
  const out = {} as Record<TelemetryDurationBucket, number>;
  for (const bucket of TELEMETRY_DURATION_BUCKETS) {
    const count = obj[bucket];
    if (!isNonNegativeInt(count)) return null;
    out[bucket] = count;
  }
  return out;
}

function isIntWithin(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max;
}

function isOneOf<T>(value: unknown, allowed: readonly T[]): value is T {
  return (allowed as readonly unknown[]).includes(value);
}

function projectHardware(raw: unknown): TelemetryHardware | null {
  const obj = asPlainObject(raw, HARDWARE_KEYS);
  if (!obj) return null;
  const {
    processor,
    threads,
    graphics: rawGraphics,
    memoryGb,
    storageGb,
    storageFree,
    windowsEdition,
  } = obj;
  if (
    !isTelemetryModelName(processor) ||
    !isIntWithin(threads, 1024) ||
    !Array.isArray(rawGraphics) ||
    rawGraphics.length > TELEMETRY_MAX_GRAPHICS ||
    !isOneOf(memoryGb, TELEMETRY_MEMORY_GB) ||
    !(storageGb === null || isOneOf(storageGb, TELEMETRY_STORAGE_GB)) ||
    !isOneOf(storageFree, TELEMETRY_STORAGE_FREE) ||
    !isOneOf(windowsEdition, TELEMETRY_WINDOWS_EDITIONS)
  ) {
    return null;
  }
  const graphics: TelemetryHardware['graphics'][number][] = [];
  for (const entry of rawGraphics) {
    const item = asPlainObject(entry, GRAPHICS_KEYS);
    if (!item) return null;
    const { model, kind, memoryGb: cardGb, driverMajor } = item;
    if (
      !isTelemetryModelName(model) ||
      !isOneOf(kind, TELEMETRY_GRAPHICS_KINDS) ||
      !(cardGb === null || isOneOf(cardGb, TELEMETRY_GRAPHICS_MEMORY_GB)) ||
      !(driverMajor === null || isIntWithin(driverMajor, 9999))
    ) {
      return null;
    }
    graphics.push({ model, kind, memoryGb: cardGb, driverMajor });
  }
  return {
    processor,
    threads,
    graphics,
    memoryGb,
    storageGb,
    storageFree,
    windowsEdition,
  };
}

/**
 * Strictly validates and projects an untrusted payload onto the closed
 * `kator.telemetry.v1` schema. Returns `null` on any unknown key or invalid value.
 */
export function projectTelemetryBatch(raw: unknown): TelemetryBatch | null {
  const obj = asPlainObject(raw, ALLOWED_BATCH_KEYS);
  if (!obj) return null;

  if (obj['schemaVersion'] !== TELEMETRY_SCHEMA_VERSION) return null;
  if (typeof obj['utcDay'] !== 'string' || !UTC_DAY_RE.test(obj['utcDay'])) return null;
  if (typeof obj['dailyId'] !== 'string' || !DAILY_ID_RE.test(obj['dailyId'])) return null;
  if (obj['level'] !== 'basic' && obj['level'] !== 'full') return null;

  const envObj = asPlainObject(obj['env'], ALLOWED_ENV_KEYS);
  if (!envObj) return null;
  if (
    typeof envObj['appVersion'] !== 'string' ||
    envObj['appVersion'].length > 32 ||
    !APP_VERSION_RE.test(envObj['appVersion']) ||
    typeof envObj['channel'] !== 'string' ||
    !CHANNELS.has(envObj['channel']) ||
    typeof envObj['os'] !== 'string' ||
    !OS_KINDS.has(envObj['os']) ||
    typeof envObj['arch'] !== 'string' ||
    !ARCH_KINDS.has(envObj['arch']) ||
    typeof envObj['locale'] !== 'string' ||
    !LOCALES.has(envObj['locale']) ||
    typeof envObj['ramBucket'] !== 'string' ||
    !RAM_BUCKETS.has(envObj['ramBucket']) ||
    typeof envObj['gpuVendor'] !== 'string' ||
    !GPU_VENDORS.has(envObj['gpuVendor']) ||
    typeof envObj['vramBucket'] !== 'string' ||
    !VRAM_BUCKETS.has(envObj['vramBucket']) ||
    typeof envObj['cudaInstalled'] !== 'boolean'
  ) {
    return null;
  }

  const countsObj = asPlainObject(obj['counts'], ALLOWED_COUNTS_KEYS);
  if (!countsObj) return null;

  const exportsObj = asPlainObject(countsObj['exports'], ALLOWED_OUTCOME_KEYS);
  if (
    !exportsObj ||
    !isNonNegativeInt(exportsObj['completed']) ||
    !isNonNegativeInt(exportsObj['failed']) ||
    !isNonNegativeInt(exportsObj['cancelled'])
  ) {
    return null;
  }

  const dlObj = asPlainObject(countsObj['modelDownloads'], ALLOWED_MODEL_DL_KEYS);
  if (
    !dlObj ||
    !isNonNegativeInt(dlObj['completed']) ||
    !isNonNegativeInt(dlObj['failed']) ||
    !isNonNegativeInt(dlObj['cancelled'])
  ) {
    return null;
  }
  const byModel = projectCounterMap<LocalModelId>(dlObj['byModel'], MODEL_IDS);
  if (!byModel) return null;

  const turnsObj = asPlainObject(countsObj['agentTurns'], ALLOWED_TURNS_KEYS);
  if (!turnsObj || !isNonNegativeInt(turnsObj['total'])) return null;
  const byProvider = projectCounterMap<ProviderKind>(turnsObj['byProvider'], PROVIDERS);
  if (!byProvider) return null;
  const byOriginObj = asPlainObject(turnsObj['byOrigin'], ALLOWED_ORIGIN_KEYS);
  if (
    !byOriginObj ||
    !isNonNegativeInt(byOriginObj['builtin']) ||
    !isNonNegativeInt(byOriginObj['mcp'])
  ) {
    return null;
  }

  const proposalsObj = asPlainObject(countsObj['proposals'], ALLOWED_PROPOSAL_KEYS);
  if (
    !proposalsObj ||
    !isNonNegativeInt(proposalsObj['staged']) ||
    !isNonNegativeInt(proposalsObj['applied']) ||
    !isNonNegativeInt(proposalsObj['rejected']) ||
    !isNonNegativeInt(proposalsObj['stale'])
  ) {
    return null;
  }

  const toolObj = asPlainObject(countsObj['toolCalls'], ALLOWED_TOOL_KEYS);
  if (!toolObj || !isNonNegativeInt(toolObj['total']) || !isNonNegativeInt(toolObj['failed'])) {
    return null;
  }

  const errorsByCode = projectCounterMap<KatorErrorCode>(countsObj['errorsByCode'], ERROR_CODES);
  if (!errorsByCode) return null;

  let localAiTasks: TelemetryLocalAiCounts | undefined;
  if (countsObj['localAiTasks'] !== undefined) {
    const localAiObj = asPlainObject(countsObj['localAiTasks'], ALLOWED_LOCAL_AI_TASKS_KEYS);
    if (
      !localAiObj ||
      !isNonNegativeInt(localAiObj['completed']) ||
      !isNonNegativeInt(localAiObj['failed']) ||
      !isNonNegativeInt(localAiObj['cancelled'])
    ) {
      return null;
    }
    const byKind = projectCounterMap<DiagnosticLocalTaskKind>(
      localAiObj['byKind'],
      LOCAL_TASK_KINDS,
    );
    const byBackend = projectCounterMap<DiagnosticLocalTaskBackend>(
      localAiObj['byBackend'],
      LOCAL_TASK_BACKENDS,
    );
    const localErrorsByCode = projectCounterMap<DiagnosticLocalTaskErrorCode>(
      localAiObj['errorsByCode'],
      LOCAL_TASK_ERROR_CODES,
    );
    if (!byKind || !byBackend || !localErrorsByCode) return null;
    localAiTasks = {
      completed: localAiObj['completed'],
      failed: localAiObj['failed'],
      cancelled: localAiObj['cancelled'],
      byKind,
      byBackend,
      errorsByCode: localErrorsByCode,
    };
  }

  let exportBreakdown: TelemetryExportBreakdown | undefined;
  if (countsObj['exportBreakdown'] !== undefined) {
    const breakdownObj = asPlainObject(countsObj['exportBreakdown'], ALLOWED_EXPORT_BREAKDOWN_KEYS);
    if (
      !breakdownObj ||
      !isNonNegativeInt(breakdownObj['splitCount']) ||
      !isNonNegativeInt(breakdownObj['captionedCount']) ||
      !isNonNegativeInt(breakdownObj['loudnessWarningCount'])
    ) {
      return null;
    }
    const byEncoder = projectCounterMap<DiagnosticExportEncoder>(
      breakdownObj['byEncoder'],
      EXPORT_ENCODERS,
    );
    const byResolution = projectCounterMap<DiagnosticResolutionBucket>(
      breakdownObj['byResolution'],
      RESOLUTION_BUCKETS,
    );
    const byAspect = projectCounterMap<DiagnosticAspectBucket>(
      breakdownObj['byAspect'],
      ASPECT_BUCKETS,
    );
    if (!byEncoder || !byResolution || !byAspect) return null;
    exportBreakdown = {
      byEncoder,
      byResolution,
      byAspect,
      splitCount: breakdownObj['splitCount'],
      captionedCount: breakdownObj['captionedCount'],
      loudnessWarningCount: breakdownObj['loudnessWarningCount'],
    };
  }

  let fullOnly: TelemetryFullDetails | undefined;
  if (obj['fullOnly'] !== undefined) {
    if (obj['level'] !== 'full') return null;
    const fullObj = asPlainObject(obj['fullOnly'], ALLOWED_FULL_KEYS);
    if (!fullObj || !Array.isArray(fullObj['crashes'])) return null;
    const crashes: { code: TelemetryCrashCode; count: number }[] = [];
    for (const entry of fullObj['crashes']) {
      const entryObj = asPlainObject(entry, ALLOWED_CRASH_ENTRY_KEYS);
      if (
        !entryObj ||
        typeof entryObj['code'] !== 'string' ||
        !CRASH_CODES.has(entryObj['code']) ||
        !isNonNegativeInt(entryObj['count'])
      ) {
        return null;
      }
      crashes.push({ code: entryObj['code'] as TelemetryCrashCode, count: entryObj['count'] });
    }
    const durObj = asPlainObject(fullObj['durationBuckets'], ALLOWED_DURATION_GROUP_KEYS);
    if (!durObj) return null;
    const exportHist = projectHistogram(durObj['exports']);
    const turnHist = projectHistogram(durObj['turns']);
    if (!exportHist || !turnHist) return null;
    const hardware =
      fullObj['hardware'] === undefined ? undefined : projectHardware(fullObj['hardware']);
    if (hardware === null) return null;
    fullOnly = {
      crashes,
      durationBuckets: { exports: exportHist, turns: turnHist },
      ...(hardware ? { hardware } : {}),
    };
  }

  return {
    schemaVersion: TELEMETRY_SCHEMA_VERSION,
    utcDay: obj['utcDay'],
    dailyId: obj['dailyId'],
    level: obj['level'],
    env: {
      appVersion: envObj['appVersion'],
      channel: envObj['channel'] as TelemetryChannel,
      os: envObj['os'] as TelemetryOsKind,
      arch: envObj['arch'] as TelemetryArchKind,
      locale: envObj['locale'] as TelemetryLocale,
      ramBucket: envObj['ramBucket'] as TelemetryRamBucket,
      gpuVendor: envObj['gpuVendor'] as TelemetryGpuVendor,
      vramBucket: envObj['vramBucket'] as TelemetryVramBucket,
      cudaInstalled: envObj['cudaInstalled'],
    },
    counts: {
      exports: {
        completed: exportsObj['completed'],
        failed: exportsObj['failed'],
        cancelled: exportsObj['cancelled'],
      },
      modelDownloads: {
        completed: dlObj['completed'],
        failed: dlObj['failed'],
        cancelled: dlObj['cancelled'],
        byModel,
      },
      agentTurns: {
        total: turnsObj['total'],
        byProvider,
        byOrigin: {
          builtin: byOriginObj['builtin'],
          mcp: byOriginObj['mcp'],
        },
      },
      proposals: {
        staged: proposalsObj['staged'],
        applied: proposalsObj['applied'],
        rejected: proposalsObj['rejected'],
        stale: proposalsObj['stale'],
      },
      toolCalls: {
        total: toolObj['total'],
        failed: toolObj['failed'],
      },
      errorsByCode,
      ...(localAiTasks ? { localAiTasks } : {}),
      ...(exportBreakdown ? { exportBreakdown } : {}),
    },
    ...(fullOnly ? { fullOnly } : {}),
  };
}
