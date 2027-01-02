import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ASR_ENGINE_VERSION,
  ASR_PARSER_VERSION,
  acquireAsrTranscript,
  asrModelAvailable,
  isRepetitionLoop,
  parseAsrMode,
  parseAsrRange,
} from './asr-acquisition.js';
import { LocalModelManager } from './local-models.js';
import { LocalTaskSupervisor } from './local-tasks.js';
import {
  SubtitleAcquisitionError,
  buildAsrTranscript,
  sourceKeyFor,
} from './subtitle-acquisition.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ASR acquisition', () => {
  it('recognizes looping model output without refusing real speech', () => {
    expect(isRepetitionLoop(['ឡ្' + 'ម្'.repeat(40)])).toBe(true);
    expect(isRepetitionLoop(Array.from({ length: 20 }, () => 'Thank you.'))).toBe(true);
    expect(isRepetitionLoop(['The quick brown fox jumps over the lazy dog.'])).toBe(false);
    expect(isRepetitionLoop(['No no no no no!', 'I told you already, we are leaving now.'])).toBe(
      false,
    );
    expect(isRepetitionLoop(['ហាហាហាហាហា'])).toBe(false);
  });

  it('validates mode and range inputs with closed refusal codes', () => {
    expect(parseAsrMode(undefined)).toBe('fast');
    expect(parseAsrMode('fast')).toBe('fast');
    expect(parseAsrMode('accurate')).toBe('accurate');
    expect(() => parseAsrMode('turbo')).toThrowError(SubtitleAcquisitionError);

    expect(parseAsrRange(undefined, 10)).toBeUndefined();
    expect(parseAsrRange({ startMs: 1000, endMs: 5000 }, 10)).toEqual({
      startMs: 1000,
      endMs: 5000,
    });
    expect(() => parseAsrRange({ startMs: 5000, endMs: 5000 }, 10)).toThrowError(
      'ASR_RANGE_INVALID',
    );
    expect(() => parseAsrRange({ startMs: 0, endMs: 20_000 }, 10)).toThrowError(
      'ASR_RANGE_INVALID',
    );
  });

  it('builds immutable ASR transcripts with draft-timestamp warning and distinct source keys', () => {
    const fast = buildAsrTranscript({
      asset: { assetId: 'asset-1', sha256: 'a'.repeat(64) },
      origin: {
        kind: 'asr',
        engine: 'kator-speech-worker',
        engineVersion: ASR_ENGINE_VERSION,
        parserVersion: ASR_PARSER_VERSION,
        mode: 'fast',
        model: {
          id: 'cohere-transcribe-2-nano',
          modelSha256: 'b'.repeat(64),
        },
      },
      language: { tag: 'zh', basis: 'user' },
      cues: [{ startMs: 500, endMs: 1800, text: 'Hello' }],
    });

    expect(fast.cues).toHaveLength(1);
    expect(fast.report.warnings[0]).toMatch(/draft timestamps require human review/i);
    expect(sourceKeyFor(fast.origin, null)).toBe('asr:kator-speech-worker:fast');

    const accurate = buildAsrTranscript({
      asset: { assetId: 'asset-1', sha256: 'a'.repeat(64) },
      origin: {
        kind: 'asr',
        engine: 'kator-speech-worker',
        engineVersion: ASR_ENGINE_VERSION,
        parserVersion: ASR_PARSER_VERSION,
        mode: 'accurate',
        model: {
          id: 'whisper-large-v3-turbo',
          modelSha256: 'd'.repeat(64),
        },
      },
      language: { tag: 'en', basis: 'user' },
      cues: [{ startMs: 500, endMs: 1800, text: 'Hello' }],
    });

    expect(sourceKeyFor(accurate.origin, null)).toBe('asr:kator-speech-worker:accurate');
    expect(fast.transcriptId).not.toBe(accurate.transcriptId);
  });

  it('fails closed for incomplete Khmer preview configuration without consulting Whisper', async () => {
    vi.stubEnv('KATOR_PACKAGED_RUNTIME', '0');
    // A worker built in this checkout must not be found.
    vi.stubEnv('KATOR_RUNTIME_ROOT', makeTempDir('krama-runtime-'));
    vi.stubEnv('KATOR_KRAMA_HOME', makeTempDir('krama-incomplete-'));
    vi.stubEnv('KATOR_KRAMA_PYTHON', process.execPath);
    vi.stubEnv('ORT_DYLIB_PATH', '');
    const models = new LocalModelManager({ modelsDir: makeTempDir('krama-models-') });
    const list = vi.spyOn(models, 'list');
    const tasks = new LocalTaskSupervisor({ taskDir: makeTempDir('krama-tasks-') });
    const commit = vi.fn();
    try {
      expect(tasks.kramaAvailable()).toBe(false);
      const request = {
        asset: { assetId: 'asset-1', sha256: 'a'.repeat(64), locator: 'absent' },
        durationSeconds: 10,
        mode: 'accurate',
        models,
        tasks,
        commit,
      };
      await expect(acquireAsrTranscript({ ...request, language: 'km' })).rejects.toMatchObject({
        code: 'ASR_MODEL_NOT_INSTALLED',
      });
      // Khmer never falls to the fast model, whatever speed or spelling is asked for.
      for (const language of ['km', 'KM', 'km-KH', 'khm', 'Khmer']) {
        await expect(
          acquireAsrTranscript({ ...request, mode: 'fast', language }),
        ).rejects.toMatchObject({ code: 'ASR_MODEL_NOT_INSTALLED' });
      }
      expect(list).not.toHaveBeenCalled();
      await expect(acquireAsrTranscript({ ...request, language: 'en' })).rejects.toMatchObject({
        code: 'ASR_MODEL_NOT_INSTALLED',
      });
      expect(list).toHaveBeenCalledOnce();
      vi.stubEnv('KATOR_PACKAGED_RUNTIME', '1');
      await expect(acquireAsrTranscript({ ...request, language: 'km' })).rejects.toMatchObject({
        code: 'ASR_MODEL_NOT_INSTALLED',
      });
      expect(list).toHaveBeenCalledTimes(2);
      expect(commit).not.toHaveBeenCalled();
    } finally {
      await tasks.close();
    }
  });

  it('refuses acquisition with ASR_MODEL_NOT_INSTALLED when no ASR model is installed', async () => {
    const stateDir = makeTempDir('kator-asr-models-');
    const taskDir = makeTempDir('kator-asr-tasks-');
    const mediaFile = path.join(stateDir, 'sample.mp4');
    fs.writeFileSync(mediaFile, 'synthetic');

    const models = new LocalModelManager({
      modelsDir: path.join(stateDir, 'models'),
    });
    const tasks = new LocalTaskSupervisor({
      taskDir,
      speechWorkerBin: path.join(taskDir, 'missing-worker.exe'),
    });

    expect(await asrModelAvailable(models, 'fast')).toBe(false);
    expect(await asrModelAvailable(models, 'accurate')).toBe(false);
    expect(tasks.asrWorkerAvailability('fast')).toEqual({
      available: false,
      problem: 'worker-missing',
    });

    await expect(
      acquireAsrTranscript({
        asset: { assetId: 'asset-1', sha256: 'a'.repeat(64), locator: mediaFile },
        durationSeconds: 10,
        mode: 'fast',
        models,
        tasks,
        commit: () => undefined,
      }),
    ).rejects.toMatchObject({ code: 'ASR_MODEL_NOT_INSTALLED' });

    await tasks.close();
  });
});
