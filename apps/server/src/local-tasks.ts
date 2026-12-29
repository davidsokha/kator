import { kramaPreview, KRAMA_ENCODER } from './krama.js';
import { VoiceSession } from './voice-session.js';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type DiagnosticLocalTaskBackend,
  type LocalModelId,
  type LocalModelUnavailable,
  type AsrMode,
  type AsrRange,
  type AsrWorkerProblem,
  type LocalTaskErrorCode,
  type LocalTaskKind,
  type LocalTaskStatus,
  type LocalTasksResponse,
  type OcrRegion,
  type OcrWorkerProblem,
  type TtsWorkerProblem,
} from '@kator/contracts';
import type { DiagnosticEventInput } from './diagnostics/diagnostics-store.js';
import {
  parseGpuDevicesReport,
  selectWhisperVulkanDevice,
  type GpuDevice,
} from './gpu-selection.js';
import { graphicsName, type LocalAiHardware } from './hardware.js';
import { withSharedMediaJobSlot } from './media-job-slot.js';
import { mediaJobTimeoutMs } from './media-proxy.js';
import { ocrPixelRegion, parseOcrRegion } from './ocr-region.js';
import { ServerOperationError } from './project/project-manager.js';
import { resolveRuntimeRoot, resolveRuntimeTool, runtimePath } from './runtime-tools.js';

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

export interface AsrWorkerRequest {
  readonly assetId: string;
  readonly inputPath: string;
  readonly durationSeconds: number | null;
  readonly mode: AsrMode;
  readonly language?: string | null | undefined;
  readonly range?: AsrRange | undefined;
  readonly model:
    | {
        readonly id: 'sensevoice-small';
        readonly model: OcrWorkerModelArtifact;
        readonly tokens: OcrWorkerModelArtifact;
      }
    | {
        readonly id: 'cohere-transcribe-2-nano' | 'whisper-large-v3-turbo' | 'krama-km';
        readonly model: OcrWorkerModelArtifact;
      };
  readonly threads?: number | undefined;
  readonly confirmOutput?: (
    output: AsrWorkerOutput,
  ) => LocalTaskErrorCode | null | Promise<LocalTaskErrorCode | null>;
}

export interface AsrWorkerSegment {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
  readonly language: string | null;
  /** When each piece of `text` is spoken, as [UTF-16 offset, milliseconds]; Krama only. */
  readonly marks?: readonly (readonly [number, number])[] | undefined;
}

export interface AsrWorkerOutput {
  readonly segments: readonly AsrWorkerSegment[];
  readonly engine: string;
  readonly device: string;
}

export type AsrTaskOutcome =
  | { readonly ok: true; readonly output: AsrWorkerOutput }
  | { readonly ok: false; readonly errorCode: LocalTaskErrorCode };

export interface AsrTaskHandle {
  readonly task: LocalTaskStatus;
  readonly settled: Promise<AsrTaskOutcome>;
}

export interface TtsWorkerRequest {
  readonly onBackend?: ((backend: 'cuda' | 'vulkan' | 'cpu' | 'cpu-fallback') => void) | undefined;
  readonly assetId: string;
  readonly text: string;
  readonly modelPath: string;
  readonly referenceAudioPath?: string | null | undefined;
  readonly referenceText?: string | null | undefined;
  readonly referenceOnly?: boolean;
  readonly cfg?: number;
  readonly steps?: number | undefined;
  readonly confirmOutput?: (
    wavPath: string,
  ) => LocalTaskErrorCode | null | Promise<LocalTaskErrorCode | null>;
}

export interface TtsWorkerOutput {
  readonly wavPath: string;
}

export interface KokoroTtsWorkerRequest {
  readonly onBackend?: ((backend: 'vulkan' | 'cpu' | 'cpu-fallback') => void) | undefined;
  readonly assetId: string;
  readonly text: string;
  readonly modelPath: string;
  readonly voicePath: string;
  readonly speed?: number | undefined;
  readonly threads?: number | undefined;
  readonly confirmOutput?: (
    wavPath: string,
  ) => LocalTaskErrorCode | null | Promise<LocalTaskErrorCode | null>;
}

export type TtsTaskOutcome =
  | { readonly ok: true; readonly output: TtsWorkerOutput }
  | { readonly ok: false; readonly errorCode: LocalTaskErrorCode };

export interface TtsTaskHandle {
  readonly task: LocalTaskStatus;
  readonly settled: Promise<TtsTaskOutcome>;
}

export interface LocalTaskSupervisorOptions {
  readonly taskDir: string;
  /** Test/development override; defaults to the bundled worker, env override, or built worker. */
  readonly workerBin?: string | undefined;
  readonly workerPrefixArgs?: readonly string[] | undefined;
  /** Test/development override for the native speech worker. */
  readonly speechWorkerBin?: string | undefined;
  readonly speechWorkerPrefixArgs?: readonly string[] | undefined;
  readonly sherpaDll?: string | undefined;
  /** Test/development override: one whisper-cli build, always run as the CPU backend. */
  readonly whisperCliBin?: string | undefined;
  /**
   * Test override for the folders searched for whisper builds (`cpu/` and optional `vulkan/`;
   * normally the packaged runtime's `workers/whisper`, then `build/runtime-deps/.../tools/whisper/*`).
   */
  readonly whisperRuntimeRoots?: readonly string[] | undefined;
  /** Test/development override: one crispasr build, always run as the CPU backend. */
  readonly crispasrBin?: string | undefined;
  /**
   * Test override for the folders searched for CrispASR builds (`cpu/` and optional `vulkan/`;
   * normally the packaged runtime's `workers/crispasr`, then `build/runtime-deps/.../tools/crispasr/*`).
   */
  readonly crispasrRuntimeRoots?: readonly string[] | undefined;
  /** Test/development override for the native VoxPocket TTS binary. */
  readonly voxpocketBin?: string | undefined;
  readonly voxpocketPrefixArgs?: readonly string[] | undefined;
  /**
   * Test override for the folders searched for a `cpu/` VoxPocket build (normally the packaged
   * runtime's `workers/voxpocket`, then `build/runtime-deps/.../tools/voxpocket/*`).
   */
  readonly voxpocketRuntimeRoots?: readonly string[] | undefined;
  /** The separately installed CUDA voice worker, or null. Only set where that package can run. */
  readonly kramaRoot?: string;
  readonly installedCudaVoice?: (() => Promise<string | null>) | undefined;
  readonly ffmpegBin?: string | undefined;
  readonly ffprobeBin?: string | undefined;
  /** Test/development override prefix for the probe binary. */
  readonly ffprobePrefixArgs?: readonly string[] | undefined;
  /** Overrides the duration-scaled timeout (tests). */
  readonly timeoutMs?: number | undefined;
  readonly cancelGraceMs?: number | undefined;
  readonly now?: (() => Date) | undefined;
  readonly onDiagnostic?: ((event: DiagnosticEventInput) => void) | undefined;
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
  readonly kind: LocalTaskKind;
  readonly assetId: string;
  readonly modelId?: LocalModelId | undefined;
  backend?: DiagnosticLocalTaskBackend | undefined;
  readonly request?: OcrWorkerRequest;
  readonly controller: AbortController;
  readonly createdAt: string;
  readonly settled: Promise<unknown>;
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

function speechWorkerExecutableName(): string {
  return process.platform === 'win32' ? 'kator-speech-worker.exe' : 'kator-speech-worker';
}

/** Optional text timing. Offsets and times must ascend and stay inside the segment. */
function parseSegmentMarks(
  value: unknown,
  raw: string,
  text: string,
  rangeOffsetMs: number,
  startMs: number,
  endMs: number,
): (readonly [number, number])[] | undefined {
  if (value === undefined) return undefined;
  const invalid = () => new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
  if (!Array.isArray(value) || value.length > raw.length) throw invalid();
  const trimmed = raw.length - raw.trimStart().length;
  const marks: (readonly [number, number])[] = [];
  let lastOffset = -1;
  let lastMs = startMs;
  for (const item of value as unknown[]) {
    if (!Array.isArray(item) || item.length !== 2) throw invalid();
    const [offset, at] = item as unknown[];
    if (!Number.isInteger(offset) || !Number.isInteger(at)) throw invalid();
    const ms = (at as number) + rangeOffsetMs;
    if ((offset as number) <= lastOffset || ms < lastMs || ms > endMs) throw invalid();
    lastOffset = offset as number;
    lastMs = ms;
    const shifted = Math.max(0, lastOffset - trimmed);
    if (shifted >= text.length) break;
    marks.push([shifted, ms]);
  }
  return marks.length > 0 ? marks : undefined;
}

/** Validates a speech worker result; exported for tests. */
export function parseAsrWorkerOutput(raw: string, rangeOffsetMs: number): AsrWorkerOutput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj['contract'] !== 'kator-transcript-draft' || !Array.isArray(obj['segments'])) {
    throw new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
  }
  const engine =
    typeof obj['engine'] === 'string' && obj['engine'] ? obj['engine'] : 'kator-speech-worker';
  const device = typeof obj['device'] === 'string' && obj['device'] ? obj['device'] : 'cpu';
  const segments: AsrWorkerSegment[] = [];
  for (const item of obj['segments']) {
    if (segments.length >= MAX_CUES) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
    }
    const seg = item as Record<string, unknown>;
    const startRaw = seg['start_ms'];
    const endRaw = seg['end_ms'];
    const textRaw = seg['text'];
    if (
      typeof startRaw !== 'number' ||
      !Number.isFinite(startRaw) ||
      startRaw < 0 ||
      typeof endRaw !== 'number' ||
      !Number.isFinite(endRaw) ||
      endRaw < startRaw ||
      typeof textRaw !== 'string'
    ) {
      throw new LocalTaskError('LOCAL_TASK_INVALID_OUTPUT');
    }
    const text = textRaw.trim().slice(0, MAX_CUE_TEXT_LENGTH);
    if (!text) continue;
    const startMs = Math.round(startRaw) + rangeOffsetMs;
    const endMs = Math.max(startMs + 1, Math.round(endRaw) + rangeOffsetMs);
    const language =
      typeof seg['language'] === 'string' && seg['language'].trim() ? seg['language'].trim() : null;
    const marks = parseSegmentMarks(seg['marks'], textRaw, text, rangeOffsetMs, startMs, endMs);
    segments.push({ startMs, endMs, text, language, ...(marks ? { marks } : {}) });
  }
  return { segments, engine, device };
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

interface SpawnResult {
  readonly code: number | null;
  readonly error: NodeJS.ErrnoException | null;
  readonly timedOut: boolean;
}

/** whisper-cli builds next to each other: CPU always, Vulkan when packaged. */
interface WhisperBuilds {
  readonly cpu: string;
  readonly vulkan?: string | undefined;
}

type WhisperAttempt =
  | { readonly backend: 'vulkan'; readonly bin: string; readonly device: number }
  | { readonly backend: 'cpu'; readonly bin: string };

/** kator-speech-worker `whisper` exits 4 when whisper-cli cannot start and 5 when it fails. */
const WHISPER_BACKEND_FAILURE_EXITS = new Set([4, 5]);
const GPU_PROBE_TIMEOUT_MS = 15_000;

export class LocalTaskSupervisor {
  readonly taskDir: string;
  readonly #workerBin: string | undefined;
  readonly #workerPrefixArgs: readonly string[];
  readonly #speechWorkerBin: string | undefined;
  readonly #speechWorkerPrefixArgs: readonly string[];
  readonly #sherpaDll: string | undefined;
  readonly #whisperCliBin: string | undefined;
  readonly #whisperRuntimeRoots: readonly string[] | undefined;
  readonly #crispasrBin: string | undefined;
  readonly #crispasrRuntimeRoots: readonly string[] | undefined;
  /** The Vulkan device chosen once per process; null means the CPU build. */
  readonly #voice = new VoiceSession();
  #cudaRetryAt = 0;
  /** Set while the installed CUDA worker is being removed, so no new line starts it. */
  #cudaRemoving = false;
  readonly #kramaRoot: string | undefined;
  readonly #installedCudaVoice: (() => Promise<string | null>) | undefined;
  #voiceRetryAt = 0;
  #probeRetryAt = 0;
  #ttsBatchSlotDepth = 0;
  #whisperGpu: Promise<{
    readonly index: number;
    readonly name: string;
    /** Every device the driver reported, not only the chosen one. */
    readonly devices: readonly GpuDevice[];
    readonly voiceEligible: boolean;
    readonly parallelVoiceEligible: boolean;
    readonly nvidia: boolean;
    readonly cudaSupported: boolean;
  } | null> | null = null;
  /** Set after a Vulkan transcription fails; later runs go straight to the CPU build. */
  #whisperVulkanFailed = false;
  #crispasrVulkanFailed = false;
  readonly #voxpocketBin: string | undefined;
  readonly #voxpocketPrefixArgs: readonly string[];
  readonly #voxpocketRuntimeRoots: readonly string[] | undefined;
  readonly #ffmpegBin: string | undefined;
  readonly #ffprobeBin: string | undefined;
  readonly #ffprobePrefixArgs: readonly string[];
  readonly #timeoutMs: number | undefined;
  readonly #cancelGraceMs: number;
  readonly #now: () => Date;
  readonly #onDiagnostic: ((event: DiagnosticEventInput) => void) | undefined;
  readonly #tasks = new Map<string, TaskRecord>();
  readonly #active = new Set<string>();

  constructor(options: LocalTaskSupervisorOptions) {
    this.taskDir = path.resolve(options.taskDir);
    this.#workerBin = options.workerBin;
    this.#workerPrefixArgs = options.workerPrefixArgs ?? [];
    this.#speechWorkerBin = options.speechWorkerBin;
    this.#speechWorkerPrefixArgs = options.speechWorkerPrefixArgs ?? [];
    this.#sherpaDll = options.sherpaDll;
    this.#whisperCliBin = options.whisperCliBin;
    this.#whisperRuntimeRoots = options.whisperRuntimeRoots;
    this.#crispasrBin = options.crispasrBin;
    this.#crispasrRuntimeRoots = options.crispasrRuntimeRoots;
    this.#voxpocketBin = options.voxpocketBin;
    this.#voxpocketPrefixArgs = options.voxpocketPrefixArgs ?? [];
    this.#voxpocketRuntimeRoots = options.voxpocketRuntimeRoots;
    this.#kramaRoot = options.kramaRoot;
    this.#installedCudaVoice = options.installedCudaVoice;
    this.#ffmpegBin = options.ffmpegBin;
    this.#ffprobeBin = options.ffprobeBin;
    this.#ffprobePrefixArgs = options.ffprobePrefixArgs ?? [];
    this.#timeoutMs = options.timeoutMs;
    this.#cancelGraceMs = options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS;
    this.#now = options.now ?? (() => new Date());
    this.#onDiagnostic = options.onDiagnostic;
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

  /** Whether the native speech worker and its dependencies can be started for a mode. */
  asrWorkerAvailability(mode: AsrMode): {
    readonly available: boolean;
    readonly problem: AsrWorkerProblem | null;
  } {
    const resolved = this.#tryResolveAsrWorker(mode);
    return resolved.ok
      ? { available: true, problem: null }
      : { available: false, problem: resolved.problem };
  }

  /** Whether the native VoxPocket TTS runtime binary can be started. */
  ttsWorkerAvailability(): {
    readonly available: boolean;
    readonly problem: TtsWorkerProblem | null;
  } {
    const resolved = this.#tryResolveTtsWorker();
    return resolved.ok
      ? { available: true, problem: null }
      : { available: false, problem: resolved.problem };
  }

  /** Whether CrispASR can be started for Kokoro-82M English narration. */
  kokoroWorkerAvailability(): {
    readonly available: boolean;
    readonly problem: TtsWorkerProblem | null;
  } {
    return this.#resolveCrispasrBuilds(resolveRuntimeRoot())
      ? { available: true, problem: null }
      : { available: false, problem: 'worker-missing' };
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
    const pending: Promise<unknown>[] = [];
    for (const task of this.#tasks.values()) {
      if (isActiveTaskState(task.state)) {
        this.cancel(task.id);
        pending.push(task.settled);
      }
    }
    await Promise.allSettled(pending);
    this.#voice.release();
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
    const record: TaskRecord & { readonly request: OcrWorkerRequest } = {
      id: taskId,
      kind: 'ocr',
      assetId: normalized.assetId,
      modelId: 'pp-ocrv6-small',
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

  /**
   * Starts one native speech-to-text (ASR) worker task on the shared background slot.
   * Extracts 16 kHz mono PCM WAV into the task's private directory, invokes `kator-speech-worker`,
   * validates the draft transcript JSON, and calls `confirmOutput` before completion.
   */
  submitAsr(request: AsrWorkerRequest): AsrTaskHandle {
    const normalized = this.#validateAsrRequest(request);
    const worker =
      normalized.model.id === 'krama-km'
        ? this.#kramaWorker()
        : this.#resolveAsrWorker(normalized.mode);
    if (!worker) throw new LocalTaskError('LOCAL_TASK_WORKER_UNAVAILABLE');
    this.#sweepStaleTasks();
    const taskId = `task-${randomBytes(8).toString('hex')}`;
    let resolveSettled!: (outcome: AsrTaskOutcome) => void;
    const settled = new Promise<AsrTaskOutcome>((resolve) => {
      resolveSettled = resolve;
    });
    const record: TaskRecord = {
      id: taskId,
      kind: 'asr',
      assetId: normalized.assetId,
      ...(normalized.model.id !== 'sensevoice-small' ? { modelId: normalized.model.id } : {}),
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
    void this.#runAsrTask(record, normalized, worker)
      .then((outcome) => resolveSettled(outcome))
      .catch(() => {
        const outcome: AsrTaskOutcome = {
          ok: false,
          errorCode: 'LOCAL_TASK_WORKER_FAILED',
        };
        this.#finishRecord(record, outcome);
        resolveSettled(outcome);
      });
    return { task, settled };
  }

  /**
   * Starts one native VoxPocket TTS generation task on the shared background slot.
   * Writes a staging WAV inside the task's private directory and runs `confirmOutput`
   * before the staging directory is cleaned up.
   */
  submitTts(request: TtsWorkerRequest): TtsTaskHandle {
    const invalid = () => new LocalTaskError('LOCAL_TASK_INVALID_REQUEST');
    const hasRefAudio =
      typeof request.referenceAudioPath === 'string' && request.referenceAudioPath.length > 0;
    const hasRefText =
      typeof request.referenceText === 'string' && request.referenceText.trim().length > 0;
    const refMismatch = hasRefAudio !== hasRefText;
    if (
      !request ||
      !request.assetId ||
      request.assetId.length > 128 ||
      typeof request.text !== 'string' ||
      !request.text.trim() ||
      !isAbsoluteExistingFile(request.modelPath) ||
      refMismatch ||
      (hasRefAudio && !isAbsoluteExistingFile(request.referenceAudioPath!))
    ) {
      throw invalid();
    }
    const resolved = this.#tryResolveTtsWorker();
    if (!resolved.ok) throw new LocalTaskError('LOCAL_TASK_WORKER_UNAVAILABLE');
    this.#sweepStaleTasks();
    const taskId = `task-${randomBytes(8).toString('hex')}`;
    let resolveSettled!: (outcome: TtsTaskOutcome) => void;
    const settled = new Promise<TtsTaskOutcome>((resolve) => {
      resolveSettled = resolve;
    });
    const modelBaseName = path.basename(request.modelPath).toLowerCase();
    const ttsModelId: LocalModelId | undefined = modelBaseName.includes('voxcpm2')
      ? 'voxcpm2'
      : modelBaseName.includes('voxpocket')
        ? 'voxpocket-v6.3'
        : undefined;
    const record: TaskRecord = {
      id: taskId,
      kind: 'tts',
      assetId: request.assetId,
      ...(ttsModelId ? { modelId: ttsModelId } : {}),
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
    void this.#runTtsTask(record, request, resolved.worker)
      .then((outcome) => resolveSettled(outcome))
      .catch(() => {
        const outcome: TtsTaskOutcome = {
          ok: false,
          errorCode: 'LOCAL_TASK_WORKER_FAILED',
        };
        this.#finishRecord(record, outcome);
        resolveSettled(outcome);
      });
    return { task, settled };
  }

  /**
   * Starts one Kokoro-82M English TTS task via CrispASR (Vulkan when available, falling back to CPU).
   */
  submitKokoroTts(request: KokoroTtsWorkerRequest): TtsTaskHandle {
    const invalid = () => new LocalTaskError('LOCAL_TASK_INVALID_REQUEST');
    if (
      !request ||
      !request.assetId ||
      request.assetId.length > 128 ||
      typeof request.text !== 'string' ||
      !request.text.trim() ||
      !isAbsoluteExistingFile(request.modelPath) ||
      !isAbsoluteExistingFile(request.voicePath) ||
      (request.speed !== undefined &&
        (!Number.isFinite(request.speed) || request.speed < 0.5 || request.speed > 2.0))
    ) {
      throw invalid();
    }
    const crispasr = this.#resolveCrispasrBuilds(resolveRuntimeRoot());
    if (!crispasr) throw new LocalTaskError('LOCAL_TASK_WORKER_UNAVAILABLE');
    this.#sweepStaleTasks();
    const taskId = `task-${randomBytes(8).toString('hex')}`;
    let resolveSettled!: (outcome: TtsTaskOutcome) => void;
    const settled = new Promise<TtsTaskOutcome>((resolve) => {
      resolveSettled = resolve;
    });
    const record: TaskRecord = {
      id: taskId,
      kind: 'tts',
      assetId: request.assetId,
      modelId: 'kokoro-82m',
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
    void this.#runKokoroTtsTask(record, request, crispasr)
      .then((outcome) => resolveSettled(outcome))
      .catch(() => {
        const outcome: TtsTaskOutcome = {
          ok: false,
          errorCode: 'LOCAL_TASK_WORKER_FAILED',
        };
        this.#finishRecord(record, outcome);
        resolveSettled(outcome);
      });
    return { task, settled };
  }

  async #runKokoroTtsTask(
    record: TaskRecord,
    request: KokoroTtsWorkerRequest,
    crispasr: WhisperBuilds,
  ): Promise<TtsTaskOutcome> {
    let outcome: TtsTaskOutcome;
    try {
      const result = await withSharedMediaJobSlot(
        () => this.#executeKokoroTtsWorker(record, request, crispasr),
        { signal: record.controller.signal },
      );
      if (result.kind === 'ok') {
        outcome = { ok: true, output: result.output };
      } else if (result.kind === 'cancelled') {
        outcome = { ok: false, errorCode: 'LOCAL_TASK_CANCELLED' };
      } else {
        outcome = { ok: false, errorCode: result.code };
      }
    } catch (error) {
      if (cancellationRequested(record)) {
        outcome = { ok: false, errorCode: 'LOCAL_TASK_CANCELLED' };
      } else if (error instanceof Error && error.message === 'MEDIA_JOB_QUEUE_FULL') {
        outcome = { ok: false, errorCode: 'LOCAL_TASK_QUEUE_FULL' };
      } else {
        outcome = { ok: false, errorCode: 'LOCAL_TASK_WORKER_FAILED' };
      }
    }
    this.#finishRecord(record, outcome);
    return outcome;
  }

  async #executeKokoroTtsWorker(
    record: TaskRecord,
    request: KokoroTtsWorkerRequest,
    crispasr: WhisperBuilds,
  ): Promise<
    | { readonly kind: 'ok'; readonly output: TtsWorkerOutput }
    | { readonly kind: 'cancelled' }
    | { readonly kind: 'failed'; readonly code: LocalTaskErrorCode }
  > {
    if (cancellationRequested(record)) return { kind: 'cancelled' };
    this.#voice.release();
    record.state = 'running';
    record.startedAt = this.#now().toISOString();
    record.progress = 0.1;
    const workDir = path.join(this.taskDir, record.id);
    const wavPath = path.join(workDir, 'kokoro-output.wav');
    record.workDir = workDir;
    const timeoutMs = this.#timeoutMs ?? 180_000;

    try {
      await fsp.mkdir(workDir, { recursive: true, mode: 0o700 });
      await fsp.writeFile(
        path.join(workDir, TASK_OWNER_FILE),
        JSON.stringify({ schema: 1, taskId: record.id }),
        { mode: 0o600 },
      );

      const probe = this.#speechProbe();
      const gpu =
        probe && crispasr.vulkan && !this.#crispasrVulkanFailed
          ? await this.#whisperGpuDevice(probe)
          : null;
      if (cancellationRequested(record)) return { kind: 'cancelled' };

      const attempts: WhisperAttempt[] = [];
      if (gpu && crispasr.vulkan) {
        attempts.push({ backend: 'vulkan', bin: crispasr.vulkan, device: gpu.index });
      }
      attempts.push({ backend: 'cpu', bin: crispasr.cpu });

      const threads = String(request.threads ?? DEFAULT_THREADS);
      let exit: SpawnResult | null = null;
      for (let i = 0; i < attempts.length; i++) {
        const attempt = attempts[i]!;
        const backend: DiagnosticLocalTaskBackend = i > 0 ? 'cpu-fallback' : attempt.backend;
        record.backend = backend;
        request.onBackend?.(backend);
        const args = [
          '--backend',
          'kokoro',
          '-m',
          request.modelPath,
          '--voice',
          request.voicePath,
          '-l',
          'en',
          '-t',
          threads,
          ...(request.speed !== undefined ? ['--tts-speed', String(request.speed)] : []),
          '--tts',
          request.text,
          '--tts-output',
          wavPath,
        ];
        await fsp.rm(wavPath, { force: true });
        exit = await this.#spawnTracked(
          record,
          attempt.bin,
          args,
          timeoutMs,
          [path.dirname(attempt.bin)],
          attempt.backend === 'vulkan'
            ? { GGML_VK_VISIBLE_DEVICES: String(attempt.device) }
            : undefined,
        );
        if (cancellationRequested(record)) return { kind: 'cancelled' };
        if (exit.timedOut) return { kind: 'failed', code: 'LOCAL_TASK_TIMEOUT' };
        if (!exit.error && exit.code === 0 && isExistingFile(wavPath)) break;
        if (attempt.backend !== 'vulkan') break;
        this.#crispasrVulkanFailed = true;
      }

      if (!exit || exit.error || exit.code !== 0 || !isExistingFile(wavPath)) {
        return {
          kind: 'failed',
          code:
            exit?.error?.code === 'ENOENT'
              ? 'LOCAL_TASK_WORKER_UNAVAILABLE'
              : 'LOCAL_TASK_WORKER_FAILED',
        };
      }

      record.progress = 0.9;
      if (request.confirmOutput) {
        const refusal = await request.confirmOutput(wavPath);
        if (refusal) return { kind: 'failed', code: refusal };
      }
      return { kind: 'ok', output: { wavPath } };
    } finally {
      await fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  #tryResolveTtsWorker():
    | {
        readonly ok: true;
        readonly worker: { readonly bin: string; readonly prefixArgs: readonly string[] };
      }
    | { readonly ok: false; readonly problem: TtsWorkerProblem } {
    const runtimeRoot = resolveRuntimeRoot();
    const exeName = process.platform === 'win32' ? 'voxcpm_tts.exe' : 'voxcpm_tts';
    // Builds from scripts/build-voxpocket-runtime.mjs, newest first.
    const preparedVoxDir = path.resolve(
      'build',
      'runtime-deps',
      `${process.platform}-${process.arch}`,
      'tools',
      'voxpocket',
    );
    const prepared = fs.existsSync(preparedVoxDir)
      ? fs
          .readdirSync(preparedVoxDir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => path.join(preparedVoxDir, entry.name))
          .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
      : [];
    // The packaged CPU build, then prepared builds; then single-binary layouts from earlier
    // packaging and the research build.
    const roots = this.#voxpocketRuntimeRoots ?? [
      ...(runtimeRoot ? [runtimePath(runtimeRoot, 'workers', 'voxpocket')] : []),
      ...prepared,
    ];
    const candidates = this.#voxpocketBin
      ? [this.#voxpocketBin]
      : this.#voxpocketRuntimeRoots
        ? roots.map((root) => path.join(root, 'cpu', exeName))
        : [
            process.env['KATOR_VOXPOCKET_BINARY']?.trim(),
            ...roots.map((root) => path.join(root, 'cpu', exeName)),
            runtimeRoot ? runtimePath(runtimeRoot, 'workers', exeName) : undefined,
            runtimeRoot ? path.join(runtimeRoot, 'bin', exeName) : undefined,
            ...prepared.map((dir) => path.join(dir, exeName)),
          ].filter((value): value is string => Boolean(value));
    const bin = candidates.find((candidate) => isExecutableAvailable(candidate));
    if (!bin) return { ok: false, problem: 'worker-missing' };
    return { ok: true, worker: { bin, prefixArgs: this.#voxpocketPrefixArgs } };
  }

  /**
   * Why the separate CUDA voice worker cannot be installed here, or null when it can: this build has
   * no CUDA worker of its own, its voice runtime can use one, and the selected GPU is supported.
   */
  async cudaVoiceUnavailable(): Promise<LocalModelUnavailable | null> {
    if (!this.#installedCudaVoice) return 'windows';
    const resolved = this.#tryResolveTtsWorker();
    if (!resolved.ok) return 'runtime';
    const { bin } = resolved.worker;
    const root = path.dirname(path.dirname(bin));
    if (path.basename(path.dirname(bin)) !== 'cpu' || !isExistingFile(path.join(root, 'pipe-v1')))
      return 'runtime';
    if (isExecutableAvailable(path.join(root, 'cuda', path.basename(bin)))) return 'included';
    const probe = this.#speechProbe();
    const gpu = probe ? await this.#whisperGpuDevice(probe) : null;
    return gpu?.voiceEligible && gpu.cudaSupported ? null : 'gpu';
  }

  /**
   * The builds of the voice worker to try, best first, or null when `bin` is a single
   * build for the CPU.
   */
  async #voiceBackends(bin: string) {
    const root = path.dirname(path.dirname(bin));
    if (path.basename(path.dirname(bin)) !== 'cpu' || !isExistingFile(path.join(root, 'pipe-v1')))
      return null;
    const bundledCuda = path.join(root, 'cuda', path.basename(bin));
    const cuda = isExecutableAvailable(bundledCuda)
      ? bundledCuda
      : ((await this.#installedCudaVoice?.()) ?? bundledCuda);
    const vulkan = path.join(root, 'vulkan', path.basename(bin));
    const hasCuda = !this.#cudaRemoving && isExecutableAvailable(cuda);
    const hasVulkan = isExecutableAvailable(vulkan);
    const nowMs = this.#now().getTime();
    const probe =
      (hasCuda && nowMs >= this.#cudaRetryAt) || (hasVulkan && nowMs >= this.#voiceRetryAt)
        ? this.#speechProbe()
        : null;
    const gpu = probe ? await this.#whisperGpuDevice(probe) : null;
    const backends: Array<'cuda' | 'vulkan' | 'cpu'> = [];
    if (gpu?.voiceEligible && gpu.nvidia && hasCuda && nowMs >= this.#cudaRetryAt)
      backends.push('cuda');
    if (gpu?.voiceEligible && hasVulkan && nowMs >= this.#voiceRetryAt) backends.push('vulkan');
    backends.push('cpu');
    return { backends, cuda, vulkan, hasCuda, hasVulkan, gpu };
  }

  /** The graphics cards the speech worker sees, and what transcription and voices run on now. */
  async hardware(): Promise<LocalAiHardware> {
    const probe = this.#speechProbe();
    const gpu = probe ? await this.#whisperGpuDevice(probe) : null;
    const asr = this.#tryResolveAsrWorker('accurate');
    const tts = this.#tryResolveTtsWorker();
    return {
      devices: gpu?.devices ?? [],
      uses: {
        transcription: !asr.ok
          ? null
          : gpu && asr.worker.whisper?.vulkan && !this.#whisperVulkanFailed
            ? 'gpu'
            : 'cpu',
        voice: tts.ok ? ((await this.#voiceBackends(tts.worker.bin))?.backends[0] ?? 'cpu') : null,
        gpu: gpu ? graphicsName(gpu.name) : null,
        canAddCuda:
          (await this.cudaVoiceUnavailable()) === null &&
          (await this.#installedCudaVoice?.()) === null,
      },
    };
  }

  /** Runs `remove` with the installed CUDA worker stopped. Refuses while it is generating. */
  async removingCudaVoice<T>(bin: string, remove: () => Promise<T>): Promise<T> {
    this.#cudaRemoving = true;
    try {
      if (!(await this.#voice.releaseExecutable(bin)))
        throw new ServerOperationError(
          'MODEL_BUSY',
          'Wait for voice generation to finish, then remove NVIDIA acceleration.',
          409,
        );
      return await remove();
    } finally {
      this.#cudaRemoving = false;
    }
  }

  /**
   * Acquires the shared media-job slot once for a multi-line dubbing TTS batch so
   * `submitTts` calls within the batch can run concurrently on a multi-slot GPU pool
   * while still excluding export/ASR/OCR contention.
   */
  async runTtsBatch<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.#ttsBatchSlotDepth > 0) return fn();
    return withSharedMediaJobSlot(
      async () => {
        this.#ttsBatchSlotDepth += 1;
        try {
          return await fn();
        } finally {
          this.#ttsBatchSlotDepth -= 1;
        }
      },
      { signal },
    );
  }

  /**
   * Returns the recommended batch TTS concurrency. Measured on RTX 3080 Laptop (8 GB VRAM):
   * 1 CUDA worker already saturates GPU bandwidth (4 lines: 22.4 s @ ~2.6 GB VRAM vs 22.0 s
   * @ ~6.5 GB VRAM for 2 workers, 1.02x), so single-GPU setups stay at 1 to preserve VRAM
   * headroom and avoid contention.
   */
  async recommendedTtsBatchConcurrency(): Promise<number> {
    return 1;
  }

  async #runTtsTask(
    record: TaskRecord,
    request: TtsWorkerRequest,
    worker: { readonly bin: string; readonly prefixArgs: readonly string[] },
  ): Promise<TtsTaskOutcome> {
    let outcome: TtsTaskOutcome;
    try {
      const result =
        this.#ttsBatchSlotDepth > 0
          ? await this.#executeTtsWorker(record, request, worker)
          : await withSharedMediaJobSlot(() => this.#executeTtsWorker(record, request, worker), {
              signal: record.controller.signal,
            });
      if (result.kind === 'ok') {
        outcome = { ok: true, output: result.output };
      } else if (result.kind === 'cancelled') {
        outcome = { ok: false, errorCode: 'LOCAL_TASK_CANCELLED' };
      } else {
        outcome = { ok: false, errorCode: result.code };
      }
    } catch (error) {
      if (cancellationRequested(record)) {
        outcome = { ok: false, errorCode: 'LOCAL_TASK_CANCELLED' };
      } else if (error instanceof Error && error.message === 'MEDIA_JOB_QUEUE_FULL') {
        outcome = { ok: false, errorCode: 'LOCAL_TASK_QUEUE_FULL' };
      } else if (error instanceof LocalTaskError) {
        outcome = { ok: false, errorCode: error.code };
      } else {
        outcome = { ok: false, errorCode: 'LOCAL_TASK_WORKER_FAILED' };
      }
    }
    this.#finishRecord(record, outcome);
    return outcome;
  }

  async #executeTtsWorker(
    record: TaskRecord,
    request: TtsWorkerRequest,
    worker: { readonly bin: string; readonly prefixArgs: readonly string[] },
  ): Promise<
    | { readonly kind: 'ok'; readonly output: TtsWorkerOutput }
    | { readonly kind: 'cancelled' }
    | { readonly kind: 'failed'; readonly code: LocalTaskErrorCode }
  > {
    if (cancellationRequested(record)) return { kind: 'cancelled' };
    record.state = 'running';
    record.startedAt = this.#now().toISOString();
    record.progress = 0.1;
    const workDir = path.join(this.taskDir, record.id);
    const wavPath = path.join(workDir, 'output.wav');
    record.workDir = workDir;
    // The CPU build runs at several times real time, so long text needs far more than a fixed
    // two minutes; budget one second per character on top of model load, capped at 30 minutes.
    const timeoutMs =
      this.#timeoutMs ?? Math.min(30 * 60_000, 120_000 + request.text.length * 1_000);

    try {
      await fsp.mkdir(workDir, { recursive: true, mode: 0o700 });
      await fsp.writeFile(
        path.join(workDir, TASK_OWNER_FILE),
        JSON.stringify({ schema: 1, taskId: record.id }),
        { mode: 0o600 },
      );
      const steps = String(request.steps ?? 5);
      const builds = await this.#voiceBackends(worker.bin);
      if (builds) {
        const { backends, cuda, vulkan, hasCuda, hasVulkan, gpu } = builds;
        for (const backend of backends) {
          if (cancellationRequested(record)) return { kind: 'cancelled' };
          const env = workerEnvironment();
          if (request.referenceOnly) env['KATOR_REFERENCE_ONLY'] = '1';
          if (backend === 'vulkan') env['GGML_VK_VISIBLE_DEVICES'] = String(gpu?.index);
          const chosenBackend: DiagnosticLocalTaskBackend =
            backend === 'cuda' || backend === 'vulkan'
              ? backend
              : this.#now().getTime() < this.#voiceRetryAt ||
                  this.#now().getTime() < this.#probeRetryAt ||
                  (hasCuda && !hasVulkan && this.#now().getTime() < this.#cudaRetryAt)
                ? 'cpu-fallback'
                : 'cpu';
          record.backend = chosenBackend;
          request.onBackend?.(chosenBackend);
          const bin = backend === 'cuda' ? cuda : backend === 'vulkan' ? vulkan : worker.bin;
          const maxConcurrency =
            backend !== 'cpu' && gpu?.parallelVoiceEligible && request.text.length <= 160 ? 2 : 1;
          const code = await this.#voice.run({
            bin,
            args: [
              ...worker.prefixArgs,
              '--model-path',
              request.modelPath,
              '--backend',
              backend,
              '--threads',
              String(Math.min(8, os.availableParallelism())),
              '--inference-timesteps',
              steps,
              '--cfg-value',
              (request.cfg ?? 2).toFixed(1),
              '--text',
              'pipe',
              '--output',
              'unused.wav',
            ],
            fields: [
              request.text,
              request.referenceText ?? '',
              request.referenceAudioPath ?? '',
              wavPath,
            ],
            maxConcurrency,
            owner: record,
            env,
            timeout: timeoutMs,
            cancelled: () => cancellationRequested(record),
          });
          if (cancellationRequested(record)) return { kind: 'cancelled' };
          if (code === 0) break;
          if (code === -1) return { kind: 'failed', code: 'LOCAL_TASK_TIMEOUT' };
          if (code === 12 || backend === 'cpu')
            return { kind: 'failed', code: 'LOCAL_TASK_WORKER_FAILED' };
          // Retry on a later cue after transient GPU pressure, without reloading on every line.
          if (backend === 'cuda') this.#cudaRetryAt = this.#now().getTime() + 60_000;
          else this.#voiceRetryAt = this.#now().getTime() + 60_000;
          await fsp.rm(wavPath, { force: true });
        }
      } else {
        // Flags as accepted by VoxCPM.cpp's voxcpm_tts (see its --help) and used by the
        // VoxPocket benchmark for legacy CPU-only workers.
        record.backend = 'cpu';
        request.onBackend?.('cpu');
        const args = [
          ...worker.prefixArgs,
          '--model-path',
          request.modelPath,
          '--backend',
          'cpu',
          '--threads',
          String(Math.max(1, Math.min(8, os.availableParallelism()))),
          '--inference-timesteps',
          steps,
          '--cfg-value',
          (request.cfg ?? 2).toFixed(1),
          ...(request.referenceAudioPath && request.referenceText
            ? request.referenceOnly
              ? ['--reference-audio', request.referenceAudioPath]
              : [
                  '--prompt-audio',
                  request.referenceAudioPath,
                  '--prompt-text',
                  request.referenceText,
                ]
            : []),
          '--text',
          request.text,
          '--output',
          wavPath,
        ];
        const exit = await this.#spawnTracked(record, worker.bin, args, timeoutMs);
        if (cancellationRequested(record)) return { kind: 'cancelled' };
        if (exit.timedOut) return { kind: 'failed', code: 'LOCAL_TASK_TIMEOUT' };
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
      }
      if (!isExistingFile(wavPath)) {
        return { kind: 'failed', code: 'LOCAL_TASK_WORKER_FAILED' };
      }
      record.progress = 0.9;
      if (request.confirmOutput) {
        let problem: LocalTaskErrorCode | null;
        try {
          problem = await request.confirmOutput(wavPath);
        } catch {
          return { kind: 'failed', code: 'LOCAL_TASK_WORKER_FAILED' };
        }
        if (problem) return { kind: 'failed', code: problem };
      }
      return { kind: 'ok', output: { wavPath } };
    } catch (error) {
      if (cancellationRequested(record)) return { kind: 'cancelled' };
      if (error instanceof LocalTaskError) return { kind: 'failed', code: error.code };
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

  #validateAsrRequest(request: AsrWorkerRequest): AsrWorkerRequest {
    const invalid = () => new LocalTaskError('LOCAL_TASK_INVALID_REQUEST');
    if (!request || !request.assetId || request.assetId.length > 128) throw invalid();
    if (typeof request.inputPath !== 'string' || !isAbsoluteExistingFile(request.inputPath)) {
      throw invalid();
    }
    if (request.mode !== 'fast' && request.mode !== 'accurate') throw invalid();
    if (request.range !== undefined) {
      if (
        !Number.isFinite(request.range.startMs) ||
        !Number.isFinite(request.range.endMs) ||
        request.range.startMs < 0 ||
        request.range.endMs <= request.range.startMs
      ) {
        throw invalid();
      }
    }
    if (request.model.id === 'sensevoice-small') {
      if (request.mode !== 'fast') throw invalid();
      for (const artifact of [request.model.model, request.model.tokens]) {
        if (!isAbsoluteExistingFile(artifact.path) || !SHA256_PATTERN.test(artifact.sha256)) {
          throw invalid();
        }
      }
    } else if (request.model.id === 'cohere-transcribe-2-nano') {
      if (request.mode !== 'fast') throw invalid();
      if (
        !isAbsoluteExistingFile(request.model.model.path) ||
        !SHA256_PATTERN.test(request.model.model.sha256)
      ) {
        throw invalid();
      }
    } else if (request.model.id === 'krama-km') {
      if (
        request.mode !== 'accurate' ||
        request.language?.toLowerCase() !== 'km' ||
        request.model.model.path !== kramaPreview(this.#kramaRoot)?.encoder ||
        request.model.model.sha256 !== KRAMA_ENCODER
      )
        throw invalid();
    } else if (request.model.id === 'whisper-large-v3-turbo') {
      if (request.mode !== 'accurate') throw invalid();
      if (
        !isAbsoluteExistingFile(request.model.model.path) ||
        !SHA256_PATTERN.test(request.model.model.sha256)
      ) {
        throw invalid();
      }
    } else {
      throw invalid();
    }
    return request;
  }

  #kramaWorker() {
    const preview = kramaPreview(this.#kramaRoot);
    if (!preview) return null;
    const ffmpegBin = this.#ffmpegBin ?? resolveRuntimeTool('ffmpeg');
    if (!isExecutableAvailable(ffmpegBin)) return null;
    return preview.kind === 'native'
      ? {
          bin: preview.bin,
          prefixArgs: ['--ort-dylib', preview.ortDylib, preview.root],
          ffmpegBin,
          kramaEngine: 'krama-worker',
        }
      : {
          bin: preview.python,
          prefixArgs: ['-I', '-B', preview.script, preview.root],
          ffmpegBin,
          kramaEngine: 'krama-preview',
        };
  }

  kramaAvailable() {
    return !!this.#kramaWorker();
  }

  #speechProbe() {
    const runtimeRoot = resolveRuntimeRoot();
    const exeName = speechWorkerExecutableName();
    const candidates = this.#speechWorkerBin
      ? [this.#speechWorkerBin]
      : [
          process.env['KATOR_SPEECH_WORKER_BINARY']?.trim(),
          runtimeRoot ? runtimePath(runtimeRoot, 'workers', exeName) : undefined,
          runtimeRoot ? path.join(runtimeRoot, 'bin', exeName) : undefined,
          path.resolve(
            'tools',
            'benchmarks',
            'speech',
            'kator-speech-rs',
            'target',
            'release',
            exeName,
          ),
        ].filter((value): value is string => Boolean(value));
    const bin = candidates.find((candidate) => isExecutableAvailable(candidate));
    return bin ? { bin, prefixArgs: this.#speechWorkerPrefixArgs } : null;
  }
  #tryResolveAsrWorker(mode: AsrMode):
    | {
        readonly ok: true;
        readonly worker: {
          readonly bin: string;
          readonly prefixArgs: readonly string[];
          readonly ffmpegBin: string;
          readonly sherpaDll?: string | undefined;
          readonly crispasr?: WhisperBuilds | undefined;
          readonly whisper?: WhisperBuilds | undefined;
        };
      }
    | { readonly ok: false; readonly problem: AsrWorkerProblem } {
    const runtimeRoot = resolveRuntimeRoot();
    const probe = this.#speechProbe();
    if (!probe) return { ok: false, problem: 'worker-missing' };
    const bin = probe.bin;
    const ffmpegBin = this.#ffmpegBin ?? resolveRuntimeTool('ffmpeg');
    if (!isExecutableAvailable(ffmpegBin)) return { ok: false, problem: 'ffmpeg-missing' };

    if (mode === 'fast') {
      const crispasr = this.#resolveCrispasrBuilds(runtimeRoot);
      if (!crispasr) return { ok: false, problem: 'crispasr-missing' };
      return {
        ok: true,
        worker: { bin, prefixArgs: this.#speechWorkerPrefixArgs, ffmpegBin, crispasr },
      };
    }

    const whisper = this.#resolveWhisperBuilds(runtimeRoot);
    if (!whisper) return { ok: false, problem: 'whisper-cli-missing' };
    return {
      ok: true,
      worker: { bin, prefixArgs: this.#speechWorkerPrefixArgs, ffmpegBin, whisper },
    };
  }

  /**
   * The CrispASR builds to use for Cohere Transcribe 2 Nano: a CPU build is required; a Vulkan
   * build next to it is optional. An explicit single binary always runs as the CPU backend.
   */
  #resolveCrispasrBuilds(runtimeRoot: string | null): WhisperBuilds | null {
    const exeName = process.platform === 'win32' ? 'crispasr.exe' : 'crispasr';
    const single = this.#crispasrBin ?? process.env['KATOR_CRISPASR_BINARY']?.trim();
    if (single) return isExecutableAvailable(single) ? { cpu: single } : null;
    const preparedDir = path.resolve(
      'build',
      'runtime-deps',
      `${process.platform}-${process.arch}`,
      'tools',
      'crispasr',
    );
    const prepared = fs.existsSync(preparedDir)
      ? fs
          .readdirSync(preparedDir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => path.join(preparedDir, entry.name))
          .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
      : [];
    const roots = this.#crispasrRuntimeRoots ?? [
      ...(runtimeRoot ? [runtimePath(runtimeRoot, 'workers', 'crispasr')] : []),
      ...prepared,
    ];
    for (const root of roots) {
      const cpu = path.join(root, 'cpu', exeName);
      if (!isExecutableAvailable(cpu)) continue;
      const vulkan = path.join(root, 'vulkan', exeName);
      return isExecutableAvailable(vulkan) ? { cpu, vulkan } : { cpu };
    }
    return null;
  }

  /**
   * The whisper-cli builds to use: a CPU build is required; a Vulkan build next to it is optional.
   * An explicit single binary (option or KATOR_WHISPER_CLI_BINARY) always runs as the CPU backend.
   */
  #resolveWhisperBuilds(runtimeRoot: string | null): WhisperBuilds | null {
    const exeName = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';
    const single = this.#whisperCliBin ?? process.env['KATOR_WHISPER_CLI_BINARY']?.trim();
    if (single) return isExecutableAvailable(single) ? { cpu: single } : null;
    const preparedDir = path.resolve(
      'build',
      'runtime-deps',
      `${process.platform}-${process.arch}`,
      'tools',
      'whisper',
    );
    const prepared = fs.existsSync(preparedDir)
      ? fs
          .readdirSync(preparedDir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => path.join(preparedDir, entry.name))
          .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
      : [];
    const roots = this.#whisperRuntimeRoots ?? [
      ...(runtimeRoot ? [runtimePath(runtimeRoot, 'workers', 'whisper')] : []),
      ...prepared,
    ];
    for (const root of roots) {
      const cpu = path.join(root, 'cpu', exeName);
      if (!isExecutableAvailable(cpu)) continue;
      const vulkan = path.join(root, 'vulkan', exeName);
      return isExecutableAvailable(vulkan) ? { cpu, vulkan } : { cpu };
    }
    return null;
  }

  /**
   * Asks the speech worker once per process which Vulkan devices exist and picks one. Any failure
   * (no driver, no vulkan-1.dll, a crash, a malformed report) selects the CPU build.
   */
  #whisperGpuDevice(worker: {
    readonly bin: string;
    readonly prefixArgs: readonly string[];
  }): Promise<{
    readonly index: number;
    readonly name: string;
    /** Every device the driver reported, not only the chosen one. */
    readonly devices: readonly GpuDevice[];
    readonly voiceEligible: boolean;
    readonly parallelVoiceEligible: boolean;
    readonly nvidia: boolean;
    readonly cudaSupported: boolean;
  } | null> {
    if (this.#probeRetryAt && this.#now().getTime() >= this.#probeRetryAt) {
      this.#whisperGpu = null;
      this.#probeRetryAt = 0;
    }
    this.#whisperGpu ??= new Promise((resolve) => {
      execFile(
        worker.bin,
        [...worker.prefixArgs, 'gpu-devices'],
        {
          env: workerEnvironment(),
          windowsHide: true,
          timeout: GPU_PROBE_TIMEOUT_MS,
          maxBuffer: MAX_STDOUT_BYTES,
          encoding: 'utf8',
        },
        (error, stdout) => {
          if (error) {
            this.#probeRetryAt = this.#now().getTime() + 60_000;
            resolve(null);
            return;
          }
          const devices = parseGpuDevicesReport(stdout);
          const device = selectWhisperVulkanDevice(devices);
          resolve(
            device
              ? {
                  index: device.index,
                  name: device.name,
                  devices,
                  voiceEligible:
                    device.kind === 'discrete' && device.deviceLocalBytes >= 4 * 1024 ** 3,
                  parallelVoiceEligible:
                    device.kind === 'discrete' && device.deviceLocalBytes >= 7.5 * 1024 ** 3,
                  nvidia: /nvidia/i.test(device.name),
                  // CUDA 13 starts at Turing; GTX 10 series and older have no kernels in the build.
                  cudaSupported: /nvidia.*\b(?:RTX|GTX 16\d\d)\b/i.test(device.name),
                }
              : null,
          );
        },
      );
    });
    return this.#whisperGpu;
  }

  #resolveAsrWorker(mode: AsrMode) {
    const resolved = this.#tryResolveAsrWorker(mode);
    if (!resolved.ok) throw new LocalTaskError('LOCAL_TASK_WORKER_UNAVAILABLE');
    return resolved.worker;
  }

  async #runAsrTask(
    record: TaskRecord,
    request: AsrWorkerRequest,
    worker: {
      readonly bin: string;
      readonly prefixArgs: readonly string[];
      readonly ffmpegBin: string;
      readonly sherpaDll?: string | undefined;
      readonly crispasr?: WhisperBuilds | undefined;
      readonly whisper?: WhisperBuilds | undefined;
    },
  ): Promise<AsrTaskOutcome> {
    let outcome: AsrTaskOutcome;
    try {
      const result = await withSharedMediaJobSlot(
        () => this.#executeAsrWorker(record, request, worker),
        { signal: record.controller.signal },
      );
      if (result.kind === 'ok') {
        outcome = { ok: true, output: result.output };
      } else if (result.kind === 'cancelled') {
        outcome = { ok: false, errorCode: 'LOCAL_TASK_CANCELLED' };
      } else {
        outcome = { ok: false, errorCode: result.code };
      }
    } catch (error) {
      if (cancellationRequested(record)) {
        outcome = { ok: false, errorCode: 'LOCAL_TASK_CANCELLED' };
      } else if (error instanceof Error && error.message === 'MEDIA_JOB_QUEUE_FULL') {
        outcome = { ok: false, errorCode: 'LOCAL_TASK_QUEUE_FULL' };
      } else if (error instanceof LocalTaskError) {
        outcome = { ok: false, errorCode: error.code };
      } else {
        outcome = { ok: false, errorCode: 'LOCAL_TASK_WORKER_FAILED' };
      }
    }
    this.#finishRecord(record, outcome);
    return outcome;
  }

  async #executeAsrWorker(
    record: TaskRecord,
    request: AsrWorkerRequest,
    worker: {
      readonly bin: string;
      readonly prefixArgs: readonly string[];
      readonly ffmpegBin: string;
      readonly sherpaDll?: string | undefined;
      readonly kramaEngine?: string | undefined;
      readonly crispasr?: WhisperBuilds | undefined;
      readonly whisper?: WhisperBuilds | undefined;
    },
  ): Promise<
    | { readonly kind: 'ok'; readonly output: AsrWorkerOutput }
    | { readonly kind: 'cancelled' }
    | { readonly kind: 'failed'; readonly code: LocalTaskErrorCode }
  > {
    if (cancellationRequested(record)) return { kind: 'cancelled' };
    this.#voice.release();
    record.state = 'running';
    record.startedAt = this.#now().toISOString();
    record.progress = 0.05;
    const workDir = path.join(this.taskDir, record.id);
    const wavPath = path.join(workDir, 'input-16k.wav');
    const outputPath = path.join(workDir, 'output.json');
    const cancelFile = path.join(workDir, 'cancel.flag');
    record.workDir = workDir;
    record.cancelFile = cancelFile;
    const timeoutMs = this.#timeoutMs ?? mediaJobTimeoutMs(30_000, request.durationSeconds);

    try {
      await fsp.mkdir(workDir, { recursive: true, mode: 0o700 });
      await fsp.writeFile(
        path.join(workDir, TASK_OWNER_FILE),
        JSON.stringify({ schema: 1, taskId: record.id }),
        { mode: 0o600 },
      );

      // Step 1: extract 16 kHz mono PCM WAV from read-only source media.
      const ffmpegArgs: string[] = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
      if (request.range) {
        ffmpegArgs.push('-ss', (request.range.startMs / 1000).toFixed(3));
      }
      ffmpegArgs.push('-i', request.inputPath);
      if (request.range) {
        const durS = (request.range.endMs - request.range.startMs) / 1000;
        ffmpegArgs.push('-t', durS.toFixed(3));
      }
      ffmpegArgs.push('-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', wavPath);

      const ffExit = await this.#spawnTracked(record, worker.ffmpegBin, ffmpegArgs, timeoutMs);
      if (cancellationRequested(record)) return { kind: 'cancelled' };
      if (ffExit.timedOut) return { kind: 'failed', code: 'LOCAL_TASK_TIMEOUT' };
      if (ffExit.error || ffExit.code !== 0 || !isExistingFile(wavPath)) {
        return { kind: 'failed', code: 'LOCAL_TASK_WORKER_FAILED' };
      }

      record.progress = 0.35;

      // Step 2: invoke kator-speech-worker.
      const workerArgs: string[] = [...worker.prefixArgs];
      const language = request.language?.trim() || 'auto';
      const threads = String(request.threads ?? DEFAULT_THREADS);
      if (request.model.id === 'sensevoice-small') {
        workerArgs.push(
          'sensevoice',
          '--sherpa-dll',
          worker.sherpaDll!,
          '--model',
          request.model.model.path,
          '--model-sha256',
          request.model.model.sha256,
          '--tokens',
          request.model.tokens.path,
          '--tokens-sha256',
          request.model.tokens.sha256,
          '--language',
          language,
          '--threads',
          threads,
          '--input',
          wavPath,
          '--output',
          outputPath,
          '--cancel-file',
          cancelFile,
        );
      }

      // Whisper and Cohere Transcribe 2 Nano run on the chosen Vulkan device when there is one,
      // and on the CPU build otherwise or when the GPU run fails. Cancellation and timeouts are
      // never retried.
      const attempts: WhisperAttempt[] = [];
      let subcommand: 'cohere' | 'whisper' | null = null;
      if (request.model.id === 'krama-km') {
        workerArgs.push(wavPath, outputPath, cancelFile);
      } else if (request.model.id === 'cohere-transcribe-2-nano') {
        subcommand = 'cohere';
        const crispasr = worker.crispasr!;
        const gpu =
          crispasr.vulkan && !this.#crispasrVulkanFailed
            ? await this.#whisperGpuDevice(worker)
            : null;
        if (cancellationRequested(record)) return { kind: 'cancelled' };
        if (gpu && crispasr.vulkan) {
          attempts.push({ backend: 'vulkan', bin: crispasr.vulkan, device: gpu.index });
        }
        attempts.push({ backend: 'cpu', bin: crispasr.cpu });
      } else if (request.model.id === 'whisper-large-v3-turbo') {
        subcommand = 'whisper';
        const whisper = worker.whisper!;
        const gpu =
          whisper.vulkan && !this.#whisperVulkanFailed
            ? await this.#whisperGpuDevice(worker)
            : null;
        if (cancellationRequested(record)) return { kind: 'cancelled' };
        if (gpu && whisper.vulkan) {
          attempts.push({ backend: 'vulkan', bin: whisper.vulkan, device: gpu.index });
        }
        attempts.push({ backend: 'cpu', bin: whisper.cpu });
      }

      let exit: SpawnResult | null = null;
      let hadVulkanAttempt = false;
      for (const attempt of attempts.length > 0 ? attempts : [null]) {
        if (attempt) {
          if (attempt.backend === 'vulkan') {
            hadVulkanAttempt = true;
            record.backend = 'vulkan';
          } else {
            record.backend = hadVulkanAttempt ? 'cpu-fallback' : 'cpu';
          }
        }
        const args = [...workerArgs];
        if (attempt && subcommand === 'cohere') {
          args.push(
            'cohere',
            '--backend',
            attempt.backend,
            ...(attempt.backend === 'vulkan' ? ['--vulkan-device', String(attempt.device)] : []),
            '--crispasr-bin',
            attempt.bin,
            '--model',
            request.model.model.path,
            '--model-sha256',
            request.model.model.sha256,
            '--language',
            language,
            '--threads',
            threads,
            '--input',
            wavPath,
            '--output',
            outputPath,
            '--cancel-file',
            cancelFile,
          );
        } else if (attempt && subcommand === 'whisper') {
          args.push(
            'whisper',
            '--backend',
            attempt.backend,
            ...(attempt.backend === 'vulkan' ? ['--vulkan-device', String(attempt.device)] : []),
            '--whisper-bin',
            attempt.bin,
            '--model',
            request.model.model.path,
            '--model-sha256',
            request.model.model.sha256,
            '--language',
            language,
            '--threads',
            threads,
            '--input',
            wavPath,
            '--output',
            outputPath,
            '--cancel-file',
            cancelFile,
          );
        }
        await fsp.rm(outputPath, { force: true });
        exit = await this.#spawnTracked(
          record,
          worker.bin,
          args,
          timeoutMs,
          worker.sherpaDll ? [path.dirname(worker.sherpaDll)] : [],
        );
        if (cancellationRequested(record) || exit.code === 130) return { kind: 'cancelled' };
        if (exit.timedOut) return { kind: 'failed', code: 'LOCAL_TASK_TIMEOUT' };
        const backendFailed =
          !exit.error && exit.code !== null && WHISPER_BACKEND_FAILURE_EXITS.has(exit.code);
        if (attempt?.backend !== 'vulkan' || !backendFailed) break;
        // The native ASR engine failed on the GPU (driver, memory or shader problem): remember it
        // for this process and transcribe on the CPU build instead.
        if (subcommand === 'cohere') {
          this.#crispasrVulkanFailed = true;
        } else {
          this.#whisperVulkanFailed = true;
        }
      }
      if (!exit) return { kind: 'failed', code: 'LOCAL_TASK_WORKER_FAILED' };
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

      record.progress = 0.9;
      const stat = await fsp.lstat(outputPath).catch(() => null);
      if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_OUTPUT_BYTES) {
        return { kind: 'failed', code: 'LOCAL_TASK_INVALID_OUTPUT' };
      }
      const raw = await fsp.readFile(outputPath, 'utf8');
      const output = parseAsrWorkerOutput(raw, request.range?.startMs ?? 0);
      if (request.model.id === 'krama-km' && output.engine !== worker.kramaEngine)
        return { kind: 'failed', code: 'LOCAL_TASK_INVALID_OUTPUT' };
      if (request.confirmOutput) {
        let problem: LocalTaskErrorCode | null;
        try {
          problem = await request.confirmOutput(output);
        } catch {
          return { kind: 'failed', code: 'LOCAL_TASK_WORKER_FAILED' };
        }
        if (problem) return { kind: 'failed', code: problem };
      }
      return { kind: 'ok', output };
    } catch (error) {
      if (cancellationRequested(record)) return { kind: 'cancelled' };
      if (error instanceof LocalTaskError) return { kind: 'failed', code: error.code };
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

  #spawnTracked(
    record: TaskRecord,
    bin: string,
    args: readonly string[],
    timeoutMs: number,
    extraPathDirs: readonly string[] = [],
    extraEnv?: Readonly<Record<string, string>> | undefined,
  ): Promise<SpawnResult> {
    return new Promise((resolve) => {
      const env = { ...workerEnvironment(), ...(extraEnv ?? {}) };
      if (extraPathDirs.length > 0) {
        const existing = env['PATH'] ?? env['Path'] ?? '';
        const merged = [...extraPathDirs, ...(existing ? [existing] : [])].join(path.delimiter);
        env['PATH'] = merged;
        if (process.platform === 'win32') env['Path'] = merged;
      }
      const child = spawn(bin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
      record.child = child;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        this.#terminateChild(record);
      }, timeoutMs);
      timer.unref?.();

      let stderrBytes = 0;
      child.stdout?.on('data', () => {
        // Bounded discard; raw worker output is never forwarded.
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderrBytes += chunk.length;
        if (stderrBytes > MAX_STDOUT_BYTES) return;
        for (const line of chunk.toString('utf8').split(/\r?\n/)) {
          const match = PROGRESS_PATTERN.exec(line.trim());
          if (match && match[1]) {
            const value = Number(match[1]);
            if (Number.isFinite(value) && value >= 0 && value <= 1) {
              record.progress = value;
            }
          }
        }
      });

      child.once('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        record.child = null;
        resolve({ code: null, error, timedOut });
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        record.child = null;
        resolve({ code, error: null, timedOut });
      });
    });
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
          runtimePath(root, 'workers', exe),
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

  async #runTask(
    record: TaskRecord & { readonly request: OcrWorkerRequest },
    worker: ResolvedWorker,
  ): Promise<OcrTaskOutcome> {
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

  #finishRecord(
    record: TaskRecord,
    outcome: { readonly ok: true } | { readonly ok: false; readonly errorCode: LocalTaskErrorCode },
  ): void {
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
    const startMs = Date.parse(record.startedAt ?? record.createdAt);
    const endMs = Date.parse(record.finishedAt);
    const durationMs =
      Number.isFinite(startMs) && Number.isFinite(endMs)
        ? Math.max(0, Math.round(endMs - startMs))
        : 0;
    const cancelled = !outcome.ok && outcome.errorCode === 'LOCAL_TASK_CANCELLED';
    this.#onDiagnostic?.({
      type: outcome.ok
        ? 'local_ai.task.completed'
        : cancelled
          ? 'local_ai.task.cancelled'
          : 'local_ai.task.failed',
      taskKind: record.kind,
      ...(record.modelId ? { modelId: record.modelId } : {}),
      ...(record.backend ? { backend: record.backend } : {}),
      outcome: outcome.ok ? 'success' : cancelled ? 'cancelled' : 'failure',
      ...(!outcome.ok && !cancelled ? { localTaskErrorCode: outcome.errorCode } : {}),
      durationMs,
    });
  }

  #status(record: TaskRecord): LocalTaskStatus {
    return {
      taskId: record.id,
      kind: record.kind,
      assetId: record.assetId,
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

  async #runWorker(
    record: TaskRecord & { readonly request: OcrWorkerRequest },
    worker: ResolvedWorker,
  ): Promise<WorkerRunResult> {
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
