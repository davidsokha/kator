import { resolveKrama, kramaConfigured, KRAMA_ENCODER } from './krama.js';
import { refineKhmerSubtitleCues } from '@kator/core';
import fs from 'node:fs';
import path from 'node:path';
import {
  type AsrMode,
  type AsrRange,
  type LocalTaskErrorCode,
  type SourceTranscript,
  type TranscriptLanguage,
} from '@kator/contracts';
import {
  LocalTaskError,
  type AsrWorkerOutput,
  type AsrWorkerRequest,
  type LocalTaskSupervisor,
} from './local-tasks.js';
import type { LocalModelManager } from './local-models.js';
import {
  SubtitleAcquisitionError,
  buildAsrTranscript,
  type AcquisitionAsset,
} from './subtitle-acquisition.js';

export const ASR_ENGINE_VERSION = 'kator-speech-worker-v1';
export const ASR_PARSER_VERSION = 'kator-asr-transcript-v1';
const LANGUAGE_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

function taskErrorCode(code: LocalTaskErrorCode): SubtitleAcquisitionError['code'] {
  switch (code) {
    case 'LOCAL_TASK_WORKER_UNAVAILABLE':
      return 'ASR_WORKER_UNAVAILABLE';
    case 'LOCAL_TASK_QUEUE_FULL':
      return 'ASR_QUEUE_FULL';
    case 'LOCAL_TASK_TIMEOUT':
      return 'ASR_TIMEOUT';
    case 'LOCAL_TASK_CANCELLED':
      return 'ASR_CANCELLED';
    case 'LOCAL_TASK_INVALID_OUTPUT':
      return 'ASR_INVALID_OUTPUT';
    case 'LOCAL_TASK_SOURCE_CHANGED':
      return 'ASR_SOURCE_CHANGED';
    case 'LOCAL_TASK_INVALID_REQUEST':
      return 'ASR_SOURCE_UNSUPPORTED';
    case 'LOCAL_TASK_EMPTY_OUTPUT':
      return 'ASR_NO_CUES';
    case 'LOCAL_TASK_STORAGE_UNAVAILABLE':
      return 'TRANSCRIPT_STORAGE_UNAVAILABLE';
    case 'LOCAL_TASK_WORKER_FAILED':
      return 'ASR_FAILED';
  }
}

function userLanguage(raw: unknown): TranscriptLanguage {
  // Agents name Khmer in several ways; only `km` reaches the Khmer model.
  if (typeof raw === 'string' && /^(?:km|khm|kh|khmer)(?:[-_]\w+)?$/i.test(raw.trim())) {
    return { tag: 'km', basis: 'user' };
  }
  return typeof raw === 'string' && LANGUAGE_PATTERN.test(raw)
    ? { tag: raw, basis: 'user' }
    : { tag: null, basis: 'unknown' };
}

export function parseAsrMode(raw: unknown): AsrMode {
  if (raw === undefined || raw === null || raw === 'fast') return 'fast';
  if (raw === 'accurate') return 'accurate';
  throw new SubtitleAcquisitionError('ASR_SOURCE_UNSUPPORTED');
}

export function parseAsrRange(raw: unknown, durationSeconds: number | null): AsrRange | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SubtitleAcquisitionError('ASR_RANGE_INVALID');
  }
  const obj = raw as Record<string, unknown>;
  const startMs = obj['startMs'];
  const endMs = obj['endMs'];
  if (
    typeof startMs !== 'number' ||
    !Number.isFinite(startMs) ||
    startMs < 0 ||
    typeof endMs !== 'number' ||
    !Number.isFinite(endMs) ||
    endMs <= startMs
  ) {
    throw new SubtitleAcquisitionError('ASR_RANGE_INVALID');
  }
  if (durationSeconds !== null && Number.isFinite(durationSeconds)) {
    const maxMs = Math.ceil(durationSeconds * 1000) + 100;
    if (startMs >= maxMs || endMs > maxMs) {
      throw new SubtitleAcquisitionError('ASR_RANGE_INVALID');
    }
  }
  return { startMs: Math.round(startMs), endMs: Math.round(endMs) };
}

async function resolveInstalledAsrModel(
  models: LocalModelManager,
  mode: AsrMode,
): Promise<AsrWorkerRequest['model']> {
  const modelId = mode === 'fast' ? 'cohere-transcribe-2-nano' : 'whisper-large-v3-turbo';
  const listed = await models.list();
  const status = listed.models.find((item) => item.package.id === modelId);
  if (!status || status.state !== 'installed' || !status.owned) {
    throw new SubtitleAcquisitionError('ASR_MODEL_NOT_INSTALLED');
  }
  const artifactFor = (relativePath: string) => {
    const artifact = status.package.artifacts.find((item) => item.relativePath === relativePath);
    if (!artifact) throw new SubtitleAcquisitionError('ASR_MODEL_NOT_INSTALLED');
    return {
      path: path.join(status.directory, ...artifact.relativePath.split('/')),
      sha256: artifact.sha256,
    };
  };
  if (modelId === 'cohere-transcribe-2-nano') {
    return {
      id: 'cohere-transcribe-2-nano',
      model: artifactFor('cohere-transcribe-2-nano-q8_0.gguf'),
    };
  }
  return {
    id: 'whisper-large-v3-turbo',
    model: artifactFor('ggml-large-v3-turbo-q5_0.bin'),
  };
}

/**
 * Speech models can get stuck repeating one fragment on speech they do not know (Whisper on Khmer)
 * and still exit successfully. True when such loops make up most of the text.
 */
export function isRepetitionLoop(texts: readonly string[]): boolean {
  const text = texts.join('').replace(/\s+/g, '');
  if (text.length < 30) return false;
  const looped = [...text.matchAll(/(.{1,40}?)\1{9,}/gsu)].reduce((sum, m) => sum + m[0].length, 0);
  return looped / text.length > 0.6;
}

/** Whether the verified ASR model for a mode is installed and owned; never exposes file paths. */
export async function asrModelAvailable(
  models: LocalModelManager,
  mode: AsrMode,
): Promise<boolean> {
  try {
    await resolveInstalledAsrModel(models, mode);
    return true;
  } catch {
    return false;
  }
}

/**
 * Acquires a speech-to-text transcript through the supervised native speech worker.
 * Preserves read-only source media, enforces installed/verified models, emits closed refusal
 * codes, and stores no partial transcript on cancellation or failure.
 */
export async function acquireAsrTranscript(input: {
  readonly asset: AcquisitionAsset;
  readonly durationSeconds: number | null;
  readonly mode?: unknown;
  readonly language?: unknown;
  readonly range?: unknown;
  readonly models: LocalModelManager;
  readonly tasks: LocalTaskSupervisor;
  readonly commit: (
    transcript: SourceTranscript,
  ) => SourceTranscript | void | Promise<SourceTranscript | void>;
}): Promise<{ readonly transcript: SourceTranscript; readonly output: AsrWorkerOutput }> {
  const requestedMode = parseAsrMode(input.mode);
  const range = parseAsrRange(input.range, input.durationSeconds);
  const language = userLanguage(input.language);
  const khmer = language.tag === 'km';
  // The fast model does not know Khmer and answers with words of other languages.
  const mode = khmer ? 'accurate' : requestedMode;
  const useKrama = khmer && kramaConfigured();
  const preview = useKrama ? await resolveKrama(input.models) : null;
  if (useKrama && !preview) throw new SubtitleAcquisitionError('ASR_MODEL_NOT_INSTALLED');
  const model: AsrWorkerRequest['model'] = preview
    ? { id: 'krama-km', model: { path: preview.encoder, sha256: KRAMA_ENCODER } }
    : await resolveInstalledAsrModel(input.models, mode);

  if (
    preview &&
    (range ? range.endMs - range.startMs : (input.durationSeconds ?? 0) * 1000) > 1800000
  )
    throw new SubtitleAcquisitionError('ASR_RANGE_INVALID');
  let initialStat: fs.Stats;
  try {
    initialStat = fs.statSync(input.asset.locator);
  } catch {
    throw new SubtitleAcquisitionError('ASR_SOURCE_UNSUPPORTED');
  }
  if (!initialStat.isFile()) {
    throw new SubtitleAcquisitionError('ASR_SOURCE_UNSUPPORTED');
  }

  let committedTranscript: SourceTranscript | null = null;
  let unreliable = false;
  let handle;
  try {
    handle = input.tasks.submitAsr({
      assetId: input.asset.assetId,
      inputPath: input.asset.locator,
      durationSeconds: input.durationSeconds,
      mode,
      language: language.tag,
      range,
      model,
      confirmOutput: async (output) => {
        if (output.segments.length === 0) return 'LOCAL_TASK_EMPTY_OUTPUT';
        if (isRepetitionLoop(output.segments.map((segment) => segment.text))) {
          unreliable = true;
          return 'LOCAL_TASK_INVALID_OUTPUT';
        }
        let currentStat: fs.Stats;
        try {
          currentStat = fs.statSync(input.asset.locator);
        } catch {
          return 'LOCAL_TASK_SOURCE_CHANGED';
        }
        if (currentStat.size !== initialStat.size || currentStat.mtimeMs !== initialStat.mtimeMs) {
          return 'LOCAL_TASK_SOURCE_CHANGED';
        }
        const originModel =
          model.id === 'sensevoice-small'
            ? {
                id: 'sensevoice-small' as const,
                modelSha256: model.model.sha256,
                tokensSha256: model.tokens.sha256,
              }
            : {
                id: model.id,
                modelSha256: model.model.sha256,
              };
        const cues = preview
          ? refineKhmerSubtitleCues(output.segments, {
              maxDurationMs: 4000,
              // Two lines on a wide stage; three on a vertical one, still at full size.
              maxGraphemesPerLine: 20,
              maxLines: 2,
              repeatDropThreshold: Number.MAX_SAFE_INTEGER,
            }).cues
          : output.segments;
        if (!cues.length) return 'LOCAL_TASK_EMPTY_OUTPUT';
        const transcript = buildAsrTranscript({
          asset: { assetId: input.asset.assetId, sha256: input.asset.sha256 },
          origin: {
            kind: 'asr',
            engine: preview
              ? preview.kind === 'native'
                ? 'krama-worker'
                : 'krama-preview'
              : 'kator-speech-worker',
            engineVersion: preview
              ? preview.kind === 'native'
                ? 'krama-babc41ec-spelling-v5'
                : 'krama-babc41ec-beam12-v3'
              : ASR_ENGINE_VERSION,
            parserVersion: ASR_PARSER_VERSION,
            mode,
            ...(range ? { range } : {}),
            model: originModel,
          },
          language,
          cues: cues.map((seg) => ({
            startMs: seg.startMs,
            endMs: seg.endMs,
            text: seg.text,
          })),
        });
        try {
          const saved = await input.commit(transcript);
          committedTranscript = saved ?? transcript;
          return null;
        } catch {
          return 'LOCAL_TASK_STORAGE_UNAVAILABLE';
        }
      },
    });
  } catch (error) {
    if (error instanceof LocalTaskError) {
      throw new SubtitleAcquisitionError(taskErrorCode(error.code));
    }
    throw error;
  }

  const outcome = await handle.settled;
  if (unreliable) throw new SubtitleAcquisitionError('ASR_OUTPUT_UNRELIABLE');
  if (!outcome.ok) {
    throw new SubtitleAcquisitionError(taskErrorCode(outcome.errorCode));
  }
  if (!committedTranscript) {
    throw new SubtitleAcquisitionError('TRANSCRIPT_STORAGE_UNAVAILABLE');
  }
  return { transcript: committedTranscript, output: outcome.output };
}
