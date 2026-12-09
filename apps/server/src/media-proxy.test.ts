import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultServerConfig, startLocalServer } from './index.js';
import {
  MediaProxyManager,
  PROXY_ALGORITHM_VERSION,
  buildContactSheetFfmpegArgs,
  buildDerivedCacheKey,
  buildProxyFfmpegArgs,
  computeShortGopFrames,
  enforceCacheBudget,
  probeH264Encoder,
  type VideoEncoderBackend,
} from './media-proxy.js';
import { createProjectFromMedia } from './project-launch.js';
import { SessionManager } from './agent/session-manager.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function synthesizeTestClip(outPath: string, durationSec = 1): void {
  const gen = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc=duration=${String(durationSec)}:size=1280x720:rate=30`,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=440:duration=${String(durationSec)}`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      outPath,
    ],
    { stdio: 'pipe' },
  );
  if (gen.status !== 0) {
    throw new Error(
      `ffmpeg fixture synthesis failed (status=${String(gen.status)}, signal=${String(gen.signal)}, error=${String(gen.error?.message ?? 'none')}): ${gen.stderr?.toString('utf8') ?? ''}`,
    );
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore Windows SQLite/temp cleanup locks.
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

  it('exercises an actual failed hardware encoder candidate and falls back to libx264', async () => {
    const result = await probeH264Encoder({
      candidates: ['h264_nonexistent_hw' as VideoEncoderBackend],
    });
    expect(result.testedCandidates).toEqual(['h264_nonexistent_hw']);
    expect(result.encoder).toBe('libx264');
    expect(result.hardware).toBe(false);
  });

  it('generates and ffprobe-validates a 540p short-GOP proxy, rejects changed originals and oversized outputs', async () => {
    const dir = makeTempDir('kator-proxy-real-');
    const sourcePath = path.join(dir, 'source-720p.mp4');
    const cacheDir = path.join(dir, 'cache');
    synthesizeTestClip(sourcePath, 2);

    const originalHash = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');
    const manager = new MediaProxyManager({ cacheDir, maxConcurrentJobs: 1 });

    const proxyPath = await manager.ensureProxy({
      sourcePath,
      fingerprint: originalHash,
      fps: 30,
      forceSoftware: true,
    });
    expect(fs.existsSync(proxyPath)).toBe(true);

    // Real ffprobe verification of resolution, B-frames, audio stream, and duration.
    const probe = spawnSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type,codec_name,width,height,has_b_frames,r_frame_rate,duration',
        '-of',
        'json',
        proxyPath,
      ],
      { encoding: 'utf8' },
    );
    expect(probe.status).toBe(0);
    const parsed = JSON.parse(probe.stdout) as {
      streams: {
        codec_type: string;
        codec_name: string;
        width?: number;
        height?: number;
        has_b_frames?: number;
        duration?: string;
      }[];
    };
    const videoStream = parsed.streams.find((s) => s.codec_type === 'video');
    const audioStream = parsed.streams.find((s) => s.codec_type === 'audio');
    expect(videoStream?.codec_name).toBe('h264');
    expect(videoStream?.width).toBe(960);
    expect(videoStream?.height).toBe(540);
    expect(videoStream?.has_b_frames).toBe(0);
    expect(audioStream?.codec_name).toBe('aac');
    expect(Math.abs(Number(videoStream?.duration ?? 0) - 2.0)).toBeLessThan(0.1);
    expect(
      Math.abs(Number(videoStream?.duration ?? 0) - Number(audioStream?.duration ?? 0)),
    ).toBeLessThan(0.08);

    // Verify actual keyframe intervals (~0.5s at 30fps = every 15 frames) via packet K-flags.
    const kfProbe = spawnSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'packet=pts_time,flags',
        '-of',
        'csv=p=0',
        proxyPath,
      ],
      { encoding: 'utf8' },
    );
    expect(kfProbe.status).toBe(0);
    const keyTimes = kfProbe.stdout
      .trim()
      .split(/\r?\n/)
      .filter((line) => line.includes('K'))
      .map((line) => Number(line.split(',')[0]))
      .filter((n) => Number.isFinite(n));
    expect(keyTimes.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < keyTimes.length; i += 1) {
      expect(keyTimes[i]! - keyTimes[i - 1]!).toBeLessThanOrEqual(0.55);
    }

    // Malformed fingerprint must fail closed (not return true).
    await expect(
      manager.ensureProxy({
        sourcePath,
        fingerprint: 'not-a-valid-sha256',
        fps: 30,
        forceSoftware: true,
      }),
    ).rejects.toThrow(/ORIGINAL_MEDIA_CHANGED/);

    // Original must be byte-for-byte untouched.
    const afterHash = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');
    expect(afterHash).toBe(originalHash);

    // Changed original fingerprint must be refused before publishing.
    const wrongHash = '0'.repeat(64);
    await expect(
      manager.ensureProxy({
        sourcePath,
        fingerprint: wrongHash,
        fps: 30,
        forceSoftware: true,
      }),
    ).rejects.toThrow(/ORIGINAL_MEDIA_CHANGED/);

    // Oversized artifact must be refused without publishing.
    const tinyBudgetManager = new MediaProxyManager({
      cacheDir: path.join(dir, 'tiny-cache'),
      maxBudgetBytes: 100,
    });
    await expect(
      tinyBudgetManager.ensureProxy({
        sourcePath,
        fingerprint: originalHash,
        fps: 30,
        forceSoftware: true,
      }),
    ).rejects.toThrow(/DERIVED_ARTIFACT_TOO_LARGE/);
  });

  it('enforces HTTP security (405/403/401), byte ranges (206/416), and contact-sheet routes end to end', async () => {
    const dir = makeTempDir('kator-http-proxy-');
    const mediaDir = path.join(dir, 'media');
    const projectDir = path.join(dir, 'project');
    const stateDir = path.join(dir, 'state');
    fs.mkdirSync(mediaDir, { recursive: true });
    synthesizeTestClip(path.join(mediaDir, 'clip-a.mp4'), 1);

    const created = createProjectFromMedia({ projectDir, mediaDir, stateDir });
    const sessionManager = new SessionManager(created.manager, { adapters: [] });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, {
      projectManager: created.manager,
      sessionManager,
    });

    try {
      const projectId = created.metadata.projectId;
      const assetId = created.metadata.assets[0]!.assetId;

      // Obtain per-asset grant via authorized API.
      const grantsRes = await fetch(`${server.url}/api/projects/${projectId}/media-grants`, {
        method: 'POST',
        headers: { authorization: `Bearer ${config.capabilityToken}` },
      });
      expect(grantsRes.status).toBe(200);
      const grantsJson = (await grantsRes.json()) as {
        grants: { assetId: string; path: string }[];
      };
      const grantUrl = new URL(grantsJson.grants[0]!.path, server.url);
      const grant = grantUrl.searchParams.get('grant')!;
      const proxyUrl = `${server.url}/api/projects/${projectId}/media/${assetId}/proxy?grant=${grant}`;
      const sheetUrl = `${server.url}/api/projects/${projectId}/media/${assetId}/contact-sheet?grant=${grant}`;

      // 405 Method Not Allowed before FFmpeg
      const postRes = await fetch(proxyUrl, { method: 'POST' });
      expect(postRes.status).toBe(405);

      // 403 Forbidden cross-site before FFmpeg
      const crossSiteRes = await fetch(proxyUrl, {
        headers: { 'sec-fetch-site': 'cross-site' },
      });
      expect(crossSiteRes.status).toBe(403);

      // 401 Unauthorized without grant
      const noGrantRes = await fetch(
        `${server.url}/api/projects/${projectId}/media/${assetId}/proxy`,
      );
      expect(noGrantRes.status).toBe(401);

      // Concurrent subscribers for the same proxy asset both succeed cleanly.
      const [c1, c2] = await Promise.all([
        fetch(proxyUrl, { headers: { range: 'bytes=0-1023' } }),
        fetch(proxyUrl, { headers: { range: 'bytes=0-1023' } }),
      ]);
      expect(c1.status).toBe(206);
      expect(c2.status).toBe(206);
      expect(c1.headers.get('content-type')).toBe('video/mp4');
      expect((await c1.arrayBuffer()).byteLength).toBe(1024);
      expect((await c2.arrayBuffer()).byteLength).toBe(1024);

      // 416 Range Not Satisfiable on /proxy
      const badRangeRes = await fetch(proxyUrl, {
        headers: { range: 'bytes=99999999-100000000' },
      });
      expect(badRangeRes.status).toBe(416);

      // 200 JSON metadata on /contact-sheet?meta=1
      const metaRes = await fetch(`${sheetUrl}&meta=1`);
      expect(metaRes.status).toBe(200);
      const metaJson = (await metaRes.json()) as { assetId: string; cols: number; rows: number };
      expect(metaJson.assetId).toBe(assetId);
      expect(metaJson.cols).toBeGreaterThanOrEqual(1);

      // 200 JPEG on /contact-sheet
      const imgRes = await fetch(sheetUrl);
      expect(imgRes.status).toBe(200);
      expect(imgRes.headers.get('content-type')).toBe('image/jpeg');
      expect((await imgRes.arrayBuffer()).byteLength).toBeGreaterThan(500);
    } finally {
      await server.close();
      created.manager.close();
    }
  });
});
