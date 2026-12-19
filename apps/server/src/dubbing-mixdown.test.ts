import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DubbingCue } from '@kator/contracts';
import { detectSilenceIntervals, mixDubbingAudio } from './dubbing-mixdown.js';

function makeSineWav(
  durationMs: number,
  amplitude = 0.25,
  sampleRate = 44100,
  channels = 2,
): Buffer {
  const numSamples = Math.round((durationMs / 1000) * sampleRate);
  const dataBytes = numSamples * channels * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numSamples; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude * 32767);
    const clamped = Math.max(-32768, Math.min(32767, val));
    for (let ch = 0; ch < channels; ch++) {
      buf.writeInt16LE(clamped, 44 + (i * channels + ch) * 2);
    }
  }
  return buf;
}

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length > 0) {
    await fsp.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('dubbing-mixdown (real FFmpeg)', () => {
  it('mixes cues over preserved me_bed.wav into a validated 44.1kHz stereo WAV', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-mix-'));
    tempDirs.push(dir);
    const bedPath = path.join(dir, 'me_bed.wav');
    const cuePath = path.join(dir, 'cue0.wav');
    const outPath = path.join(dir, 'dub-mix.wav');
    await fsp.writeFile(bedPath, makeSineWav(3000, 0.05));
    await fsp.writeFile(cuePath, makeSineWav(1000, 0.3, 24000, 1));

    const cue: DubbingCue = {
      id: 'c1',
      index: 0,
      startMs: 500,
      endMs: 1500,
      speakerId: 'narrator',
      sourceText: 'Hello',
      sourceOrigin: 'asr',
      captionText: 'សួស្ដី',
      spokenText: 'សួស្ដី',
      status: 'ready',
      locked: false,
      generationId: 'g1',
      generatedDurationMs: 1000,
      appliedTempo: 1.05,
      appliedPitch: 1.0,
      warnings: [],
      cacheKey: 'k1',
    };

    const res = await mixDubbingAudio({
      cues: [{ cue, wavPath: cuePath }],
      totalDurationMs: 3000,
      outputPath: outPath,
      meBedPath: bedPath,
    });
    expect(res.durationMs).toBeGreaterThanOrEqual(2900);
    expect(res.durationMs).toBeLessThanOrEqual(3100);
  });

  it('detects silence intervals in a silent WAV', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-sil-'));
    tempDirs.push(dir);
    const silentPath = path.join(dir, 'silent.wav');
    await fsp.writeFile(silentPath, makeSineWav(3500, 0.0));
    const intervals = await detectSilenceIntervals(silentPath, { minDurationSec: 1.5 });
    expect(intervals.length).toBeGreaterThanOrEqual(1);
  });
});
