import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalModelManager } from './local-models.js';
import { LocalTaskSupervisor } from './local-tasks.js';
import {
  TtsGenerationError,
  generateKhmerSpeech,
  ttsModelAvailable,
  validateWavBuffer,
} from './tts-generation.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createMinimalPcmWav(sampleRate: number, channels: number, durationMs: number): Buffer {
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const numSamples = Math.round((sampleRate * durationMs) / 1000);
  const dataSize = numSamples * channels * bytesPerSample;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * bytesPerSample, 28);
  buf.writeUInt16LE(channels * bytesPerSample, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('TTS generation & WAV validation', () => {
  it('validates well-formed PCM WAV buffers and rejects malformed or empty ones', () => {
    const valid = createMinimalPcmWav(16000, 1, 500);
    expect(validateWavBuffer(valid)).toEqual({
      sampleRate: 16000,
      channels: 1,
      bitsPerSample: 16,
      dataBytes: 16000,
      durationMs: 500,
    });

    expect(() => validateWavBuffer(Buffer.from('not-a-wav'))).toThrowError(TtsGenerationError);
    expect(() => validateWavBuffer(createMinimalPcmWav(16000, 1, 0))).toThrowError(
      'TTS_INVALID_OUTPUT',
    );
  });

  it('enforces reference authorization, text validation, and installed model checks', async () => {
    const stateDir = makeTempDir('kator-tts-models-');
    const taskDir = makeTempDir('kator-tts-tasks-');
    const refWav = path.join(stateDir, 'ref.wav');
    fs.writeFileSync(refWav, createMinimalPcmWav(16000, 1, 200));

    const models = new LocalModelManager({
      modelsDir: path.join(stateDir, 'models'),
    });
    const tasks = new LocalTaskSupervisor({
      taskDir,
      voxpocketBin: path.join(taskDir, 'missing-voxcpm.exe'),
    });

    expect(await ttsModelAvailable(models)).toBe(false);
    expect(tasks.ttsWorkerAvailability()).toEqual({
      available: false,
      problem: 'worker-missing',
    });

    await expect(
      generateKhmerSpeech({
        text: 'សួស្តី',
        referenceAudioPath: refWav,
        referenceText: 'សួស្តី',
        referenceAuthorized: false,
        models,
        tasks,
        outputDir: path.join(stateDir, 'out'),
      }),
    ).rejects.toMatchObject({ code: 'TTS_REFERENCE_UNAUTHORIZED' });

    await expect(
      generateKhmerSpeech({
        text: '   ',
        referenceAudioPath: refWav,
        referenceText: 'សួស្តី',
        referenceAuthorized: true,
        models,
        tasks,
        outputDir: path.join(stateDir, 'out'),
      }),
    ).rejects.toMatchObject({ code: 'TTS_TEXT_INVALID' });

    await expect(
      generateKhmerSpeech({
        text: 'សួស្តី',
        referenceAudioPath: refWav,
        referenceText: 'សួស្តី',
        referenceAuthorized: true,
        models,
        tasks,
        outputDir: path.join(stateDir, 'out'),
      }),
    ).rejects.toMatchObject({ code: 'TTS_MODEL_NOT_INSTALLED' });

    await tasks.close();
  });
});
