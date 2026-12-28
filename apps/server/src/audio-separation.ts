import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { SeparationErrorCode, SeparationReadiness, SeparationResult } from '@kator/contracts';
import type { LocalModelManager } from './local-models.js';
import {
  resolvePackagedOnnxRuntime,
  resolveRuntimeTool,
  resolveSeparationWorkerBinary,
} from './runtime-tools.js';
import { validateWavBuffer } from './tts-generation.js';

const HTDEMUCS_MODEL_ID = 'htdemucs' as const;
const HTDEMUCS_ARTIFACT = 'htdemucs_ft_vocals.onnx' as const;

export class AudioSeparationError extends Error {
  override readonly name = 'AudioSeparationError';
  readonly code: SeparationErrorCode;

  constructor(code: SeparationErrorCode, message: string = code) {
    super(message);
    this.code = code;
  }
}

export const SEPARATION_ERROR_STATUS: Readonly<Record<SeparationErrorCode, number>> = {
  SEPARATION_MODEL_NOT_INSTALLED: 409,
  SEPARATION_WORKER_UNAVAILABLE: 503,
  SEPARATION_SOURCE_UNSUPPORTED: 400,
  SEPARATION_QUEUE_FULL: 503,
  SEPARATION_TIMEOUT: 504,
  SEPARATION_CANCELLED: 499,
  SEPARATION_INVALID_OUTPUT: 422,
  SEPARATION_FAILED: 422,
  SEPARATION_STORAGE_UNAVAILABLE: 503,
};

type SeparationProgress = (fraction: number) => void;

export interface SeparationWorkerRunInput {
  readonly onProgress?: SeparationProgress | undefined;
  readonly workerPath: string;
  readonly modelPath: string;
  readonly modelSha256: string;
  readonly inputWavPath: string;
  readonly outDir: string;
  readonly reportPath: string;
  readonly cancelFilePath: string;
  readonly signal?: AbortSignal | undefined;
}

export interface SeparationWorkerReport {
  readonly status: string;
  readonly active_device?: string | undefined;
  readonly fallback_triggered?: boolean | undefined;
  readonly pair_complete?: boolean | undefined;
}

export type SeparationWorkerRunner = (
  input: SeparationWorkerRunInput,
) => Promise<SeparationWorkerReport>;

export interface SeparationArtifactPaths {
  readonly separationId: string;
  readonly dialoguePath: string;
  readonly meBedPath: string;
  readonly result: SeparationResult;
}

export function resolveSeparationWorkerPath(): string | null {
  return resolveSeparationWorkerBinary();
}

async function resolveInstalledHtdemucs(
  models: LocalModelManager,
): Promise<{ readonly path: string; readonly sha256: string }> {
  const listed = await models.list();
  const status = listed.models.find((item) => item.package.id === HTDEMUCS_MODEL_ID);
  if (!status || status.state !== 'installed' || !status.owned) {
    throw new AudioSeparationError('SEPARATION_MODEL_NOT_INSTALLED');
  }
  const artifact = status.package.artifacts.find((item) => item.relativePath === HTDEMUCS_ARTIFACT);
  if (!artifact) {
    throw new AudioSeparationError('SEPARATION_MODEL_NOT_INSTALLED');
  }
  return {
    path: path.join(status.directory, ...artifact.relativePath.split('/')),
    sha256: artifact.sha256,
  };
}

export async function getSeparationReadiness(
  models: LocalModelManager,
  workerPathOverride?: string | null,
): Promise<SeparationReadiness> {
  let modelInstalled = false;
  try {
    await resolveInstalledHtdemucs(models);
    modelInstalled = true;
  } catch {
    modelInstalled = false;
  }

  const workerPath =
    workerPathOverride !== undefined ? workerPathOverride : resolveSeparationWorkerPath();
  if (!workerPath) {
    return { modelInstalled, workerAvailable: false, workerProblem: 'worker-missing' };
  }
  const ffmpeg = resolveRuntimeTool('ffmpeg');
  if (!ffmpeg) {
    return { modelInstalled, workerAvailable: false, workerProblem: 'ffmpeg-missing' };
  }
  return { modelInstalled, workerAvailable: true, workerProblem: null };
}

function resolveOrtDylibPath(): string | null {
  return resolvePackagedOnnxRuntime();
}

async function runProcess(
  bin: string,
  args: readonly string[],
  signal?: AbortSignal,
  extraEnv?: NodeJS.ProcessEnv,
  onProgress?: SeparationProgress,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AudioSeparationError('SEPARATION_CANCELLED'));
      return;
    }
    const child = spawn(bin, [...args], {
      env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // Drain stderr without recording paths or worker diagnostics.
    let remainder = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      if (!onProgress) return;
      const lines = (remainder + chunk.toString('utf8')).split(/\r?\n/);
      remainder = (lines.pop() ?? '').slice(-96);
      for (const line of lines) {
        const match = /^KATOR_SEPARATION_PROGRESS (\d{1,9})\/(\d{1,9})$/.exec(line);
        if (match && Number(match[2]) > 0 && Number(match[1]) <= Number(match[2]))
          onProgress(Number(match[1]) / Number(match[2]));
      }
    });
    let stdout = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    const onAbort = () => {
      child.kill('SIGKILL');
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.once('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) {
        reject(new AudioSeparationError('SEPARATION_CANCELLED'));
      } else if (code === 0) {
        resolve(stdout);
      } else {
        reject(new AudioSeparationError('SEPARATION_FAILED'));
      }
    });
  });
}

async function defaultWorkerRunner(
  input: SeparationWorkerRunInput,
): Promise<SeparationWorkerReport> {
  const onAbort = () => {
    void fsp.writeFile(input.cancelFilePath, '1').catch(() => undefined);
  };
  input.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const ortDylib = resolveOrtDylibPath();
    const stdout = await runProcess(
      input.workerPath,
      [
        '--model',
        input.modelPath,
        '--sha256',
        input.modelSha256,
        '--input',
        input.inputWavPath,
        '--out-dir',
        input.outDir,
        '--device',
        'auto',
        '--cancel-file',
        input.cancelFilePath,
      ],
      input.signal,
      ortDylib ? { ORT_DYLIB_PATH: ortDylib } : undefined,
      input.onProgress,
    );
    const jsonStart = stdout.indexOf('{');
    const jsonEnd = stdout.lastIndexOf('}');
    if (jsonStart < 0 || jsonEnd <= jsonStart) {
      throw new AudioSeparationError('SEPARATION_INVALID_OUTPUT');
    }
    return JSON.parse(stdout.slice(jsonStart, jsonEnd + 1)) as SeparationWorkerReport;
  } finally {
    input.signal?.removeEventListener('abort', onAbort);
  }
}

async function sha256File(filePath: string): Promise<string> {
  const buf = await fsp.readFile(filePath);
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * Separates a media asset's audio into `dialogue.wav` and `me_bed.wav` using the hardened
 * local HTDemucs ONNX worker (`htdemucs_ft_vocals.onnx`). Originals are never modified.
 */
export async function separateBackgroundAudio(input: {
  readonly onProgress?: SeparationProgress;
  readonly onActivity?: (activity: 'decoding' | 'separating' | 'checking') => void;
  readonly assetId: string;
  readonly sourceMediaPath: string;
  readonly models: LocalModelManager;
  readonly outputRootDir: string;
  readonly signal?: AbortSignal | undefined;
  readonly workerPathOverride?: string | null | undefined;
  readonly workerRunner?: SeparationWorkerRunner | undefined;
  readonly skipFfmpegConvert?: boolean | undefined;
  /** Only this part of the source, padded to its full length, and the audio stream that plays. */
  readonly range?:
    | {
        readonly startMs: number;
        readonly durationMs: number;
        readonly streamIndex?: number | undefined;
      }
    | undefined;
}): Promise<SeparationArtifactPaths> {
  if (input.signal?.aborted) {
    throw new AudioSeparationError('SEPARATION_CANCELLED');
  }
  input.onActivity?.('decoding');
  const model = await resolveInstalledHtdemucs(input.models);
  const workerPath =
    input.workerPathOverride !== undefined
      ? input.workerPathOverride
      : resolveSeparationWorkerPath();
  if (!workerPath) {
    throw new AudioSeparationError('SEPARATION_WORKER_UNAVAILABLE');
  }

  const separationId = `sep-${randomBytes(8).toString('hex')}`;
  const outDir = path.join(input.outputRootDir, separationId);
  const tempDir = path.join(input.outputRootDir, `.tmp-${separationId}`);
  await fsp.mkdir(outDir, { recursive: true });
  await fsp.mkdir(tempDir, { recursive: true });

  try {
    let inputWavPath = input.sourceMediaPath;
    if (!input.skipFfmpegConvert) {
      const ffmpeg = resolveRuntimeTool('ffmpeg');
      if (!ffmpeg) {
        throw new AudioSeparationError('SEPARATION_WORKER_UNAVAILABLE');
      }
      inputWavPath = path.join(tempDir, 'input-44k-stereo.wav');
      const { range } = input;
      const seconds = range && (range.durationMs / 1000).toFixed(3);
      await runProcess(
        ffmpeg,
        [
          '-v',
          'error',
          '-y',
          ...(range ? ['-ss', (range.startMs / 1000).toFixed(3)] : []),
          '-i',
          input.sourceMediaPath,
          ...(range && seconds
            ? [
                ...['-map', `0:${String(range.streamIndex ?? 'a:0')}`],
                ...['-af', `apad=whole_dur=${seconds}`, '-t', seconds],
              ]
            : []),
          '-vn',
          '-ac',
          '2',
          '-ar',
          '44100',
          '-c:a',
          'pcm_s16le',
          inputWavPath,
        ],
        input.signal,
      );
    }

    const reportPath = path.join(tempDir, 'report.json');
    const cancelFilePath = path.join(tempDir, 'cancel.flag');
    const runner = input.workerRunner ?? defaultWorkerRunner;
    input.onActivity?.('separating');
    const report = await runner({
      onProgress: input.onProgress,
      workerPath,
      modelPath: model.path,
      modelSha256: model.sha256,
      inputWavPath,
      outDir,
      reportPath,
      cancelFilePath,
      signal: input.signal,
    });

    if (report.status === 'cancelled') {
      throw new AudioSeparationError('SEPARATION_CANCELLED');
    }
    if (report.status !== 'ok' || report.pair_complete !== true) {
      throw new AudioSeparationError('SEPARATION_INVALID_OUTPUT');
    }

    const dialoguePath = path.join(outDir, 'dialogue.wav');
    const meBedPath = path.join(outDir, 'me_bed.wav');
    if (!fs.existsSync(dialoguePath) || !fs.existsSync(meBedPath)) {
      throw new AudioSeparationError('SEPARATION_INVALID_OUTPUT');
    }

    input.onActivity?.('checking');
    const dialogueBuf = await fsp.readFile(dialoguePath);
    const meBedBuf = await fsp.readFile(meBedPath);
    let dialogueInfo;
    try {
      dialogueInfo = validateWavBuffer(dialogueBuf);
      validateWavBuffer(meBedBuf);
    } catch {
      throw new AudioSeparationError('SEPARATION_INVALID_OUTPUT');
    }

    const [dialogueSha256, meBedSha256] = await Promise.all([
      sha256File(dialoguePath),
      sha256File(meBedPath),
    ]);

    return {
      separationId,
      dialoguePath,
      meBedPath,
      result: {
        separationId,
        assetId: input.assetId,
        durationMs: dialogueInfo.durationMs,
        sampleRate: dialogueInfo.sampleRate,
        channels: dialogueInfo.channels,
        activeDevice: report.active_device ?? 'cpu',
        fallbackTriggered: Boolean(report.fallback_triggered),
        dialogueSha256,
        meBedSha256,
      },
    };
  } catch (err) {
    await fsp.rm(outDir, { recursive: true, force: true }).catch(() => undefined);
    if (err instanceof AudioSeparationError) throw err;
    throw new AudioSeparationError('SEPARATION_FAILED');
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
