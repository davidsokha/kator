import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_OCR_REGION,
  type LocalTaskErrorCode,
  type OcrSampleResult,
  type SourceTranscript,
  type TranscriptLanguage,
} from '@kator/contracts';
import {
  LocalTaskError,
  type LocalTaskSupervisor,
  type OcrTaskHandle,
  type OcrWorkerOutput,
} from './local-tasks.js';
import type { LocalModelManager } from './local-models.js';
import { parseOcrRegion } from './ocr-region.js';
import {
  SubtitleAcquisitionError,
  buildOcrTranscript,
  type AcquisitionAsset,
} from './subtitle-acquisition.js';

export const OCR_ENGINE_VERSION = 'kator-ppocrv6-worker-v1';
export const OCR_PARSER_VERSION = 'kator-ocr-transcript-v1';
const OCR_MODEL_ID = 'pp-ocrv6-small' as const;
const LANGUAGE_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

interface InstalledOcrModel {
  readonly det: { readonly path: string; readonly sha256: string };
  readonly rec: { readonly path: string; readonly sha256: string };
  readonly dict: { readonly path: string; readonly sha256: string };
}

function taskErrorCode(code: LocalTaskErrorCode): SubtitleAcquisitionError['code'] {
  switch (code) {
    case 'LOCAL_TASK_WORKER_UNAVAILABLE':
      return 'OCR_WORKER_UNAVAILABLE';
    case 'LOCAL_TASK_QUEUE_FULL':
      return 'OCR_QUEUE_FULL';
    case 'LOCAL_TASK_TIMEOUT':
      return 'OCR_TIMEOUT';
    case 'LOCAL_TASK_CANCELLED':
      return 'OCR_CANCELLED';
    case 'LOCAL_TASK_INVALID_OUTPUT':
      return 'OCR_INVALID_OUTPUT';
    case 'LOCAL_TASK_SOURCE_CHANGED':
      return 'OCR_SOURCE_CHANGED';
    case 'LOCAL_TASK_INVALID_REQUEST':
      return 'OCR_SOURCE_UNSUPPORTED';
    case 'LOCAL_TASK_EMPTY_OUTPUT':
      return 'OCR_NO_CUES';
    case 'LOCAL_TASK_STORAGE_UNAVAILABLE':
      return 'TRANSCRIPT_STORAGE_UNAVAILABLE';
    case 'LOCAL_TASK_WORKER_FAILED':
      return 'OCR_FAILED';
  }
}

function userLanguage(raw: unknown): TranscriptLanguage {
  return typeof raw === 'string' && LANGUAGE_PATTERN.test(raw)
    ? { tag: raw, basis: 'user' }
    : { tag: null, basis: 'unknown' };
}

async function resolveInstalledModel(models: LocalModelManager): Promise<InstalledOcrModel> {
  const listed = await models.list();
  const status = listed.models.find((item) => item.package.id === OCR_MODEL_ID);
  if (!status || status.state !== 'installed' || !status.owned) {
    throw new SubtitleAcquisitionError('OCR_MODEL_NOT_INSTALLED');
  }
  const artifactFor = (relativePath: string) => {
    const artifact = status.package.artifacts.find((item) => item.relativePath === relativePath);
    if (!artifact) throw new SubtitleAcquisitionError('OCR_MODEL_NOT_INSTALLED');
    return artifact;
  };
  const det = artifactFor('v6_small_det/inference.onnx');
  const rec = artifactFor('v6_small_rec/inference.onnx');
  const dict = artifactFor('v6_small_rec/dict.txt');
  const fullPath = (relativePath: string) =>
    path.join(status.directory, ...relativePath.split('/'));
  return {
    det: { path: fullPath(det.relativePath), sha256: det.sha256 },
    rec: { path: fullPath(rec.relativePath), sha256: rec.sha256 },
    dict: { path: fullPath(dict.relativePath), sha256: dict.sha256 },
  };
}

/** Whether the verified OCR model is installed and owned; never exposes file paths. */
export async function ocrModelAvailable(models: LocalModelManager): Promise<boolean> {
  try {
    await resolveInstalledModel(models);
    return true;
  } catch {
    return false;
  }
}

/**
 * Acquires a burned-in subtitle transcript through the supervised native OCR worker. The source
 * original is read-only; the model must be installed and verified; only the closed refusal codes
 * escape. No partial transcript is stored when the task is cancelled or fails.
 */
interface OcrAcquisitionInput {
  readonly asset: AcquisitionAsset;
  readonly durationSeconds: number | null;
  readonly width: number;
  readonly height: number;
  readonly region?: unknown;
  readonly language?: unknown;
  readonly models: LocalModelManager;
  readonly tasks: LocalTaskSupervisor;
  /**
   * Builds and durably saves the transcript inside task confirmation, before the task can
   * complete. Throwing fails the task with LOCAL_TASK_STORAGE_UNAVAILABLE.
   */
  readonly commit: (
    transcript: SourceTranscript,
  ) => SourceTranscript | void | Promise<SourceTranscript | void>;
}
type OcrAcquisitionResult = {
  readonly transcript: SourceTranscript;
  readonly output: OcrWorkerOutput;
};
export function acquireOcrSubtitle(input: OcrAcquisitionInput): Promise<OcrAcquisitionResult>;
export function acquireOcrSubtitle(
  input: OcrAcquisitionInput & { readonly allowEmpty: true },
): Promise<OcrAcquisitionResult | null>;
export async function acquireOcrSubtitle(
  input: OcrAcquisitionInput & { readonly allowEmpty?: boolean },
): Promise<OcrAcquisitionResult | null> {
  const model = await resolveInstalledModel(input.models);
  const region = input.region === undefined ? DEFAULT_OCR_REGION : parseOcrRegion(input.region);
  if (!region) throw new SubtitleAcquisitionError('OCR_REGION_INVALID');
  if (
    !Number.isInteger(input.width) ||
    !Number.isInteger(input.height) ||
    input.width < 16 ||
    input.width > 8192 ||
    input.height < 16 ||
    input.height > 8192 ||
    input.width % 2 !== 0 ||
    input.height % 2 !== 0
  ) {
    throw new SubtitleAcquisitionError('OCR_SOURCE_UNSUPPORTED');
  }
  let before: fs.Stats;
  try {
    before = fs.statSync(input.asset.locator);
    if (!before.isFile()) throw new Error('not a file');
  } catch {
    throw new SubtitleAcquisitionError('SUBTITLE_FILE_UNAVAILABLE');
  }
  let handle: OcrTaskHandle;
  let committed: SourceTranscript | null = null;
  try {
    handle = input.tasks.submitOcr({
      assetId: input.asset.assetId,
      inputPath: input.asset.locator,
      durationSeconds: input.durationSeconds,
      width: input.width,
      height: input.height,
      region,
      models: model,
      confirmOutput: async (output) => {
        try {
          const after = fs.statSync(input.asset.locator);
          if (!after.isFile() || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
            return 'LOCAL_TASK_SOURCE_CHANGED';
          }
        } catch {
          return 'LOCAL_TASK_SOURCE_CHANGED';
        }
        if (output.cues.length === 0) return input.allowEmpty ? null : 'LOCAL_TASK_EMPTY_OUTPUT';
        let transcript: SourceTranscript;
        try {
          transcript = buildOcrTranscript({
            asset: { assetId: input.asset.assetId, sha256: input.asset.sha256 },
            origin: {
              kind: 'ocr',
              engine: 'kator-ppocrv6-worker',
              engineVersion: OCR_ENGINE_VERSION,
              parserVersion: OCR_PARSER_VERSION,
              region,
              model: {
                id: OCR_MODEL_ID,
                detSha256: model.det.sha256,
                recSha256: model.rec.sha256,
                dictSha256: model.dict.sha256,
              },
            },
            language: userLanguage(input.language),
            cues: output.cues,
          });
        } catch {
          return 'LOCAL_TASK_WORKER_FAILED';
        }
        try {
          committed = (await input.commit(transcript)) ?? transcript;
        } catch {
          return 'LOCAL_TASK_STORAGE_UNAVAILABLE';
        }
        return null;
      },
    });
  } catch (error) {
    if (error instanceof LocalTaskError) {
      throw new SubtitleAcquisitionError(taskErrorCode(error.code));
    }
    throw new SubtitleAcquisitionError('OCR_FAILED');
  }
  const outcome = await handle.settled;
  if (!outcome.ok) throw new SubtitleAcquisitionError(taskErrorCode(outcome.errorCode));
  if (input.allowEmpty && outcome.output.cues.length === 0) return null;
  if (committed === null) throw new SubtitleAcquisitionError('OCR_FAILED');
  return { transcript: committed, output: outcome.output };
}

/**
 * Recognizes one sample frame from the selected subtitle region through the supervised worker.
 * Nothing is stored; the result is a transient check for the chosen area.
 */
export async function recognizeOcrSample(input: {
  readonly asset: AcquisitionAsset;
  readonly durationSeconds: number | null;
  readonly width: number;
  readonly height: number;
  readonly atMs: number;
  readonly region?: unknown;
  readonly language?: unknown;
  readonly models: LocalModelManager;
  readonly tasks: LocalTaskSupervisor;
}): Promise<OcrSampleResult> {
  const model = await resolveInstalledModel(input.models);
  const region = input.region === undefined ? DEFAULT_OCR_REGION : parseOcrRegion(input.region);
  if (!region) throw new SubtitleAcquisitionError('OCR_REGION_INVALID');
  if (
    !Number.isInteger(input.width) ||
    !Number.isInteger(input.height) ||
    input.width < 16 ||
    input.width > 8192 ||
    input.height < 16 ||
    input.height > 8192 ||
    input.width % 2 !== 0 ||
    input.height % 2 !== 0
  ) {
    throw new SubtitleAcquisitionError('OCR_SOURCE_UNSUPPORTED');
  }
  const atMs = Number.isFinite(input.atMs) ? Math.round(input.atMs) : Number.NaN;
  if (
    !Number.isSafeInteger(atMs) ||
    atMs < 0 ||
    (input.durationSeconds !== null && atMs > Math.max(0, Math.floor(input.durationSeconds * 1000)))
  ) {
    throw new SubtitleAcquisitionError('OCR_SAMPLE_TIME_INVALID');
  }
  let before: fs.Stats;
  try {
    before = fs.statSync(input.asset.locator);
    if (!before.isFile()) throw new Error('not a file');
  } catch {
    throw new SubtitleAcquisitionError('SUBTITLE_FILE_UNAVAILABLE');
  }
  let handle: OcrTaskHandle;
  try {
    handle = input.tasks.submitOcr({
      assetId: input.asset.assetId,
      inputPath: input.asset.locator,
      durationSeconds: input.durationSeconds,
      width: input.width,
      height: input.height,
      region,
      sampleAtMs: atMs,
      models: model,
      confirmOutput: () => {
        try {
          const after = fs.statSync(input.asset.locator);
          if (!after.isFile() || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
            return 'LOCAL_TASK_SOURCE_CHANGED';
          }
        } catch {
          return 'LOCAL_TASK_SOURCE_CHANGED';
        }
        return null;
      },
    });
  } catch (error) {
    if (error instanceof LocalTaskError) {
      throw new SubtitleAcquisitionError(taskErrorCode(error.code));
    }
    throw new SubtitleAcquisitionError('OCR_FAILED');
  }
  const outcome = await handle.settled;
  if (!outcome.ok) throw new SubtitleAcquisitionError(taskErrorCode(outcome.errorCode));
  const sample = outcome.output.sample;
  if (!sample) throw new SubtitleAcquisitionError('OCR_INVALID_OUTPUT');
  return { atMs, region, text: sample.text, confidence: sample.confidence };
}
