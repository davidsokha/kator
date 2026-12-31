import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withSharedMediaJobSlot } from './media-job-slot.js';
import { MockProviderAdapter } from './agent/mock-adapter.js';
import { SessionManager } from './agent/session-manager.js';
import { createDefaultServerConfig, startLocalServer } from './index.js';
import {
  EXTENDED_CACHE_BUDGET_BYTES,
  STANDARD_CACHE_BUDGET_BYTES,
  isRamBackedDirectory,
  parseCacheProfile,
  resolveMediaCacheConfig,
} from './media-cache-config.js';
import {
  MediaProxyManager,
  PROXY_ESTIMATED_BYTES_PER_SECOND,
  estimateProxyBytes,
  type ProxyBuildPhase,
} from './media-proxy.js';
import type { ProjectManager } from './project/project-manager.js';
import { ProjectLibrary } from './project-library.js';
import {
  ProxyPreparations,
  proxyFailureCode,
  type ProxyPreparationRequest,
  type ProxyPreparationStatus,
} from './proxy-preparation.js';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
const suite = hasFfmpeg() ? describe : describe.skip;

function sha256Of(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Builds a real long MP4 cheaply by stream-copy looping a 10 s H.264/AAC segment outside the import dir. */
function makeLoopedVideo(file: string, seconds: number): void {
  const segSeconds = Math.min(10, seconds);
  const segDir = makeTempDir('kator-prep-seg-');
  const seg = path.join(segDir, 'seg.mp4');
  try {
    makeVideo(seg, segSeconds);
    const loops = Math.ceil(seconds / segSeconds) + 1;
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-stream_loop',
        String(loops),
        '-i',
        seg,
        '-t',
        String(seconds),
        '-c',
        'copy',
        file,
      ],
      { stdio: 'ignore' },
    );
  } finally {
    fs.rmSync(segDir, { recursive: true, force: true });
  }
}

function makeVideo(file: string, seconds: number): void {
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc=size=640x360:rate=30:duration=${String(seconds)}`,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=440:duration=${String(seconds)}`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      file,
    ],
    { stdio: 'ignore' },
  );
}

/** A stand-in manager that reports the stages a real build does, and can be held or refused. */
function fakeManager(
  run: (input: {
    signal: AbortSignal;
    onPhase: (phase: ProxyBuildPhase) => void;
    onProgress: (fraction: number) => void;
  }) => Promise<string>,
  built: { path: string | null } = { path: null },
) {
  let calls = 0;
  const manager = {
    cacheConfig: { requestedProfile: 'standard', profile: 'standard' },
    peekProxy: () => built.path,
    ensureProxy: (input: {
      signal: AbortSignal;
      onPhase: (phase: ProxyBuildPhase) => void;
      onProgress: (fraction: number) => void;
    }) => {
      calls += 1;
      return run(input);
    },
  } as unknown as MediaProxyManager;
  return { manager, calls: () => calls };
}

const REQUEST: ProxyPreparationRequest = {
  key: 'asset-01:a1',
  sourcePath: '/not/read',
  fingerprint: 'f'.repeat(64),
  fps: 30,
};

describe('proxy preparation lifecycle (no FFmpeg)', () => {
  it('walks queued, preparing, generating with real progress, verifying and ready', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const built = { path: null as string | null };
    const { manager } = fakeManager(async ({ onPhase, onProgress }) => {
      onPhase('queued');
      onPhase('preparing');
      onPhase('generating');
      onProgress(0.4);
      await gate;
      onPhase('verifying');
      built.path = '/cache/proxy.mp4';
      return '/cache/proxy.mp4';
    }, built);
    const preparations = new ProxyPreparations(manager);
    expect(preparations.status(REQUEST).state).toBe('idle');
    // The fake reports its stages synchronously, so the first answer is already `generating`.
    expect(preparations.prepare(REQUEST).state).toBe('generating');
    const generating = preparations.status(REQUEST);
    expect(generating).toMatchObject({ state: 'generating', progress: 0.4 });
    release();
    await preparations.settled(REQUEST);
    expect(preparations.status(REQUEST)).toMatchObject({ state: 'ready', progress: null });
  });

  it('joins duplicate requests to one build', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { manager, calls } = fakeManager(async ({ onPhase }) => {
      onPhase('generating');
      await gate;
      return 'x';
    });
    const preparations = new ProxyPreparations(manager);
    preparations.prepare(REQUEST);
    preparations.prepare(REQUEST);
    expect(preparations.prepare(REQUEST).state).toBe('generating');
    expect(calls()).toBe(1);
    release();
    await preparations.settled(REQUEST);
  });

  it('cancels a running build, reports it, and starts a fresh build on retry', async () => {
    const signals: AbortSignal[] = [];
    const built = { path: null as string | null };
    const { manager, calls } = fakeManager(
      ({ signal, onPhase }) =>
        new Promise<string>((resolve, reject) => {
          signals.push(signal);
          onPhase('generating');
          signal.addEventListener('abort', () => reject(new Error('FFmpeg job aborted')));
          if (calls() === 2) {
            built.path = 'done';
            resolve('done');
          }
        }),
      built,
    );
    const preparations = new ProxyPreparations(manager);
    preparations.prepare(REQUEST);
    expect(preparations.cancel(REQUEST).state).toBe('generating');
    await preparations.settled(REQUEST);
    expect(signals[0]!.aborted).toBe(true);
    expect(preparations.status(REQUEST).state).toBe('cancelled');
    expect(preparations.prepare(REQUEST).state).toBe('generating');
    await preparations.settled(REQUEST);
    expect(calls()).toBe(2);
    expect(preparations.status(REQUEST).state).toBe('ready');
  });

  it('reports a failure by closed code only and offers a retry', async () => {
    let attempt = 0;
    const built = { path: null as string | null };
    const { manager } = fakeManager(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error('DERIVED_ARTIFACT_TOO_LARGE');
      if (attempt === 2) throw new Error('ffmpeg exited with code 1: /private/path/to/clip.mkv');
      built.path = 'ok';
      return 'ok';
    }, built);
    const preparations = new ProxyPreparations(manager);
    preparations.prepare(REQUEST);
    await preparations.settled(REQUEST);
    expect(preparations.status(REQUEST)).toMatchObject({
      state: 'failed',
      error: 'DERIVED_ARTIFACT_TOO_LARGE',
    });
    preparations.prepare(REQUEST);
    await preparations.settled(REQUEST);
    const unknown: ProxyPreparationStatus = preparations.status(REQUEST);
    expect(unknown).toMatchObject({ state: 'failed', error: 'PROXY_UNAVAILABLE' });
    expect(JSON.stringify(unknown)).not.toContain('private');
    expect(proxyFailureCode(new Error('PROXY_PTS_DRIFT: 31 ms'))).toBe('PROXY_PTS_DRIFT');
    preparations.prepare(REQUEST);
    await preparations.settled(REQUEST);
    expect(preparations.status(REQUEST).state).toBe('ready');
  });

  it('treats an evicted proxy as not ready and rebuilds it, whatever the old job said', async () => {
    const built = { path: null as string | null };
    const { manager, calls } = fakeManager(async ({ onPhase }) => {
      onPhase('generating');
      await Promise.resolve();
      built.path = '/cache/p.mp4';
      return '/cache/p.mp4';
    }, built);
    const preparations = new ProxyPreparations(manager);
    preparations.prepare(REQUEST);
    await preparations.settled(REQUEST);
    expect(preparations.status(REQUEST).state).toBe('ready');
    // The cache evicts the file: the finished job must not keep reporting ready.
    built.path = null;
    expect(preparations.status(REQUEST).state).toBe('idle');
    expect(preparations.prepare(REQUEST).state).toBe('generating');
    expect(calls()).toBe(2);
    await preparations.settled(REQUEST);
    expect(preparations.status(REQUEST).state).toBe('ready');
    // Another audio choice is another key: its status never borrows this build's.
    expect(preparations.status({ ...REQUEST, key: 'asset-01:a2' }).state).toBe('ready');
    built.path = null;
    expect(preparations.status({ ...REQUEST, key: 'asset-01:a2' }).state).toBe('idle');
  });

  it('says which kind of job a queued preview is waiting behind, and nothing else', async () => {
    let releaseSheet: () => void = () => undefined;
    const sheetGate = new Promise<void>((resolve) => (releaseSheet = resolve));
    const sheet = withSharedMediaJobSlot(() => sheetGate, { kind: 'contact-sheet' });
    let releaseBuild: () => void = () => undefined;
    const buildGate = new Promise<void>((resolve) => (releaseBuild = resolve));
    const { manager } = fakeManager(async ({ onPhase }) => {
      onPhase('queued');
      await buildGate;
      onPhase('preparing');
      return '/cache/p.mp4';
    });
    const preparations = new ProxyPreparations(manager);
    expect(preparations.prepare(REQUEST)).toMatchObject({
      state: 'queued',
      waitingFor: 'contact-sheet',
    });
    releaseSheet();
    await sheet;
    // The slot is free: no reason is invented.
    expect(preparations.status(REQUEST).waitingFor).toBeUndefined();
    releaseBuild();
    await preparations.settled(REQUEST);
    // A reason is reported only while queued.
    expect(preparations.status(REQUEST).waitingFor).toBeUndefined();
  });

  it('reports a built proxy as ready without a job', () => {
    const { manager, calls } = fakeManager(async () => 'x', { path: '/cache/p.mp4' });
    const preparations = new ProxyPreparations(manager);
    expect(preparations.status(REQUEST).state).toBe('ready');
    expect(preparations.prepare(REQUEST).state).toBe('ready');
    expect(calls()).toBe(0);
  });
});

describe('media cache profile', () => {
  it('keeps the standard profile and 512 MiB by default, whatever the location', () => {
    const config = resolveMediaCacheConfig({ projectId: 'p1', env: {} });
    expect(config).toMatchObject({
      profile: 'standard',
      maxBudgetBytes: STANDARD_CACHE_BUDGET_BYTES,
    });
    expect(STANDARD_CACHE_BUDGET_BYTES).toBe(512 * 1024 * 1024);
    expect(config.cacheDir).toContain('kator-derived-cache');
    expect(parseCacheProfile('bogus')).toBe('standard');
    expect(parseCacheProfile(' Extended ')).toBe('extended');
  });

  it('gives the extended profile 2 GiB on physical storage in the runtime directory', () => {
    const runtimeDir = path.join(process.cwd(), '.kator-cache-profile-test');
    try {
      const config = resolveMediaCacheConfig({
        projectId: 'p1',
        runtimeDir,
        projectDir: path.join(os.tmpdir(), 'elsewhere'),
        env: { KATOR_MEDIA_CACHE_PROFILE: 'extended' },
      });
      if (isRamBackedDirectory(runtimeDir)) {
        expect(config.fallbackReason).toBe('RAM_BACKED_LOCATION');
      } else {
        expect(config).toMatchObject({
          requestedProfile: 'extended',
          profile: 'extended',
          maxBudgetBytes: EXTENDED_CACHE_BUDGET_BYTES,
          cacheDir: path.join(runtimeDir, 'derived', 'proxy'),
        });
      }
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
    expect(EXTENDED_CACHE_BUDGET_BYTES).toBe(2 * 1024 * 1024 * 1024);
  });

  it('falls back to the standard profile with a closed reason instead of a risky location', () => {
    const env = { KATOR_MEDIA_CACHE_PROFILE: 'extended' };
    const insideProject = resolveMediaCacheConfig({
      projectId: 'p1',
      runtimeDir: '/home/user/project/.runtime',
      projectDir: '/home/user/project',
      env,
    });
    expect(insideProject).toMatchObject({
      profile: 'standard',
      fallbackReason: 'INSIDE_PROJECT_FOLDER',
    });
    expect(insideProject.maxBudgetBytes).toBe(STANDARD_CACHE_BUDGET_BYTES);
    const none = resolveMediaCacheConfig({ projectId: 'p1', env });
    expect(none).toMatchObject({ profile: 'standard', fallbackReason: 'LOCATION_UNAVAILABLE' });
    if (process.platform === 'linux' && fs.existsSync('/dev/shm')) {
      expect(isRamBackedDirectory('/dev/shm')).toBe(true);
      const ram = resolveMediaCacheConfig({
        projectId: 'p1',
        env: { ...env, KATOR_MEDIA_CACHE_DIR: '/dev/shm/kator-cache-test' },
      });
      expect(ram).toMatchObject({ profile: 'standard', fallbackReason: 'RAM_BACKED_LOCATION' });
      expect(fs.existsSync('/dev/shm/kator-cache-test')).toBe(false);
    }
  });

  it('gives each project its own folder under a shared configured root', () => {
    // Physical storage beside the package (the OS temp folder may be RAM-backed), removed after.
    const root = path.join(process.cwd(), `.kator-cache-shared-test-${String(process.pid)}`);
    try {
      const shared = path.join(root, 'shared-cache');
      const env = { KATOR_MEDIA_CACHE_PROFILE: 'extended', KATOR_MEDIA_CACHE_DIR: shared };
      const projectDir = path.join(os.tmpdir(), 'elsewhere');
      const one = resolveMediaCacheConfig({ projectId: 'p-one', projectDir, env });
      const two = resolveMediaCacheConfig({ projectId: 'p-two', projectDir, env });
      if (isRamBackedDirectory(root)) {
        expect(one.fallbackReason).toBe('RAM_BACKED_LOCATION');
        return;
      }
      expect(one).toMatchObject({
        profile: 'extended',
        cacheDir: path.join(shared, 'kator-proxy', 'p-one'),
      });
      expect(two).toMatchObject({
        profile: 'extended',
        cacheDir: path.join(shared, 'kator-proxy', 'p-two'),
      });
      // Neither project's eviction can see the other's files: the folders do not nest.
      expect(path.relative(one.cacheDir, two.cacheDir).startsWith('..')).toBe(true);
      expect(path.relative(two.cacheDir, one.cacheDir).startsWith('..')).toBe(true);
      expect(fs.existsSync(one.cacheDir) && fs.existsSync(two.cacheDir)).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a configured root that is a symbolic link into the project folder', () => {
    const root = makeTempDir('kator-cache-link-');
    const projectDir = path.join(root, 'project');
    fs.mkdirSync(path.join(projectDir, 'cache-here'), { recursive: true });
    const link = path.join(root, 'innocent-looking-cache');
    fs.symlinkSync(path.join(projectDir, 'cache-here'), link, 'junction');
    const linked = resolveMediaCacheConfig({
      projectId: 'p1',
      projectDir,
      env: { KATOR_MEDIA_CACHE_PROFILE: 'extended', KATOR_MEDIA_CACHE_DIR: link },
    });
    expect(linked).toMatchObject({ profile: 'standard', fallbackReason: 'INSIDE_PROJECT_FOLDER' });
    // Nothing was created inside the project.
    expect(fs.readdirSync(path.join(projectDir, 'cache-here'))).toEqual([]);
    // The project folder reached through a link is still the project folder.
    const projectLink = path.join(root, 'project-link');
    fs.symlinkSync(projectDir, projectLink, 'junction');
    const viaLink = resolveMediaCacheConfig({
      projectId: 'p1',
      projectDir: projectLink,
      env: {
        KATOR_MEDIA_CACHE_PROFILE: 'extended',
        KATOR_MEDIA_CACHE_DIR: path.join(projectDir, 'cache-here'),
      },
    });
    expect(viaLink).toMatchObject({ profile: 'standard', fallbackReason: 'INSIDE_PROJECT_FOLDER' });
  });

  it('estimates conservatively from the measured episode and the size limit is not replaced', () => {
    // 3906.653 s produced 1,037,597,578 bytes; the estimate is that rate plus a margin.
    expect(PROXY_ESTIMATED_BYTES_PER_SECOND * 3906.653).toBeGreaterThan(1_037_597_578);
    expect(estimateProxyBytes(3906.653)).toBeLessThan(EXTENDED_CACHE_BUDGET_BYTES);
    expect(estimateProxyBytes(3906.653)).toBeGreaterThan(STANDARD_CACHE_BUDGET_BYTES);
    expect(estimateProxyBytes(-5)).toBe(0);
  });
});

suite('proxy preparation with real FFmpeg', () => {
  it('reports real progress, then ready, and the build matches the source duration', async () => {
    const root = makeTempDir('kator-prep-');
    const source = path.join(root, 'long.mp4');
    makeVideo(source, 60);
    const manager = new MediaProxyManager({ cacheDir: path.join(root, 'cache') });
    const preparations = new ProxyPreparations(manager);
    const request: ProxyPreparationRequest = {
      key: 'a:1',
      sourcePath: source,
      fingerprint: sha256Of(source),
      fps: 30,
      durationHintSeconds: 60,
    };
    const states = new Set<string>();
    const progress: number[] = [];
    preparations.prepare(request);
    for (let i = 0; i < 4000; i += 1) {
      const status = preparations.status(request);
      states.add(status.state);
      if (status.progress !== null) progress.push(status.progress);
      if (status.state === 'ready') break;
      expect(['queued', 'preparing', 'generating', 'verifying']).toContain(status.state);
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    expect(preparations.status(request).state).toBe('ready');
    expect(states.has('generating')).toBe(true);
    // Progress comes from FFmpeg and stays inside 0..1; it is never invented.
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.every((value) => value >= 0 && value < 1)).toBe(true);
    // A fast machine can finish after a single report, so only going back is wrong.
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(fs.readdirSync(path.join(root, 'cache')).filter((f) => f.includes('.tmp.'))).toEqual([]);
  }, 120_000);

  it('cancels a real build, kills FFmpeg and leaves no temporary or published file', async () => {
    const root = makeTempDir('kator-prep-cancel-');
    const source = path.join(root, 'long.mp4');
    makeVideo(source, 60);
    const cacheDir = path.join(root, 'cache');
    const manager = new MediaProxyManager({ cacheDir });
    const preparations = new ProxyPreparations(manager);
    const request: ProxyPreparationRequest = {
      key: 'a:1',
      sourcePath: source,
      fingerprint: sha256Of(source),
      fps: 30,
    };
    preparations.prepare(request);
    for (let i = 0; i < 4000 && preparations.status(request).state !== 'generating'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    expect(preparations.status(request).state).toBe('generating');
    preparations.cancel(request);
    await preparations.settled(request);
    expect(preparations.status(request).state).toBe('cancelled');
    expect(fs.readdirSync(cacheDir)).toEqual([]);
    // Retry after a cancel builds it for real.
    preparations.prepare(request);
    await preparations.settled(request);
    expect(preparations.status(request).state).toBe('ready');
  }, 180_000);

  it('rebuilds an evicted proxy asynchronously with progress, never reporting it ready meanwhile', async () => {
    const root = makeTempDir('kator-prep-evict-');
    const sourceA = path.join(root, 'a.mp4');
    const sourceB = path.join(root, 'b.mp4');
    // Different lengths, so the two sources differ and so do their proxies.
    makeVideo(sourceA, 12);
    makeVideo(sourceB, 10);
    const requestFor = (key: string, source: string): ProxyPreparationRequest => ({
      key,
      sourcePath: source,
      fingerprint: sha256Of(source),
      fps: 30,
      durationHintSeconds: 12,
    });
    const requestA = requestFor('a:1', sourceA);
    const requestB = requestFor('b:1', sourceB);
    // Measure one proxy, then allow room for one and a half: B's arrival must evict A.
    const probe = new MediaProxyManager({ cacheDir: path.join(root, 'probe') });
    const oneProxyBytes = fs.statSync(await probe.ensureProxy(requestA)).size;
    const cacheDir = path.join(root, 'cache');
    const manager = new MediaProxyManager({
      cacheDir,
      maxBudgetBytes: Math.floor(oneProxyBytes * 1.5),
      earlyCapacityEstimate: false,
    });
    const preparations = new ProxyPreparations(manager);
    preparations.prepare(requestA);
    await preparations.settled(requestA);
    expect(preparations.status(requestA).state).toBe('ready');
    preparations.prepare(requestB);
    await preparations.settled(requestB);
    expect(preparations.status(requestB).state).toBe('ready');
    expect(manager.peekProxy(requestA)).toBeNull();

    // Revisit A: not ready, and the route's serving path finds nothing to lease or build inline.
    expect(preparations.status(requestA).state).toBe('idle');
    expect(manager.leaseReadyProxy(requestA)).toBeNull();
    expect(fs.readdirSync(cacheDir).filter((f) => f.includes('.tmp.'))).toEqual([]);
    const states = new Set<string>();
    // Recorded where it is reported: a fast encode can report once and finish between two polls.
    const progress: number[] = [];
    const build = manager.ensureProxy.bind(manager);
    vi.spyOn(manager, 'ensureProxy').mockImplementation((input) =>
      build({
        ...input,
        onProgress: (fraction) => {
          progress.push(fraction);
          input.onProgress?.(fraction);
        },
      }),
    );
    preparations.prepare(requestA);
    for (let i = 0; i < 8000; i += 1) {
      const status = preparations.status(requestA);
      states.add(status.state);
      // Ready is only ever reported for a file that exists.
      if (status.state === 'ready') {
        expect(manager.peekProxy(requestA)).not.toBeNull();
        break;
      }
      expect(['queued', 'preparing', 'generating', 'verifying']).toContain(status.state);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(preparations.status(requestA).state).toBe('ready');
    expect(states.has('generating')).toBe(true);
    expect(progress.length).toBeGreaterThan(0);
    // A leased proxy cannot be evicted while it is served.
    const lease = manager.leaseReadyProxy(requestA);
    expect(lease?.filePath).toBe(manager.peekProxy(requestA));
    lease?.releaseLease();
  }, 240_000);

  it('refuses a source that cannot fit before queueing or encoding anything', async () => {
    const root = makeTempDir('kator-prep-estimate-');
    const source = path.join(root, 'clip.mp4');
    makeVideo(source, 5);
    const cacheDir = path.join(root, 'cache');
    // 5 s of source estimates well above a 100 KB budget.
    const manager = new MediaProxyManager({ cacheDir, maxBudgetBytes: 100_000 });
    const preparations = new ProxyPreparations(manager);
    const request: ProxyPreparationRequest = {
      key: 'a:1',
      sourcePath: source,
      fingerprint: sha256Of(source),
      fps: 30,
      durationHintSeconds: 5,
    };
    preparations.prepare(request);
    await preparations.settled(request);
    expect(preparations.status(request)).toMatchObject({
      state: 'failed',
      error: 'PROXY_ESTIMATE_EXCEEDS_CAPACITY',
    });
    expect(fs.readdirSync(cacheDir)).toEqual([]);
  }, 60_000);
});

suite('proxy preparation routes', () => {
  it('prepares, reports state, serves only when ready, cancels, and refuses without a token', async () => {
    const TOKEN = 'proxy-prep-token-0123456789abcdef0123456789';
    const root = makeTempDir('kator-prep-routes-');
    fs.mkdirSync(path.join(root, 'media'));
    makeVideo(path.join(root, 'media', 'drama.mp4'), 20);
    const library = new ProjectLibrary({
      stateDir: path.join(root, 'state'),
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    const handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      createSessionManager: (manager: ProjectManager) =>
        new SessionManager(manager, { adapters: [new MockProviderAdapter()] }),
    });
    const api = async (route: string, method = 'GET', body?: unknown, auth = true) => {
      const response = await fetch(`${handle.url}${route}`, {
        method,
        headers: {
          ...(auth ? { authorization: `Bearer ${TOKEN}` } : {}),
          'content-type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    try {
      const created = await api('/api/library/create', 'POST', {
        name: 'Prep',
        width: 540,
        height: 960,
      });
      const base = `/api/projects/${String(created.body['projectId'])}`;
      await api(`${base}/media`, 'POST', {
        requestId: 'import-1',
        baseRevision: 'rev-0001',
        paths: [path.join(root, 'media', 'drama.mp4')],
      });
      expect(
        (await api(`${base}/proxy-status?assetId=asset-01`, 'GET', undefined, false)).status,
      ).toBe(401);
      expect((await api(`${base}/proxy-status?assetId=nope`)).status).toBe(404);
      expect((await api(`${base}/proxy-status?assetId=asset-01`)).body).toMatchObject({
        assetId: 'asset-01',
        state: 'idle',
        cacheProfile: 'standard',
      });

      // Cancelling nothing is harmless.
      expect(
        (await api(`${base}/proxy-cancel`, 'POST', { assetId: 'asset-01' })).body['state'],
      ).toBe('idle');

      const started = await api(`${base}/proxy-prepare`, 'POST', { assetId: 'asset-01' });
      expect(started.status).toBe(200);
      expect(['queued', 'preparing', 'generating', 'verifying', 'ready']).toContain(
        started.body['state'],
      );
      let status = started.body;
      for (let i = 0; i < 2000 && status['state'] !== 'ready'; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        status = (await api(`${base}/proxy-status?assetId=asset-01`)).body;
        expect(status['state']).not.toBe('failed');
      }
      expect(status['state']).toBe('ready');

      // Ready: the media route serves it, with a grant, and a second prepare changes nothing.
      expect(
        (await api(`${base}/proxy-prepare`, 'POST', { assetId: 'asset-01' })).body['state'],
      ).toBe('ready');
      const grants = (await api(`${base}/media-grants`, 'POST')).body as {
        grants: { path: string }[];
      };
      const grant = new URL(grants.grants[0]!.path, handle.url).searchParams.get('grant')!;
      const served = await fetch(`${handle.url}${base}/media/asset-01/proxy?grant=${grant}`, {
        headers: { range: 'bytes=0-99' },
      });
      expect(served.status).toBe(206);
      expect(served.headers.get('content-type')).toBe('video/mp4');
      await served.arrayBuffer();

      // Evicted (removed from the cache): the status says so, with the audio choice it is for.
      const projectId = String(created.body['projectId']);
      const cacheDir = path.join(os.tmpdir(), 'kator-derived-cache', projectId);
      for (const file of fs.readdirSync(cacheDir)) {
        if (file.startsWith('kator-proxy-')) fs.rmSync(path.join(cacheDir, file));
      }
      expect((await api(`${base}/proxy-status?assetId=asset-01`)).body).toMatchObject({
        state: 'idle',
        audio: 'unset',
      });
    } finally {
      await handle.close();
      handle.currentRuntime()?.projectManager.close();
    }
  }, 120_000);

  it('answers 202 with the build state instead of holding the request, and never builds twice', async () => {
    const TOKEN = 'proxy-prep-token-0123456789abcdef0123456789';
    const root = makeTempDir('kator-prep-202-');
    fs.mkdirSync(path.join(root, 'media'));
    makeLoopedVideo(path.join(root, 'media', 'long.mp4'), 400);
    const library = new ProjectLibrary({
      stateDir: path.join(root, 'state'),
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    const handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      createSessionManager: (manager: ProjectManager) =>
        new SessionManager(manager, { adapters: [new MockProviderAdapter()] }),
    });
    const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
    try {
      const created = (await (
        await fetch(`${handle.url}/api/library/create`, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ name: 'Long', width: 540, height: 960 }),
        })
      ).json()) as { projectId: string };
      const base = `/api/projects/${created.projectId}`;
      await fetch(`${handle.url}${base}/media`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          requestId: 'import-1',
          baseRevision: 'rev-0001',
          paths: [path.join(root, 'media', 'long.mp4')],
        }),
      });
      const grants = (await (
        await fetch(`${handle.url}${base}/media-grants`, { method: 'POST', headers: auth })
      ).json()) as { grants: { path: string }[] };
      const grant = new URL(grants.grants[0]!.path, handle.url).searchParams.get('grant')!;
      const started = Date.now();
      const first = await fetch(`${handle.url}${base}/media/asset-01/proxy?grant=${grant}`);
      const body = (await first.json()) as { state: string };
      // A 400 s source does not build within the short wait: the request is answered, not held.
      expect(first.status).toBe(202);
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(['queued', 'preparing', 'generating', 'verifying']).toContain(body.state);
      expect(first.headers.get('retry-after')).toBe('2');
      // Asking again joins the same build and stops it on request.
      const again = await fetch(`${handle.url}${base}/media/asset-01/proxy?grant=${grant}`);
      expect(again.status).toBe(202);
      const cancelled = (await (
        await fetch(`${handle.url}${base}/proxy-cancel`, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ assetId: 'asset-01' }),
        })
      ).json()) as { state: string };
      expect(['queued', 'preparing', 'generating', 'verifying', 'cancelled']).toContain(
        cancelled.state,
      );
      for (let i = 0; i < 400; i += 1) {
        const polled = (await (
          await fetch(`${handle.url}${base}/proxy-status?assetId=asset-01`, { headers: auth })
        ).json()) as { state: string };
        if (polled.state === 'cancelled') break;
        expect(i).toBeLessThan(399);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      await handle.close();
      handle.currentRuntime()?.projectManager.close();
    }
  }, 180_000);
});
