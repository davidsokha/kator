import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { LocalTaskErrorCode, TtsErrorCode, TtsGenerationResult } from '@kator/contracts';
import type { LocalModelManager } from './local-models.js';
import { LocalTaskError, type LocalTaskSupervisor } from './local-tasks.js';

const VOXPOCKET_MODEL_ID = 'voxpocket-v6.3' as const;
const VOXPOCKET_ARTIFACT = 'voxpocket-v6.3-Q8_0.gguf' as const;
const MAX_TEXT_LENGTH = 2_000;
const MAX_REFERENCE_TEXT_LENGTH = 500;
const MAX_OUTPUT_WAV_BYTES = 64 * 1024 * 1024;

export class TtsGenerationError extends Error {
  override readonly name = 'TtsGenerationError';
  readonly code: TtsErrorCode;

  constructor(code: TtsErrorCode) {
    super(code);
    this.code = code;
  }
}

export const TTS_ERROR_STATUS: Readonly<Record<TtsErrorCode, number>> = {
  TTS_MODEL_NOT_INSTALLED: 409,
  TTS_WORKER_UNAVAILABLE: 503,
  TTS_TEXT_INVALID: 400,
  TTS_REFERENCE_INVALID: 400,
  TTS_REFERENCE_UNAUTHORIZED: 403,
  TTS_QUEUE_FULL: 503,
  TTS_TIMEOUT: 504,
  TTS_CANCELLED: 503,
  TTS_INVALID_OUTPUT: 422,
  TTS_FAILED: 422,
  TTS_STORAGE_UNAVAILABLE: 503,
};

export interface ValidatedWavInfo {
  readonly sampleRate: number;
  readonly channels: number;
  readonly bitsPerSample: number;
  readonly dataBytes: number;
  readonly durationMs: number;
}

/**
 * Validates a RIFF/WAVE buffer (PCM or IEEE float) and returns its audio metadata.
 * Throws `TtsGenerationError('TTS_INVALID_OUTPUT')` on malformed headers, unsupported formats,
 * or zero-duration audio.
 */
export function validateWavBuffer(buf: Buffer): ValidatedWavInfo {
  if (buf.length < 44 || buf.length > MAX_OUTPUT_WAV_BYTES) {
    throw new TtsGenerationError('TTS_INVALID_OUTPUT');
  }
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new TtsGenerationError('TTS_INVALID_OUTPUT');
  }

  let offset = 12;
  let audioFormat: number | null = null;
  let channels: number | null = null;
  let sampleRate: number | null = null;
  let bitsPerSample: number | null = null;
  let dataBytes: number | null = null;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkSize;
    if (chunkEnd > buf.length) {
      throw new TtsGenerationError('TTS_INVALID_OUTPUT');
    }
    if (chunkId === 'fmt ') {
      if (chunkSize < 16) throw new TtsGenerationError('TTS_INVALID_OUTPUT');
      audioFormat = buf.readUInt16LE(chunkStart);
      channels = buf.readUInt16LE(chunkStart + 2);
      sampleRate = buf.readUInt32LE(chunkStart + 4);
      bitsPerSample = buf.readUInt16LE(chunkStart + 14);
    } else if (chunkId === 'data') {
      dataBytes = chunkSize;
    }
    offset = chunkEnd + (chunkSize % 2);
  }

  if (
    (audioFormat !== 1 && audioFormat !== 3 && audioFormat !== 0xfffe) ||
    channels === null ||
    channels < 1 ||
    channels > 2 ||
    sampleRate === null ||
    sampleRate < 8000 ||
    sampleRate > 96000 ||
    bitsPerSample === null ||
    (bitsPerSample !== 16 && bitsPerSample !== 24 && bitsPerSample !== 32) ||
    dataBytes === null ||
    dataBytes <= 0
  ) {
    throw new TtsGenerationError('TTS_INVALID_OUTPUT');
  }

  const bytesPerSecond = sampleRate * channels * (bitsPerSample / 8);
  const durationMs = Math.round((dataBytes / bytesPerSecond) * 1000);
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new TtsGenerationError('TTS_INVALID_OUTPUT');
  }
  return { sampleRate, channels, bitsPerSample, dataBytes, durationMs };
}

function taskErrorCode(code: LocalTaskErrorCode): TtsErrorCode {
  switch (code) {
    case 'LOCAL_TASK_WORKER_UNAVAILABLE':
      return 'TTS_WORKER_UNAVAILABLE';
    case 'LOCAL_TASK_QUEUE_FULL':
      return 'TTS_QUEUE_FULL';
    case 'LOCAL_TASK_TIMEOUT':
      return 'TTS_TIMEOUT';
    case 'LOCAL_TASK_CANCELLED':
      return 'TTS_CANCELLED';
    case 'LOCAL_TASK_INVALID_OUTPUT':
    case 'LOCAL_TASK_EMPTY_OUTPUT':
      return 'TTS_INVALID_OUTPUT';
    case 'LOCAL_TASK_STORAGE_UNAVAILABLE':
      return 'TTS_STORAGE_UNAVAILABLE';
    case 'LOCAL_TASK_INVALID_REQUEST':
      return 'TTS_TEXT_INVALID';
    case 'LOCAL_TASK_SOURCE_CHANGED':
    case 'LOCAL_TASK_WORKER_FAILED':
      return 'TTS_FAILED';
  }
}

async function resolveInstalledVoxpocketModel(models: LocalModelManager): Promise<string> {
  const listed = await models.list();
  const status = listed.models.find((item) => item.package.id === VOXPOCKET_MODEL_ID);
  if (!status || status.state !== 'installed' || !status.owned) {
    throw new TtsGenerationError('TTS_MODEL_NOT_INSTALLED');
  }
  const artifact = status.package.artifacts.find(
    (item) => item.relativePath === VOXPOCKET_ARTIFACT,
  );
  if (!artifact) throw new TtsGenerationError('TTS_MODEL_NOT_INSTALLED');
  return path.join(status.directory, ...artifact.relativePath.split('/'));
}

/** Whether the verified VoxPocket v6.3 Q8_0 model is installed and owned; never exposes paths. */
export async function ttsModelAvailable(models: LocalModelManager): Promise<boolean> {
  try {
    await resolveInstalledVoxpocketModel(models);
    return true;
  } catch {
    return false;
  }
}

/**
 * Generates Khmer speech through the supervised VoxPocket runtime (5-step Q8_0), validates the
 * resulting WAV header and audio bounds, and publishes it atomically to a Kator-owned output dir.
 */
export async function generateKhmerSpeech(input: {
  readonly text: unknown;
  readonly referenceAudioPath: unknown;
  readonly referenceText: unknown;
  readonly referenceAuthorized: unknown;
  readonly allowUnconditionalBuiltin?: boolean | undefined;
  readonly models: LocalModelManager;
  readonly tasks: LocalTaskSupervisor;
  readonly outputDir: string;
}): Promise<{ readonly result: TtsGenerationResult; readonly filePath: string }> {
  if (input.referenceAuthorized !== true) {
    throw new TtsGenerationError('TTS_REFERENCE_UNAUTHORIZED');
  }
  if (
    typeof input.text !== 'string' ||
    !input.text.trim() ||
    input.text.trim().length > MAX_TEXT_LENGTH
  ) {
    throw new TtsGenerationError('TTS_TEXT_INVALID');
  }
  const unconditional =
    input.allowUnconditionalBuiltin === true &&
    input.referenceAudioPath === null &&
    input.referenceText === null;
  if (
    !unconditional &&
    (typeof input.referenceAudioPath !== 'string' ||
      !path.isAbsolute(input.referenceAudioPath) ||
      !fs.existsSync(input.referenceAudioPath) ||
      !fs.statSync(input.referenceAudioPath).isFile() ||
      typeof input.referenceText !== 'string' ||
      !input.referenceText.trim() ||
      input.referenceText.trim().length > MAX_REFERENCE_TEXT_LENGTH)
  ) {
    throw new TtsGenerationError('TTS_REFERENCE_INVALID');
  }

  const modelPath = await resolveInstalledVoxpocketModel(input.models);
  const generationId = `tts-${randomBytes(8).toString('hex')}`;
  const finalPath = path.join(input.outputDir, `${generationId}.wav`);
  let published: TtsGenerationResult | null = null;

  let handle;
  try {
    handle = input.tasks.submitTts({
      assetId: generationId,
      text: input.text.trim(),
      modelPath,
      referenceAudioPath: unconditional ? null : (input.referenceAudioPath as string),
      referenceText: unconditional ? null : (input.referenceText as string).trim(),
      steps: 5,
      confirmOutput: async (wavPath) => {
        let buf: Buffer;
        try {
          buf = await fsp.readFile(wavPath);
        } catch {
          return 'LOCAL_TASK_INVALID_OUTPUT';
        }
        let wavInfo: ValidatedWavInfo;
        try {
          wavInfo = validateWavBuffer(buf);
        } catch {
          return 'LOCAL_TASK_INVALID_OUTPUT';
        }
        const sha256 = createHash('sha256').update(buf).digest('hex');
        try {
          await fsp.mkdir(input.outputDir, { recursive: true, mode: 0o700 });
          const tempPath = `${finalPath}.tmp`;
          await fsp.writeFile(tempPath, buf, { mode: 0o600 });
          await fsp.rename(tempPath, finalPath);
          published = {
            generationId,
            durationMs: wavInfo.durationMs,
            sampleRate: wavInfo.sampleRate,
            channels: wavInfo.channels,
            bytes: buf.length,
            sha256,
          };
          return null;
        } catch {
          return 'LOCAL_TASK_STORAGE_UNAVAILABLE';
        }
      },
    });
  } catch (error) {
    if (error instanceof LocalTaskError) {
      throw new TtsGenerationError(taskErrorCode(error.code));
    }
    throw error;
  }

  const outcome = await handle.settled;
  if (!outcome.ok) {
    throw new TtsGenerationError(taskErrorCode(outcome.errorCode));
  }
  if (!published) {
    throw new TtsGenerationError('TTS_STORAGE_UNAVAILABLE');
  }
  return { result: published, filePath: finalPath };
}
