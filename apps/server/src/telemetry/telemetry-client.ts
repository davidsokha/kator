import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_TELEMETRY_ENDPOINT,
  TELEMETRY_DURATION_BUCKETS,
  TELEMETRY_LEVELS,
  TELEMETRY_MAX_PAYLOAD_BYTES,
  TELEMETRY_SCHEMA_VERSION,
  projectTelemetryBatch,
  type DiagnosticRecord,
  type KatorErrorCode,
  type LocalModelId,
  type ProviderKind,
  type TelemetryArchKind,
  type TelemetryBatch,
  type TelemetryChannel,
  type TelemetryDurationBucket,
  type TelemetryDurationHistogram,
  type TelemetryEnvLockReason,
  type TelemetryEnvironment,
  type TelemetryGpuVendor,
  type TelemetryLevel,
  type TelemetryLocale,
  type TelemetryOsKind,
  type TelemetryRamBucket,
  type TelemetrySettingsResponse,
  type TelemetryStatusResponse,
  type TelemetryVramBucket,
} from '@kator/contracts';
import type { DiagnosticsStore } from '../diagnostics/diagnostics-store.js';

const TELEMETRY_FLUSH_TIMEOUT_MS = 5_000;
const TELEMETRY_DAILY_INTERVAL_MS = 6 * 60 * 60 * 1000;

interface PersistedTelemetryConfig {
  readonly level: TelemetryLevel;
  readonly lastSentUtcDay?: string;
}

export interface TelemetryHardwareSnapshot {
  readonly gpuVendor?: TelemetryGpuVendor;
  readonly vramBucket?: TelemetryVramBucket;
  readonly cudaInstalled?: boolean;
}

export type TelemetryFetch = (
  input: string | URL,
  init?: RequestInit,
) => Promise<{ readonly ok: boolean; readonly status: number }>;

export interface TelemetryClientOptions {
  readonly diagnosticsDir: string;
  readonly diagnostics: DiagnosticsStore;
  readonly appVersion?: string;
  readonly channel?: TelemetryChannel;
  readonly locale?: TelemetryLocale;
  readonly endpoint?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  readonly fetchImpl?: TelemetryFetch;
  readonly readHardware?: () => Promise<TelemetryHardwareSnapshot>;
  readonly allowLoopbackEndpoint?: boolean;
}

export function isTelemetryLevel(value: unknown): value is TelemetryLevel {
  return typeof value === 'string' && (TELEMETRY_LEVELS as readonly string[]).includes(value);
}

export function formatUtcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function bucketRamBytes(totalBytes: number): TelemetryRamBucket {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return 'unknown';
  const gib = totalBytes / 1024 ** 3;
  if (gib <= 10) return '<=8gb';
  if (gib <= 24) return '16gb';
  return '32gb+';
}

export function bucketVramBytes(bytes: number | null | undefined): TelemetryVramBucket {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return 'unknown';
  }
  if (bytes === 0) return 'none';
  const gib = bytes / 1024 ** 3;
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

export function bucketOs(platform: NodeJS.Platform, release: string): TelemetryOsKind {
  if (platform === 'win32') {
    const build = Number(release.split('.')[2] ?? 0);
    return Number.isFinite(build) && build >= 22000 ? 'win11' : 'win10';
  }
  if (platform === 'linux') return 'linux';
  if (platform === 'darwin') return 'macos';
  return 'other';
}

export function bucketArch(arch: string): TelemetryArchKind {
  if (arch === 'x64') return 'x64';
  if (arch === 'arm64') return 'arm64';
  return 'other';
}

export function bucketDurationMs(ms: number): TelemetryDurationBucket {
  if (ms < 1_000) return '<1s';
  if (ms < 5_000) return '1-5s';
  if (ms < 30_000) return '5-30s';
  if (ms < 120_000) return '30s-2m';
  return '2m+';
}

function emptyHistogram(): Record<TelemetryDurationBucket, number> {
  const hist = {} as Record<TelemetryDurationBucket, number>;
  for (const bucket of TELEMETRY_DURATION_BUCKETS) {
    hist[bucket] = 0;
  }
  return hist;
}

function isAllowedEndpoint(raw: string, allowLoopback: boolean): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) return false;
    if (parsed.protocol === 'https:') return true;
    if (
      allowLoopback &&
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function resolveTelemetryEnvLock(env: NodeJS.ProcessEnv): TelemetryEnvLockReason {
  const explicit = env['KATOR_TELEMETRY_ENABLED']?.trim().toLowerCase();
  if (explicit === '0' || explicit === 'false' || explicit === 'off' || explicit === 'no') {
    return 'KATOR_TELEMETRY_ENABLED';
  }
  const dnt = env['DO_NOT_TRACK']?.trim().toLowerCase();
  if (dnt === '1' || dnt === 'true') {
    return 'DO_NOT_TRACK';
  }
  return null;
}

function readPackageVersion(): string {
  try {
    const pkgPath = new URL('../../package.json', import.meta.url);
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: unknown };
    if (typeof parsed.version === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+/.test(parsed.version)) {
      return parsed.version;
    }
  } catch {
    // Fall back to static baseline version when packaged without package.json nearby.
  }
  return '0.1.0';
}

/**
 * Server-owned opt-in remote telemetry client (ADR-T01 PR 2).
 *
 * Strictly `off` by default. Uses a daily-rotating random ID kept only in memory
 * for the current UTC day, sends zero requests when `off` or locked by env, and
 * validates every batch through `projectTelemetryBatch` fail-closed.
 */
export class TelemetryClient {
  private readonly diagnosticsDir: string;
  private readonly configFilePath: string;
  private readonly diagnostics: DiagnosticsStore;
  private readonly appVersion: string;
  private readonly channel: TelemetryChannel;
  private readonly locale: TelemetryLocale;
  private readonly endpoint: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => number;
  private readonly fetchImpl: TelemetryFetch;
  private readonly readHardware: (() => Promise<TelemetryHardwareSnapshot>) | undefined;
  private readonly allowLoopbackEndpoint: boolean;

  private level: TelemetryLevel;
  private lastSentUtcDay: string | null;
  /** Daily-rotating token, held only in memory and rotated whenever UTC day changes or turned off. */
  private dailyToken: { readonly utcDay: string; readonly id: string } | null = null;
  private inFlight: AbortController | null = null;
  private periodicTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: TelemetryClientOptions) {
    this.diagnosticsDir = options.diagnosticsDir;
    this.configFilePath = path.join(this.diagnosticsDir, 'telemetry.json');
    this.diagnostics = options.diagnostics;
    this.env = options.env ?? process.env;
    this.now = options.now ?? (() => Date.now());
    this.appVersion = options.appVersion ?? readPackageVersion();
    this.channel = options.channel ?? 'source';
    this.locale = options.locale ?? 'en';
    this.allowLoopbackEndpoint = options.allowLoopbackEndpoint ?? false;
    const configuredEndpoint =
      options.endpoint ??
      this.env['KATOR_TELEMETRY_ENDPOINT']?.trim() ??
      DEFAULT_TELEMETRY_ENDPOINT;
    this.endpoint = isAllowedEndpoint(configuredEndpoint, this.allowLoopbackEndpoint)
      ? configuredEndpoint
      : DEFAULT_TELEMETRY_ENDPOINT;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.readHardware = options.readHardware;

    const stored = this.readConfigFromDisk();
    this.level = stored.level;
    this.lastSentUtcDay = stored.lastSentUtcDay ?? null;
  }

  getLevel(): TelemetryLevel {
    return this.level;
  }

  getEffectiveLevel(): TelemetryLevel {
    if (resolveTelemetryEnvLock(this.env) !== null) return 'off';
    return this.level;
  }

  /** Starts periodic daily flush checks; no-ops while telemetry is off. */
  startPeriodicFlush(intervalMs = TELEMETRY_DAILY_INTERVAL_MS): void {
    this.stopPeriodicFlush();
    this.periodicTimer = setInterval(() => {
      void this.flushIfDue();
    }, intervalMs);
    this.periodicTimer.unref();
  }

  stopPeriodicFlush(): void {
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }

  /**
   * Persists the user's chosen level. Switching to `off` sends no opt-out ping,
   * immediately aborts any in-flight request, and discards the current daily ID.
   */
  setLevel(level: TelemetryLevel): TelemetrySettingsResponse {
    this.level = level;
    if (level === 'off') {
      this.abortInFlight();
      this.dailyToken = null;
    }
    const persisted = this.writeConfigToDisk();
    const lockedByEnv = resolveTelemetryEnvLock(this.env) !== null;
    return {
      level: this.level,
      effectiveLevel: this.getEffectiveLevel(),
      lockedByEnv,
      persisted,
    };
  }

  async getStatus(): Promise<TelemetryStatusResponse> {
    const envReason = resolveTelemetryEnvLock(this.env);
    const lockedByEnv = envReason !== null;
    const effectiveLevel = this.getEffectiveLevel();
    const previewLevel: Exclude<TelemetryLevel, 'off'> =
      effectiveLevel === 'full' ? 'full' : 'basic';
    const preview = await this.buildBatch(previewLevel);
    return {
      level: this.level,
      effectiveLevel,
      lockedByEnv,
      envReason,
      endpoint: this.endpoint,
      lastSentUtcDay: this.lastSentUtcDay,
      preview,
    };
  }

  /**
   * Builds the strict allowlisted daily batch for the current UTC day.
   * Never mutates local projects, diagnostics, or recovery state.
   */
  async buildBatch(targetLevel: Exclude<TelemetryLevel, 'off'>): Promise<TelemetryBatch> {
    const nowMs = this.now();
    const utcDay = formatUtcDay(nowMs);
    const dailyId = this.currentDailyId(utcDay);
    const bundle = await this.diagnostics.exportBundle();
    const todayRecords = bundle.events.filter((record) => record.timestamp.startsWith(utcDay));

    const env = await this.collectEnvironment();
    const batch = aggregateRecordsIntoBatch({
      utcDay,
      dailyId,
      level: targetLevel,
      env,
      records: todayRecords,
    });

    const projected = projectTelemetryBatch(batch);
    if (!projected) {
      throw new Error('TELEMETRY_SCHEMA_PROJECTION_FAILED');
    }
    return projected;
  }

  /**
   * Sends today's aggregate batch at most once per UTC day when opted in.
   * Returns `false` (and sends 0 bytes) whenever effective level is `off`,
   * already sent today, or running under test env without an injected fetch.
   */
  async flushIfDue(): Promise<boolean> {
    const effectiveLevel = this.getEffectiveLevel();
    if (effectiveLevel === 'off') {
      return false;
    }
    const utcDay = formatUtcDay(this.now());
    if (this.lastSentUtcDay === utcDay) {
      return false;
    }
    if (!isAllowedEndpoint(this.endpoint, this.allowLoopbackEndpoint)) {
      return false;
    }

    let payload: string;
    try {
      const batch = await this.buildBatch(effectiveLevel);
      payload = JSON.stringify(batch);
      if (Buffer.byteLength(payload, 'utf8') > TELEMETRY_MAX_PAYLOAD_BYTES) {
        return false;
      }
    } catch {
      return false;
    }

    // Re-check right before network egress in case user turned telemetry off during async build.
    if (this.getEffectiveLevel() === 'off') {
      return false;
    }

    const controller = new AbortController();
    this.inFlight = controller;
    const timer = setTimeout(() => controller.abort(), TELEMETRY_FLUSH_TIMEOUT_MS);
    timer.unref();
    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      });
      if (!response.ok) return false;
      // Only mark sent if telemetry was not turned off while the request was in flight.
      if (this.getEffectiveLevel() !== 'off') {
        this.lastSentUtcDay = utcDay;
        this.writeConfigToDisk();
      }
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      if (this.inFlight === controller) {
        this.inFlight = null;
      }
    }
  }

  /** Aborts any in-flight request and stops periodic timers on server shutdown. */
  close(): void {
    this.stopPeriodicFlush();
    this.abortInFlight();
  }

  private abortInFlight(): void {
    if (this.inFlight) {
      this.inFlight.abort();
      this.inFlight = null;
    }
  }

  private currentDailyId(utcDay: string): string {
    if (this.dailyToken && this.dailyToken.utcDay === utcDay) {
      return this.dailyToken.id;
    }
    const id = randomBytes(16).toString('hex');
    this.dailyToken = { utcDay, id };
    return id;
  }

  private async collectEnvironment(): Promise<TelemetryEnvironment> {
    let hw: TelemetryHardwareSnapshot = {};
    if (this.readHardware) {
      try {
        hw = await this.readHardware();
      } catch {
        hw = {};
      }
    }
    return {
      appVersion: this.appVersion,
      channel: this.channel,
      os: bucketOs(process.platform, os.release()),
      arch: bucketArch(process.arch),
      locale: this.locale,
      ramBucket: bucketRamBytes(os.totalmem()),
      gpuVendor: hw.gpuVendor ?? 'unknown',
      vramBucket: hw.vramBucket ?? 'unknown',
      cudaInstalled: hw.cudaInstalled ?? false,
    };
  }

  private readConfigFromDisk(): PersistedTelemetryConfig {
    try {
      if (!fs.existsSync(this.configFilePath)) {
        return { level: 'off' };
      }
      const parsed = JSON.parse(fs.readFileSync(this.configFilePath, 'utf8')) as {
        level?: unknown;
        lastSentUtcDay?: unknown;
      };
      const level = isTelemetryLevel(parsed.level) ? parsed.level : 'off';
      const lastSentUtcDay =
        typeof parsed.lastSentUtcDay === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(parsed.lastSentUtcDay)
          ? parsed.lastSentUtcDay
          : undefined;
      return lastSentUtcDay ? { level, lastSentUtcDay } : { level };
    } catch {
      return { level: 'off' };
    }
  }

  private writeConfigToDisk(): boolean {
    try {
      fs.mkdirSync(this.diagnosticsDir, { recursive: true });
      const data: PersistedTelemetryConfig = this.lastSentUtcDay
        ? { level: this.level, lastSentUtcDay: this.lastSentUtcDay }
        : { level: this.level };
      fs.writeFileSync(this.configFilePath, JSON.stringify(data, null, 2), 'utf8');
      return true;
    } catch {
      return false;
    }
  }
}

function aggregateRecordsIntoBatch(input: {
  readonly utcDay: string;
  readonly dailyId: string;
  readonly level: Exclude<TelemetryLevel, 'off'>;
  readonly env: TelemetryEnvironment;
  readonly records: readonly DiagnosticRecord[];
}): TelemetryBatch {
  const exports = { completed: 0, failed: 0, cancelled: 0 };
  const modelDownloads = {
    completed: 0,
    failed: 0,
    cancelled: 0,
    byModel: {} as Partial<Record<LocalModelId, number>>,
  };
  const agentTurns = {
    total: 0,
    byProvider: {} as Partial<Record<ProviderKind, number>>,
    byOrigin: { builtin: 0, mcp: 0 },
  };
  const proposals = { staged: 0, applied: 0, rejected: 0, stale: 0 };
  const toolCalls = { total: 0, failed: 0 };
  const errorsByCode: Partial<Record<KatorErrorCode, number>> = {};

  const exportDur = emptyHistogram();
  const turnDur = emptyHistogram();

  const incError = (code: KatorErrorCode | undefined) => {
    if (!code) return;
    errorsByCode[code] = (errorsByCode[code] ?? 0) + 1;
  };

  for (const record of input.records) {
    incError(record.errorCode);

    if (
      record.type === 'turn.completed' ||
      record.type === 'turn.failed' ||
      record.type === 'turn.cancelled'
    ) {
      agentTurns.total += 1;
      if (record.provider) {
        agentTurns.byProvider[record.provider] = (agentTurns.byProvider[record.provider] ?? 0) + 1;
      }
      if (record.durationMs !== undefined) {
        turnDur[bucketDurationMs(record.durationMs)] += 1;
      }
      continue;
    }

    if (record.type === 'tool.completed' || record.type === 'tool.failed') {
      toolCalls.total += 1;
      if (record.type === 'tool.failed') toolCalls.failed += 1;
      if (record.agentOrigin === 'builtin') agentTurns.byOrigin.builtin += 1;
      else if (record.agentOrigin === 'mcp') agentTurns.byOrigin.mcp += 1;
      continue;
    }

    if (record.type === 'proposal.committed') {
      if (record.outcome === 'staged') proposals.staged += 1;
      else if (record.outcome === 'applied') proposals.applied += 1;
      else if (record.outcome === 'rejected') proposals.rejected += 1;
      else if (record.outcome === 'stale') proposals.stale += 1;
      continue;
    }

    if (record.type === 'export.completed') {
      exports.completed += 1;
      if (record.durationMs !== undefined) exportDur[bucketDurationMs(record.durationMs)] += 1;
      continue;
    }
    if (record.type === 'export.failed') {
      exports.failed += 1;
      if (record.durationMs !== undefined) exportDur[bucketDurationMs(record.durationMs)] += 1;
      continue;
    }
    if (record.type === 'export.cancelled') {
      exports.cancelled += 1;
      if (record.durationMs !== undefined) exportDur[bucketDurationMs(record.durationMs)] += 1;
      continue;
    }

    if (record.type === 'local_ai.download.completed') {
      modelDownloads.completed += 1;
      if (record.modelId) {
        modelDownloads.byModel[record.modelId] = (modelDownloads.byModel[record.modelId] ?? 0) + 1;
      }
      continue;
    }
    if (record.type === 'local_ai.download.failed') {
      modelDownloads.failed += 1;
      if (record.modelId) {
        modelDownloads.byModel[record.modelId] = (modelDownloads.byModel[record.modelId] ?? 0) + 1;
      }
      continue;
    }
    if (record.type === 'local_ai.download.cancelled') {
      modelDownloads.cancelled += 1;
      if (record.modelId) {
        modelDownloads.byModel[record.modelId] = (modelDownloads.byModel[record.modelId] ?? 0) + 1;
      }
    }
  }

  return {
    schemaVersion: TELEMETRY_SCHEMA_VERSION,
    utcDay: input.utcDay,
    dailyId: input.dailyId,
    level: input.level,
    env: input.env,
    counts: {
      exports,
      modelDownloads,
      agentTurns,
      proposals,
      toolCalls,
      errorsByCode,
    },
    ...(input.level === 'full'
      ? {
          fullOnly: {
            crashes: [],
            durationBuckets: {
              exports: exportDur as TelemetryDurationHistogram,
              turns: turnDur as TelemetryDurationHistogram,
            },
          },
        }
      : {}),
  };
}
