/** One shared local-processing task surface. Only the OCR worker is defined so far. */
export const LOCAL_TASK_KINDS = ['ocr'] as const;
export type LocalTaskKind = (typeof LOCAL_TASK_KINDS)[number];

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
