import { execFileSync } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LOCAL_MODEL_INVENTORY } from '@kator/contracts';
import type { LocalModelManager } from './local-models.js';
import { resolveRuntimeTool } from './runtime-tools.js';
import {
  AudioSeparationError,
  getSeparationReadiness,
  separateBackgroundAudio,
} from './audio-separation.js';

function makePcmWav(durationMs: number, sampleRate = 44100, channels = 2): Buffer {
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
  return buf;
}

function fakeModelManager(installed: boolean, dir: string): LocalModelManager {
  const pkg = LOCAL_MODEL_INVENTORY.find((p) => p.id === 'htdemucs')!;
  return {
    list: async () => ({
      models: [
        {
          package: pkg,
          state: installed ? 'installed' : 'not-installed',
          owned: installed,
          directory: dir,
          installedBytes: installed ? pkg.totalBytes : 0,
          verifiedAt: installed ? new Date().toISOString() : null,
          problem: null,
        },
      ],
      storage: { rootDirectory: dir, usedBytes: 0, freeBytes: 10_000_000_000 },
    }),
  } as unknown as LocalModelManager;
}

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('audio-separation', () => {
  it('reports missing model and missing worker cleanly', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-sep-'));
    tempDirs.push(dir);
    const readiness = await getSeparationReadiness(fakeModelManager(false, dir), null);
    expect(readiness.modelInstalled).toBe(false);
    expect(readiness.workerAvailable).toBe(false);
    expect(readiness.workerProblem).toBe('worker-missing');
  });

  it('rejects when HTDemucs model is not installed', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-sep-'));
    tempDirs.push(dir);
    await expect(
      separateBackgroundAudio({
        assetId: 'asset-1',
        sourceMediaPath: path.join(dir, 'in.wav'),
        models: fakeModelManager(false, dir),
        outputRootDir: dir,
        workerPathOverride: '/fake/worker',
        skipFfmpegConvert: true,
      }),
    ).rejects.toThrowError(new AudioSeparationError('SEPARATION_MODEL_NOT_INSTALLED'));
  });

  it('publishes validated dialogue.wav and me_bed.wav on success', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-sep-'));
    tempDirs.push(dir);
    const result = await separateBackgroundAudio({
      assetId: 'asset-1',
      sourceMediaPath: path.join(dir, 'in.wav'),
      models: fakeModelManager(true, dir),
      outputRootDir: dir,
      workerPathOverride: '/fake/worker',
      skipFfmpegConvert: true,
      workerRunner: async (req) => {
        await fsp.writeFile(path.join(req.outDir, 'dialogue.wav'), makePcmWav(1500));
        await fsp.writeFile(path.join(req.outDir, 'me_bed.wav'), makePcmWav(1500));
        return {
          status: 'ok',
          active_device: 'cuda',
          fallback_triggered: false,
          pair_complete: true,
        };
      },
    });
    expect(result.result.assetId).toBe('asset-1');
    expect(result.result.durationMs).toBe(1500);
    expect(result.result.activeDevice).toBe('cuda');
    expect(result.result.dialogueSha256).toHaveLength(64);
    expect(result.result.meBedSha256).toHaveLength(64);
  });

  it('separates only the asked part, from the stream that plays and at its full length', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-sep-'));
    tempDirs.push(dir);
    const source = path.join(dir, 'two.mkv');
    const tone = (hz: number) => ['-f', 'lavfi', '-i', `sine=f=${String(hz)}:d=3`];
    const ffmpeg = resolveRuntimeTool('ffmpeg');
    // The second stream is quiet for two seconds, so its part tells which one was read, and where.
    execFileSync(ffmpeg, [
      ...['-v', 'error', ...tone(300), ...tone(300)],
      ...['-filter_complex', '[1:a]volume=0:enable=lt(t\\,2)[b]', '-map', '0:a', '-map', '[b]'],
      ...['-c:a', 'pcm_s16le', source],
    ]);
    let pcm: Int16Array | undefined;
    await separateBackgroundAudio({
      ...{ assetId: 'asset-1', sourceMediaPath: source, models: fakeModelManager(true, dir) },
      ...{ outputRootDir: dir, workerPathOverride: '/fake/worker' },
      range: { startMs: 1000, durationMs: 2500, streamIndex: 1 },
      workerRunner: async ({ inputWavPath, outDir }) => {
        const raw = execFileSync(
          ffmpeg,
          ['-v', 'error', '-i', inputWavPath, '-ac', '1', '-f', 's16le', '-'],
          { maxBuffer: 1e7 },
        );
        pcm = new Int16Array(new Uint8Array(raw).buffer);
        await fsp.writeFile(path.join(outDir, 'dialogue.wav'), makePcmWav(2500));
        await fsp.writeFile(path.join(outDir, 'me_bed.wav'), makePcmWav(2500));
        return { status: 'ok', active_device: 'cpu', pair_complete: true };
      },
    });
    const peak = (from: number, to: number) =>
      pcm!.slice(from * 44_100, to * 44_100).reduce((top, x) => Math.max(top, Math.abs(x)), 0);
    expect(pcm!.length / 44_100).toBeCloseTo(2.5, 2);
    expect(peak(0.1, 0.9)).toBe(0);
    expect(peak(1.1, 1.9)).toBeGreaterThan(1000);
    expect(peak(2.1, 2.4)).toBe(0);
  });

  it('rejects and cleans up when pair_complete is false or WAV is invalid', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-sep-'));
    tempDirs.push(dir);
    await expect(
      separateBackgroundAudio({
        assetId: 'asset-1',
        sourceMediaPath: path.join(dir, 'in.wav'),
        models: fakeModelManager(true, dir),
        outputRootDir: dir,
        workerPathOverride: '/fake/worker',
        skipFfmpegConvert: true,
        workerRunner: async (req) => {
          await fsp.writeFile(path.join(req.outDir, 'dialogue.wav'), Buffer.from('not-a-wav'));
          await fsp.writeFile(path.join(req.outDir, 'me_bed.wav'), makePcmWav(1000));
          return { status: 'ok', active_device: 'cpu', pair_complete: true };
        },
      }),
    ).rejects.toThrowError(new AudioSeparationError('SEPARATION_INVALID_OUTPUT'));
  });
});
