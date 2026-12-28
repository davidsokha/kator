import { compactPauses, inspectSpeech, joinSpeech, prepareSpeech } from './speech-quality.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalModelManager } from './local-models.js';
import { LocalTaskSupervisor, type TtsWorkerRequest } from './local-tasks.js';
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

it('prepares Khmer sentences and spoken numbers without losing text', () => {
  expect(prepareSpeech('មាន ១២ គូ។\nតម្លៃ 20.5។')).toEqual(['មាន ដប់ពីរ គូ។', 'តម្លៃ ម្ភៃក្បៀសប្រាំ។']);
  const long = 'សួស្តីអ្នកទាំងអស់គ្នា '.repeat(16);
  const chunks = prepareSpeech(long);
  expect(chunks.length).toBeGreaterThan(1);
  expect(chunks.join('').replace(/\s/g, '')).toBe(long.replace(/\s/g, ''));
});
it('detects bad takes and joins at bounded levels', () => {
  const wav = createMinimalPcmWav(24000, 1, 1000);
  const check = () => inspectSpeech(wav, 24000, 25);
  expect(check().issue).toBe('silent');
  for (let i = 0; i < 24000; i++)
    wav.writeInt16LE(Math.round(8000 * Math.sin((i * 2 * Math.PI * 900) / 24000)), 44 + i * 2);
  expect(check().issue).toBe('tone');
  wav.fill(0x7f, 44);
  for (let i = 44; i < wav.length; i += 2) wav.writeInt16LE(32767, i);
  expect(check().issue).toBe('clipped');
  for (let i = 0; i < 24000; i++)
    wav.writeInt16LE(Math.round(8000 * Math.sin(i * 0.051 + i * i * 0.0000005)), 44 + i * 2);
  const take = check();
  expect(take.issue).toBeNull();
  const output = joinSpeech([take, take]);
  expect(validateWavBuffer(output).durationMs).toBe(2120);
  expect(output.readInt16LE(output.length - 2)).toBe(0);
});

it('repairs only the bad segment, reuses unchanged lines and never publishes rejected takes', async () => {
  const root = makeTempDir('kator-speech-qa-');
  const requests: TtsWorkerRequest[] = [];
  let premium = false;
  const calls: string[] = [];
  let rejectAll = false;
  const good = createMinimalPcmWav(24000, 1, 1000);
  for (let i = 0; i < 24000; i++)
    good.writeInt16LE(Math.round(8000 * Math.sin(i * 0.051 + i * i * 0.0000005)), 44 + i * 2);
  const ref = path.join(root, 'ref.wav');
  fs.writeFileSync(ref, good);
  const tasks = {
    submitTts(req: TtsWorkerRequest) {
      requests.push(req);
      calls.push(req.text);
      const bad = rejectAll || calls.length === 2;
      const file = path.join(root, 'worker.wav');
      fs.writeFileSync(file, bad ? createMinimalPcmWav(24000, 1, 1000) : good);
      return {
        task: { taskId: 'test' },
        settled: Promise.resolve(req.confirmOutput!(file)).then((errorCode) => ({
          ok: !errorCode,
          errorCode,
        })),
      };
    },
  } as unknown as LocalTaskSupervisor;
  const models = {
    list: async () => ({
      models: [
        ...(premium
          ? [
              {
                state: 'installed',
                owned: true,
                directory: root,
                package: { id: 'voxcpm2', artifacts: [{ relativePath: 'voxcpm2-Q8_0.gguf' }] },
              },
            ]
          : []),
        {
          state: 'installed',
          owned: true,
          directory: root,
          package: {
            id: 'voxpocket-v6.3',
            artifacts: [{ relativePath: 'voxpocket-v6.3-Q8_0.gguf' }],
          },
        },
      ],
    }),
  } as unknown as LocalModelManager;
  const outputDir = path.join(root, 'published');
  const run = (
    text: string,
    quality: 'standard' | 'draft' | 'studio' | 'fast' | 'balanced' = 'standard',
    take?: number,
  ) =>
    generateKhmerSpeech({
      quality,
      take,
      text,
      models,
      tasks,
      outputDir,
      referenceAuthorized: true,
      referenceAudioPath: ref,
      referenceText: 'test',
    });
  await run('One! Two!');
  expect(calls).toEqual(['One!', 'Two!', 'Two!']);
  await run('One! Three!');
  expect(calls.slice(3)).toEqual(['Three!']);
  await run('One! Three!');
  expect(calls.slice(4)).toEqual(['One!', 'Three!']);
  await run('Draft! Next!', 'draft');
  expect(calls.slice(6)).toEqual(['Draft!']);
  await run('Studio!', 'studio');
  expect(calls.slice(7)).toEqual(['Studio!', 'Studio!']);
  rejectAll = true;
  await expect(run('Bad!')).rejects.toMatchObject({ code: 'TTS_INVALID_OUTPUT' });
  expect(fs.readdirSync(outputDir)).toHaveLength(5);
  rejectAll = false;
  premium = true;
  await run('New model!');
  expect(requests.at(-1)).toMatchObject({
    referenceOnly: true,
    steps: 10,
    modelPath: path.join(root, 'voxcpm2-Q8_0.gguf'),
  });
  await run('Fast!', 'fast');
  expect(requests.at(-1)).toMatchObject({ referenceOnly: false, steps: 5 });
  await run('Balanced!', 'balanced');
  expect(requests.at(-1)).toMatchObject({ referenceOnly: false, steps: 10 });

  // The engine always starts from the same noise, so each take must ask for something else.
  const from = requests.length;
  await run('Again! Same!', 'standard');
  for (let take = 2; take <= 9; take++) await run('Again! Same!', 'standard', take);
  const guidance = requests.slice(from).map(({ cfg }) => cfg!.toFixed(1));
  expect(guidance).toHaveLength(18);
  expect(new Set(guidance).size).toBe(9);
  // Take 1 falls back to 1.8, which no later take starts with.
  expect(guidance.slice(2)).not.toContain('1.8');

  // Without a number, the same words again are the next reading, and other words the first.
  const next = async (text: string, quality?: 'draft') => {
    await run(text, quality);
    return requests.at(-1)!.cfg;
  };
  expect([await next('Me!'), await next('Me!'), await next('Me!')]).toEqual([2, 2.2, 1.7]);
  expect([await next('You!', 'draft'), await next('You!')]).toEqual([2, 2]);
});
it('compresses only extended near-silence and preserves voiced boundaries', () => {
  const samples = new Int16Array(24000);
  samples.fill(1500, 0, 2400);
  samples.fill(-2000, 21600);
  const result = compactPauses({ samples, rate: 24000, score: 0, issue: null });
  expect(result.samples.length).toBe(12360);
  expect(result.samples[2399]).toBe(1500);
  expect(result.samples.at(-2400)).toBe(-2000);
  expect(compactPauses(result).samples).toEqual(result.samples);
});
