import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  type LocalTaskErrorCode,
  type LocalTaskStatus,
  type LocalTasksResponse,
  type OcrRegion,
  type OcrWorkerProblem,
} from '@kator/contracts';
import { withSharedMediaJobSlot } from './media-job-slot.js';
import { mediaJobTimeoutMs } from './media-proxy.js';
import { ocrPixelRegion, parseOcrRegion } from './ocr-region.js';
import { resolveRuntimeRoot, resolveRuntimeTool } from './runtime-tools.js';

/**
 * Narrow supervisor for the native PP-OCRv6 worker. It adds no orchestration framework:
 * one OCR job shape, one shared media job slot, bounded output capture, cancellation through
 * the worker's `--cancel-file` contract plus a forced-kill fallback, temporary output cleanup, and
 * closed failure codes. Raw worker stderr/stdout and filesystem paths are never sent to clients.
 */

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_CUES = 20_000;
const MAX_CUE_TEXT_LENGTH = 2_000;
const MAX_STDOUT_BYTES = 64 * 1024;
const MAX_RETAINED_TASKS = 32;
const DEFAULT_THREADS = 4;
const DEFAULT_CANCEL_GRACE_MS = 1_500;
const STALE_TASK_AGE_MS = 60 * 60 * 1000;
const PROBE_TIMEOUT_MS = 10_000;
const MAX_PROBE_OUTPUT_BYTES = 256 * 1024;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const TASK_DIR_PATTERN = /^task-[a-f0-9]{16}$/;
const TASK_OWNER_FILE = '.kator-task.json';
const PROGRESS_PATTERN = /^KATOR_TASK_PROGRESS (0(?:\.\d+)?|1(?:\.0+)?)$/;

export interface LocalTaskErrorShape {
  readonly code: LocalTaskErrorCode;
}

export class LocalTaskError extends Error {
  override readonly name = 'LocalTaskError';
  readonly code: LocalTaskErrorCode;

  constructor(code: LocalTaskErrorCode, message: string = code) {
    super(message);
    this.code = code;
  }
}

export interface OcrWorkerModelArtifact {
  readonly path: string;
  readonly sha256: string;
}

export interface OcrWorkerRequest {
  readonly assetId: string;
  readonly inputPath: string;
  readonly durationSeconds: number | null;
  readonly width: number;
  readonly height: number;
  readonly threads?: number | undefined;
  /** Normalized percentage subtitle region; omitted uses the worker's legacy bottom band. */
  readonly region?: OcrRegion | undefined;
  /** Source-relative millisecond position for one-frame sample recognition instead of a full read. */
  readonly sampleAtMs?: number | undefined;
  readonly models: {
    readonly det: OcrWorkerModelArtifact;
    readonly rec: OcrWorkerModelArtifact;
    readonly dict: OcrWorkerModelArtifact;
  };
  /**
   * Optional acquisition-level check run after the worker succeeds and before the task is marked
   * completed. Returning a code fails the task, so empty output/source changes never look complete.
   */
  readonly confirmOutput?:
    | ((output: OcrWorkerOutput) => LocalTaskErrorCode | null | Promise<LocalTaskErrorCode | null>)
    | undefined;
}

export interface OcrWorkerCue {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
  readonly confidence: number;
}

export interface OcrWorkerSample {
  readonly text: string;
  readonly confidence: number | null;
}

export interface OcrWorkerOutput {
  readonly cues: readonly OcrWorkerCue[];
  readonly framesDecoded: number;
  readonly ocrCalls: number;
  /** Present only for one-frame sample requests. */
  readonly sample?: OcrWorkerSample | undefined;
}

export type OcrTaskOutcome =
  | { readonly ok: true; readonly output: OcrWorkerOutput }
  | { readonly ok: false; readonly errorCode: LocalTaskErrorCode };

export interface OcrTaskHandle {
  readonly task: LocalTaskStatus;
  /** Resolves when the task settles; never rejects, so callers can always inspect the outcome. */
  readonly settled: Promise<OcrTaskOutcome>;
}

export interface LocalTaskSupervisorOptions {
  readonly taskDir: string;
  /** Test/development override; defaults to the bundled worker, env override, or built worker. */
  readonly workerBin?: string | undefined;
  readonly workerPrefixArgs?: readonly string[] | undefined;
  readonly ffmpegBin?: string | undefined;
  readonly ffprobeBin?: string | undefined;
  /** Test/development override prefix for the probe binary. */
  readonly ffprobePrefixArgs?: readonly string[] | undefined;
  /** Overrides the duration-scaled timeout (tests). */
  readonly timeoutMs?: number | undefined;
  readonly cancelGraceMs?: number | undefined;
  readonly now?: (() => Date) | undefined;
}

interface ResolvedWorker {
  readonly bin: string;
  readonly prefixArgs: readonly string[];
  readonly ffmpegBin: string;
  readonly ffprobeBin: string;
  readonly ffprobePrefixArgs: readonly string[];
}

type WorkerResolution =
  | { readonly ok: true; readonly worker: ResolvedWorker }
  | { readonly ok: false; readonly problem: OcrWorkerProblem };

type WorkerRunResult =
  | { readonly kind: 'ok'; readonly output: OcrWorkerOutput }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'failed'; readonly code: LocalTaskErrorCode };

interface TaskRecord {
  readonly id: string;
  readonly request: OcrWorkerRequest;
  readonly controller: AbortController;
  readonly createdAt: string;
  readonly settled: Promise<OcrTaskOutcome>;
  state: LocalTaskStatus['state'];
  progress: number | null;
  errorCode: LocalTaskErrorCode | null;
  startedAt: string | null;
  finishedAt: string | null;
  child: ChildProcess | null;
  workDir: string | null;
  cancelFile: string | null;
  cancelTimer: NodeJS.Timeout | null;
}

function isExistingFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isAbsoluteExistingFile(filePath: string): boolean {
  return path.isAbsolute(filePath) && isExistingFile(filePath);
}

function isActiveTaskState(state: LocalTaskStatus['state']): boolean {
  return state === 'queued' || state === 'running' || state === 'cancelling';
}

function cancellationRequested(record: TaskRecord): boolean {
  return record.state === 'cancelling' || record.controller.signal.aborted;
}

function workerExecutableName(): string {
  return process.platform === 'win32' ? 'kator-ppocrv6-worker.exe' : 'kator-ppocrv6-worker';
}

function isExecutableAvailable(bin: string): boolean {
  if (path.isAbsolute(bin) || bin.includes('/') || bin.includes('\\')) return isExistingFile(bin);
  const pathValue = process.env['PATH'] ?? process.env['Path'] ?? '';
  const extensions =
    process.platform === 'win32'
      ? ['', ...(process.env['PATHEXT'] ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)]
      : [''];
  for (const directory of pathValue.split(path.delimiter)) {
    if (!directory) continue;
    for (const extension of extensions) {
      if (isExistingFile(path.join(directory, `${bin}${extension}`))) return true;
    }
  }
  return false;
}

function isOwnedTaskDirectory(directory: string, taskId: string): boolean {
  const markerPath = path.join(directory, TASK_OWNER_FILE);
  try {
    const markerStat = fs.lstatSync(markerPath);
    if (!markerStat.isFile() || markerStat.isSymbolicLink() || markerStat.size > 1024) {
      return false;
    }
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as unknown;
    if (!marker || typeof marker !== 'object' || Array.isArray(marker)) return false;
    const record = marker as Record<string, unknown>;
    return record['schema'] === 1 && record['taskId'] === taskId;
  } catch {
    return false;
  }
}

function sweepStaleTaskDirs(
  taskDir: string,
  nowMs: number,
  activeTaskIds: ReadonlySet<string>,
): void {
  try {
    for (const entry of fs.readdirSync(taskDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !TASK_DIR_PATTERN.test(entry.name)) continue;
      if (activeTaskIds.has(entry.name)) continue;
      const full = path.join(taskDir, entry.name);
      try {
        const stat = fs.lstatSync(full);
        if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
        if (!isOwnedTaskDirectory(full, entry.name)) continue;
        if (nowMs - stat.mtimeMs > STALE_TASK_AGE_MS) {
          fs.rmSync(full, { recursive: true, force: true });
        }
      } catch {
        // Another process or the filesystem removed it; leave it alone.
      }
    }
  } catch {
    // Directory not created yet.
  }
}

function workerEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  // Only OS/runtime basics; provider credentials and unrelated secrets are never inherited.
  for (const key of [
    'SystemRoot',
    'SYSTEMROOT',
    'windir',
    'WINDIR',
    'ComSpec',
    'COMSPEC',
    'TEMP',
    'TMP',
    'TMPDIR',
    'HOME',
    'USERPROFILE',
    'LANG',
    'LC_ALL',
    'PATH',
    'Path',
  ]) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function clampCueInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null;
  return value;
}

function parseProbeStartMs(stdout: string): number | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout) as unknown;
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const startSeconds = (value: unknown): number | null => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const field = (value as Record<string, unknown>)['start_time'];
    if (typeof field !== 'string') return null;
    const parsed = Number(field);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  };
  const streams = Array.isArray(record['streams']) ? record['streams'] : [];
  const seconds = startSeconds(streams[0]) ?? startSeconds(record['format']) ?? 0;
  const ms = Math.round(seconds * 1000);
  return Number.isSafeInteger(ms) && ms >= 0 ? ms : null;
}

function probeSourceStartMs(
  inputPath: string,
  worker: ResolvedWorker,
  signal: AbortSignal,
): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    execFile(
      worker.ffprobeBin,
      [
        ...worker.ffprobePrefixArgs,
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=start_time:format=start_time',
        '-of',
        'json',
        inputPath,
      ],
      {
        encoding: 'utf8',
        timeout: PROBE_TIMEOUT_MS,
        maxBuffer: MAX_PROBE_OUTPUT_BYTES,
        windowsHide: true,
        signal,
      },
      (error, stdout) => {
        if (error) {
          reject(new LocalTaskError('LOCAL_TASK_WORKER_FAILED'));
          return;
        }
        const startMs = parseProbeStartMs(stdout);
        if (startMs === null) {
          reject(new LocalTaskError('LOCAL_TASK_WORKER_FAILED'));
          return;
        }
        resolve(startMs);
      },
    );
  });
}

/**
 * Validates worker cues and normalizes the worker's exact source PTS values to source-relative
 * milliseconds (0 = first presentation of the source) bounded by the known source duration.
 */
function parseWorkerOutput(
  raw: unknown,
  durationSeconds: number | null,
  sourceStartMs: number,
  sampleMode: boolean,
): OcrWorkerOutput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
  }
  const record = raw as Record<string, unknown>;
  if (record['status'] !== 'ok') throw new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
  const framesDecoded = clampCueInt(record['frames_decoded']);
  const ocrCalls = clampCueInt(record['ocr_calls']);
  if (framesDecoded === null || framesDecoded <= 0 || ocrCalls === null) {
    throw new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
  }
  if (sampleMode) {
    const text = record['sample_text'];
    const confidence = record['sample_confidence'];
    if (
      typeof text !== 'string' ||
      text.length > MAX_CUE_TEXT_LENGTH ||
      (confidence !== null &&
        (typeof confidence !== 'number' ||
          !Number.isFinite(confidence) ||
          confidence < 0 ||
          confidence > 1)) ||
      (text.length > 0 && confidence === null)
    ) {
      throw new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
    }
    return {
      cues: [],
      framesDecoded,
      ocrCalls,
      sample: { text, confidence: confidence as number | null },
    };
  }
  const rawCues = record['cues'];
  if (!Array.isArray(rawCues) || rawCues.length > MAX_CUES) {
    throw new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
  }
  const maxEndMs =
    durationSeconds === null ? null : sourceStartMs + Math.ceil(durationSeconds * 1000);
  const cues: OcrWorkerCue[] = [];
  let previousStartMs: number | null = null;
  for (const item of rawCues) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
    }
    const cue = item as Record<string, unknown>;
    const startMs = clampCueInt(cue['start_ms']);
    const endMs = clampCueInt(cue['end_ms']);
    const text = cue['text'];
    const confidence = cue['confidence'];
    if (
      startMs === null ||
      endMs === null ||
      startMs < sourceStartMs ||
      endMs <= startMs ||
      (previousStartMs !== null && startMs < previousStartMs) ||
      (maxEndMs !== null && endMs > maxEndMs) ||
      typeof text !== 'string' ||
      text.length === 0 ||
      text.length > MAX_CUE_TEXT_LENGTH ||
      typeof confidence !== 'number' ||
      !Number.isFinite(confidence) ||
      confidence < 0 ||
      confidence > 1
    ) {
      throw new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
    }
    previousStartMs = startMs;
    cues.push({
      startMs: startMs - sourceStartMs,
      endMs: endMs - sourceStartMs,
      text,
      confidence,
    });
  }
  return { cues, framesDecoded, ocrCalls };
}

export class LocalTaskSupervisor {
  readonly taskDir: string;
  readonly #workerBin: string | undefined;
  readonly #workerPrefixArgs: readonly string[];
  readonly #ffmpegBin: string | undefined;
  readonly #ffprobeBin: string | undefined;
  readonly #ffprobePrefixArgs: readonly string[];
  readonly #timeoutMs: number | undefined;
  readonly #cancelGraceMs: number;
  readonly #now: () => Date;
  readonly #tasks = new Map<string, TaskRecord>();
  readonly #active = new Set<string>();

  constructor(options: LocalTaskSupervisorOptions) {
    this.taskDir = path.resolve(options.taskDir);
    this.#workerBin = options.workerBin;
    this.#workerPrefixArgs = options.workerPrefixArgs ?? [];
    this.#ffmpegBin = options.ffmpegBin;
    this.#ffprobeBin = options.ffprobeBin;
    this.#ffprobePrefixArgs = options.ffprobePrefixArgs ?? [];
    this.#timeoutMs = options.timeoutMs;
    this.#cancelGraceMs = options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS;
    this.#now = options.now ?? (() => new Date());
    fs.mkdirSync(this.taskDir, { recursive: true, mode: 0o700 });
    this.#sweepStaleTasks();
  }

  /** Whether the native OCR worker and its media-tool dependencies can be started. */
  workerAvailability(): { readonly available: boolean; readonly problem: OcrWorkerProblem | null } {
    const resolved = this.#tryResolveWorker();
    return resolved.ok
      ? { available: true, problem: null }
      : { available: false, problem: resolved.problem };
  }

  #sweepStaleTasks(): void {
    sweepStaleTaskDirs(this.taskDir, this.#now().getTime(), this.#active);
  }

  /** Recent tasks, newest first. The map is small and bounded; no task payload is exposed. */
  list(): LocalTasksResponse {
    return { tasks: [...this.#tasks.values()].reverse().map((task) => this.#status(task)) };
  }

  /** Stops a queued or running task. Terminal tasks are returned unchanged; unknown ids are null. */
  cancel(taskId: string): LocalTaskStatus | null {
    const task = this.#tasks.get(taskId);
    if (!task) return null;
    if (!isActiveTaskState(task.state)) return this.#status(task);
    if (task.state === 'cancelling') return this.#status(task);
    task.state = 'cancelling';
    task.progress = null;
    if (task.startedAt === null) {
      // Queued: aborting removes the queue entry; the run settles as cancelled.
      task.controller.abort();
    } else {
      this.#requestRuntimeCancel(task);
    }
    return this.#status(task);
  }

  /** Cancels every queued/running task and waits for workers and staging cleanup. */
  async close(): Promise<void> {
    const pending: Promise<OcrTaskOutcome>[] = [];
    for (const task of this.#tasks.values()) {
      if (isActiveTaskState(task.state)) {
        this.cancel(task.id);
        pending.push(task.settled);
      }
    }
    await Promise.allSettled(pending);
  }

  /**
   * Starts one PP-OCRv6 worker task on the shared background slot. The queued status is returned
   * immediately; `settled` resolves with validated cues or a closed failure code.
   */
  submitOcr(request: OcrWorkerRequest): OcrTaskHandle {
    const normalized = this.#validateRequest(request);
    const worker = this.#resolveWorker();
    this.#sweepStaleTasks();
    const taskId = `task-${randomBytes(8).toString('hex')}`;
    let resolveSettled!: (outcome: OcrTaskOutcome) => void;
    const settled = new Promise<OcrTaskOutcome>((resolve) => {
      resolveSettled = resolve;
    });
    const record: TaskRecord = {
      id: taskId,
      request: normalized,
      controller: new AbortController(),
      createdAt: this.#now().toISOString(),
      settled,
      state: 'queued',
      progress: null,
      errorCode: null,
      startedAt: null,
      finishedAt: null,
      child: null,
      workDir: null,
      cancelFile: null,
      cancelTimer: null,
    };
    this.#tasks.set(taskId, record);
    this.#active.add(taskId);
    this.#trim();
    const task = this.#status(record);
    void this.#runTask(record, worker)
      .then((outcome) => resolveSettled(outcome))
      .catch(() => {
        const outcome: OcrTaskOutcome = {
          ok: false,
          errorCode: 'LOCAL_TASK_WORKER_FAILED',
        };
        this.#finishRecord(record, outcome);
        resolveSettled(outcome);
      });
    return { task, settled };
  }

  // ---- validation / resolution -------------------------------------------------------------

  #validateRequest(request: OcrWorkerRequest): OcrWorkerRequest {
    const invalid = () => new LocalTaskError('LOCAL_TASK_INVALID_REQUEST');
    if (!request || !request.assetId || request.assetId.length > 128) throw invalid();
    if (
      typeof request.inputPath !== 'string' ||
      !isAbsoluteExistingFile(request.inputPath) ||
      typeof request.width !== 'number' ||
      !Number.isInteger(request.width) ||
      request.width < 16 ||
      request.width > 8192 ||
      request.width % 2 !== 0 ||
      typeof request.height !== 'number' ||
      !Number.isInteger(request.height) ||
      request.height < 16 ||
      request.height > 8192 ||
      request.height % 2 !== 0
    ) {
      throw invalid();
    }
    if (
      request.durationSeconds !== null &&
      (typeof request.durationSeconds !== 'number' ||
        !Number.isFinite(request.durationSeconds) ||
        request.durationSeconds < 0)
    ) {
      throw invalid();
    }
    if (request.confirmOutput !== undefined && typeof request.confirmOutput !== 'function') {
      throw invalid();
    }
    if (request.region !== undefined) {
      const region = parseOcrRegion(request.region);
      if (!region || !ocrPixelRegion(region, request.width, request.height)) throw invalid();
    }
    if (request.sampleAtMs !== undefined) {
      if (
        typeof request.sampleAtMs !== 'number' ||
        !Number.isSafeInteger(request.sampleAtMs) ||
        request.sampleAtMs < 0 ||
        (request.durationSeconds !== null &&
          request.sampleAtMs > Math.ceil(request.durationSeconds * 1000))
      ) {
        throw invalid();
      }
    }
    const threads = request.threads ?? DEFAULT_THREADS;
    if (!Number.isInteger(threads) || threads < 1 || threads > 64) throw invalid();
    for (const model of [request.models.det, request.models.rec, request.models.dict]) {
      if (
        !model ||
        typeof model.path !== 'string' ||
        !isAbsoluteExistingFile(model.path) ||
        typeof model.sha256 !== 'string' ||
        !SHA256_PATTERN.test(model.sha256)
      ) {
        throw invalid();
      }
    }
    return { ...request, threads };
  }

  #tryResolveWorker(): WorkerResolution {
    let bin: string | null = null;
    if (this.#workerBin !== undefined) {
      if (!isAbsoluteExistingFile(this.#workerBin)) return { ok: false, problem: 'worker-missing' };
      bin = this.#workerBin;
    } else {
      const override = process.env['KATOR_PPOCR_WORKER_BINARY']?.trim();
      if (override) {
        if (!isAbsoluteExistingFile(override)) return { ok: false, problem: 'worker-missing' };
        bin = override;
      } else {
        const root = resolveRuntimeRoot();
        const exe = workerExecutableName();
        const candidates = [
          path.join(root, 'workers', exe),
          path.join(root, 'bin', exe),
          path.join(root, 'tools', 'benchmarks', 'ocr', 'ppocrv6-rs', 'target', 'release', exe),
          path.join(root, 'tools', 'benchmarks', 'ocr', 'ppocrv6-rs', 'target', 'debug', exe),
        ];
        bin = candidates.find(isExistingFile) ?? null;
      }
    }
    if (!bin) return { ok: false, problem: 'worker-missing' };
    let ffmpegBin: string;
    if (this.#ffmpegBin !== undefined) {
      if (!isExecutableAvailable(this.#ffmpegBin)) return { ok: false, problem: 'ffmpeg-missing' };
      ffmpegBin = this.#ffmpegBin;
    } else {
      try {
        ffmpegBin = resolveRuntimeTool('ffmpeg');
      } catch {
        return { ok: false, problem: 'ffmpeg-missing' };
      }
      if (!isExecutableAvailable(ffmpegBin)) return { ok: false, problem: 'ffmpeg-missing' };
    }
    let ffprobeBin: string;
    if (this.#ffprobeBin !== undefined) {
      if (!isExecutableAvailable(this.#ffprobeBin))
        return { ok: false, problem: 'ffprobe-missing' };
      ffprobeBin = this.#ffprobeBin;
    } else {
      try {
        ffprobeBin = resolveRuntimeTool('ffprobe');
      } catch {
        return { ok: false, problem: 'ffprobe-missing' };
      }
      if (!isExecutableAvailable(ffprobeBin)) return { ok: false, problem: 'ffprobe-missing' };
    }
    return {
      ok: true,
      worker: {
        bin,
        prefixArgs: this.#workerPrefixArgs,
        ffmpegBin,
        ffprobeBin,
        ffprobePrefixArgs: this.#ffprobePrefixArgs,
      },
    };
  }

  #resolveWorker(): ResolvedWorker {
    const resolved = this.#tryResolveWorker();
    if (!resolved.ok) {
      throw new LocalTaskError(
        'LOCAL_TASK_WORKER_UNAVAILABLE',
        'The local OCR worker is not available on this computer.',
      );
    }
    return resolved.worker;
  }

  // ---- lifecycle ---------------------------------------------------------------------------

  async #runTask(record: TaskRecord, worker: ResolvedWorker): Promise<OcrTaskOutcome> {
    let outcome: OcrTaskOutcome = { ok: false, errorCode: 'LOCAL_TASK_WORKER_FAILED' };
    try {
      await withSharedMediaJobSlot(
        async () => {
          if (cancellationRequested(record)) {
            throw new LocalTaskError('LOCAL_TASK_CANCELLED');
          }
          record.state = 'running';
          record.startedAt = this.#now().toISOString();
          const result = await this.#runWorker(record, worker);
          if (result.kind === 'ok') outcome = { ok: true, output: result.output };
          else if (result.kind === 'cancelled') {
            outcome = { ok: false, errorCode: 'LOCAL_TASK_CANCELLED' };
          } else {
            outcome = { ok: false, errorCode: result.code };
          }
        },
        { kind: 'local-ocr', signal: record.controller.signal },
      );
    } catch (error) {
      if (cancellationRequested(record)) {
        outcome = { ok: false, errorCode: 'LOCAL_TASK_CANCELLED' };
      } else if (error instanceof LocalTaskError) {
        outcome = { ok: false, errorCode: error.code };
      } else if (error instanceof Error && error.message === 'MEDIA_JOB_QUEUE_FULL') {
        outcome = { ok: false, errorCode: 'LOCAL_TASK_QUEUE_FULL' };
      } else {
        outcome = { ok: false, errorCode: 'LOCAL_TASK_WORKER_FAILED' };
      }
    }
    this.#finishRecord(record, outcome);
    return outcome;
  }

  #finishRecord(record: TaskRecord, outcome: OcrTaskOutcome): void {
    if (record.cancelTimer) {
      clearTimeout(record.cancelTimer);
      record.cancelTimer = null;
    }
    record.state = outcome.ok
      ? 'completed'
      : outcome.errorCode === 'LOCAL_TASK_CANCELLED'
        ? 'cancelled'
        : 'failed';
    record.errorCode = outcome.ok ? null : outcome.errorCode;
    record.progress = null;
    record.finishedAt = this.#now().toISOString();
    record.child = null;
    record.workDir = null;
    record.cancelFile = null;
    this.#active.delete(record.id);
  }

  #status(record: TaskRecord): LocalTaskStatus {
    return {
      taskId: record.id,
      kind: 'ocr',
      assetId: record.request.assetId,
      state: record.state,
      progress: record.state === 'running' ? record.progress : null,
      errorCode: record.errorCode,
      createdAt: record.createdAt,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
    };
  }

  #trim(): void {
    if (this.#tasks.size <= MAX_RETAINED_TASKS) return;
    for (const [id, task] of this.#tasks) {
      if (this.#tasks.size <= MAX_RETAINED_TASKS) break;
      if (!this.#active.has(id) && !isActiveTaskState(task.state)) this.#tasks.delete(id);
    }
  }

  // ---- worker process ----------------------------------------------------------------------

  async #runWorker(record: TaskRecord, worker: ResolvedWorker): Promise<WorkerRunResult> {
    const workDir = path.join(this.taskDir, record.id);
    const outputPath = path.join(workDir, 'output.json');
    const cancelFile = path.join(workDir, 'cancel');
    try {
      await fsp.mkdir(this.taskDir, { recursive: true, mode: 0o700 });
      await fsp.mkdir(workDir, { recursive: false, mode: 0o700 });
      record.workDir = workDir;
      record.cancelFile = cancelFile;
      fs.writeFileSync(
        path.join(workDir, TASK_OWNER_FILE),
        `${JSON.stringify({ schema: 1, taskId: record.id }, null, 2)}\n`,
        { encoding: 'utf8', mode: 0o600 },
      );
      if (cancellationRequested(record)) {
        return { kind: 'cancelled' };
      }
      const sourceStartMs = await probeSourceStartMs(
        record.request.inputPath,
        worker,
        record.controller.signal,
      );
      if (cancellationRequested(record)) {
        return { kind: 'cancelled' };
      }
      const args = [
        ...worker.prefixArgs,
        '--det',
        record.request.models.det.path,
        '--det-sha256',
        record.request.models.det.sha256.toLowerCase(),
        '--rec',
        record.request.models.rec.path,
        '--rec-sha256',
        record.request.models.rec.sha256.toLowerCase(),
        '--dict',
        record.request.models.dict.path,
        '--dict-sha256',
        record.request.models.dict.sha256.toLowerCase(),
        '--input',
        record.request.inputPath,
        '--output',
        outputPath,
        '--ffmpeg-bin',
        worker.ffmpegBin,
        '--ffprobe-bin',
        worker.ffprobeBin,
        '--width',
        String(record.request.width),
        '--height',
        String(record.request.height),
        '--threads',
        String(record.request.threads ?? DEFAULT_THREADS),
        '--cancel-file',
        cancelFile,
        ...(record.request.region
          ? (() => {
              const pixel = ocrPixelRegion(
                record.request.region,
                record.request.width,
                record.request.height,
              );
              if (!pixel) throw new LocalTaskError('LOCAL_TASK_INVALID_REQUEST');
              return [
                '--roi',
                `${String(pixel.x)},${String(pixel.y)},${String(pixel.w)},${String(pixel.h)}`,
              ];
            })()
          : []),
        ...(record.request.sampleAtMs !== undefined
          ? ['--sample-ms', String(record.request.sampleAtMs)]
          : []),
      ];
      const child = spawn(worker.bin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: workerEnvironment(),
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
      record.child = child;
      let stdoutBytes = 0;
      let stdoutBuffer = '';
      let stdoutOverflow = false;
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        stdoutBytes += Buffer.byteLength(chunk);
        if (stdoutBytes > MAX_STDOUT_BYTES) {
          stdoutOverflow = true;
          this.#terminateChild(record);
          return;
        }
        if (stdoutOverflow) return;
        stdoutBuffer += chunk;
        let newline = stdoutBuffer.indexOf('\n');
        while (newline >= 0) {
          const line = stdoutBuffer.slice(0, newline).trim();
          stdoutBuffer = stdoutBuffer.slice(newline + 1);
          const progress = PROGRESS_PATTERN.exec(line);
          if (progress?.[1] && record.state === 'running') {
            record.progress = Math.min(1, Math.max(0, Number(progress[1])));
          }
          newline = stdoutBuffer.indexOf('\n');
        }
      });
      // Worker stderr can name paths or media; discard it rather than retaining or forwarding it.
      child.stderr?.resume();
      if (cancellationRequested(record)) {
        this.#writeCancelFile(record);
        this.#scheduleCancelKill(record);
      }
      let timedOut = false;
      const timeoutMs =
        this.#timeoutMs ?? mediaJobTimeoutMs(30_000, record.request.durationSeconds);
      const timeout = setTimeout(() => {
        timedOut = true;
        this.#terminateChild(record);
      }, timeoutMs);
      timeout.unref?.();

      const exit = await new Promise<{
        readonly code: number | null;
        readonly signal: NodeJS.Signals | null;
        readonly error: NodeJS.ErrnoException | null;
      }>((resolve) => {
        let resolved = false;
        const finish = (
          code: number | null,
          signal: NodeJS.Signals | null,
          error: NodeJS.ErrnoException | null = null,
        ) => {
          if (resolved) return;
          resolved = true;
          resolve({ code, signal, error });
        };
        child.once('error', (error: NodeJS.ErrnoException) => {
          finish(null, null, error);
        });
        child.once('close', (code, signal) => finish(code, signal));
      });
      clearTimeout(timeout);
      if (record.cancelTimer) {
        clearTimeout(record.cancelTimer);
        record.cancelTimer = null;
      }
      record.child = null;
      if (stdoutOverflow) return { kind: 'failed', code: 'LOCAL_TASK_INVALID_OUTPUT' };
      if (cancellationRequested(record) || exit.code === 130) {
        return { kind: 'cancelled' };
      }
      if (timedOut) return { kind: 'failed', code: 'LOCAL_TASK_TIMEOUT' };
      if (exit.error) {
        return {
          kind: 'failed',
          code:
            exit.error.code === 'ENOENT'
              ? 'LOCAL_TASK_WORKER_UNAVAILABLE'
              : 'LOCAL_TASK_WORKER_FAILED',
        };
      }
      if (exit.code !== 0) return { kind: 'failed', code: 'LOCAL_TASK_WORKER_FAILED' };
      const output = await this.#readWorkerOutput(
        outputPath,
        record.request.durationSeconds,
        sourceStartMs,
        record.request.sampleAtMs !== undefined,
      );
      if (record.request.confirmOutput) {
        let problem: LocalTaskErrorCode | null;
        try {
          problem = await record.request.confirmOutput(output);
        } catch {
          return { kind: 'failed', code: 'LOCAL_TASK_WORKER_FAILED' };
        }
        if (problem) return { kind: 'failed', code: problem };
      }
      return { kind: 'ok', output };
    } catch (error) {
      if (cancellationRequested(record)) {
        return { kind: 'cancelled' };
      }
      if (error instanceof LocalTaskError) {
        return { kind: 'failed', code: error.code };
      }
      return { kind: 'failed', code: 'LOCAL_TASK_WORKER_FAILED' };
    } finally {
      if (record.cancelTimer) {
        clearTimeout(record.cancelTimer);
        record.cancelTimer = null;
      }
      record.child = null;
      await fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async #readWorkerOutput(
    outputPath: string,
    durationSeconds: number | null,
    sourceStartMs: number,
    sampleMode: boolean,
  ): Promise<OcrWorkerOutput> {
    let stat: fs.Stats;
    try {
      stat = await fsp.lstat(outputPath);
    } catch {
      throw new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > MAX_OUTPUT_BYTES) {
      throw new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
    }
    let raw: unknown;
    try {
      raw = JSON.parse(await fsp.readFile(outputPath, 'utf8')) as unknown;
    } catch {
      throw new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
    }
    return parseWorkerOutput(raw, durationSeconds, sourceStartMs, sampleMode);
  }

  #requestRuntimeCancel(record: TaskRecord): void {
    if (record.cancelFile) this.#writeCancelFile(record);
    if (record.child) this.#scheduleCancelKill(record);
  }

  #writeCancelFile(record: TaskRecord): void {
    if (!record.cancelFile) return;
    try {
      fs.writeFileSync(record.cancelFile, 'cancel\n', { encoding: 'utf8', mode: 0o600 });
    } catch {
      // The worker may already have exited; the close path still settles the task.
    }
  }

  #scheduleCancelKill(record: TaskRecord): void {
    if (record.cancelTimer || !record.child) return;
    record.cancelTimer = setTimeout(() => {
      record.cancelTimer = null;
      this.#terminateChild(record);
    }, this.#cancelGraceMs);
    record.cancelTimer.unref?.();
  }

  #terminateChild(record: TaskRecord): void {
    const child = record.child;
    if (!child || !child.pid) return;
    if (process.platform === 'win32') {
      const systemRoot = process.env['SystemRoot'] ?? process.env['WINDIR'] ?? 'C:\\Windows';
      const taskkill = path.join(systemRoot, 'System32', 'taskkill.exe');
      const killer = spawn(taskkill, ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.once('error', () => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Already exited.
        }
      });
      killer.once('close', (code) => {
        if (code !== 0 && child.exitCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Already exited.
          }
        }
      });
    } else {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          // Already exited.
        }
      }
    }
  }
}
