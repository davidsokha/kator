import {
  compactPauses,
  inspectSpeech,
  prepareSpeech,
  joinSpeech,
  type Take,
} from './speech-quality.js';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  kokoroVoice,
  kokoroVoiceFile,
  type LocalTaskErrorCode,
  type TtsErrorCode,
  type TtsGenerationResult,
} from '@kator/contracts';
import type { LocalModelManager } from './local-models.js';
import { LocalTaskError, type LocalTaskSupervisor, type TtsWorkerRequest } from './local-tasks.js';

const VOXPOCKET_MODEL_ID = 'voxpocket-v6.3' as const;
const VOXPOCKET_ARTIFACT = 'voxpocket-v6.3-Q8_0.gguf' as const;
export const KOKORO_MODEL_ID = 'kokoro-82m' as const;
const KOKORO_VOICES_ID = 'kokoro-voices-en' as const;
const KOKORO_MODEL_ARTIFACT = 'kokoro-82m-q8_0.gguf' as const;
// Keep only the last Speak request in memory. Never reuse a take for an explicit
// regeneration of identical input. Dub owns its separate per-cue cache.
const previousSpeech = new WeakMap<
  LocalTaskSupervisor,
  { key: string; text: string; takes: Map<string, Take>; mode: string; take: number }
>();
/**
 * How closely each reading of the same words follows the voice. The engine starts from the same
 * noise every time, so only another value here gives another reading.
 */
const TAKE_GUIDANCE = [2, 1.8, 2.2, 1.7, 2.3, 1.6, 2.4, 1.5, 2.5, 1.4] as const;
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

export async function speechInventory(models: LocalModelManager) {
  return installedSpeech((await models.list()).models);
}
function installedSpeech(list: Awaited<ReturnType<LocalModelManager['list']>>['models']) {
  const installed = (id: string) =>
    list.some((item) => item.package.id === id && item.owned && item.state === 'installed');
  return {
    premiumInstalled: installed('voxcpm2'),
    pocketInstalled: installed(VOXPOCKET_MODEL_ID),
    englishInstalled: installed(KOKORO_MODEL_ID),
    englishVoicesInstalled: installed(KOKORO_VOICES_ID),
  };
}

function resolveKokoroModel(
  listed: Awaited<ReturnType<LocalModelManager['list']>>,
  voiceId: string,
): { readonly modelPath: string; readonly voicePath: string } {
  const voice = kokoroVoice(voiceId);
  if (!voice) throw new TtsGenerationError('TTS_REFERENCE_INVALID');
  const installedFile = (file: string) => {
    const status = listed.models.find(
      ({ package: { id, artifacts } }) =>
        (id === KOKORO_MODEL_ID || id === KOKORO_VOICES_ID) &&
        artifacts.some(({ relativePath }) => relativePath === file),
    );
    if (!status || status.state !== 'installed' || !status.owned) {
      throw new TtsGenerationError('TTS_MODEL_NOT_INSTALLED');
    }
    return path.join(status.directory, file);
  };
  return {
    modelPath: installedFile(KOKORO_MODEL_ARTIFACT),
    voicePath: installedFile(kokoroVoiceFile(voice)),
  };
}
function resolveSpeechModel(
  listed: Awaited<ReturnType<LocalModelManager['list']>>,
  premium: boolean,
): string {
  const status = listed.models.find(
    (item) => item.package.id === (premium ? 'voxcpm2' : VOXPOCKET_MODEL_ID),
  );
  if (!status || status.state !== 'installed' || !status.owned) {
    throw new TtsGenerationError('TTS_MODEL_NOT_INSTALLED');
  }
  const artifact = status.package.artifacts.find(
    (item) => item.relativePath === (premium ? 'voxcpm2-Q8_0.gguf' : VOXPOCKET_ARTIFACT),
  );
  if (!artifact) throw new TtsGenerationError('TTS_MODEL_NOT_INSTALLED');
  return path.join(status.directory, ...artifact.relativePath.split('/'));
}

/** Whether a verified speech model is installed and owned; never exposes paths. */
export async function ttsModelAvailable(models: LocalModelManager): Promise<boolean> {
  try {
    const status = await speechInventory(models);
    return status.premiumInstalled || status.pocketInstalled;
  } catch {
    return false;
  }
}

/**
 * Generates Khmer speech through the supervised VoxPocket runtime (5-step Q8_0), validates the
 * resulting WAV header and audio bounds, and publishes it atomically to a Kator-owned output dir.
 */
export async function generateKhmerSpeech(input: {
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: (progress: import('@kator/contracts').TtsProgress) => void;
  readonly premium?: boolean;
  readonly quality?: import('@kator/contracts').SpeechQuality;
  /**
   * Another number, from 1 to 9, is another reading of the same words. Without one, asking for the
   * same words again gives the next reading.
   */
  readonly take?: number | undefined;
  readonly onBackend?: TtsWorkerRequest['onBackend'];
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

  const listed = await input.models.list();
  const available = installedSpeech(listed.models);
  const premium =
    !unconditional &&
    (input.premium ??
      (available.premiumInstalled &&
        (!available.pocketInstalled ||
          (input.quality !== 'draft' &&
            input.quality !== 'fast' &&
            input.quality !== 'balanced'))));
  const modelPath = resolveSpeechModel(listed, premium);
  const generationId = `tts-${randomBytes(8).toString('hex')}`;
  const finalPath = path.join(input.outputDir, `${generationId}.wav`);
  const text = input.text.trim();
  const all = unconditional ? [text] : prepareSpeech(text);
  const chunks = input.quality === 'draft' ? all.slice(0, 1) : all;
  if (!chunks.length || chunks.length > 100 || chunks.some((c) => c.length > MAX_TEXT_LENGTH))
    throw new TtsGenerationError('TTS_TEXT_INVALID');
  const mode = input.quality ?? 'standard';
  const takes: Take[] = [];
  const cache = new Map<string, Take>();
  const previous = input.quality ? previousSpeech.get(input.tasks) : undefined;
  const refStat = input.quality ? await fsp.stat(input.referenceAudioPath as string) : null;
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        input.outputDir,
        input.referenceAudioPath,
        refStat?.mtimeMs,
        refStat?.size,
        input.referenceText,
        modelPath,
        mode === 'studio',
        mode === 'balanced',
        input.take,
      ]),
    )
    .digest('hex');
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  const requestHash = digest(JSON.stringify(chunks));
  const again =
    previous?.key === key && previous.text === requestHash && previous.mode === mode
      ? previous.take
      : 0;
  const reading = input.take ?? (again % 9) + 1;
  const reusable =
    previous?.key === key && previous.text !== requestHash ? previous.takes : undefined;
  let totalBytes = 0;
  for (const chunk of chunks) {
    if (input.signal?.aborted) throw new TtsGenerationError('TTS_CANCELLED');
    const id = digest(chunk);
    let best = cache.get(id) ?? reusable?.get(id);
    if (!best) {
      const candidates = mode === 'studio' ? 2 : 1;
      for (let attempt = 1; attempt <= candidates + 1; attempt++) {
        const report = (p: import('@kator/contracts').TtsProgress) =>
          input.onProgress?.({ ...p, total: chunks.length, completed: takes.length, attempt });
        const steps = premium || mode === 'balanced' ? 10 : mode === 'studio' ? 8 : 5;
        let take: Take;
        try {
          take = await render(chunk, steps, attempt, report);
        } catch (error) {
          if (
            error instanceof TtsGenerationError &&
            error.code === 'TTS_INVALID_OUTPUT' &&
            attempt <= candidates
          )
            continue;
          throw error;
        }
        if (!take.issue && (!best || take.score < best.score)) best = take;
        if (best && attempt >= candidates) break;
      }
      if (!best) throw new TtsGenerationError('TTS_INVALID_OUTPUT');
    }
    cache.set(id, best);
    totalBytes += best.samples.byteLength;
    if (totalBytes > MAX_OUTPUT_WAV_BYTES) throw new TtsGenerationError('TTS_INVALID_OUTPUT');
    takes.push(premium ? compactPauses(best) : best);
  }
  input.onProgress?.({ stage: 'joining', completed: takes.length, total: chunks.length });
  if (input.signal?.aborted) throw new TtsGenerationError('TTS_CANCELLED');
  let buf: Buffer;
  try {
    buf = joinSpeech(takes);
  } catch {
    throw new TtsGenerationError('TTS_INVALID_OUTPUT');
  }
  const info = validateWavBuffer(buf);
  const temp = finalPath + '.tmp';
  try {
    await fsp.mkdir(input.outputDir, { recursive: true, mode: 0o700 });
    await fsp.writeFile(temp, buf, { mode: 0o600, flag: 'wx' });
    if (input.signal?.aborted) throw new TtsGenerationError('TTS_CANCELLED');
    await fsp.rename(temp, finalPath);
  } catch (error) {
    await fsp.rm(temp, { force: true }).catch(() => undefined);
    if (error instanceof TtsGenerationError) throw error;
    throw new TtsGenerationError('TTS_STORAGE_UNAVAILABLE');
  }
  if (input.quality) {
    previousSpeech.delete(input.tasks);
    if (totalBytes <= 16 * 1024 * 1024) {
      const entry = { key, text: requestHash, takes: cache, mode, take: reading };
      const supervisor = input.tasks;
      previousSpeech.set(supervisor, entry);
      const token = new WeakRef(entry);
      setTimeout(() => {
        if (previousSpeech.get(supervisor) === token.deref()) previousSpeech.delete(supervisor);
      }, 300_000).unref();
    }
  }
  return {
    result: {
      generationId,
      durationMs: info.durationMs,
      sampleRate: info.sampleRate,
      channels: info.channels,
      bytes: buf.length,
      sha256: createHash('sha256').update(buf).digest('hex'),
    },
    filePath: finalPath,
  };

  async function render(
    chunk: string,
    steps: number,
    attempt: number,
    report: (p: import('@kator/contracts').TtsProgress) => void,
  ): Promise<Take> {
    let rendered: Take | undefined;
    if (input.signal?.aborted) throw new TtsGenerationError('TTS_CANCELLED');
    report({ stage: 'queued' });
    let handle;
    try {
      handle = input.tasks.submitTts({
        onBackend: (backend) => {
          input.onBackend?.(backend);
          report({ stage: 'synthesizing', backend });
        },
        assetId: generationId,
        text: chunk,
        modelPath,
        referenceOnly: premium,
        referenceAudioPath: unconditional ? null : (input.referenceAudioPath as string),
        referenceText: unconditional
          ? null
          : (input.referenceText as string).replace(/\u200b/g, ' ').trim(),
        steps,
        cfg:
          reading > 1
            ? // Take 1 can use the first two values, so later takes start after them.
              TAKE_GUIDANCE[(reading + attempt - 1) % TAKE_GUIDANCE.length]!
            : attempt === 3
              ? 2.2
              : (attempt === 1) !== (mode === 'studio' && takes.length % 2 === 1)
                ? 2
                : 1.8,
        confirmOutput: async (wavPath) => {
          let buf: Buffer;
          try {
            buf = await fsp.readFile(wavPath);
          } catch {
            return 'LOCAL_TASK_INVALID_OUTPUT';
          }
          report({ stage: 'validating' });
          let wavInfo: ValidatedWavInfo;
          try {
            wavInfo = validateWavBuffer(buf);
          } catch {
            return 'LOCAL_TASK_INVALID_OUTPUT';
          }
          if (wavInfo.channels !== 1 || wavInfo.bitsPerSample !== 16)
            return 'LOCAL_TASK_INVALID_OUTPUT';
          rendered = inspectSpeech(buf, wavInfo.sampleRate, chunk.length);
          return null;
        },
      });
    } catch (error) {
      if (error instanceof LocalTaskError) {
        throw new TtsGenerationError(taskErrorCode(error.code));
      }
      throw error;
    }

    const cancel = () => input.tasks.cancel(handle.task.taskId);
    input.signal?.addEventListener('abort', cancel, { once: true });
    if (input.signal?.aborted) cancel();
    const outcome = await handle.settled.finally(() =>
      input.signal?.removeEventListener('abort', cancel),
    );
    if (input.signal?.aborted) throw new TtsGenerationError('TTS_CANCELLED');
    if (!outcome.ok) throw new TtsGenerationError(taskErrorCode(outcome.errorCode));
    if (!rendered) throw new TtsGenerationError('TTS_INVALID_OUTPUT');
    return rendered;
  }
}

/**
 * Generates English narration through Kokoro-82M Q8_0 (Apache-2.0) via CrispASR (Vulkan or CPU),
 * validates the resulting WAV header and bounds, and publishes it atomically to `outputDir`.
 */
export async function generateEnglishSpeech(input: {
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: (progress: import('@kator/contracts').TtsProgress) => void;
  readonly onBackend?: ((backend: 'vulkan' | 'cpu' | 'cpu-fallback') => void) | undefined;
  readonly text: unknown;
  readonly voiceId: string;
  readonly speed?: number | undefined;
  readonly models: LocalModelManager;
  readonly tasks: LocalTaskSupervisor;
  readonly outputDir: string;
}): Promise<{ readonly result: TtsGenerationResult; readonly filePath: string }> {
  if (
    typeof input.text !== 'string' ||
    !input.text.trim() ||
    input.text.trim().length > MAX_TEXT_LENGTH
  ) {
    throw new TtsGenerationError('TTS_TEXT_INVALID');
  }
  const listed = await input.models.list();
  const { modelPath, voicePath } = resolveKokoroModel(listed, input.voiceId);
  const generationId = `tts-${randomBytes(8).toString('hex')}`;
  const finalPath = path.join(input.outputDir, `${generationId}.wav`);
  const text = input.text.trim();

  if (input.signal?.aborted) throw new TtsGenerationError('TTS_CANCELLED');
  input.onProgress?.({ stage: 'queued', completed: 0, total: 1 });

  let wavBuf: Buffer | undefined;
  let wavInfo: ValidatedWavInfo | undefined;
  let handle;
  try {
    handle = input.tasks.submitKokoroTts({
      onBackend: (backend) => {
        input.onBackend?.(backend);
        input.onProgress?.({ stage: 'synthesizing', backend, completed: 0, total: 1 });
      },
      assetId: generationId,
      text,
      modelPath,
      voicePath,
      speed: input.speed,
      confirmOutput: async (wavPath) => {
        let buf: Buffer;
        try {
          buf = await fsp.readFile(wavPath);
        } catch {
          return 'LOCAL_TASK_INVALID_OUTPUT';
        }
        input.onProgress?.({ stage: 'validating', completed: 1, total: 1 });
        try {
          wavInfo = validateWavBuffer(buf);
        } catch {
          return 'LOCAL_TASK_INVALID_OUTPUT';
        }
        wavBuf = buf;
        return null;
      },
    });
  } catch (error) {
    if (error instanceof LocalTaskError) {
      throw new TtsGenerationError(taskErrorCode(error.code));
    }
    throw error;
  }

  const cancel = () => input.tasks.cancel(handle.task.taskId);
  input.signal?.addEventListener('abort', cancel, { once: true });
  if (input.signal?.aborted) cancel();
  const outcome = await handle.settled.finally(() =>
    input.signal?.removeEventListener('abort', cancel),
  );
  if (input.signal?.aborted) throw new TtsGenerationError('TTS_CANCELLED');
  if (!outcome.ok) throw new TtsGenerationError(taskErrorCode(outcome.errorCode));
  if (!wavBuf || !wavInfo) throw new TtsGenerationError('TTS_INVALID_OUTPUT');

  const temp = finalPath + '.tmp';
  try {
    await fsp.mkdir(input.outputDir, { recursive: true, mode: 0o700 });
    await fsp.writeFile(temp, wavBuf, { mode: 0o600, flag: 'wx' });
    if (input.signal?.aborted) throw new TtsGenerationError('TTS_CANCELLED');
    await fsp.rename(temp, finalPath);
  } catch (error) {
    await fsp.rm(temp, { force: true }).catch(() => undefined);
    if (error instanceof TtsGenerationError) throw error;
    throw new TtsGenerationError('TTS_STORAGE_UNAVAILABLE');
  }

  const sha256 = createHash('sha256').update(wavBuf).digest('hex');
  return {
    filePath: finalPath,
    result: {
      generationId,
      durationMs: wavInfo.durationMs,
      sampleRate: wavInfo.sampleRate,
      channels: wavInfo.channels,
      bytes: wavBuf.length,
      sha256,
    },
  };
}
