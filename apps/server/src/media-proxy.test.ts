import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MediaProxyManager,
  PROXY_ALGORITHM_VERSION,
  buildContactSheetFfmpegArgs,
  buildDerivedCacheKey,
  buildProxyFfmpegArgs,
  computeShortGopFrames,
  enforceCacheBudget,
  probeH264Encoder,
} from './media-proxy.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors on Windows.
    }
  }
});

describe('Gate 6 / Track C (PERF-03 / PERF-04) media-proxy', () => {
  it('computes deterministic cache keys and 0.5s short-GOP intervals', () => {
    const k1 = buildDerivedCacheKey({
      fingerprint: 'sha256:abc',
      profile: '540p-h264-gop0.5',
      algorithmVersion: PROXY_ALGORITHM_VERSION,
    });
    const k2 = buildDerivedCacheKey({
      fingerprint: 'sha256:abc',
      profile: '540p-h264-gop0.5',
      algorithmVersion: PROXY_ALGORITHM_VERSION,
    });
    const k3 = buildDerivedCacheKey({
      fingerprint: 'sha256:def',
      profile: '540p-h264-gop0.5',
      algorithmVersion: PROXY_ALGORITHM_VERSION,
    });
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).toHaveLength(32);

    expect(computeShortGopFrames(30)).toBe(15);
    expect(computeShortGopFrames(29.97)).toBe(15);
    expect(computeShortGopFrames(24)).toBe(12);
    expect(computeShortGopFrames(60)).toBe(30);
    expect(computeShortGopFrames(0)).toBe(15);
  });

  it('builds 540p short-GOP proxy args and contact-sheet args', () => {
    const proxyArgs = buildProxyFfmpegArgs({
      sourcePath: '/in.mp4',
      outputPath: '/out.mp4',
      encoder: 'libx264',
      fps: 30,
    });
    expect(proxyArgs).toContain("scale=-2:'min(540,ih)'");
    expect(proxyArgs).toContain('-g');
    expect(proxyArgs).toContain('15');
    expect(proxyArgs).toContain('-bf');
    expect(proxyArgs).toContain('0');
    expect(proxyArgs).toContain('+faststart');

    const sheetArgs = buildContactSheetFfmpegArgs({
      sourcePath: '/in.mp4',
      outputPath: '/sheet.jpg',
      intervalSeconds: 1,
      cols: 5,
      rows: 2,
    });
    expect(sheetArgs.some((arg) => arg.includes('tile=5x2'))).toBe(true);
  });

  it('enforces bounded disk budget while preserving active leases and non-owned files', () => {
    const dir = makeTempDir('kator-cache-');
    const oldOwned = path.join(dir, 'kator-proxy-old.mp4');
    const leasedOwned = path.join(dir, 'kator-proxy-leased.mp4');
    const newOwned = path.join(dir, 'kator-proxy-new.mp4');
    const userFile = path.join(dir, 'user-original.mp4');

    fs.writeFileSync(oldOwned, Buffer.alloc(100));
    fs.writeFileSync(leasedOwned, Buffer.alloc(100));
    fs.writeFileSync(newOwned, Buffer.alloc(100));
    fs.writeFileSync(userFile, Buffer.alloc(500));

    // Set distinct mtimes so eviction order is deterministic.
    fs.utimesSync(oldOwned, 1000, 1000);
    fs.utimesSync(leasedOwned, 2000, 2000);
    fs.utimesSync(newOwned, 3000, 3000);

    const result = enforceCacheBudget(dir, 200, new Set([leasedOwned]));
    expect(result.removedFiles).toBe(1);
    expect(fs.existsSync(oldOwned)).toBe(false);
    expect(fs.existsSync(leasedOwned)).toBe(true);
    expect(fs.existsSync(newOwned)).toBe(true);
    expect(fs.existsSync(userFile)).toBe(true);
  });

  it('probes H.264 encoder and falls back to libx264 when candidates fail', async () => {
    const result = await probeH264Encoder({ candidates: [] });
    expect(result.encoder).toBe('libx264');
    expect(result.hardware).toBe(false);
  });

  it('generates a real 540p short-GOP proxy and contact sheet without modifying the original', async () => {
    const dir = makeTempDir('kator-proxy-real-');
    const sourcePath = path.join(dir, 'source-1080p.mp4');
    const cacheDir = path.join(dir, 'cache');

    // Synthesize a 1-second 1280x720 30fps test clip with audio using FFmpeg.
    const gen = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1:size=1280x720:rate=30',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        sourcePath,
      ],
      { stdio: 'pipe' },
    );
    if (gen.status !== 0) {
      // Skip only if ffmpeg is unavailable in the environment.
      return;
    }

    const originalHash = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');
    const manager = new MediaProxyManager({ cacheDir, maxConcurrentJobs: 1 });

    // Generate proxy (software path for deterministic CI).
    const proxyPath = await manager.ensureProxy({
      sourcePath,
      fingerprint: originalHash,
      fps: 30,
      forceSoftware: true,
    });
    expect(fs.existsSync(proxyPath)).toBe(true);
    expect(fs.statSync(proxyPath).size).toBeGreaterThan(1000);

    // Second call hits cache immediately.
    const cachedPath = await manager.ensureProxy({
      sourcePath,
      fingerprint: originalHash,
      fps: 30,
      forceSoftware: true,
    });
    expect(cachedPath).toBe(proxyPath);

    // Generate contact sheet.
    const sheet = await manager.ensureContactSheet({
      sourcePath,
      fingerprint: originalHash,
      durationSeconds: 1,
    });
    expect(fs.existsSync(sheet.imagePath)).toBe(true);
    expect(fs.statSync(sheet.imagePath).size).toBeGreaterThan(500);

    // Original must be byte-for-byte untouched.
    const afterHash = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');
    expect(afterHash).toBe(originalHash);

    // Aborted job must not publish partial output.
    const abortController = new AbortController();
    abortController.abort();
    await expect(
      manager.ensureProxy({
        sourcePath,
        fingerprint: `${originalHash}-aborted`,
        fps: 30,
        forceSoftware: true,
        signal: abortController.signal,
      }),
    ).rejects.toThrow(/aborted/i);
    const tmpFiles = fs.readdirSync(cacheDir).filter((name) => name.includes('.tmp.'));
    expect(tmpFiles).toHaveLength(0);
  });
});
