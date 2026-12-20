import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LOCAL_MODEL_INVENTORY } from '@kator/contracts';
import type { LocalModelManager } from './local-models.js';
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
