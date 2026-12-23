import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { buildSyntheticWavBuffer } from './dev-timeline.js';
import {
  FRAMES_CACHE_MARKER,
  MediaFrameService,
  MediaFramesError,
  MediaGrantSigner,
  MockProviderAdapter,
  ProjectManager,
  SessionManager,
  createDefaultServerConfig,
  sha256Hex,
  startLocalServer,
} from './index.js';
import { serveMediaFrames } from './media-frames.js';

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
import { closeTrackedProjects, trackProject } from './test-support/tracked-projects.js';

vi.mock('node:child_process', async (original) => {
  const { withScriptSpawn } = await import('./test-support/script-spawn.js');
  return withScriptSpawn(await original());
});

const tempDirs: string[] = [];
afterEach(() => {
  closeTrackedProjects();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.chmodSync(dir, 0o755);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-frames-'));
  tempDirs.push(root);
  return root;
}

type AssetRecord = ProjectMetadata['assets'][number];

function assetFor(assetId: string, locator: string, seconds: number): AssetRecord {
  return {
    assetId,
    aliasPath: `assets/originals/${path.basename(locator)}`,
    locator,
    sha256: fs.existsSync(locator) ? sha256Hex(fs.readFileSync(locator)) : '0'.repeat(64),
    duration: createRationalTime(String(seconds * 10), 10, 1),
    codec: 'h264',
    width: 320,
    height: 180,
    readOnly: true,
  };
}

function request(
  url: string,
  options: { method?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: options.method ?? 'GET', headers: options.headers });
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}

function errorCode(body: Buffer): string {
  return (JSON.parse(body.toString('utf8')) as { error: string }).error;
}

/** Width and height of a JPEG, read with ffprobe from a temporary copy. */
function jpegSize(root: string, jpeg: Buffer): { width: number; height: number } {
  const file = path.join(root, `probe-${String(Date.now())}-${String(Math.random()).slice(2)}.jpg`);
  fs.writeFileSync(file, jpeg);
  const out = execFileSync('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=width,height',
    '-of',
    'csv=p=0',
    file,
  ])
    .toString()
    .trim();
  fs.rmSync(file);
  const [width, height] = out.split(',').map(Number);
  return { width: width ?? 0, height: height ?? 0 };
}

/** A stand-in for ffmpeg that never finishes, to exercise limits and shutdown. */
function hangingFfmpeg(root: string): string {
  const script = path.join(root, 'hanging-ffmpeg.mjs');
  fs.mkdirSync(path.join(root, 'pids'), { recursive: true });
  // Records its process ID so the test can check it was killed.
  fs.writeFileSync(
    script,
    `#!/usr/bin/env node\nimport fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(path.join(root, 'pids') + path.sep)} + process.pid, '');\nsetTimeout(() => {}, 30_000);\n`,
    { mode: 0o755 },
  );
  return script;
}

async function waitFor(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!hasFfmpeg())('server thumbnails and filmstrips', () => {
  function setup() {
    const root = tempRoot();
    const originals = path.join(root, 'originals');
    fs.mkdirSync(originals);
    const video = path.join(originals, 'clip.mp4');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=320x180:rate=10:duration=2',
      '-pix_fmt',
      'yuv420p',
      video,
    ]);
    const photo = path.join(originals, 'still.png');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=640x360:rate=1:duration=1',
      '-frames:v',
      '1',
      photo,
    ]);
    const audio = path.join(originals, 'bed.wav');
    fs.writeFileSync(audio, buildSyntheticWavBuffer(1));
    const broken = path.join(originals, 'broken.mp4');
    fs.writeFileSync(broken, 'not a video');
    for (const file of [video, photo, audio, broken]) fs.chmodSync(file, 0o444);
    const originalHashes = [video, photo, audio, broken].map((file) =>
      sha256Hex(fs.readFileSync(file)),
    );

    const metadata: ProjectMetadata = {
      schemaVersion: 1,
      projectId: 'proj-frames',
      name: 'Frames',
      defaultTimebase: { rateNumerator: 10, rateDenominator: 1 },
      activeRevision: 'rev-0001',
      locks: [],
      assets: [
        assetFor('a-video', video, 2),
        assetFor('a-photo', photo, 5),
        assetFor('a-audio', audio, 1),
        assetFor('a-broken', broken, 2),
        assetFor('a-missing', path.join(originals, 'gone.mp4'), 2),
      ],
    };
    const runtimeDir = path.join(root, 'runtime');
    const pm = trackProject(
      ProjectManager.initialize({
        projectDir: path.join(root, 'Proj.kator'),
        runtimeDir,
        metadata,
        initialFilmHtml:
          '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n</head>\n<body>\n<section id="v1">\n</section>\n</body>\n</html>\n',
      }),
    );
    const check = () =>
      [video, photo, audio, broken].map((file) => sha256Hex(fs.readFileSync(file)));
    return { root, pm, runtimeDir, originals, originalHashes, check };
  }

  it('serves thumbnails and filmstrips behind the media grant without changing anything else', async () => {
    const { root, pm, runtimeDir, originals, originalHashes, check } = setup();
    const sm = new SessionManager(pm, { adapters: [new MockProviderAdapter()] });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, { projectManager: pm, sessionManager: sm });
    const base = `${server.url}/api/projects/proj-frames`;
    const before = pm.readState().metadata.activeRevision;
    const checkpointsBefore = pm.store.listCheckpoints().length;
    const originalsBefore = fs.readdirSync(originals).sort();
    try {
      // No token: no grants. No grant: no frames.
      expect((await request(`${base}/media-grants`, { method: 'POST' })).status).toBe(401);
      const noGrant = await request(`${base}/media/a-video/thumbnail`);
      expect(noGrant.status).toBe(401);
      expect(errorCode(noGrant.body)).toBe('UNAUTHORIZED');
      expect((await request(`${base}/media/a-video/filmstrip?frames=4`)).status).toBe(401);

      const issued = await request(`${base}/media-grants`, {
        method: 'POST',
        headers: { authorization: `Bearer ${config.capabilityToken}` },
      });
      expect(issued.status).toBe(200);
      const grants = (
        JSON.parse(issued.body.toString('utf8')) as { grants: { assetId: string; path: string }[] }
      ).grants;
      const grantPath = (id: string, route: string) =>
        grants.find((g) => g.assetId === id)!.path.replace('?', `/${route}?`);

      // A grant for one asset does not open another's frames, and an unknown ID has no grant.
      const crossed = grantPath('a-photo', 'thumbnail').replace('a-photo', 'a-video');
      expect((await request(`${server.url}${crossed}`)).status).toBe(401);
      const unknown = grantPath('a-video', 'thumbnail').replace('a-video', 'a-nope');
      expect((await request(`${server.url}${unknown}`)).status).toBe(401);
      // Cross-site embedding is refused even with a grant.
      expect(
        (
          await request(`${server.url}${grantPath('a-video', 'thumbnail')}`, {
            headers: { 'sec-fetch-site': 'cross-site' },
          })
        ).status,
      ).toBe(403);

      const thumb = await request(`${server.url}${grantPath('a-video', 'thumbnail')}`);
      expect(thumb.status).toBe(200);
      expect(thumb.headers['content-type']).toBe('image/jpeg');
      expect(thumb.headers['cross-origin-resource-policy']).toBe('cross-origin');
      expect(thumb.headers['cache-control']).toBe('private, max-age=3600');
      expect(jpegSize(root, thumb.body)).toEqual({ width: 480, height: 270 });

      const photo = await request(`${server.url}${grantPath('a-photo', 'thumbnail')}`);
      expect(photo.status).toBe(200);
      expect(jpegSize(root, photo.body)).toEqual({ width: 480, height: 270 });

      const strip = await request(`${server.url}${grantPath('a-video', 'filmstrip')}&frames=4`);
      expect(strip.status).toBe(200);
      expect(strip.headers['content-type']).toBe('image/jpeg');
      // Four 284x160 tiles side by side.
      expect(jpegSize(root, strip.body)).toEqual({ width: 4 * 284, height: 160 });

      // Requests the route cannot answer, each with a clear status.
      const status = async (url: string) => {
        const res = await request(`${server.url}${url}`);
        return [res.status, errorCode(res.body)];
      };
      expect(await status(`${grantPath('a-video', 'filmstrip')}`)).toEqual([400, 'INVALID_FRAMES']);
      expect(await status(`${grantPath('a-video', 'filmstrip')}&frames=61`)).toEqual([
        400,
        'INVALID_FRAMES',
      ]);
      expect(await status(`${grantPath('a-video', 'filmstrip')}&frames=../x`)).toEqual([
        400,
        'INVALID_FRAMES',
      ]);
      expect(await status(`${grantPath('a-photo', 'filmstrip')}&frames=4`)).toEqual([
        404,
        'NOT_FOUND',
      ]);
      expect(await status(grantPath('a-audio', 'thumbnail'))).toEqual([404, 'NOT_FOUND']);
      expect(await status(grantPath('a-missing', 'thumbnail'))).toEqual([404, 'MEDIA_UNAVAILABLE']);
      expect(await status(grantPath('a-broken', 'thumbnail'))).toEqual([422, 'FRAMES_UNAVAILABLE']);
      expect(
        (await request(`${server.url}${grantPath('a-video', 'thumbnail')}`, { method: 'POST' }))
          .status,
      ).toBe(405);

      // Frames are cached in the owned runtime folder, outside the project and the originals.
      const cacheDir = path.join(runtimeDir, 'derived', 'frames');
      expect(fs.existsSync(path.join(cacheDir, FRAMES_CACHE_MARKER))).toBe(true);
      const cached = fs.readdirSync(cacheDir).filter((name) => name.endsWith('.jpg'));
      expect(cached).toHaveLength(3);
      for (const name of cached) {
        expect(name).toMatch(/^[0-9a-f]{32}-(thumb|strip4)\.jpg$/);
      }
      expect(fs.readdirSync(path.join(root, 'Proj.kator')).some((n) => n.includes('derived'))).toBe(
        false,
      );

      // Transient: no revision, no checkpoint, originals untouched and nothing added beside them.
      expect(pm.readState().metadata.activeRevision).toBe(before);
      expect(pm.store.listCheckpoints()).toHaveLength(checkpointsBefore);
      expect(check()).toEqual(originalHashes);
      expect(fs.readdirSync(originals).sort()).toEqual(originalsBefore);
    } finally {
      await server.close();
    }
  });

  it('answers from the disk cache without running ffmpeg again', async () => {
    const { runtimeDir, pm } = setup();
    const asset = pm.readState().metadata.assets.find((a) => a.assetId === 'a-video')!;
    const cacheDir = path.join(runtimeDir, 'derived', 'frames');
    const first = new MediaFrameService({ cacheDir });
    const made = await first.get(asset, { kind: 'filmstrip', frames: 3 });
    const thumb = await first.get(asset, { kind: 'thumbnail' });

    // A later server whose ffmpeg cannot run still answers from the cache.
    const offline = new MediaFrameService({ cacheDir, ffmpegPath: '/nonexistent/ffmpeg' });
    expect((await offline.get(asset, { kind: 'filmstrip', frames: 3 })).equals(made)).toBe(true);
    expect((await offline.get(asset, { kind: 'thumbnail' })).equals(thumb)).toBe(true);
    // A variant that was never made is not in the cache and fails cleanly.
    await expect(offline.get(asset, { kind: 'filmstrip', frames: 5 })).rejects.toMatchObject({
      status: 422,
      code: 'FRAMES_UNAVAILABLE',
    });
    // Without the ownership marker the folder is not trusted as a cache.
    fs.rmSync(path.join(cacheDir, FRAMES_CACHE_MARKER));
    await expect(offline.get(asset, { kind: 'thumbnail' })).rejects.toBeInstanceOf(
      MediaFramesError,
    );
  });

  it('refuses an unknown asset ID even with a validly signed grant', async () => {
    const { pm } = setup();
    const metadata = pm.readState().metadata;
    const signer = new MediaGrantSigner();
    const service = new MediaFrameService({ cacheDir: null });
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://kator.invalid');
      serveMediaFrames(req, res, {
        url,
        metadata,
        projectId: 'proj-frames',
        assetId: 'a-unknown',
        kind: 'thumbnail',
        signer,
        service,
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const { grant } = signer.issue('proj-frames', 'a-unknown');
      const res = await request(`http://127.0.0.1:${String(port)}/?grant=${grant}`);
      expect(res.status).toBe(404);
      expect(errorCode(res.body)).toBe('NOT_FOUND');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('preview frame limits and shutdown', () => {
  function fakeAsset(root: string): AssetRecord {
    const file = path.join(root, 'clip.mp4');
    fs.writeFileSync(file, 'placeholder');
    return assetFor('a-1', file, 2);
  }

  it('kills running ffmpeg processes and refuses queued and new work on close', async () => {
    const root = tempRoot();
    const asset = fakeAsset(root);
    const cacheDir = path.join(root, 'cache');
    const service = new MediaFrameService({
      cacheDir,
      ffmpegPath: hangingFfmpeg(root),
      maxConcurrent: 1,
    });
    const running = service.get(asset, { kind: 'thumbnail' });
    const queued = service.get(asset, { kind: 'filmstrip', frames: 2 });
    running.catch(() => {});
    queued.catch(() => {});
    await waitFor(() => service.activeProcesses === 1);
    const pidDir = path.join(root, 'pids');
    await waitFor(() => fs.readdirSync(pidDir).length === 1);
    const pid = Number(fs.readdirSync(pidDir)[0]);
    expect(isAlive(pid)).toBe(true);

    const started = Date.now();
    service.close();
    await expect(running).rejects.toMatchObject({ status: 503, code: 'SHUTTING_DOWN' });
    await expect(queued).rejects.toMatchObject({ status: 503, code: 'SHUTTING_DOWN' });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(service.activeProcesses).toBe(0);
    await waitFor(() => !isAlive(pid));
    await expect(service.get(asset, { kind: 'thumbnail' })).rejects.toMatchObject({
      code: 'SHUTTING_DOWN',
    });
    // Nothing half-written was left behind.
    expect(
      fs.existsSync(cacheDir)
        ? fs.readdirSync(cacheDir).filter((n) => n !== FRAMES_CACHE_MARKER)
        : [],
    ).toEqual([]);
  });

  it('bounds concurrency, queue length and run time', async () => {
    const root = tempRoot();
    const asset = fakeAsset(root);
    const service = new MediaFrameService({
      cacheDir: null,
      ffmpegPath: hangingFfmpeg(root),
      maxConcurrent: 1,
      maxQueued: 0,
      thumbnailTimeoutMs: 200,
    });
    const first = service.get(asset, { kind: 'thumbnail' });
    await waitFor(() => service.activeProcesses === 1);
    // Identical requests share the running job; a different one is refused while it runs.
    const same = service.get(asset, { kind: 'thumbnail' });
    await expect(service.get(asset, { kind: 'filmstrip', frames: 2 })).rejects.toMatchObject({
      status: 503,
      code: 'BUSY',
    });
    // The hanging job is killed at its timeout and reported as unavailable.
    await expect(first).rejects.toMatchObject({ status: 422, code: 'FRAMES_UNAVAILABLE' });
    await expect(same).rejects.toMatchObject({ status: 422, code: 'FRAMES_UNAVAILABLE' });
    expect(service.activeProcesses).toBe(0);
    service.close();
  });

  it('prunes only Kator-owned cache files, oldest first', () => {
    const root = tempRoot();
    const cacheDir = path.join(root, 'cache');
    const outside = path.join(root, 'precious.jpg');
    fs.writeFileSync(outside, 'user file');

    // A folder without the marker is never pruned.
    fs.mkdirSync(cacheDir);
    const owned = (i: number) => `${String(i).padStart(32, 'a')}-thumb.jpg`;
    for (let i = 0; i < 4; i += 1) {
      fs.writeFileSync(path.join(cacheDir, owned(i)), 'x');
      const time = new Date(Date.now() - (10 - i) * 1000);
      fs.utimesSync(path.join(cacheDir, owned(i)), time, time);
    }
    new MediaFrameService({ cacheDir, maxCacheFiles: 1 }).prune();
    expect(fs.readdirSync(cacheDir)).toHaveLength(4);

    fs.writeFileSync(path.join(cacheDir, FRAMES_CACHE_MARKER), 'marker');
    fs.writeFileSync(path.join(cacheDir, 'notes.txt'), 'not ours');
    // A link with an owned-looking name is not followed or deleted.
    const link = `${'b'.repeat(32)}-thumb.jpg`;
    // Windows needs a privilege to link a file, but not to link a folder with a junction.
    const linked = process.platform === 'win32' ? path.join(root, 'precious') : outside;
    if (linked !== outside) fs.mkdirSync(linked);
    fs.symlinkSync(linked, path.join(cacheDir, link), 'junction');
    const old = new Date(0);
    fs.lutimesSync(path.join(cacheDir, link), old, old);

    new MediaFrameService({ cacheDir, maxCacheFiles: 2 }).prune();
    expect(fs.readdirSync(cacheDir).sort()).toEqual(
      [FRAMES_CACHE_MARKER, link, 'notes.txt', owned(2), owned(3)].sort(),
    );
    expect(fs.readFileSync(outside, 'utf8')).toBe('user file');
  });
});
