import fs from 'node:fs';
import path from 'node:path';
import {
  DIAGNOSTIC_ALLOWED_TOOL_NAMES,
  DIAGNOSTIC_BUNDLE_SCHEMA_VERSION,
  DIAGNOSTIC_EVENT_TYPES,
  DIAGNOSTIC_MAX_RETENTION_DAYS,
  DIAGNOSTIC_MAX_STORAGE_BYTES,
  DIAGNOSTIC_OUTCOMES,
  KATOR_ERROR_CODES,
  type DiagnosticAllowedToolName,
  type DiagnosticBundle,
  type DiagnosticCostProvenance,
  type DiagnosticEventType,
  type DiagnosticMetricsSummary,
  type DiagnosticOutcome,
  type DiagnosticRecord,
  type DiagnosticUsageSummary,
  type KatorErrorCode,
  type ProviderKind,
} from '@kator/contracts';

const ALLOWED_PROVIDERS = new Set<ProviderKind>(['codex', 'claude', 'mock']);
const ALLOWED_EVENT_TYPES = new Set<DiagnosticEventType>(DIAGNOSTIC_EVENT_TYPES);
const ALLOWED_OUTCOMES = new Set<DiagnosticOutcome>(DIAGNOSTIC_OUTCOMES);
const ALLOWED_TOOL_NAMES = new Set<DiagnosticAllowedToolName>(DIAGNOSTIC_ALLOWED_TOOL_NAMES);
const ALLOWED_ERROR_CODES = new Set<KatorErrorCode>(KATOR_ERROR_CODES);

const ALLOWED_RECORD_KEYS = new Set<string>([
  'seq',
  'timestamp',
  'type',
  'provider',
  'toolName',
  'outcome',
  'errorCode',
  'durationMs',
  'repairAttempted',
  'repairSucceeded',
  'repairCount',
  'contactSheetCount',
  'contactSheetBytes',
  'usage',
]);

const ALLOWED_USAGE_KEYS = new Set<string>([
  'available',
  'inputTokens',
  'outputTokens',
  'estimatedCostUsd',
  'costProvenance',
  'isResumedTurn',
]);

const STRICT_ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const MAX_PENDING_QUEUE = 256;
const PRUNE_CHECK_INTERVAL = 100;

export interface DiagnosticEventInput {
  readonly timestamp?: string;
  readonly type: DiagnosticEventType;
  readonly provider?: ProviderKind;
  readonly toolName?: DiagnosticAllowedToolName;
  readonly outcome?: DiagnosticOutcome;
  readonly errorCode?: KatorErrorCode;
  readonly durationMs?: number;
  readonly repairAttempted?: boolean;
  readonly repairSucceeded?: boolean;
  readonly repairCount?: number;
  readonly contactSheetCount?: number;
  readonly contactSheetBytes?: number;
  readonly usage?: DiagnosticUsageSummary;
}

export interface DiagnosticsStoreOptions {
  readonly diagnosticsDir: string;
  readonly maxRetentionDays?: number;
  readonly maxStorageBytes?: number;
  readonly now?: () => number;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isNonNegativeFiniteOrNull(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}

function normalizeStrictIsoTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 32 || !STRICT_ISO_UTC_RE.test(value)) {
    return null;
  }
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    return null;
  }
  return new Date(ms).toISOString();
}

function projectUsage(raw: unknown): DiagnosticUsageSummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_USAGE_KEYS.has(key)) {
      return null;
    }
  }
  if (
    typeof obj['available'] !== 'boolean' ||
    !isNonNegativeFiniteOrNull(obj['inputTokens']) ||
    !isNonNegativeFiniteOrNull(obj['outputTokens']) ||
    !isNonNegativeFiniteOrNull(obj['estimatedCostUsd']) ||
    (obj['costProvenance'] !== 'provider_reported' && obj['costProvenance'] !== 'unavailable') ||
    typeof obj['isResumedTurn'] !== 'boolean'
  ) {
    return null;
  }
  const estimatedCostUsd =
    obj['costProvenance'] === 'provider_reported' ? obj['estimatedCostUsd'] : null;
  return {
    available: obj['available'],
    inputTokens: obj['available'] ? obj['inputTokens'] : null,
    outputTokens: obj['available'] ? obj['outputTokens'] : null,
    estimatedCostUsd: obj['available'] ? estimatedCostUsd : null,
    costProvenance:
      obj['available'] && estimatedCostUsd !== null ? 'provider_reported' : 'unavailable',
    isResumedTurn: obj['isResumedTurn'],
  };
}

/**
 * Strictly projects an input onto the closed, allowlisted DiagnosticRecord schema.
 * Normalizes timestamps to canonical ISO-8601 UTC and rejects unknown keys or invalid values.
 */
export function projectDiagnosticRecord(
  raw: unknown,
  fallbackSeq: number,
  fallbackTimestamp: string,
): DiagnosticRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_RECORD_KEYS.has(key)) {
      return null;
    }
  }

  const type = obj['type'];
  if (typeof type !== 'string' || !ALLOWED_EVENT_TYPES.has(type as DiagnosticEventType)) {
    return null;
  }

  const timestamp =
    obj['timestamp'] === undefined
      ? normalizeStrictIsoTimestamp(fallbackTimestamp)
      : normalizeStrictIsoTimestamp(obj['timestamp']);
  if (!timestamp) {
    return null;
  }

  const seq = obj['seq'] === undefined ? fallbackSeq : obj['seq'];
  if (!isNonNegativeInt(seq)) {
    return null;
  }

  const record: {
    seq: number;
    timestamp: string;
    type: DiagnosticEventType;
    provider?: ProviderKind;
    toolName?: DiagnosticAllowedToolName;
    outcome?: DiagnosticOutcome;
    errorCode?: KatorErrorCode;
    durationMs?: number;
    repairAttempted?: boolean;
    repairSucceeded?: boolean;
    repairCount?: number;
    contactSheetCount?: number;
    contactSheetBytes?: number;
    usage?: DiagnosticUsageSummary;
  } = {
    seq,
    timestamp,
    type: type as DiagnosticEventType,
  };

  if (obj['provider'] !== undefined) {
    if (
      typeof obj['provider'] !== 'string' ||
      !ALLOWED_PROVIDERS.has(obj['provider'] as ProviderKind)
    ) {
      return null;
    }
    record.provider = obj['provider'] as ProviderKind;
  }

  if (obj['toolName'] !== undefined) {
    if (
      typeof obj['toolName'] !== 'string' ||
      !ALLOWED_TOOL_NAMES.has(obj['toolName'] as DiagnosticAllowedToolName)
    ) {
      return null;
    }
    record.toolName = obj['toolName'] as DiagnosticAllowedToolName;
  }

  if (obj['outcome'] !== undefined) {
    if (
      typeof obj['outcome'] !== 'string' ||
      !ALLOWED_OUTCOMES.has(obj['outcome'] as DiagnosticOutcome)
    ) {
      return null;
    }
    record.outcome = obj['outcome'] as DiagnosticOutcome;
  }

  if (obj['errorCode'] !== undefined) {
    if (
      typeof obj['errorCode'] !== 'string' ||
      !ALLOWED_ERROR_CODES.has(obj['errorCode'] as KatorErrorCode)
    ) {
      return null;
    }
    record.errorCode = obj['errorCode'] as KatorErrorCode;
  }

  if (obj['durationMs'] !== undefined) {
    if (!isNonNegativeInt(obj['durationMs'])) return null;
    record.durationMs = obj['durationMs'];
  }
  if (obj['repairAttempted'] !== undefined) {
    if (typeof obj['repairAttempted'] !== 'boolean') return null;
    record.repairAttempted = obj['repairAttempted'];
  }
  if (obj['repairSucceeded'] !== undefined) {
    if (typeof obj['repairSucceeded'] !== 'boolean') return null;
    record.repairSucceeded = obj['repairSucceeded'];
  }
  if (obj['repairCount'] !== undefined) {
    if (!isNonNegativeInt(obj['repairCount'])) return null;
    record.repairCount = obj['repairCount'];
  }
  if (obj['contactSheetCount'] !== undefined) {
    if (!isNonNegativeInt(obj['contactSheetCount'])) return null;
    record.contactSheetCount = obj['contactSheetCount'];
  }
  if (obj['contactSheetBytes'] !== undefined) {
    if (!isNonNegativeInt(obj['contactSheetBytes'])) return null;
    record.contactSheetBytes = obj['contactSheetBytes'];
  }
  if (obj['usage'] !== undefined) {
    const usage = projectUsage(obj['usage']);
    if (!usage) return null;
    record.usage = usage;
  }

  return record;
}

export function summarizeDiagnosticRecords(
  records: readonly DiagnosticRecord[],
): DiagnosticMetricsSummary {
  let turnCount = 0;
  let totalTurnElapsedMs = 0;
  let toolAttempts = 0;
  let toolSuccesses = 0;
  let toolFailures = 0;
  let repairAttempts = 0;
  let repairSuccesses = 0;
  let proposalsStaged = 0;
  let proposalsApplied = 0;
  let proposalsRejected = 0;
  let proposalsStale = 0;
  let contactSheetCount = 0;
  let contactSheetBytes = 0;

  let providerTokensAvailable = false;
  let inputTokensSum = 0;
  let hasInputTokens = false;
  let outputTokensSum = 0;
  let hasOutputTokens = false;
  let estimatedCostSum = 0;
  let hasEstimatedCost = false;

  for (const record of records) {
    if (
      record.type === 'turn.completed' ||
      record.type === 'turn.failed' ||
      record.type === 'turn.cancelled'
    ) {
      turnCount += 1;
      if (record.durationMs !== undefined) {
        totalTurnElapsedMs += record.durationMs;
      }
      if (record.usage?.available) {
        if (record.usage.inputTokens !== null) {
          providerTokensAvailable = true;
          hasInputTokens = true;
          inputTokensSum += record.usage.inputTokens;
        }
        if (record.usage.outputTokens !== null) {
          providerTokensAvailable = true;
          hasOutputTokens = true;
          outputTokensSum += record.usage.outputTokens;
        }
        if (
          record.usage.costProvenance === 'provider_reported' &&
          record.usage.estimatedCostUsd !== null
        ) {
          hasEstimatedCost = true;
          estimatedCostSum += record.usage.estimatedCostUsd;
        }
      }
      continue;
    }

    if (record.type === 'tool.completed') {
      toolAttempts += 1;
      toolSuccesses += 1;
      continue;
    }

    if (record.type === 'tool.failed') {
      toolAttempts += 1;
      toolFailures += 1;
      continue;
    }

    if (record.type === 'contact_sheet.served') {
      contactSheetCount += record.contactSheetCount ?? 0;
      contactSheetBytes += record.contactSheetBytes ?? 0;
      continue;
    }

    if (record.type === 'rough_cut.assembled') {
      if (record.repairAttempted) {
        repairAttempts += 1;
        if (record.repairSucceeded) {
          repairSuccesses += 1;
        }
      }
      continue;
    }

    if (record.type === 'proposal.committed') {
      if (record.outcome === 'staged') proposalsStaged += 1;
      else if (record.outcome === 'applied') proposalsApplied += 1;
      else if (record.outcome === 'rejected') proposalsRejected += 1;
      else if (record.outcome === 'stale') proposalsStale += 1;
    }
  }

  const resolvedProposals = proposalsApplied + proposalsRejected;
  const costProvenance: DiagnosticCostProvenance = hasEstimatedCost
    ? 'provider_reported'
    : 'unavailable';

  return {
    turnCount,
    totalTurnElapsedMs,
    toolAttempts,
    toolSuccesses,
    toolFailures,
    repairAttempts,
    repairSuccesses,
    repairSuccessRate: repairAttempts > 0 ? repairSuccesses / repairAttempts : null,
    proposalsStaged,
    proposalsApplied,
    proposalsRejected,
    proposalsStale,
    proposalAcceptanceRate: resolvedProposals > 0 ? proposalsApplied / resolvedProposals : null,
    contactSheetCount,
    contactSheetBytes,
    providerTokensAvailable,
    inputTokens: hasInputTokens ? inputTokensSum : null,
    outputTokens: hasOutputTokens ? outputTokensSum : null,
    estimatedCostUsd: hasEstimatedCost ? Number(estimatedCostSum.toFixed(6)) : null,
    costProvenance,
  };
}

/**
 * Server-owned, bounded append-based local diagnostic store kept separate from
 * project and recovery state. Writes are queued and flushed asynchronously so
 * diagnostics never block editing, approval, export, or recovery.
 */
export class DiagnosticsStore {
  private readonly diagnosticsDir: string;
  private readonly eventsFilePath: string;
  private readonly configFilePath: string;
  private readonly maxRetentionDays: number;
  private readonly maxRetentionMs: number;
  private readonly maxStorageBytes: number;
  private readonly now: () => number;
  private enabled: boolean;
  private nextSeq = 1;
  private droppedMalformedCount = 0;
  private droppedBackpressureCount = 0;
  private writeErrorCount = 0;
  private estimatedDiskBytes = 0;
  private writesSincePrune = 0;
  private readonly pendingLines: string[] = [];
  private flushScheduled = false;
  private flushChain: Promise<void> = Promise.resolve();

  constructor(options: DiagnosticsStoreOptions) {
    this.diagnosticsDir = options.diagnosticsDir;
    this.eventsFilePath = path.join(this.diagnosticsDir, 'events.ndjson');
    this.configFilePath = path.join(this.diagnosticsDir, 'config.json');
    this.maxRetentionDays = options.maxRetentionDays ?? DIAGNOSTIC_MAX_RETENTION_DAYS;
    this.maxRetentionMs = this.maxRetentionDays * 24 * 60 * 60 * 1000;
    this.maxStorageBytes = options.maxStorageBytes ?? DIAGNOSTIC_MAX_STORAGE_BYTES;
    this.now = options.now ?? (() => Date.now());
    this.enabled = this.readEnabledFromDisk();
    this.estimatedDiskBytes = this.measureDiskBytes();
    const existing = this.readAndPruneIfNeeded(false);
    if (existing.records.length > 0) {
      this.nextSeq = existing.records[existing.records.length - 1]!.seq + 1;
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): { readonly enabled: boolean; readonly persisted: boolean } {
    this.enabled = enabled;
    try {
      fs.mkdirSync(this.diagnosticsDir, { recursive: true });
      fs.writeFileSync(this.configFilePath, JSON.stringify({ enabled }, null, 2), 'utf8');
      return { enabled: this.enabled, persisted: true };
    } catch {
      this.writeErrorCount += 1;
      return { enabled: this.enabled, persisted: false };
    }
  }

  /**
   * Projects and enqueues a diagnostic event for bounded async append.
   * Never throws, and never performs blocking whole-log rewrites in the caller's path.
   */
  record(input: DiagnosticEventInput): DiagnosticRecord | null {
    try {
      if (!this.enabled) {
        return null;
      }
      const nowMs = this.now();
      const serverTimestamp = new Date(nowMs).toISOString();
      const projected = projectDiagnosticRecord(
        {
          ...input,
          timestamp: input.timestamp ?? serverTimestamp,
        },
        this.nextSeq,
        serverTimestamp,
      );
      if (!projected) {
        this.droppedMalformedCount += 1;
        return null;
      }

      const line = `${JSON.stringify(projected)}\n`;
      if (Buffer.byteLength(line, 'utf8') > this.maxStorageBytes) {
        this.writeErrorCount += 1;
        return null;
      }

      if (this.pendingLines.length >= MAX_PENDING_QUEUE) {
        this.droppedBackpressureCount += 1;
        return null;
      }

      this.nextSeq = Math.max(this.nextSeq + 1, projected.seq + 1);
      this.pendingLines.push(line);
      this.scheduleFlush();
      return projected;
    } catch {
      this.droppedMalformedCount += 1;
      return null;
    }
  }

  /** Awaits completion of all queued diagnostic writes and any triggered pruning. */
  async flush(): Promise<void> {
    this.scheduleFlush();
    await this.flushChain;
  }

  clear(): { readonly cleared: boolean; readonly error?: string } {
    this.pendingLines.length = 0;
    this.droppedMalformedCount = 0;
    this.droppedBackpressureCount = 0;
    this.writeErrorCount = 0;
    this.nextSeq = 1;
    this.estimatedDiskBytes = 0;
    this.writesSincePrune = 0;
    try {
      if (fs.existsSync(this.eventsFilePath)) {
        fs.rmSync(this.eventsFilePath, { force: true });
      }
      if (fs.existsSync(this.eventsFilePath)) {
        this.writeErrorCount += 1;
        return { cleared: false, error: 'CLEAR_FAILED' };
      }
      return { cleared: true };
    } catch {
      this.writeErrorCount += 1;
      return { cleared: false, error: 'CLEAR_FAILED' };
    }
  }

  exportBundle(): DiagnosticBundle {
    const nowMs = this.now();
    // Flush any queued in-memory lines synchronously only on explicit export, then
    // physically prune expired/corrupt lines on disk so retention is actually enforced.
    this.drainPendingSync();
    const { records, exportedBytes } = this.readAndPruneIfNeeded(true, nowMs);
    const diskStorageBytes = this.measureDiskBytes();
    this.estimatedDiskBytes = diskStorageBytes;
    return {
      schemaVersion: DIAGNOSTIC_BUNDLE_SCHEMA_VERSION,
      generatedAt: new Date(nowMs).toISOString(),
      enabled: this.enabled,
      retentionPolicy: {
        maxDays: this.maxRetentionDays,
        maxBytes: this.maxStorageBytes,
      },
      diskStorageBytes,
      exportedBytes,
      droppedMalformedCount: this.droppedMalformedCount,
      droppedBackpressureCount: this.droppedBackpressureCount,
      writeErrorCount: this.writeErrorCount,
      summary: summarizeDiagnosticRecords(records),
      events: records,
    };
  }

  private scheduleFlush(): void {
    if (this.flushScheduled || this.pendingLines.length === 0) {
      return;
    }
    this.flushScheduled = true;
    this.flushChain = this.flushChain.then(async () => {
      this.flushScheduled = false;
      await this.flushQueueAsync();
    });
  }

  private async flushQueueAsync(): Promise<void> {
    if (this.pendingLines.length === 0) {
      return;
    }
    const batch = this.pendingLines.splice(0, this.pendingLines.length);
    const chunk = batch.join('');
    const chunkBytes = Buffer.byteLength(chunk, 'utf8');
    try {
      await fs.promises.mkdir(this.diagnosticsDir, { recursive: true });
      await fs.promises.appendFile(this.eventsFilePath, chunk, 'utf8');
      this.estimatedDiskBytes += chunkBytes;
      this.writesSincePrune += batch.length;
      if (
        this.estimatedDiskBytes > this.maxStorageBytes ||
        this.writesSincePrune >= PRUNE_CHECK_INTERVAL
      ) {
        await this.pruneAsync();
      }
    } catch {
      this.writeErrorCount += 1;
    }
  }

  private drainPendingSync(): void {
    if (this.pendingLines.length === 0) {
      return;
    }
    const batch = this.pendingLines.splice(0, this.pendingLines.length);
    const chunk = batch.join('');
    try {
      fs.mkdirSync(this.diagnosticsDir, { recursive: true });
      fs.appendFileSync(this.eventsFilePath, chunk, 'utf8');
      this.estimatedDiskBytes += Buffer.byteLength(chunk, 'utf8');
    } catch {
      this.writeErrorCount += 1;
    }
  }

  private async pruneAsync(): Promise<void> {
    this.writesSincePrune = 0;
    const nowMs = this.now();
    try {
      if (!fs.existsSync(this.eventsFilePath)) {
        this.estimatedDiskBytes = 0;
        return;
      }
      const raw = await fs.promises.readFile(this.eventsFilePath, 'utf8');
      const { bounded, hadChanges } = this.parseAndBound(raw, nowMs);
      if (!hadChanges) {
        return;
      }
      const serialized = this.serializeNdjson(bounded);
      const tmpPath = `${this.eventsFilePath}.tmp`;
      await fs.promises.writeFile(tmpPath, serialized, 'utf8');
      await fs.promises.rename(tmpPath, this.eventsFilePath);
      this.estimatedDiskBytes = Buffer.byteLength(serialized, 'utf8');
    } catch {
      this.writeErrorCount += 1;
    }
  }

  private readEnabledFromDisk(): boolean {
    try {
      if (!fs.existsSync(this.configFilePath)) {
        return true;
      }
      const parsed = JSON.parse(fs.readFileSync(this.configFilePath, 'utf8')) as {
        enabled?: unknown;
      };
      return typeof parsed.enabled === 'boolean' ? parsed.enabled : true;
    } catch {
      return true;
    }
  }

  private measureDiskBytes(): number {
    try {
      return fs.existsSync(this.eventsFilePath) ? fs.statSync(this.eventsFilePath).size : 0;
    } catch {
      return 0;
    }
  }

  private readAndPruneIfNeeded(
    writeBackOnPrune: boolean,
    nowMs = this.now(),
  ): {
    records: DiagnosticRecord[];
    exportedBytes: number;
  } {
    try {
      if (!fs.existsSync(this.eventsFilePath)) {
        return { records: [], exportedBytes: 0 };
      }
      const raw = fs.readFileSync(this.eventsFilePath, 'utf8');
      const { bounded, hadChanges } = this.parseAndBound(raw, nowMs);
      const serialized = this.serializeNdjson(bounded);
      if (writeBackOnPrune && hadChanges) {
        try {
          const tmpPath = `${this.eventsFilePath}.tmp`;
          fs.writeFileSync(tmpPath, serialized, 'utf8');
          fs.renameSync(tmpPath, this.eventsFilePath);
          this.writesSincePrune = 0;
        } catch {
          this.writeErrorCount += 1;
        }
      }
      return {
        records: bounded,
        exportedBytes: Buffer.byteLength(serialized, 'utf8'),
      };
    } catch {
      return { records: [], exportedBytes: 0 };
    }
  }

  private parseAndBound(
    raw: string,
    nowMs: number,
  ): { bounded: DiagnosticRecord[]; hadChanges: boolean } {
    const lines = raw.split('\n').filter((line) => line.trim().length > 0);
    const parsed: DiagnosticRecord[] = [];
    let droppedOnRead = false;
    for (let i = 0; i < lines.length; i += 1) {
      try {
        const item = JSON.parse(lines[i]!) as unknown;
        const projected = projectDiagnosticRecord(item, i + 1, new Date(nowMs).toISOString());
        if (projected) {
          parsed.push(projected);
        } else {
          this.droppedMalformedCount += 1;
          droppedOnRead = true;
        }
      } catch {
        this.droppedMalformedCount += 1;
        droppedOnRead = true;
      }
    }
    const bounded = this.enforceBounds(parsed, nowMs);
    return {
      bounded,
      hadChanges: droppedOnRead || bounded.length !== parsed.length,
    };
  }

  private enforceBounds(records: readonly DiagnosticRecord[], nowMs: number): DiagnosticRecord[] {
    const cutoffMs = nowMs - this.maxRetentionMs;
    const retained = records.filter((record) => {
      const ts = Date.parse(record.timestamp);
      return !Number.isNaN(ts) && ts >= cutoffMs;
    });
    while (retained.length > 0) {
      const bytes = Buffer.byteLength(this.serializeNdjson(retained), 'utf8');
      if (bytes <= this.maxStorageBytes) {
        break;
      }
      retained.shift();
    }
    return retained;
  }

  private serializeNdjson(records: readonly DiagnosticRecord[]): string {
    if (records.length === 0) return '';
    return `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
  }
}
