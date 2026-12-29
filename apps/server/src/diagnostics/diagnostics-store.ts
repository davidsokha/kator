import fs from 'node:fs';
import path from 'node:path';
import {
  DIAGNOSTIC_AGENT_ORIGINS,
  DIAGNOSTIC_ALLOWED_TOOL_NAMES,
  DIAGNOSTIC_ASPECT_BUCKETS,
  DIAGNOSTIC_BUNDLE_SCHEMA_VERSION,
  DIAGNOSTIC_EVENT_TYPES,
  DIAGNOSTIC_EXPORT_ENCODERS,
  DIAGNOSTIC_LOCAL_TASK_BACKENDS,
  DIAGNOSTIC_LOCAL_TASK_ERROR_CODES,
  DIAGNOSTIC_LOCAL_TASK_KINDS,
  DIAGNOSTIC_MAX_RETENTION_DAYS,
  DIAGNOSTIC_MAX_STORAGE_BYTES,
  DIAGNOSTIC_OUTCOMES,
  DIAGNOSTIC_RESOLUTION_BUCKETS,
  KATOR_ERROR_CODES,
  LOCAL_MODEL_IDS,
  PROVIDER_KINDS,
  type DiagnosticAgentOrigin,
  type DiagnosticAllowedToolName,
  type DiagnosticAspectBucket,
  type DiagnosticBundle,
  type DiagnosticCostProvenance,
  type DiagnosticEventType,
  type DiagnosticExportEncoder,
  type DiagnosticLocalTaskBackend,
  type DiagnosticLocalTaskErrorCode,
  type DiagnosticLocalTaskKind,
  type DiagnosticMetricsSummary,
  type DiagnosticOutcome,
  type DiagnosticRecord,
  type DiagnosticResolutionBucket,
  type DiagnosticUsageSummary,
  type KatorErrorCode,
  type LocalModelId,
  type ProviderKind,
} from '@kator/contracts';
import { pruneCrashRecords } from '../telemetry/crash-store.js';

const ALLOWED_PROVIDERS = new Set<ProviderKind>(PROVIDER_KINDS);
const ALLOWED_AGENT_ORIGINS = new Set<DiagnosticAgentOrigin>(DIAGNOSTIC_AGENT_ORIGINS);
const ALLOWED_EVENT_TYPES = new Set<DiagnosticEventType>(DIAGNOSTIC_EVENT_TYPES);
const ALLOWED_OUTCOMES = new Set<DiagnosticOutcome>(DIAGNOSTIC_OUTCOMES);
const ALLOWED_TOOL_NAMES = new Set<DiagnosticAllowedToolName>(DIAGNOSTIC_ALLOWED_TOOL_NAMES);
const ALLOWED_MODEL_IDS = new Set<LocalModelId>(LOCAL_MODEL_IDS);
const ALLOWED_ERROR_CODES = new Set<KatorErrorCode>(KATOR_ERROR_CODES);
const ALLOWED_LOCAL_TASK_KINDS = new Set<DiagnosticLocalTaskKind>(DIAGNOSTIC_LOCAL_TASK_KINDS);
const ALLOWED_LOCAL_TASK_BACKENDS = new Set<DiagnosticLocalTaskBackend>(
  DIAGNOSTIC_LOCAL_TASK_BACKENDS,
);
const ALLOWED_LOCAL_TASK_ERROR_CODES = new Set<DiagnosticLocalTaskErrorCode>(
  DIAGNOSTIC_LOCAL_TASK_ERROR_CODES,
);
const ALLOWED_EXPORT_ENCODERS = new Set<DiagnosticExportEncoder>(DIAGNOSTIC_EXPORT_ENCODERS);
const ALLOWED_RESOLUTION_BUCKETS = new Set<DiagnosticResolutionBucket>(
  DIAGNOSTIC_RESOLUTION_BUCKETS,
);
const ALLOWED_ASPECT_BUCKETS = new Set<DiagnosticAspectBucket>(DIAGNOSTIC_ASPECT_BUCKETS);

const ALLOWED_RECORD_KEYS = new Set<string>([
  'seq',
  'timestamp',
  'type',
  'provider',
  'agentOrigin',
  'toolName',
  'modelId',
  'outcome',
  'errorCode',
  'durationMs',
  'repairAttempted',
  'repairSucceeded',
  'repairCount',
  'contactSheetCount',
  'contactSheetBytes',
  'usage',
  'taskKind',
  'backend',
  'localTaskErrorCode',
  'exportEncoder',
  'exportResolutionBucket',
  'exportAspectBucket',
  'exportSplit',
  'exportHasCaptions',
  'exportLoudnessWarning',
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
export const DEFAULT_IDLE_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

export interface DiagnosticEventInput {
  readonly timestamp?: string;
  readonly type: DiagnosticEventType;
  readonly provider?: ProviderKind;
  readonly agentOrigin?: DiagnosticAgentOrigin;
  readonly toolName?: DiagnosticAllowedToolName;
  readonly modelId?: LocalModelId;
  readonly outcome?: DiagnosticOutcome;
  readonly errorCode?: KatorErrorCode;
  readonly durationMs?: number;
  readonly repairAttempted?: boolean;
  readonly repairSucceeded?: boolean;
  readonly repairCount?: number;
  readonly contactSheetCount?: number;
  readonly contactSheetBytes?: number;
  readonly usage?: DiagnosticUsageSummary;
  readonly taskKind?: DiagnosticLocalTaskKind;
  readonly backend?: DiagnosticLocalTaskBackend;
  readonly localTaskErrorCode?: DiagnosticLocalTaskErrorCode;
  readonly exportEncoder?: DiagnosticExportEncoder;
  readonly exportResolutionBucket?: DiagnosticResolutionBucket;
  readonly exportAspectBucket?: DiagnosticAspectBucket;
  readonly exportSplit?: boolean;
  readonly exportHasCaptions?: boolean;
  readonly exportLoudnessWarning?: boolean;
}

export interface DiagnosticsStoreOptions {
  readonly diagnosticsDir: string;
  readonly maxRetentionDays?: number;
  readonly maxStorageBytes?: number;
  readonly now?: () => number;
  /** Test-only hook to suspend async I/O and verify clear/export serialization. */
  readonly onBeforeIo?: (phase: 'append' | 'prune') => Promise<void>;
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
    agentOrigin?: DiagnosticAgentOrigin;
    toolName?: DiagnosticAllowedToolName;
    modelId?: LocalModelId;
    outcome?: DiagnosticOutcome;
    errorCode?: KatorErrorCode;
    durationMs?: number;
    repairAttempted?: boolean;
    repairSucceeded?: boolean;
    repairCount?: number;
    contactSheetCount?: number;
    contactSheetBytes?: number;
    usage?: DiagnosticUsageSummary;
    taskKind?: DiagnosticLocalTaskKind;
    backend?: DiagnosticLocalTaskBackend;
    localTaskErrorCode?: DiagnosticLocalTaskErrorCode;
    exportEncoder?: DiagnosticExportEncoder;
    exportResolutionBucket?: DiagnosticResolutionBucket;
    exportAspectBucket?: DiagnosticAspectBucket;
    exportSplit?: boolean;
    exportHasCaptions?: boolean;
    exportLoudnessWarning?: boolean;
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

  if (obj['agentOrigin'] !== undefined) {
    if (
      typeof obj['agentOrigin'] !== 'string' ||
      !ALLOWED_AGENT_ORIGINS.has(obj['agentOrigin'] as DiagnosticAgentOrigin)
    ) {
      return null;
    }
    record.agentOrigin = obj['agentOrigin'] as DiagnosticAgentOrigin;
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

  if (obj['modelId'] !== undefined) {
    if (
      typeof obj['modelId'] !== 'string' ||
      !ALLOWED_MODEL_IDS.has(obj['modelId'] as LocalModelId)
    ) {
      return null;
    }
    record.modelId = obj['modelId'] as LocalModelId;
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

  if (obj['taskKind'] !== undefined) {
    if (
      typeof obj['taskKind'] !== 'string' ||
      !ALLOWED_LOCAL_TASK_KINDS.has(obj['taskKind'] as DiagnosticLocalTaskKind)
    ) {
      return null;
    }
    record.taskKind = obj['taskKind'] as DiagnosticLocalTaskKind;
  }

  if (obj['backend'] !== undefined) {
    if (
      typeof obj['backend'] !== 'string' ||
      !ALLOWED_LOCAL_TASK_BACKENDS.has(obj['backend'] as DiagnosticLocalTaskBackend)
    ) {
      return null;
    }
    record.backend = obj['backend'] as DiagnosticLocalTaskBackend;
  }

  if (obj['localTaskErrorCode'] !== undefined) {
    if (
      typeof obj['localTaskErrorCode'] !== 'string' ||
      !ALLOWED_LOCAL_TASK_ERROR_CODES.has(obj['localTaskErrorCode'] as DiagnosticLocalTaskErrorCode)
    ) {
      return null;
    }
    record.localTaskErrorCode = obj['localTaskErrorCode'] as DiagnosticLocalTaskErrorCode;
  }

  if (obj['exportEncoder'] !== undefined) {
    if (
      typeof obj['exportEncoder'] !== 'string' ||
      !ALLOWED_EXPORT_ENCODERS.has(obj['exportEncoder'] as DiagnosticExportEncoder)
    ) {
      return null;
    }
    record.exportEncoder = obj['exportEncoder'] as DiagnosticExportEncoder;
  }

  if (obj['exportResolutionBucket'] !== undefined) {
    if (
      typeof obj['exportResolutionBucket'] !== 'string' ||
      !ALLOWED_RESOLUTION_BUCKETS.has(obj['exportResolutionBucket'] as DiagnosticResolutionBucket)
    ) {
      return null;
    }
    record.exportResolutionBucket = obj['exportResolutionBucket'] as DiagnosticResolutionBucket;
  }

  if (obj['exportAspectBucket'] !== undefined) {
    if (
      typeof obj['exportAspectBucket'] !== 'string' ||
      !ALLOWED_ASPECT_BUCKETS.has(obj['exportAspectBucket'] as DiagnosticAspectBucket)
    ) {
      return null;
    }
    record.exportAspectBucket = obj['exportAspectBucket'] as DiagnosticAspectBucket;
  }

  if (obj['exportSplit'] !== undefined) {
    if (typeof obj['exportSplit'] !== 'boolean') return null;
    record.exportSplit = obj['exportSplit'];
  }

  if (obj['exportHasCaptions'] !== undefined) {
    if (typeof obj['exportHasCaptions'] !== 'boolean') return null;
    record.exportHasCaptions = obj['exportHasCaptions'];
  }

  if (obj['exportLoudnessWarning'] !== undefined) {
    if (typeof obj['exportLoudnessWarning'] !== 'boolean') return null;
    record.exportLoudnessWarning = obj['exportLoudnessWarning'];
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
  let repairUnknownCount = 0;
  let proposalsStaged = 0;
  let proposalsApplied = 0;
  let proposalsRejected = 0;
  let proposalsStale = 0;
  let contactSheetCount = 0;
  let contactSheetBytes = 0;
  let exportsCompleted = 0;
  let exportsFailed = 0;
  let exportsCancelled = 0;
  let modelDownloadsCompleted = 0;
  let modelDownloadsFailed = 0;
  let modelDownloadsCancelled = 0;
  let localAiTasksCompleted = 0;
  let localAiTasksFailed = 0;
  let localAiTasksCancelled = 0;
  const localAiTasksByKind: Partial<Record<DiagnosticLocalTaskKind, number>> = {};
  const localAiTasksByBackend: Partial<Record<DiagnosticLocalTaskBackend, number>> = {};
  const exportsByEncoder: Partial<Record<DiagnosticExportEncoder, number>> = {};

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
      } else if (record.outcome === 'failure' && record.repairAttempted === undefined) {
        repairUnknownCount += 1;
      }
      continue;
    }

    if (record.type === 'proposal.committed') {
      if (record.outcome === 'staged') proposalsStaged += 1;
      else if (record.outcome === 'applied') proposalsApplied += 1;
      else if (record.outcome === 'rejected') proposalsRejected += 1;
      else if (record.outcome === 'stale') proposalsStale += 1;
      continue;
    }

    if (record.type === 'export.completed') {
      exportsCompleted += 1;
      if (record.exportEncoder) {
        exportsByEncoder[record.exportEncoder] = (exportsByEncoder[record.exportEncoder] ?? 0) + 1;
      }
      continue;
    }
    if (record.type === 'export.failed') {
      exportsFailed += 1;
      if (record.exportEncoder) {
        exportsByEncoder[record.exportEncoder] = (exportsByEncoder[record.exportEncoder] ?? 0) + 1;
      }
      continue;
    }
    if (record.type === 'export.cancelled') {
      exportsCancelled += 1;
      if (record.exportEncoder) {
        exportsByEncoder[record.exportEncoder] = (exportsByEncoder[record.exportEncoder] ?? 0) + 1;
      }
      continue;
    }
    if (record.type === 'local_ai.download.completed') {
      modelDownloadsCompleted += 1;
      continue;
    }
    if (record.type === 'local_ai.download.failed') {
      modelDownloadsFailed += 1;
      continue;
    }
    if (record.type === 'local_ai.download.cancelled') {
      modelDownloadsCancelled += 1;
      continue;
    }
    if (
      record.type === 'local_ai.task.completed' ||
      record.type === 'local_ai.task.failed' ||
      record.type === 'local_ai.task.cancelled'
    ) {
      if (record.type === 'local_ai.task.completed') localAiTasksCompleted += 1;
      else if (record.type === 'local_ai.task.failed') localAiTasksFailed += 1;
      else localAiTasksCancelled += 1;
      if (record.taskKind) {
        localAiTasksByKind[record.taskKind] = (localAiTasksByKind[record.taskKind] ?? 0) + 1;
      }
      if (record.backend) {
        localAiTasksByBackend[record.backend] = (localAiTasksByBackend[record.backend] ?? 0) + 1;
      }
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
    repairUnknownCount,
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
    exportsCompleted,
    exportsFailed,
    exportsCancelled,
    modelDownloadsCompleted,
    modelDownloadsFailed,
    modelDownloadsCancelled,
    localAiTasksCompleted,
    localAiTasksFailed,
    localAiTasksCancelled,
    localAiTasksByKind,
    localAiTasksByBackend,
    exportsByEncoder,
  };
}

interface PendingEntry {
  readonly record: DiagnosticRecord;
  readonly line: string;
  readonly bytes: number;
}

/**
 * Server-owned, bounded append-based local diagnostic store kept separate from
 * project and recovery state. All filesystem operations (append, prune, export,
 * and clear) are serialized through a single async operation chain so cleared
 * records can never be resurrected by in-flight writes or rotations.
 */
export class DiagnosticsStore {
  private readonly diagnosticsDir: string;
  private readonly eventsFilePath: string;
  private readonly tempFilePath: string;
  private readonly configFilePath: string;
  private readonly maxRetentionDays: number;
  private readonly maxRetentionMs: number;
  private readonly maxStorageBytes: number;
  /** Half of maxStorageBytes so events.ndjson + events.ndjson.tmp never exceed maxStorageBytes during atomic rotation. */
  private readonly steadyStateMaxBytes: number;
  private readonly now: () => number;
  private readonly onBeforeIo: ((phase: 'append' | 'prune') => Promise<void>) | undefined;
  private enabled: boolean;
  private nextSeq = 1;
  private droppedMalformedCount = 0;
  private droppedBackpressureCount = 0;
  private writeErrorCount = 0;
  private estimatedDiskBytes = 0;
  private writesSincePrune = 0;
  private readonly pendingEntries: PendingEntry[] = [];
  private flushScheduled = false;
  private opChain: Promise<void> = Promise.resolve();
  private idleTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: DiagnosticsStoreOptions) {
    this.diagnosticsDir = options.diagnosticsDir;
    this.eventsFilePath = path.join(this.diagnosticsDir, 'events.ndjson');
    this.tempFilePath = path.join(this.diagnosticsDir, 'events.ndjson.tmp');
    this.configFilePath = path.join(this.diagnosticsDir, 'config.json');
    this.maxRetentionDays = options.maxRetentionDays ?? DIAGNOSTIC_MAX_RETENTION_DAYS;
    this.maxRetentionMs = this.maxRetentionDays * 24 * 60 * 60 * 1000;
    this.maxStorageBytes = options.maxStorageBytes ?? DIAGNOSTIC_MAX_STORAGE_BYTES;
    this.steadyStateMaxBytes = Math.max(1, Math.floor(this.maxStorageBytes / 2));
    this.now = options.now ?? (() => Date.now());
    this.onBeforeIo = options.onBeforeIo;
    this.enabled = this.readEnabledFromDisk();
    this.estimatedDiskBytes = this.measureDiskBytes();

    // Schedule lightweight startup reconciliation (stale .tmp cleanup + expired record removal)
    // on the serialized chain so constructor remains fast and non-blocking.
    this.enqueueOp(async () => {
      await this.reconcileTempFileAsync();
      await this.pruneAsync();
    });
  }

  getDiagnosticsDir(): string {
    return this.diagnosticsDir;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Starts lightweight periodic retention pruning tied to the server lifecycle. */
  startIdleRetention(intervalMs = DEFAULT_IDLE_PRUNE_INTERVAL_MS): void {
    this.stopIdleRetention();
    this.idleTimer = setInterval(() => {
      void this.enqueueOp(() => this.pruneAsync());
    }, intervalMs);
    this.idleTimer.unref();
  }

  /** Stops the periodic idle retention timer on server shutdown. */
  stopIdleRetention(): void {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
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
   * Never throws, and never performs blocking filesystem I/O on the caller's path.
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
      const bytes = Buffer.byteLength(line, 'utf8');
      if (bytes > this.steadyStateMaxBytes) {
        this.writeErrorCount += 1;
        return null;
      }

      if (this.pendingEntries.length >= MAX_PENDING_QUEUE) {
        this.droppedBackpressureCount += 1;
        return null;
      }

      this.nextSeq = Math.max(this.nextSeq + 1, projected.seq + 1);
      this.pendingEntries.push({ record: projected, line, bytes });
      this.scheduleFlush();
      return projected;
    } catch {
      this.droppedMalformedCount += 1;
      return null;
    }
  }

  /** Awaits completion of all queued diagnostic operations. */
  async flush(): Promise<void> {
    this.scheduleFlush();
    await this.opChain;
  }

  /**
   * Serialized clear: waits for any in-flight append/prune on opChain, then discards
   * pending in-memory entries and deletes both events.ndjson and any temporary rotation file.
   */
  async clear(): Promise<{ readonly cleared: boolean; readonly error?: string }> {
    let result: { readonly cleared: boolean; readonly error?: string } = { cleared: true };
    await this.enqueueOp(async () => {
      this.pendingEntries.length = 0;
      this.droppedMalformedCount = 0;
      this.droppedBackpressureCount = 0;
      this.writeErrorCount = 0;
      this.nextSeq = 1;
      this.estimatedDiskBytes = 0;
      this.writesSincePrune = 0;
      try {
        await fs.promises.rm(this.eventsFilePath, { force: true });
        await fs.promises.rm(this.tempFilePath, { force: true });
        await fs.promises.rm(path.join(this.diagnosticsDir, 'crashes.ndjson'), { force: true });
        await fs.promises.rm(path.join(this.diagnosticsDir, 'crashes.ndjson.tmp'), { force: true });
        if (fs.existsSync(this.eventsFilePath) || fs.existsSync(this.tempFilePath)) {
          this.writeErrorCount += 1;
          result = { cleared: false, error: 'CLEAR_FAILED' };
        }
      } catch {
        this.writeErrorCount += 1;
        result = { cleared: false, error: 'CLEAR_FAILED' };
      }
    });
    return result;
  }

  /**
   * Serialized export: flushes pending appends, physically prunes expired/corrupt
   * records, and returns the bounded DiagnosticBundle with actual disk usage.
   */
  async exportBundle(): Promise<DiagnosticBundle> {
    let bundle!: DiagnosticBundle;
    await this.enqueueOp(async () => {
      await this.flushQueueAsync();
      const nowMs = this.now();
      const { records, exportedBytes } = await this.readAndPruneAsync(true, nowMs);
      const diskStorageBytes = this.measureDiskBytes();
      this.estimatedDiskBytes = diskStorageBytes;
      bundle = {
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
    });
    return bundle;
  }

  private enqueueOp(fn: () => Promise<void>): Promise<void> {
    this.opChain = this.opChain.then(fn, fn);
    return this.opChain;
  }

  private scheduleFlush(): void {
    if (this.flushScheduled || this.pendingEntries.length === 0) {
      return;
    }
    this.flushScheduled = true;
    void this.enqueueOp(async () => {
      this.flushScheduled = false;
      await this.flushQueueAsync();
    });
  }

  private async flushQueueAsync(): Promise<void> {
    if (this.pendingEntries.length === 0) {
      return;
    }
    const batch = this.pendingEntries.splice(0, this.pendingEntries.length);
    let chunk = '';
    let chunkBytes = 0;
    for (const item of batch) {
      chunk += item.line;
      chunkBytes += item.bytes;
    }

    try {
      if (this.onBeforeIo) {
        await this.onBeforeIo('append');
      }
      await fs.promises.mkdir(this.diagnosticsDir, { recursive: true });
      await this.reconcileTempFileAsync();

      // If appending this batch would exceed steadyStateMaxBytes, compact + evict linearly
      // so steady-state plus temporary atomic rotation file never exceeds maxStorageBytes.
      if (this.estimatedDiskBytes + chunkBytes > this.steadyStateMaxBytes) {
        await this.compactWithBatchAsync(batch.map((b) => b.record));
        return;
      }

      await fs.promises.appendFile(this.eventsFilePath, chunk, 'utf8');
      this.estimatedDiskBytes += chunkBytes;
      this.writesSincePrune += batch.length;
      if (this.writesSincePrune >= PRUNE_CHECK_INTERVAL) {
        await this.pruneAsync();
      }
    } catch {
      this.writeErrorCount += 1;
    }
  }

  private async compactWithBatchAsync(newRecords: readonly DiagnosticRecord[]): Promise<void> {
    const nowMs = this.now();
    this.writesSincePrune = 0;
    let existing: DiagnosticRecord[] = [];
    if (fs.existsSync(this.eventsFilePath)) {
      const raw = await fs.promises.readFile(this.eventsFilePath, 'utf8');
      existing = this.parseRaw(raw, nowMs).parsed;
    }
    const { bounded, totalBytes } = this.enforceBoundsLinear([...existing, ...newRecords], nowMs);
    const serialized = this.serializeNdjson(bounded);
    await this.writeAtomicAsync(serialized);
    this.estimatedDiskBytes = totalBytes;
  }

  private async pruneAsync(): Promise<void> {
    this.writesSincePrune = 0;
    const nowMs = this.now();
    pruneCrashRecords(this.diagnosticsDir, this.maxRetentionDays, nowMs);
    try {
      if (this.onBeforeIo) {
        await this.onBeforeIo('prune');
      }
      if (!fs.existsSync(this.eventsFilePath)) {
        this.estimatedDiskBytes = 0;
        return;
      }
      const raw = await fs.promises.readFile(this.eventsFilePath, 'utf8');
      const { parsed, droppedOnRead } = this.parseRaw(raw, nowMs);
      const { bounded, totalBytes, evicted } = this.enforceBoundsLinear(parsed, nowMs);
      if (!droppedOnRead && !evicted) {
        this.estimatedDiskBytes = totalBytes;
        return;
      }
      const serialized = this.serializeNdjson(bounded);
      await this.writeAtomicAsync(serialized);
      this.estimatedDiskBytes = totalBytes;
    } catch {
      this.writeErrorCount += 1;
    }
  }

  private async readAndPruneAsync(
    writeBackOnPrune: boolean,
    nowMs: number,
  ): Promise<{
    records: DiagnosticRecord[];
    exportedBytes: number;
  }> {
    try {
      await this.reconcileTempFileAsync();
      if (!fs.existsSync(this.eventsFilePath)) {
        return { records: [], exportedBytes: 0 };
      }
      const raw = await fs.promises.readFile(this.eventsFilePath, 'utf8');
      const { parsed, droppedOnRead } = this.parseRaw(raw, nowMs);
      const { bounded, totalBytes, evicted } = this.enforceBoundsLinear(parsed, nowMs);
      if (writeBackOnPrune && (droppedOnRead || evicted)) {
        const serialized = this.serializeNdjson(bounded);
        await this.writeAtomicAsync(serialized);
        this.writesSincePrune = 0;
      }
      return {
        records: bounded,
        exportedBytes: totalBytes,
      };
    } catch {
      return { records: [], exportedBytes: 0 };
    }
  }

  private async writeAtomicAsync(serialized: string): Promise<void> {
    await fs.promises.mkdir(this.diagnosticsDir, { recursive: true });
    await fs.promises.writeFile(this.tempFilePath, serialized, 'utf8');
    await fs.promises.rename(this.tempFilePath, this.eventsFilePath);
  }

  private async reconcileTempFileAsync(): Promise<void> {
    try {
      if (fs.existsSync(this.tempFilePath)) {
        await fs.promises.rm(this.tempFilePath, { force: true });
      }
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
    let total = 0;
    try {
      if (fs.existsSync(this.eventsFilePath)) {
        total += fs.statSync(this.eventsFilePath).size;
      }
    } catch {
      // Ignore stat failures in non-blocking measurement.
    }
    try {
      if (fs.existsSync(this.tempFilePath)) {
        total += fs.statSync(this.tempFilePath).size;
      }
    } catch {
      // Ignore stat failures in non-blocking measurement.
    }
    return total;
  }

  private parseRaw(
    raw: string,
    nowMs: number,
  ): { parsed: DiagnosticRecord[]; droppedOnRead: boolean } {
    const lines = raw.split('\n').filter((line) => line.trim().length > 0);
    const parsed: DiagnosticRecord[] = [];
    let droppedOnRead = false;
    for (let i = 0; i < lines.length; i += 1) {
      try {
        const item = JSON.parse(lines[i]!) as unknown;
        const projected = projectDiagnosticRecord(item, i + 1, new Date(nowMs).toISOString());
        if (projected) {
          parsed.push(projected);
          if (projected.seq >= this.nextSeq) {
            this.nextSeq = projected.seq + 1;
          }
        } else {
          this.droppedMalformedCount += 1;
          droppedOnRead = true;
        }
      } catch {
        this.droppedMalformedCount += 1;
        droppedOnRead = true;
      }
    }
    return { parsed, droppedOnRead };
  }

  /**
   * Single-pass linear retention & byte-cap eviction (no repeated full-log serialization).
   */
  private enforceBoundsLinear(
    records: readonly DiagnosticRecord[],
    nowMs: number,
  ): { bounded: DiagnosticRecord[]; totalBytes: number; evicted: boolean } {
    const cutoffMs = nowMs - this.maxRetentionMs;
    const retained: DiagnosticRecord[] = [];
    const lineBytes: number[] = [];
    let totalBytes = 0;
    let evicted = false;

    for (const record of records) {
      const ts = Date.parse(record.timestamp);
      if (Number.isNaN(ts) || ts < cutoffMs) {
        evicted = true;
        continue;
      }
      const bytes = Buffer.byteLength(`${JSON.stringify(record)}\n`, 'utf8');
      retained.push(record);
      lineBytes.push(bytes);
      totalBytes += bytes;
    }

    let start = 0;
    while (start < retained.length && totalBytes > this.steadyStateMaxBytes) {
      totalBytes -= lineBytes[start]!;
      start += 1;
      evicted = true;
    }

    return {
      bounded: start === 0 ? retained : retained.slice(start),
      totalBytes: Math.max(0, totalBytes),
      evicted,
    };
  }

  private serializeNdjson(records: readonly DiagnosticRecord[]): string {
    if (records.length === 0) return '';
    return `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
  }
}
