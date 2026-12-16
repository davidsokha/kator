import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDefaultServerConfig, startLocalServer } from './index.js';
import {
  MediaProxyManager,
  PROXY_ALGORITHM_VERSION,
  buildContactSheetFfmpegArgs,
  buildDerivedCacheKey,
  buildProxyFfmpegArgs,
  computeShortGopFrames,
  enforceCacheBudget,
  parseFramePtsOutput,
  probeH264Encoder,
  projectMediaManager,
  serveDerivedFile,
  mediaJobTimeoutMs,
  verifyFramePtsEquivalence,
  type VideoEncoderBackend,
} from './media-proxy.js';
import { MediaGrantSigner } from './media-access.js';
import { createProjectFromMedia } from './project-launch.js';
import { SessionManager } from './agent/session-manager.js';

const tempDirs: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];

vi.mock('node:child_process', { spy: true });

function trackCleanup(fn: () => Promise<void> | void): void {
  cleanups.push(fn);
}

function trackManager(manager: MediaProxyManager): MediaProxyManager {
  trackCleanup(() => manager.cancelAllAndWait());
  return manager;
}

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
      '-preset',
      'ultrafast',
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

afterEach(async () => {
  // Cancel active FFmpeg jobs and close HTTP servers before removing temp dirs.
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore Windows SQLite/temp cleanup locks.
    }
  }
});

describe('mediaJobTimeoutMs', () => {
  it('grows with the footage and assumes a long source when the duration is unknown', () => {
    expect(mediaJobTimeoutMs(15_000, 1)).toBe(19_000);
    expect(mediaJobTimeoutMs(15_000, 96)).toBe(399_000);
    expect(mediaJobTimeoutMs(15_000, null)).toBe(2_415_000);
  });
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
    expect(proxyArgs).toContain(
      "scale='if(gt(ih,iw),trunc(min(540,iw)/2)*2,-2)':'if(gt(ih,iw),-2,min(540,ih))'",
    );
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

  it('keeps 540 pixels on the short side of upright and wide footage', () => {
    const dir = makeTempDir('kator-proxy-shape-');
    const sizeOf = (source: string) => {
      const outputPath = path.join(dir, `${source}.mp4`);
      const args = buildProxyFfmpegArgs({ sourcePath: source, outputPath, encoder: 'libx264' });
      args.splice(args.indexOf('-i'), 0, '-f', 'lavfi');
      expect(spawnSync('ffmpeg', args).status).toBe(0);
      const probe = ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0'];
      return spawnSync('ffprobe', [...probe, outputPath], { encoding: 'utf8' }).stdout.trim();
    };
    expect(sizeOf('testsrc=d=0.2:s=1080x1920')).toBe('540,960');
    expect(sizeOf('testsrc=d=0.2:s=1920x1080')).toBe('960,540');
    expect(sizeOf('testsrc=d=0.2:s=361x640')).toBe('360,638');
  }, 20_000);

  it('exercises an actual failed hardware encoder candidate and falls back to libx264', async () => {
    const result = await probeH264Encoder({
      candidates: ['h264_nonexistent_hw' as VideoEncoderBackend],
    });
    expect(result.testedCandidates).toEqual(['h264_nonexistent_hw']);
    expect(result.encoder).toBe('libx264');
    expect(result.hardware).toBe(false);
  });

  describe('real 720p source', () => {
    let fixtureDir: string;
    let sourcePath: string;
    let originalHash: string;

    beforeAll(() => {
      fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-proxy-source-'));
      sourcePath = path.join(fixtureDir, 'source-720p.mp4');
      synthesizeTestClip(sourcePath, 2);
      originalHash = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');
    });

    afterAll(() => {
      if (fixtureDir) fs.rmSync(fixtureDir, { recursive: true, force: true });
    });

    it('generates and ffprobe-validates a 540p short-GOP proxy with 0.5s keyframes', async () => {
      const cacheDir = makeTempDir('kator-proxy-real-');
      const manager = trackManager(new MediaProxyManager({ cacheDir, maxConcurrentJobs: 1 }));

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

      // Original must be byte-for-byte untouched.
      const afterHash = createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');
      expect(afterHash).toBe(originalHash);
    });

    it('rejects malformed and changed original fingerprints without publishing', async () => {
      const cacheDir = makeTempDir('kator-proxy-fingerprint-');
      const manager = trackManager(new MediaProxyManager({ cacheDir, maxConcurrentJobs: 1 }));

      // Malformed fingerprint must fail closed (not return true).
      await expect(
        manager.ensureProxy({
          sourcePath,
          fingerprint: 'not-a-valid-sha256',
          fps: 30,
          forceSoftware: true,
        }),
      ).rejects.toThrow(/ORIGINAL_MEDIA_CHANGED/);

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
      expect(fs.readdirSync(cacheDir)).toEqual([]);
    });

    it('rejects an oversized proxy during output validation and at the early capacity check', async () => {
      const dir = makeTempDir('kator-proxy-oversize-');
      // Oversized artifact must be refused without publishing.
      const tinyBudgetManager = trackManager(
        new MediaProxyManager({
          cacheDir: path.join(dir, 'tiny-cache'),
          maxBudgetBytes: 100,
          // Exercise the real output limit; the early estimate has its own test below.
          earlyCapacityEstimate: false,
        }),
      );
      await expect(
        tinyBudgetManager.ensureProxy({
          sourcePath,
          fingerprint: originalHash,
          fps: 30,
          forceSoftware: true,
        }),
      ).rejects.toThrow(/DERIVED_ARTIFACT_TOO_LARGE/);
      expect(fs.readdirSync(path.join(dir, 'tiny-cache'))).toEqual([]);

      // With the early estimate on, the same oversized request is refused before FFmpeg starts.
      const estimatingManager = trackManager(
        new MediaProxyManager({
          cacheDir: path.join(dir, 'estimating-cache'),
          maxBudgetBytes: 100,
        }),
      );
      await expect(
        estimatingManager.ensureProxy({
          sourcePath,
          fingerprint: originalHash,
          fps: 30,
          forceSoftware: true,
        }),
      ).rejects.toThrow(/PROXY_ESTIMATE_EXCEEDS_CAPACITY/);
      expect(fs.readdirSync(path.join(dir, 'estimating-cache'))).toEqual([]);
    });
  });

  async function startMediaTestServer(prefix: string, durationSec: number) {
    const dir = makeTempDir(prefix);
    const mediaDir = path.join(dir, 'media');
    const projectDir = path.join(dir, 'project');
    const stateDir = path.join(dir, 'state');
    fs.mkdirSync(mediaDir, { recursive: true });
    synthesizeTestClip(path.join(mediaDir, 'clip-a.mp4'), durationSec);

    const created = createProjectFromMedia({ projectDir, mediaDir, stateDir });
    const sessionManager = new SessionManager(created.manager, { adapters: [] });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, {
      projectManager: created.manager,
      sessionManager,
    });
    const projectId = created.metadata.projectId;
    const asset = created.metadata.assets[0]!;
    const pmgr = trackManager(projectMediaManager(created.manager, projectId));
    trackCleanup(() => created.manager.close());
    trackCleanup(() => server.close());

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
    const proxyUrl = `${server.url}/api/projects/${projectId}/media/${asset.assetId}/proxy?grant=${grant}`;
    const sheetUrl = `${server.url}/api/projects/${projectId}/media/${asset.assetId}/contact-sheet?grant=${grant}`;

    return { server, created, pmgr, projectId, asset, proxyUrl, sheetUrl };
  }

  it('enforces HTTP security (405/403/401) and byte ranges (206/416) on proxy routes', async () => {
    const { server, pmgr, projectId, asset, proxyUrl } = await startMediaTestServer(
      'kator-http-proxy-',
      0.5,
    );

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
      `${server.url}/api/projects/${projectId}/media/${asset.assetId}/proxy`,
    );
    expect(noGrantRes.status).toBe(401);

    // The route never holds a request for a whole build: until the proxy is built it answers 202
    // with the build's state, so wait for it to be ready before the byte-range checks.
    const waitStarted = Date.now();
    for (;;) {
      const probe = await fetch(proxyUrl, { method: 'HEAD' });
      if (probe.status === 200) break;
      expect([200, 202]).toContain(probe.status);
      expect(Date.now() - waitStarted).toBeLessThan(120_000);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    // Concurrent subscribers: one disconnects mid-flight while the second still succeeds with 206.
    const abortSub = new AbortController();
    const sub1 = fetch(proxyUrl, {
      headers: { range: 'bytes=0-1023' },
      signal: abortSub.signal,
    }).catch(() => null);
    abortSub.abort();
    const [_, c1, c2] = await Promise.all([
      sub1,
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

    // HEAD on /proxy
    const headRes = await fetch(proxyUrl, { method: 'HEAD' });
    expect(headRes.status).toBe(200);

    // Expired grant on /proxy (401)
    const expiredSigner = new MediaGrantSigner(Buffer.from('other-secret-key-for-expired-test'));
    const expiredGrant = expiredSigner.issue(projectId, asset.assetId);
    const expiredUrl = new URL(proxyUrl.toString());
    expiredUrl.searchParams.set('grant', expiredGrant.grant);
    const expiredRes = await fetch(expiredUrl);
    expect(expiredRes.status).toBe(401);

    // Verify zero leaked leases remain on the project's MediaProxyManager after HEAD, 416, 401,
    // and aborted concurrent requests.
    const proxyPath = await pmgr.ensureProxy({
      sourcePath: asset.locator,
      fingerprint: asset.sha256,
      fps: 30,
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(pmgr.activeLeaseCount(proxyPath)).toBe(0);
  });

  it('serves contact-sheet metadata and JPEG behind asset grants', async () => {
    const { asset, sheetUrl } = await startMediaTestServer('kator-http-sheet-', 0.5);

    // 200 JSON metadata on /contact-sheet?meta=1
    const metaRes = await fetch(`${sheetUrl}&meta=1`);
    expect(metaRes.status).toBe(200);
    const metaJson = (await metaRes.json()) as { assetId: string; cols: number; rows: number };
    expect(metaJson.assetId).toBe(asset.assetId);
    expect(metaJson.cols).toBeGreaterThanOrEqual(1);

    // 200 JPEG on /contact-sheet
    const imgRes = await fetch(sheetUrl);
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/jpeg');
    expect((await imgRes.arrayBuffer()).byteLength).toBeGreaterThan(500);
  });

  it('preserves 29.97 fps fractional CFR, enforces aggregate leased cache capacity, and cleans up on cancelAll()', async () => {
    const dir = makeTempDir('kator-cfr-budget-');
    const ntscPath = path.join(dir, 'ntsc-2997.mp4');
    const gen = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1:size=1280x720:rate=30000/1001',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        ntscPath,
      ],
      { stdio: 'pipe' },
    );
    expect(gen.status).toBe(0);
    const hash = createHash('sha256').update(fs.readFileSync(ntscPath)).digest('hex');

    const cacheDir = path.join(dir, 'cache');
    const manager = trackManager(new MediaProxyManager({ cacheDir, maxConcurrentJobs: 1 }));
    const proxyPath = await manager.ensureProxy({
      sourcePath: ntscPath,
      fingerprint: hash,
      fps: 30000 / 1001,
      forceSoftware: true,
    });
    const probe = spawnSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=r_frame_rate',
        '-of',
        'csv=p=0',
        proxyPath,
      ],
      { encoding: 'utf8' },
    );
    expect(probe.status).toBe(0);
    expect(probe.stdout.trim()).toBe('30000/1001');

    // Aggregate budget: leasing a file that consumes the entire budget refuses new generation.
    const leasedCacheDir = path.join(dir, 'leased-cache');
    const leasedManager = trackManager(
      new MediaProxyManager({
        cacheDir: leasedCacheDir,
        maxBudgetBytes: 500,
      }),
    );
    const existingLeased = path.join(leasedCacheDir, 'kator-proxy-existing.mp4');
    fs.writeFileSync(existingLeased, Buffer.alloc(600));
    const release = leasedManager.acquireLease(existingLeased);
    try {
      await expect(
        leasedManager.ensureProxy({
          sourcePath: ntscPath,
          fingerprint: hash,
          fps: 30000 / 1001,
          forceSoftware: true,
        }),
      ).rejects.toThrow(/INSUFFICIENT_CACHE_BUDGET/);
    } finally {
      release();
    }

    // Shutdown cancellation cleans up cleanly and leaves zero .tmp files.
    const shutdownDir = path.join(dir, 'shutdown-cache');
    const shutdownManager = trackManager(new MediaProxyManager({ cacheDir: shutdownDir }));
    const job = shutdownManager.ensureProxy({
      sourcePath: ntscPath,
      fingerprint: hash,
      fps: 30000 / 1001,
      forceSoftware: true,
    });
    shutdownManager.cancelAll();
    await expect(job).rejects.toThrow();
    const tmpFiles = fs.readdirSync(shutdownDir).filter((n) => n.includes('.tmp.'));
    expect(tmpFiles).toHaveLength(0);
  });

  it('refuses non-zero start_time, validates per-frame PTS, cancels active FFmpeg mid-encode, and hands off lease under disk pressure', async () => {
    const dir = makeTempDir('kator-hardening-');

    // 1. Non-zero start_time (>50ms) must be explicitly refused.
    const offsetClip = path.join(dir, 'nonzero-start.mp4');
    const offsetGen = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1:size=640x360:rate=30',
        '-output_ts_offset',
        '2.0',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        offsetClip,
      ],
      { stdio: 'pipe' },
    );
    expect(offsetGen.status).toBe(0);
    const offsetHash = createHash('sha256').update(fs.readFileSync(offsetClip)).digest('hex');
    const timingMgr = trackManager(
      new MediaProxyManager({ cacheDir: path.join(dir, 'timing-cache') }),
    );
    await expect(
      timingMgr.ensureProxy({
        sourcePath: offsetClip,
        fingerprint: offsetHash,
        fps: 30,
        forceSoftware: true,
      }),
    ).rejects.toThrow(/UNSUPPORTED_NONZERO_START_TIME/);

    // 2. Cache version invalidation (v1 artifact must not be reused by v2) + exact 30/30 frame PTS +
    //    concurrent lease handoff under disk pressure.
    expect(PROXY_ALGORITHM_VERSION).toBe('kator-proxy-v3');
    const cfrClip = path.join(dir, 'cfr-1s.mp4');
    synthesizeTestClip(cfrClip, 1);
    const cfrHash = createHash('sha256').update(fs.readFileSync(cfrClip)).digest('hex');
    const pressureDir = path.join(dir, 'pressure-cache');
    fs.mkdirSync(pressureDir, { recursive: true });
    const v1Key = buildDerivedCacheKey({
      fingerprint: cfrHash,
      profile: '540p-h264-g15',
      algorithmVersion: 'kator-proxy-v1',
    });
    const staleV1Proxy = path.join(pressureDir, `kator-proxy-${v1Key}.mp4`);
    fs.writeFileSync(staleV1Proxy, Buffer.from('stale-v1-proxy'));
    const oldUnleased = path.join(pressureDir, 'kator-proxy-stale-old.mp4');
    fs.writeFileSync(oldUnleased, Buffer.alloc(60_000));
    fs.utimesSync(oldUnleased, 1000, 1000);

    const pressureMgr = trackManager(
      new MediaProxyManager({
        cacheDir: pressureDir,
        maxBudgetBytes: 500_000,
      }),
    );
    const [leaseA, leaseB] = await Promise.all([
      pressureMgr.ensureProxyWithLease({
        sourcePath: cfrClip,
        fingerprint: cfrHash,
        fps: 30,
        forceSoftware: true,
      }),
      pressureMgr.ensureProxyWithLease({
        sourcePath: cfrClip,
        fingerprint: cfrHash,
        fps: 30,
        forceSoftware: true,
      }),
    ]);
    try {
      expect(leaseA.filePath).not.toBe(staleV1Proxy);
      expect(leaseA.filePath).toBe(leaseB.filePath);
      expect(fs.existsSync(leaseA.filePath)).toBe(true);
      const ptsCheck = await verifyFramePtsEquivalence(cfrClip, leaseA.filePath);
      expect(ptsCheck.frameCount).toBe(30);
      expect(ptsCheck.maxDriftSeconds).toBeLessThanOrEqual(0.025);

      // Container packet timestamps settle a match for both source and `-bf 0` proxy in parallel
      // without decoding every frame; decoded `frame=pts_time` runs only on fallback.
      const probe = vi.mocked(spawn);
      probe.mockClear();
      try {
        await verifyFramePtsEquivalence(cfrClip, leaseA.filePath);
        const probes = probe.mock.calls.filter(([command]) => command === 'ffprobe');
        expect(probes.map(([, args]) => args)).toEqual([
          expect.arrayContaining(['packet=pts_time', cfrClip]),
          expect.arrayContaining(['packet=pts_time', leaseA.filePath]),
        ]);
      } finally {
        probe.mockClear();
      }

      // Exact frame-count check: 29-frame clip vs 30-frame clip must fail (even +/-1 frame).
      const clip29 = path.join(dir, 'cfr-29frames.mp4');
      const gen29 = spawnSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc=duration=1:size=640x360:rate=30',
          '-frames:v',
          '29',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          clip29,
        ],
        { stdio: 'pipe' },
      );
      expect(gen29.status).toBe(0);
      await expect(verifyFramePtsEquivalence(cfrClip, clip29)).rejects.toThrow(
        /PROXY_PTS_FRAME_COUNT_MISMATCH/,
      );

      // Intermediate-frame PTS drift check: same frame count (30) and matching start/end,
      // but intermediate frames shifted -> must fail without sampling gaps.
      const shiftedClip = path.join(dir, 'shifted-mid.mp4');
      const genShift = spawnSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc=duration=1:size=640x360:rate=30',
          '-vf',
          'settb=1/90000,setpts=PTS+0.05*sin(PI*N/29)/TB',
          '-fps_mode',
          'passthrough',
          '-enc_time_base',
          '1:90000',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          shiftedClip,
        ],
        { stdio: 'pipe' },
      );
      expect(genShift.status).toBe(0);
      await expect(verifyFramePtsEquivalence(cfrClip, shiftedClip)).rejects.toThrow(
        /PROXY_PTS_DRIFT/,
      );
    } finally {
      leaseA.releaseLease();
      leaseB.releaseLease();
    }

    // 3. Active mid-encode cancellation: wait until .tmp file appears AND grows (>0 bytes),
    //    then cancelAllAndWait() and confirm subprocess exit, zero .tmp/.mp4 artifacts, and slot reuse.
    const longClip = path.join(dir, 'long-4s.mp4');
    synthesizeTestClip(longClip, 4);
    const longHash = createHash('sha256').update(fs.readFileSync(longClip)).digest('hex');
    const cancelDir = path.join(dir, 'active-cancel-cache');
    const cancelMgr = trackManager(new MediaProxyManager({ cacheDir: cancelDir }));
    const activeJob = cancelMgr.ensureProxy({
      sourcePath: longClip,
      fingerprint: longHash,
      fps: 30,
      forceSoftware: true,
    });

    const startWait = Date.now();
    let sawActiveWrite = false;
    while (Date.now() - startWait < 3000) {
      if (fs.existsSync(cancelDir)) {
        const tmpName = fs.readdirSync(cancelDir).find((n) => n.includes('.tmp.'));
        if (tmpName && fs.statSync(path.join(cancelDir, tmpName)).size > 0) {
          sawActiveWrite = true;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(sawActiveWrite).toBe(true);
    await cancelMgr.cancelAllAndWait();
    await expect(activeJob).rejects.toThrow();
    expect(fs.readdirSync(cancelDir).filter((n) => n.includes('.tmp.'))).toHaveLength(0);
    expect(fs.readdirSync(cancelDir).filter((n) => n.endsWith('.mp4'))).toHaveLength(0);

    // Slot is cleanly released after cancellation.
    const postCancelProxy = await cancelMgr.ensureProxy({
      sourcePath: cfrClip,
      fingerprint: cfrHash,
      fps: 30,
      forceSoftware: true,
    });
    expect(fs.existsSync(postCancelProxy)).toBe(true);

    // 4. Reject missing, empty, N/A, or malformed frame timestamps rather than filtering them out.
    expect(() => parseFramePtsOutput('')).toThrow(/PROXY_PTS_PROBE_FAILED/);
    expect(() => parseFramePtsOutput('0.000000\nN/A\n0.066667')).toThrow(/PROXY_PTS_PROBE_FAILED/);
    expect(() => parseFramePtsOutput('0.000000\n\n0.066667')).toThrow(/PROXY_PTS_PROBE_FAILED/);
    expect(() => parseFramePtsOutput('0.000000\nabc\n0.066667')).toThrow(/PROXY_PTS_PROBE_FAILED/);

    // 5. serveDerivedFile releases pre-acquired lease on missing file (404) and empty file (size 0).
    const emptyFile = path.join(dir, 'empty.mp4');
    fs.writeFileSync(emptyFile, Buffer.alloc(0));
    const missingFile = path.join(dir, 'does-not-exist.mp4');
    const signer = new MediaGrantSigner(Buffer.from('test-secret-0123456789abcdef0123'));
    const issued = signer.issue('proj-lease-test', 'asset-1');
    for (const targetPath of [missingFile, emptyFile]) {
      let released = 0;
      const fakeReq = { method: 'GET', headers: {} } as never;
      const fakeRes = {
        writeHead: () => fakeRes,
        end: () => fakeRes,
        on: () => fakeRes,
        destroy: () => fakeRes,
      } as never;
      serveDerivedFile(fakeReq, fakeRes, {
        url: new URL(`http://127.0.0.1/proxy?grant=${issued.grant}`),
        metadata: { projectId: 'proj-lease-test' } as never,
        projectId: 'proj-lease-test',
        assetId: 'asset-1',
        signer,
        filePath: targetPath,
        contentType: 'video/mp4',
        acquireLease: () => () => {
          released += 1;
        },
      });
      expect(released).toBe(1);
    }
  }, 25_000);
});
