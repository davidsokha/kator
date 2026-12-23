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

    // FFmpeg 9.1 lost the end of most mixes, but not all, so one run could pass by chance.
    for (let run = 0; run < 8; run += 1) {
      const res = await mixDubbingAudio({
        cues: [{ cue, wavPath: cuePath }],
        totalDurationMs: 3000,
        outputPath: outPath,
        meBedPath: bedPath,
      });
      expect(Math.abs(res.durationMs - 3000)).toBeLessThanOrEqual(1);
      // The bed plays to the end; silence there would mean its last sound was dropped.
      const end = (await fsp.readFile(outPath)).subarray(-Math.round(44_100 * 0.02) * 4);
      let peak = 0;
      for (let at = 0; at < end.length; at += 2)
        peak = Math.max(peak, Math.abs(end.readInt16LE(at)));
      expect(peak).toBeGreaterThan(300);
    }
  });

  it('detects silence intervals in a silent WAV', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-sil-'));
    tempDirs.push(dir);
    const silentPath = path.join(dir, 'silent.wav');
    await fsp.writeFile(silentPath, makeSineWav(3500, 0.0));
    const intervals = await detectSilenceIntervals(silentPath, { minDurationSec: 1.5 });
    expect(intervals.length).toBeGreaterThanOrEqual(1);
  });

  it('sidechain-ducks me_bed during active speech and preserves bed level during pauses', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-duck-'));
    tempDirs.push(dir);
    const bedPath = path.join(dir, 'me_bed.wav');
    const cuePath = path.join(dir, 'cue0.wav');
    const outPath = path.join(dir, 'dub-mix.wav');
    // Steady 0.30 bed for 3s; speech cue at 1.0s..2.0s (loud 0.40 tone)
    await fsp.writeFile(bedPath, makeSineWav(3000, 0.3));
    await fsp.writeFile(cuePath, makeSineWav(1000, 0.4, 24000, 1));

    const cue: DubbingCue = {
      id: 'c1',
      index: 0,
      startMs: 1000,
      endMs: 2000,
      speakerId: 'narrator',
      sourceText: 'Speech',
      sourceOrigin: 'asr',
      captionText: 'សួស្ដី',
      spokenText: 'សួស្ដី',
      status: 'ready',
      locked: false,
      generationId: 'g1',
      generatedDurationMs: 1000,
      appliedTempo: 1.0,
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

    // Measure RMS in pause window [0.2s..0.8s] vs right after speech ends [2.02s..2.12s]
    // (where speech is silent and sidechain release hasn't finished yet -> bed must be ducked)
    const wav = await fsp.readFile(outPath);
    const rmsWindow = (startSec: number, endSec: number) => {
      const startFrame = Math.floor(startSec * 44100);
      const endFrame = Math.floor(endSec * 44100);
      let sumSq = 0;
      let count = 0;
      for (let f = startFrame; f < endFrame; f++) {
        const s = wav.readInt16LE(44 + f * 4) / 32768;
        sumSq += s * s;
        count += 1;
      }
      return Math.sqrt(sumSq / Math.max(1, count));
    };
    const pauseRms = rmsWindow(0.2, 0.8);
    const tailDuckedRms = rmsWindow(2.02, 2.12);
    const recoveredRms = rmsWindow(2.6, 2.9);
    // Sidechain must duck bed by > 40% (> 4.5 dB) right after speech and recover in the pause
    expect(tailDuckedRms).toBeLessThan(pauseRms * 0.6);
    expect(recoveredRms).toBeGreaterThan(pauseRms * 0.85);
  });
});
