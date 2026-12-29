import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_TELEMETRY_ENDPOINT,
  DEFAULT_TELEMETRY_LEVEL,
  TELEMETRY_DURATION_BUCKETS,
  TELEMETRY_LEVELS,
  TELEMETRY_LOCALES,
  TELEMETRY_MAX_PAYLOAD_BYTES,
  TELEMETRY_SCHEMA_VERSION,
  projectTelemetryBatch,
  type DiagnosticAspectBucket,
  type DiagnosticExportEncoder,
  type DiagnosticLocalTaskBackend,
  type DiagnosticLocalTaskErrorCode,
  type DiagnosticLocalTaskKind,
  type DiagnosticRecord,
  type DiagnosticResolutionBucket,
  type HardwareInfo,
  type KatorErrorCode,
  type LocalModelId,
  type ProviderKind,
  type TelemetryArchKind,
  type TelemetryBatch,
  type TelemetryChannel,
  type TelemetryCrashCode,
  type TelemetryDurationBucket,
  type TelemetryDurationHistogram,
  type TelemetryEnvLockReason,
  type TelemetryEnvironment,
  type TelemetryHardware,
  type TelemetryLevel,
  type TelemetryLocale,
  type TelemetryOsKind,
  type TelemetryRamBucket,
  type TelemetrySettingsResponse,
  type TelemetryStatusResponse,
} from '@kator/contracts';
import type { DiagnosticsStore } from '../diagnostics/diagnostics-store.js';
import { appVersion, isPackagedRuntime } from '../runtime-tools.js';
import { readCrashCountsForDay } from './crash-store.js';
import { graphicsGroups, hardwareDetails } from './telemetry-hardware.js';

const TELEMETRY_FLUSH_TIMEOUT_MS = 5_000;
/** Soon enough for a short session, late enough to undo a choice made by mistake. */
const TELEMETRY_FIRST_SEND_DELAY_MS = 60 * 1000;
const TELEMETRY_SEND_INTERVAL_MS = 60 * 60 * 1000;
/** The collector refuses days further back than this. */
const TELEMETRY_MAX_DAY_AGE = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A UTC day whose totals are not final yet, with the random ID of its row at the collector. */
interface TelemetryDay {
  readonly utcDay: string;
  readonly id: string;
  /** The level in use on that day. A later, higher level never adds detail to it. */
  readonly level: Exclude<TelemetryLevel, 'off'>;
}

interface PersistedTelemetryConfig {
  /** Absent until the user chooses; the default level then applies. */
  readonly level?: TelemetryLevel;
  /** The user has seen that telemetry is on by default. */
  readonly noticeShown?: boolean;
  /** Last resolved UI locale (`en` | `km`), persisted for restarts and previous-day flushes. */
  readonly locale?: TelemetryLocale;
  readonly lastSentUtcDay?: string;
  readonly days?: readonly TelemetryDay[];
}

export interface TelemetryHardwareSnapshot {
  /** Null when Kator could not read the computer. */
  readonly computer: HardwareInfo | null;
  readonly cudaInstalled: boolean;
}

export type TelemetryFetch = (
  input: string | URL,
  init?: RequestInit,
) => Promise<{ readonly ok: boolean; readonly status: number }>;

export interface TelemetryClientOptions {
  readonly diagnosticsDir: string;
  readonly diagnostics: DiagnosticsStore;
  readonly appVersion?: string;
  /** A function is asked for every batch, because the user can switch channel while Kator runs. */
  readonly channel?: TelemetryChannel | (() => TelemetryChannel);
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

export function isTelemetryLocale(value: unknown): value is TelemetryLocale {
  return typeof value === 'string' && (TELEMETRY_LOCALES as readonly string[]).includes(value);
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

/**
 * The update channel this app follows. The desktop app keeps the choice as a file in its state
 * folder (`uses_test_channel` in `updater.rs`).
 */
export function readTelemetryChannel(
  stateDir: string,
  packaged: boolean = isPackagedRuntime(),
  env: NodeJS.ProcessEnv = process.env,
): TelemetryChannel {
  if (!packaged) return 'source';
  return env['KATOR_UPDATE_CHANNEL'] === 'test' ||
    fs.existsSync(path.join(stateDir, 'updates', 'test-channel'))
    ? 'test'
    : 'stable';
}

function readAppVersion(): string {
  const version = appVersion();
  return /^[0-9]+\.[0-9]+\.[0-9]+/.test(version) ? version : '0.0.0';
}

function isTelemetryDay(value: unknown): value is TelemetryDay {
  const day = value as Partial<Record<keyof TelemetryDay, unknown>> | null;
  return (
    typeof day === 'object' &&
    day !== null &&
    typeof day.utcDay === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(day.utcDay) &&
    typeof day.id === 'string' &&
    /^[0-9a-f]{32}$/.test(day.id) &&
    (day.level === 'basic' || day.level === 'full')
  );
}

/**
 * Server-owned remote telemetry client (ADR-T01).
 *
 * `basic` by default, but nothing is sent until the editor has shown the first-run notice or the
 * user has chosen a level. A settings file that cannot be read means `off`. Sends the totals of the current UTC day soon after start and then
 * every hour while they change; the collector replaces the row of the same day and ID. The random
 * ID is new every UTC day. It is saved only while telemetry is on, so a restart updates the same
 * row, and it is deleted once the day's final totals are sent, after two days, or on `off`.
 * Sends zero requests when `off` or locked by env, and validates every batch through
 * `projectTelemetryBatch` fail-closed.
 */
export class TelemetryClient {
  private readonly diagnosticsDir: string;
  private readonly configFilePath: string;
  private readonly diagnostics: DiagnosticsStore;
  private readonly appVersion: string;
  private readonly readChannel: () => TelemetryChannel;
  private locale: TelemetryLocale;
  private chosenLocale: TelemetryLocale | null;
  private readonly endpoint: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => number;
  private readonly fetchImpl: TelemetryFetch;
  private readonly readHardware: (() => Promise<TelemetryHardwareSnapshot>) | undefined;
  private readonly allowLoopbackEndpoint: boolean;

  /** Null until the user chooses. */
  private chosenLevel: TelemetryLevel | null;
  private noticeShown: boolean;
  private lastSentUtcDay: string | null;
  private days: readonly TelemetryDay[];
  /** ID for a day that has not been sent yet, so the preview shows the ID a first send will use. */
  private nextId: { readonly utcDay: string; readonly id: string } | null = null;
  /** What each open day last sent, to skip a send that would change nothing. */
  private readonly sentPayloads = new Map<string, string>();
  private persisted = true;
  private flushing = false;
  private inFlight: AbortController | null = null;
  private periodicTimer: ReturnType<typeof setInterval> | null = null;
  private firstTimer: ReturnType<typeof setTimeout> | null = null;
  /** The user saw the notice or turned telemetry on less than the first-send delay ago. */
  private choiceIsNew = false;
  private closed = false;

  constructor(options: TelemetryClientOptions) {
    this.diagnosticsDir = options.diagnosticsDir;
    this.configFilePath = path.join(this.diagnosticsDir, 'telemetry.json');
    this.diagnostics = options.diagnostics;
    this.env = options.env ?? process.env;
    this.now = options.now ?? (() => Date.now());
    this.appVersion = options.appVersion ?? readAppVersion();
    const channel = options.channel ?? 'source';
    this.readChannel = typeof channel === 'function' ? channel : () => channel;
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
    this.chosenLevel = stored.level ?? null;
    this.noticeShown = stored.noticeShown ?? false;
    this.chosenLocale = stored.locale ?? null;
    this.locale =
      options.locale && isTelemetryLocale(options.locale)
        ? options.locale
        : (stored.locale ?? 'en');
    this.lastSentUtcDay = stored.lastSentUtcDay ?? null;
    this.days = stored.days ?? [];
    if (this.days.length > 0 && this.getEffectiveLevel() === 'off') {
      this.days = [];
      this.persisted = this.writeConfigToDisk();
    }
  }

  getLevel(): TelemetryLevel {
    return this.chosenLevel ?? DEFAULT_TELEMETRY_LEVEL;
  }

  /** Whether the editor still has to tell the user that telemetry is on by default. */
  isNoticePending(): boolean {
    this.readSharedConfig();
    return this.chosenLevel === null && resolveTelemetryEnvLock(this.env) === null;
  }

  /** The notice is on screen, so the default level may send after the usual first delay. */
  markNoticeShown(): void {
    if (!this.isNoticePending() || this.noticeShown) return;
    this.noticeShown = true;
    this.choiceIsNew = true;
    this.persisted = this.writeConfigToDisk();
    if (this.periodicTimer) this.scheduleFirstFlush();
  }

  getEffectiveLevel(): TelemetryLevel {
    if (resolveTelemetryEnvLock(this.env) !== null) return 'off';
    return this.getLevel();
  }

  /** Starts the send checks; each one does nothing while telemetry is off. */
  startPeriodicFlush(): void {
    this.stopPeriodicFlush();
    this.periodicTimer = setInterval(() => {
      void this.flushIfDue();
    }, TELEMETRY_SEND_INTERVAL_MS);
    this.periodicTimer.unref();
    this.scheduleFirstFlush();
  }

  stopPeriodicFlush(): void {
    if (this.periodicTimer) clearInterval(this.periodicTimer);
    if (this.firstTimer) clearTimeout(this.firstTimer);
    this.periodicTimer = null;
    this.firstTimer = null;
  }

  private scheduleFirstFlush(): void {
    if (this.firstTimer) clearTimeout(this.firstTimer);
    this.firstTimer = setTimeout(() => {
      this.firstTimer = null;
      this.choiceIsNew = false;
      void this.flushIfDue();
    }, TELEMETRY_FIRST_SEND_DELAY_MS);
    this.firstTimer.unref();
  }

  /**
   * Updates the resolved UI locale (`en` | `km`) strictly fail-closed and persists it locally
   * so restarts and previous-day flushes preserve the user's locale. Never sends network requests.
   */
  setLocale(locale: TelemetryLocale): {
    readonly locale: TelemetryLocale;
    readonly persisted: boolean;
  } {
    if (!isTelemetryLocale(locale)) {
      return { locale: this.locale, persisted: false };
    }
    // Writing the file must not undo a choice that another Kator saved.
    this.readSharedConfig();
    this.locale = locale;
    this.chosenLocale = locale;
    this.persisted = this.writeConfigToDisk();
    return { locale: this.locale, persisted: this.persisted };
  }

  /**
   * Persists the user's chosen level. Switching to `off` sends no opt-out ping,
   * immediately aborts any in-flight request, and discards every daily ID.
   */
  setLevel(level: TelemetryLevel): TelemetrySettingsResponse {
    this.chosenLevel = level;
    if (level === 'off') {
      this.abortInFlight();
      this.days = [];
      this.nextId = null;
      this.sentPayloads.clear();
    } else if (this.periodicTimer) {
      this.choiceIsNew = true;
      this.scheduleFirstFlush();
    }
    this.persisted = this.writeConfigToDisk();
    const lockedByEnv = resolveTelemetryEnvLock(this.env) !== null;
    return {
      level,
      effectiveLevel: this.getEffectiveLevel(),
      lockedByEnv,
      persisted: this.persisted,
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
      level: this.getLevel(),
      effectiveLevel,
      lockedByEnv,
      envReason,
      endpoint: this.endpoint,
      lastSentUtcDay: this.lastSentUtcDay,
      preview,
    };
  }

  /**
   * Builds the strict allowlisted batch of a UTC day, by default the current one.
   * Never mutates local projects, diagnostics, or recovery state.
   */
  async buildBatch(
    targetLevel: Exclude<TelemetryLevel, 'off'>,
    day: { readonly utcDay: string; readonly id: string } = this.currentDay(),
  ): Promise<TelemetryBatch> {
    const bundle = await this.diagnostics.exportBundle();
    const { env, hardware } = await this.collectEnvironment();
    const crashes =
      targetLevel === 'full' ? readCrashCountsForDay(this.diagnosticsDir, day.utcDay) : [];
    const batch = aggregateRecordsIntoBatch({
      utcDay: day.utcDay,
      dailyId: day.id,
      level: targetLevel,
      env,
      hardware,
      crashes,
      records: bundle.events.filter((record) => record.timestamp.startsWith(day.utcDay)),
    });

    const projected = projectTelemetryBatch(batch);
    if (!projected) {
      throw new Error('TELEMETRY_SCHEMA_PROJECTION_FAILED');
    }
    return projected;
  }

  /**
   * Sends the final totals of earlier days that are still open, then the totals of today when they
   * changed. Returns whether anything was sent; sends 0 bytes while the effective level is `off`
   * and before the user has seen the notice or chosen a level.
   */
  async flushIfDue(): Promise<boolean> {
    if (this.flushing) return false;
    this.flushing = true;
    try {
      this.readSharedConfig();
      const effectiveLevel = this.getEffectiveLevel();
      if (effectiveLevel === 'off') return false;
      if (this.chosenLevel === null && !this.noticeShown) return false;
      const now = this.now();
      const today = formatUtcDay(now);
      const oldest = formatUtcDay(now - TELEMETRY_MAX_DAY_AGE * DAY_MS);
      const open = this.days.filter((day) => day.utcDay >= oldest && day.utcDay <= today);
      const current = open.find((day) => day.utcDay === today);
      const next = [...open.filter((day) => day !== current)];
      // Without its ID, a day that was already sent would be counted twice. This is the case after
      // telemetry was turned off and on again.
      if (current || this.lastSentUtcDay !== today) {
        next.push({ ...(current ?? this.currentDay()), level: effectiveLevel });
      }
      this.days = next;
      this.persisted = this.writeConfigToDisk();

      let sent = false;
      for (const day of next) {
        const level = effectiveLevel === 'basic' ? 'basic' : day.level;
        const result = await this.sendDay(day, level);
        if (result === 'failed' || !this.days.includes(day)) continue;
        if (result === 'sent') sent = true;
        if (day.utcDay === today) {
          this.lastSentUtcDay = today;
        } else {
          this.days = this.days.filter((item) => item !== day);
          this.sentPayloads.delete(day.id);
        }
        this.persisted = this.writeConfigToDisk();
      }
      return sent;
    } finally {
      this.flushing = false;
    }
  }

  private async sendDay(
    day: TelemetryDay,
    level: Exclude<TelemetryLevel, 'off'>,
  ): Promise<'sent' | 'unchanged' | 'failed'> {
    if (!isAllowedEndpoint(this.endpoint, this.allowLoopbackEndpoint)) return 'failed';
    let payload: string;
    try {
      payload = JSON.stringify(await this.buildBatch(level, day));
    } catch {
      return 'failed';
    }
    if (Buffer.byteLength(payload, 'utf8') > TELEMETRY_MAX_PAYLOAD_BYTES) return 'failed';
    if (this.sentPayloads.get(day.id) === payload) return 'unchanged';
    // Telemetry may have been turned off, which drops the day, while the batch was built.
    if (this.closed || this.getEffectiveLevel() === 'off' || !this.days.includes(day)) {
      return 'failed';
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
      if (!response.ok) return 'failed';
      if (this.days.includes(day)) this.sentPayloads.set(day.id, payload);
      return 'sent';
    } catch {
      return 'failed';
    } finally {
      clearTimeout(timer);
      if (this.inFlight === controller) {
        this.inFlight = null;
      }
    }
  }

  /**
   * Attempts a bounded flush on graceful shutdown so short sessions do not lose dirty daily
   * totals. Resolves immediately with `false` when telemetry is off, env-locked, or waiting for
   * the first-run notice, and while a new choice or an unanswered notice still has its first-send
   * delay, so quitting right after the notice sends nothing. Never throws or blocks shutdown past `timeoutMs`.
   */
  async flushBeforeClose(timeoutMs = 1_500): Promise<boolean> {
    try {
      this.readSharedConfig();
      if (this.getEffectiveLevel() === 'off') return false;
      if (resolveTelemetryEnvLock(this.env) !== null) return false;
      if (this.chosenLevel === null && !this.noticeShown) return false;
      if (this.firstTimer && (this.choiceIsNew || this.chosenLevel === null)) return false;
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return false;

      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          this.flushIfDue(),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => {
              this.closed = true;
              this.abortInFlight();
              resolve(false);
            }, timeoutMs);
            timer.unref();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch {
      return false;
    }
  }

  /** Aborts any in-flight request and stops periodic timers on server shutdown. */
  close(): void {
    this.closed = true;
    this.stopPeriodicFlush();
    this.abortInFlight();
  }

  private abortInFlight(): void {
    if (this.inFlight) {
      this.inFlight.abort();
      this.inFlight = null;
    }
  }

  private currentDay(): { readonly utcDay: string; readonly id: string } {
    const utcDay = formatUtcDay(this.now());
    const open = this.days.find((day) => day.utcDay === utcDay);
    if (open) return open;
    if (this.nextId?.utcDay !== utcDay) {
      this.nextId = { utcDay, id: randomBytes(16).toString('hex') };
    }
    return this.nextId;
  }

  /**
   * Another Kator on this computer may have changed the level or started the day. The file is not
   * trusted when this process could not save its own choice to it.
   */
  private readSharedConfig(): void {
    if (!this.persisted) return;
    const stored = this.readConfigFromDisk();
    this.chosenLevel = stored.level ?? null;
    this.noticeShown = stored.noticeShown ?? false;
    if (stored.locale) {
      this.chosenLocale = stored.locale;
      this.locale = stored.locale;
    }
    this.lastSentUtcDay = stored.lastSentUtcDay ?? null;
    this.days = stored.days ?? [];
  }

  private async collectEnvironment(): Promise<{
    readonly env: TelemetryEnvironment;
    readonly hardware: TelemetryHardware | null;
  }> {
    let snapshot: TelemetryHardwareSnapshot = { computer: null, cudaInstalled: false };
    try {
      snapshot = (await this.readHardware?.()) ?? snapshot;
    } catch {
      // The batch says that the hardware is unknown.
    }
    const { computer } = snapshot;
    const env: TelemetryEnvironment = {
      appVersion: this.appVersion,
      channel: this.readChannel(),
      os: bucketOs(process.platform, os.release()),
      arch: bucketArch(process.arch),
      locale: this.locale,
      ramBucket: bucketRamBytes(os.totalmem()),
      ...graphicsGroups(computer?.graphics ?? null),
      cudaInstalled: snapshot.cudaInstalled,
    };
    return { env, hardware: computer ? hardwareDetails(computer) : null };
  }

  private readConfigFromDisk(): PersistedTelemetryConfig {
    try {
      if (!fs.existsSync(this.configFilePath)) {
        return {};
      }
      const parsed = JSON.parse(fs.readFileSync(this.configFilePath, 'utf8')) as {
        level?: unknown;
        noticeShown?: unknown;
        locale?: unknown;
        lastSentUtcDay?: unknown;
        days?: unknown;
      };
      const level = isTelemetryLevel(parsed.level)
        ? parsed.level
        : parsed.level === undefined
          ? undefined
          : 'off';
      const locale = isTelemetryLocale(parsed.locale) ? parsed.locale : undefined;
      const lastSentUtcDay =
        typeof parsed.lastSentUtcDay === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(parsed.lastSentUtcDay)
          ? parsed.lastSentUtcDay
          : undefined;
      const days = Array.isArray(parsed.days) ? parsed.days.filter(isTelemetryDay) : [];
      return {
        days,
        noticeShown: parsed.noticeShown === true,
        ...(level ? { level } : {}),
        ...(locale ? { locale } : {}),
        ...(lastSentUtcDay ? { lastSentUtcDay } : {}),
      };
    } catch {
      return { level: 'off' };
    }
  }

  private writeConfigToDisk(): boolean {
    try {
      fs.mkdirSync(this.diagnosticsDir, { recursive: true });
      const data: PersistedTelemetryConfig = {
        ...(this.chosenLevel ? { level: this.chosenLevel } : {}),
        ...(this.noticeShown ? { noticeShown: true } : {}),
        ...(this.chosenLocale ? { locale: this.chosenLocale } : {}),
        ...(this.lastSentUtcDay ? { lastSentUtcDay: this.lastSentUtcDay } : {}),
        ...(this.days.length > 0 ? { days: this.days } : {}),
      };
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
  readonly hardware: TelemetryHardware | null;
  readonly crashes: readonly { readonly code: TelemetryCrashCode; readonly count: number }[];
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
  const localAiTasks = {
    completed: 0,
    failed: 0,
    cancelled: 0,
    byKind: {} as Partial<Record<DiagnosticLocalTaskKind, number>>,
    byBackend: {} as Partial<Record<DiagnosticLocalTaskBackend, number>>,
    errorsByCode: {} as Partial<Record<DiagnosticLocalTaskErrorCode, number>>,
  };
  let hasExportBreakdown = false;
  const exportBreakdown = {
    byEncoder: {} as Partial<Record<DiagnosticExportEncoder, number>>,
    byResolution: {} as Partial<Record<DiagnosticResolutionBucket, number>>,
    byAspect: {} as Partial<Record<DiagnosticAspectBucket, number>>,
    splitCount: 0,
    captionedCount: 0,
    loudnessWarningCount: 0,
  };

  const exportDur = emptyHistogram();
  const turnDur = emptyHistogram();

  const incError = (code: KatorErrorCode | undefined) => {
    if (!code) return;
    errorsByCode[code] = (errorsByCode[code] ?? 0) + 1;
  };

  const recordExportBreakdown = (record: DiagnosticRecord) => {
    if (record.exportEncoder) {
      exportBreakdown.byEncoder[record.exportEncoder] =
        (exportBreakdown.byEncoder[record.exportEncoder] ?? 0) + 1;
      hasExportBreakdown = true;
    }
    if (record.exportResolutionBucket) {
      exportBreakdown.byResolution[record.exportResolutionBucket] =
        (exportBreakdown.byResolution[record.exportResolutionBucket] ?? 0) + 1;
      hasExportBreakdown = true;
    }
    if (record.exportAspectBucket) {
      exportBreakdown.byAspect[record.exportAspectBucket] =
        (exportBreakdown.byAspect[record.exportAspectBucket] ?? 0) + 1;
      hasExportBreakdown = true;
    }
    if (record.exportSplit) {
      exportBreakdown.splitCount += 1;
      hasExportBreakdown = true;
    }
    if (record.exportHasCaptions) {
      exportBreakdown.captionedCount += 1;
      hasExportBreakdown = true;
    }
    if (record.exportLoudnessWarning) {
      exportBreakdown.loudnessWarningCount += 1;
      hasExportBreakdown = true;
    }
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
      recordExportBreakdown(record);
      if (record.durationMs !== undefined) exportDur[bucketDurationMs(record.durationMs)] += 1;
      continue;
    }
    if (record.type === 'export.failed') {
      exports.failed += 1;
      recordExportBreakdown(record);
      if (record.durationMs !== undefined) exportDur[bucketDurationMs(record.durationMs)] += 1;
      continue;
    }
    if (record.type === 'export.cancelled') {
      exports.cancelled += 1;
      recordExportBreakdown(record);
      if (record.durationMs !== undefined) exportDur[bucketDurationMs(record.durationMs)] += 1;
      continue;
    }

    if (
      record.type === 'local_ai.task.completed' ||
      record.type === 'local_ai.task.failed' ||
      record.type === 'local_ai.task.cancelled'
    ) {
      if (record.type === 'local_ai.task.completed') localAiTasks.completed += 1;
      else if (record.type === 'local_ai.task.failed') localAiTasks.failed += 1;
      else localAiTasks.cancelled += 1;
      if (record.taskKind) {
        localAiTasks.byKind[record.taskKind] = (localAiTasks.byKind[record.taskKind] ?? 0) + 1;
      }
      if (record.backend) {
        localAiTasks.byBackend[record.backend] = (localAiTasks.byBackend[record.backend] ?? 0) + 1;
      }
      if (record.localTaskErrorCode) {
        localAiTasks.errorsByCode[record.localTaskErrorCode] =
          (localAiTasks.errorsByCode[record.localTaskErrorCode] ?? 0) + 1;
      }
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

  const hasLocalAiTasks = localAiTasks.completed + localAiTasks.failed + localAiTasks.cancelled > 0;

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
      ...(hasLocalAiTasks ? { localAiTasks } : {}),
      ...(hasExportBreakdown ? { exportBreakdown } : {}),
    },
    ...(input.level === 'full'
      ? {
          fullOnly: {
            crashes: [...input.crashes],
            durationBuckets: {
              exports: exportDur as TelemetryDurationHistogram,
              turns: turnDur as TelemetryDurationHistogram,
            },
            ...(input.hardware ? { hardware: input.hardware } : {}),
          },
        }
      : {}),
  };
}
