/** One shared local-processing task surface. */
export const LOCAL_TASK_KINDS = ['ocr', 'asr', 'tts', 'separation'] as const;
export type LocalTaskKind = (typeof LOCAL_TASK_KINDS)[number];

/** Kinds of work that `GET /api/activity` reports and that block restarting for an update. */
export const SERVER_ACTIVITY_KINDS = [
  'export',
  'agent',
  'dubbing',
  'voice',
  'transcription',
  'models',
] as const;
export type ServerActivityKind = (typeof SERVER_ACTIVITY_KINDS)[number];

export const LOCAL_TASK_STATES = [
  'queued',
  'running',
  'cancelling',
  'cancelled',
  'completed',
  'failed',
] as const;
export type LocalTaskState = (typeof LOCAL_TASK_STATES)[number];

/** Closed failure codes; raw worker output, paths and messages are never exposed. */
export const LOCAL_TASK_ERROR_CODES = [
  'LOCAL_TASK_INVALID_REQUEST',
  'LOCAL_TASK_WORKER_UNAVAILABLE',
  'LOCAL_TASK_QUEUE_FULL',
  'LOCAL_TASK_WORKER_FAILED',
  'LOCAL_TASK_TIMEOUT',
  'LOCAL_TASK_CANCELLED',
  'LOCAL_TASK_INVALID_OUTPUT',
  'LOCAL_TASK_SOURCE_CHANGED',
  'LOCAL_TASK_EMPTY_OUTPUT',
  /** Downstream transcript persistence failed before the task could complete. */
  'LOCAL_TASK_STORAGE_UNAVAILABLE',
] as const;
export type LocalTaskErrorCode = (typeof LOCAL_TASK_ERROR_CODES)[number];

/** Why the native OCR worker cannot be started; closed so UI wording stays controlled. */
export const OCR_WORKER_PROBLEMS = ['worker-missing', 'ffmpeg-missing', 'ffprobe-missing'] as const;
export type OcrWorkerProblem = (typeof OCR_WORKER_PROBLEMS)[number];

export interface OcrReadiness {
  readonly modelInstalled: boolean;
  readonly workerAvailable: boolean;
  readonly workerProblem: OcrWorkerProblem | null;
}

export const ASR_MODES = ['fast', 'accurate'] as const;
export type AsrMode = (typeof ASR_MODES)[number];

/** Optional source-relative millisecond range `[startMs, endMs)` for partial transcription. */
export interface AsrRange {
  readonly startMs: number;
  readonly endMs: number;
}

/** Why the native speech worker cannot be started for a mode; closed so UI wording stays controlled. */
export const ASR_WORKER_PROBLEMS = [
  'worker-missing',
  'ffmpeg-missing',
  'sherpa-missing',
  'crispasr-missing',
  'whisper-cli-missing',
] as const;
export type AsrWorkerProblem = (typeof ASR_WORKER_PROBLEMS)[number];

export interface AsrModeReadiness {
  readonly modelInstalled: boolean;
  readonly workerAvailable: boolean;
  readonly workerProblem: AsrWorkerProblem | null;
}

export interface AsrReadiness {
  readonly kramaAvailable?: boolean;
  readonly fast: AsrModeReadiness;
  readonly accurate: AsrModeReadiness;
}

export const TTS_WORKER_PROBLEMS = ['worker-missing'] as const;
export type TtsWorkerProblem = (typeof TTS_WORKER_PROBLEMS)[number];

export interface TtsReadiness {
  readonly premiumInstalled?: boolean;
  readonly pocketInstalled?: boolean;
  readonly englishInstalled?: boolean;
  /** The English voices besides Heart. */
  readonly englishVoicesInstalled?: boolean;
  readonly englishWorkerAvailable?: boolean;
  readonly modelInstalled: boolean;
  readonly workerAvailable: boolean;
  readonly workerProblem: TtsWorkerProblem | null;
  readonly experimental: true;
}

export const TTS_ERROR_CODES = [
  'TTS_MODEL_NOT_INSTALLED',
  'TTS_WORKER_UNAVAILABLE',
  'TTS_TEXT_INVALID',
  'TTS_REFERENCE_INVALID',
  'TTS_REFERENCE_UNAUTHORIZED',
  'TTS_QUEUE_FULL',
  'TTS_TIMEOUT',
  'TTS_CANCELLED',
  'TTS_INVALID_OUTPUT',
  'TTS_FAILED',
  'TTS_STORAGE_UNAVAILABLE',
] as const;
export type TtsErrorCode = (typeof TTS_ERROR_CODES)[number];

export interface TtsGenerationResult {
  readonly generationId: string;
  readonly durationMs: number;
  readonly sampleRate: number;
  readonly channels: number;
  readonly bytes: number;
  readonly sha256: string;
}

export type TtsBackendKind = 'cuda' | 'vulkan' | 'cpu' | 'cpu-fallback';

export type SpeechQuality = 'draft' | 'fast' | 'standard' | 'balanced' | 'studio';
export interface TtsProgress {
  readonly completed?: number;
  readonly total?: number;
  readonly attempt?: number;
  readonly stage: 'preparing' | 'queued' | 'synthesizing' | 'validating' | 'joining' | 'loading';
  readonly backend?: TtsBackendKind;
}

/** Normalized percentage rectangle on the source picture (0..100, origin top-left). */
export interface OcrRegion {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Default subtitle area: around the lower-centre subtitle band used by the design review. */
export const DEFAULT_OCR_REGION: OcrRegion = { x: 29, y: 75, w: 42, h: 19 };

export interface OcrSampleResult {
  readonly atMs: number;
  readonly region: OcrRegion;
  readonly text: string;
  readonly confidence: number | null;
}

export interface LocalTaskStatus {
  readonly taskId: string;
  readonly kind: LocalTaskKind;
  readonly assetId: string;
  readonly state: LocalTaskState;
  /** Fraction 0..1 from worker progress events, or null when indeterminate/unavailable. */
  readonly progress: number | null;
  readonly errorCode: LocalTaskErrorCode | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

export interface LocalTasksResponse {
  readonly tasks: readonly LocalTaskStatus[];
}

export interface LocalTaskResponse {
  readonly task: LocalTaskStatus;
}
