import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionManager } from './agent/session-manager.js';
import { createDefaultServerConfig, startLocalServer } from './index.js';
import { activeSharedMediaJobKind, getSharedMediaJobStats } from './media-job-slot.js';
import {
  MediaProxyManager,
  buildProxyScrubTileArgs,
  firstShowinfoTime,
  projectMediaManager,
  scrubSheetLayout,
  scrubTileTimeMatches,
} from './media-proxy.js';
import { createProjectFromMedia } from './project-launch.js';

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
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
const suite = hasFfmpeg() ? describe : describe.skip;

const RATE = 24000 / 1001;

/** A stand-in preview proxy: short-GOP H.264 at 23.976 fps, as the real proxy is encoded. */
function makeProxy(file: string, seconds: number): void {
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=320x180:rate=24000/1001:duration=${String(seconds)}`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-g',
      '12',
      '-bf',
      '0',
      '-pix_fmt',
      'yuv420p',
      file,
    ],
    { stdio: 'ignore' },
  );
}

const scratchDirs = () =>
  fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('kator-scrub-')).length;
const listScratchDirs = () =>
  fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('kator-scrub-'));
const leftovers = (dir: string) => fs.readdirSync(dir).filter((name) => name.includes('.tmp.'));

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 15_000,
  stepMs = 15,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  return predicate();
}

function makeClipWithAudio(file: string, seconds: number): void {
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=320x180:rate=24000/1001:duration=${String(seconds)}`,
      '-f',
      'lavfi',
      '-i',
      `anullsrc=r=44100:cl=mono:duration=${String(seconds)}`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-g',
      '12',
      '-bf',
      '0',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      file,
    ],
    { stdio: 'ignore' },
  );
}

describe('proxy scrub sheet: layout and timing checks', () => {
  it('keeps the existing layout: at most 60 tiles, 10 per row, a 0.5 s minimum interval', () => {
    expect(scrubSheetLayout(3906.653)).toMatchObject({
      intervalSeconds: 65.5,
      frameCount: 60,
      cols: 10,
      rows: 6,
      tileWidth: 160,
      tileHeight: 90,
    });
    expect(scrubSheetLayout(45)).toMatchObject({ intervalSeconds: 1, frameCount: 45, rows: 5 });
    expect(scrubSheetLayout(12)).toMatchObject({ intervalSeconds: 0.5, frameCount: 24 });
    // No frame starts at or after 35 s in 840 frames at 23.976 fps; one does in 841.
    const ntsc = 24000 / 1001;
    expect(scrubSheetLayout(840 / ntsc, ntsc)).toMatchObject({ frameCount: 35 });
    expect(scrubSheetLayout(841 / ntsc, ntsc)).toMatchObject({ frameCount: 36 });
    expect(scrubSheetLayout(45, 30)).toMatchObject({ frameCount: 45 });
  });

  it('accepts only the first frame at or after the target, within one frame period', () => {
    const period = 1 / RATE;
    expect(scrubTileTimeMatches(65.5, 65.5, RATE)).toBe(true);
    expect(scrubTileTimeMatches(65.5 + period * 0.99, 65.5, RATE)).toBe(true);
    expect(scrubTileTimeMatches(65.5 + period * 1.01, 65.5, RATE)).toBe(false);
    expect(scrubTileTimeMatches(65.5 - period / 2, 65.5, RATE)).toBe(false);
    // The full-decode sheet's offset (about half an interval late) is refused.
    expect(scrubTileTimeMatches(65.5 + 32.7, 65.5, RATE)).toBe(false);
    expect(scrubTileTimeMatches(null, 65.5, RATE)).toBe(false);
  });

  it('reads the decoded time FFmpeg logged and seeks before opening the input', () => {
    expect(
      firstShowinfoTime(
        '[Parsed_showinfo_0 @ 0x5] n:   0 pts: 2862862 pts_time:3864.497 duration: 1\n[Parsed_showinfo_0 @ 0x5] n: 1 pts: 9 pts_time:9',
      ),
    ).toBe(3864.497);
    expect(firstShowinfoTime('no frames')).toBeNull();
    const args = buildProxyScrubTileArgs({
      proxyPath: '/p.mp4',
      seconds: 65.5,
      outputPath: '/t.png',
      tileWidth: 160,
      tileHeight: 90,
    });
    expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'));
    expect(args[args.indexOf('-ss') + 1]).toBe('65.500');
    expect(args).toContain('-copyts');
  });
});

suite('proxy scrub sheet with real FFmpeg', () => {
  it('builds every tile at k x interval from the proxy, publishes once and reuses it', async () => {
    const root = makeTempDir('kator-scrub-sheet-');
    const cacheDir = path.join(root, 'cache');
    fs.mkdirSync(cacheDir);
    const proxyPath = path.join(cacheDir, 'kator-proxy-test.mp4');
    makeProxy(proxyPath, 45);
    const manager = new MediaProxyManager({ cacheDir });
    const scratchBefore = scratchDirs();

    const sheet = await manager.ensureProxyScrubSheet({
      proxyPath,
      durationSeconds: 45,
      frameRate: RATE,
    });
    expect(sheet).toMatchObject({ intervalSeconds: 1, frameCount: 45, cols: 10, rows: 5 });
    const size = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', sheet.imagePath],
      { encoding: 'utf8' },
    ).trim();
    expect(size).toBe('1600,450');
    expect(leftovers(cacheDir)).toEqual([]);
    expect(scratchDirs()).toBe(scratchBefore);

    // Reused as is: same file, no second build.
    const mtime = fs.statSync(sheet.imagePath).mtimeMs;
    const again = await manager.ensureProxyScrubSheet({
      proxyPath,
      durationSeconds: 45,
      frameRate: RATE,
    });
    expect(again.imagePath).toBe(sheet.imagePath);
    expect(fs.statSync(again.imagePath).mtimeMs).toBe(mtime);

    // A proxy evicted after the sheet was made does not take the sheet with it.
    fs.rmSync(proxyPath);
    const afterEviction = await manager.ensureProxyScrubSheet({
      proxyPath,
      durationSeconds: 45,
      frameRate: RATE,
    });
    expect(afterEviction.imagePath).toBe(sheet.imagePath);
  }, 90_000);

  it('refuses without a proxy and never falls back to anything else', async () => {
    const root = makeTempDir('kator-scrub-sheet-');
    const manager = new MediaProxyManager({ cacheDir: root });
    await expect(
      manager.ensureProxyScrubSheet({
        proxyPath: path.join(root, 'kator-proxy-missing.mp4'),
        durationSeconds: 3906,
        frameRate: RATE,
      }),
    ).rejects.toThrow('PREVIEW_PROXY_NOT_READY');
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('refuses a tile whose decoded time is not the frame it stands for', async () => {
    const root = makeTempDir('kator-scrub-sheet-');
    const proxyPath = path.join(root, 'kator-proxy-test.mp4');
    makeProxy(proxyPath, 40);
    const manager = new MediaProxyManager({ cacheDir: root });
    // Told the frames are 10 times shorter than they are, so a correct seek looks late.
    await expect(
      manager.ensureProxyScrubSheet({ proxyPath, durationSeconds: 40, frameRate: RATE * 10 }),
    ).rejects.toThrow('SCRUB_TILE_TIME_MISMATCH');
    expect(fs.readdirSync(root).filter((n) => n.startsWith('kator-sheet-'))).toEqual([]);
  }, 60_000);

  it('cancels between tiles and on a fixed sheet limit, leaving nothing behind', async () => {
    const root = makeTempDir('kator-scrub-sheet-');
    const proxyPath = path.join(root, 'kator-proxy-test.mp4');
    makeProxy(proxyPath, 45);
    const manager = new MediaProxyManager({ cacheDir: root });
    const scratchBefore = scratchDirs();

    const controller = new AbortController();
    const cancelled = manager.ensureProxyScrubSheet({
      proxyPath,
      durationSeconds: 45,
      frameRate: RATE,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 150);
    await expect(cancelled).rejects.toThrow('aborted');

    await expect(
      manager.ensureProxyScrubSheet({
        proxyPath,
        durationSeconds: 45,
        frameRate: RATE,
        sheetTimeoutMs: 150,
      }),
    ).rejects.toThrow('SCRUB_SHEET_TIMED_OUT');

    expect(fs.readdirSync(root).filter((n) => n.startsWith('kator-sheet-'))).toEqual([]);
    expect(leftovers(root)).toEqual([]);
    expect(scratchDirs()).toBe(scratchBefore);
  }, 60_000);

  it('keeps a shared scrub-sheet build alive when one duplicate caller aborts and cancels only when all abort', async () => {
    const root = makeTempDir('kator-scrub-dup-');
    const proxyPath = path.join(root, 'kator-proxy-test.mp4');
    makeProxy(proxyPath, 45);
    const manager = new MediaProxyManager({ cacheDir: root });
    const scratchBefore = new Set(listScratchDirs());

    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const first = manager.ensureProxyScrubSheet({
      proxyPath,
      durationSeconds: 45,
      frameRate: RATE,
      signal: ac1.signal,
    });
    const second = manager.ensureProxyScrubSheet({
      proxyPath,
      durationSeconds: 45,
      frameRate: RATE,
      signal: ac2.signal,
    });

    const sawScratch = await waitUntil(() =>
      listScratchDirs().some((name) => !scratchBefore.has(name)),
    );
    expect(sawScratch).toBe(true);
    const initialScratch = listScratchDirs().find((name) => !scratchBefore.has(name));
    expect(initialScratch).toBeDefined();

    // Only the first caller leaves; the shared build keeps running in its existing scratch folder.
    ac1.abort();
    await expect(first).rejects.toThrow('aborted');
    expect(fs.existsSync(path.join(os.tmpdir(), initialScratch!))).toBe(true);

    const sheet = await second;
    expect(fs.existsSync(sheet.imagePath)).toBe(true);
    expect(leftovers(root)).toEqual([]);
    expect(listScratchDirs().filter((name) => !scratchBefore.has(name))).toEqual([]);
    expect(getSharedMediaJobStats()).toEqual({ running: 0, queued: 0 });

    // Remove the published sheet and abort all concurrent callers: FFmpeg cancels and cleans up.
    fs.rmSync(sheet.imagePath);
    const ac3 = new AbortController();
    const ac4 = new AbortController();
    const third = manager.ensureProxyScrubSheet({
      proxyPath,
      durationSeconds: 45,
      frameRate: RATE,
      signal: ac3.signal,
    });
    const fourth = manager.ensureProxyScrubSheet({
      proxyPath,
      durationSeconds: 45,
      frameRate: RATE,
      signal: ac4.signal,
    });
    expect(await waitUntil(() => listScratchDirs().some((name) => !scratchBefore.has(name)))).toBe(
      true,
    );

    ac3.abort();
    await expect(third).rejects.toThrow('aborted');
    expect(fs.readdirSync(root).filter((n) => n.startsWith('kator-sheet-'))).toEqual([]);

    ac4.abort();
    await expect(fourth).rejects.toThrow('aborted');
    expect(fs.readdirSync(root).filter((n) => n.startsWith('kator-sheet-'))).toEqual([]);
    expect(leftovers(root)).toEqual([]);
    expect(listScratchDirs().filter((name) => !scratchBefore.has(name))).toEqual([]);
    expect(getSharedMediaJobStats()).toEqual({ running: 0, queued: 0 });
  }, 90_000);

  it('route cancellation releases the job slot, cleans temp files, and does not interrupt valid consumers', async () => {
    const dir = makeTempDir('kator-scrub-route-cancel-');
    const mediaDir = path.join(dir, 'media');
    const projectDir = path.join(dir, 'project');
    const stateDir = path.join(dir, 'state');
    fs.mkdirSync(mediaDir, { recursive: true });
    makeClipWithAudio(path.join(mediaDir, 'clip-a.mp4'), 35);
    makeClipWithAudio(path.join(mediaDir, 'clip-b.mp4'), 35);

    const created = createProjectFromMedia({ projectDir, mediaDir, stateDir });
    const sessionManager = new SessionManager(created.manager, { adapters: [] });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, {
      projectManager: created.manager,
      sessionManager,
    });

    try {
      const projectId = created.metadata.projectId;
      const grantsRes = await fetch(`${server.url}/api/projects/${projectId}/media-grants`, {
        method: 'POST',
        headers: { authorization: `Bearer ${config.capabilityToken}` },
      });
      expect(grantsRes.status).toBe(200);
      const grantsJson = (await grantsRes.json()) as {
        grants: { assetId: string; path: string }[];
      };
      const grantMap = new Map(
        grantsJson.grants.map((g) => [
          g.assetId,
          new URL(g.path, server.url).searchParams.get('grant')!,
        ]),
      );
      const assetA = created.metadata.assets.find(
        (a) => path.basename(a.locator) === 'clip-a.mp4',
      )!;
      const assetB = created.metadata.assets.find(
        (a) => path.basename(a.locator) === 'clip-b.mp4',
      )!;
      const grantA = grantMap.get(assetA.assetId)!;
      const grantB = grantMap.get(assetB.assetId)!;
      const proxyUrlA = `${server.url}/api/projects/${projectId}/media/${assetA.assetId}/proxy?grant=${grantA}`;
      const proxyUrlB = `${server.url}/api/projects/${projectId}/media/${assetB.assetId}/proxy?grant=${grantB}`;
      const sheetUrlA = `${server.url}/api/projects/${projectId}/media/${assetA.assetId}/contact-sheet?grant=${grantA}&source=proxy`;
      const sheetUrlB = `${server.url}/api/projects/${projectId}/media/${assetB.assetId}/contact-sheet?grant=${grantB}&source=proxy`;

      // Prepare both preview proxies first so only contact-sheet work competes for the job slot.
      for (const proxyUrl of [proxyUrlA, proxyUrlB]) {
        const deadline = Date.now() + 90_000;
        for (;;) {
          const probe = await fetch(proxyUrl, { method: 'HEAD' });
          if (probe.status === 200) break;
          expect([200, 202]).toContain(probe.status);
          expect(Date.now()).toBeLessThan(deadline);
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }

      const pmgr = projectMediaManager(created.manager, projectId);
      const cacheDir = pmgr.cacheConfig.cacheDir;
      const scratchBefore = new Set(listScratchDirs());
      expect(getSharedMediaJobStats()).toEqual({ running: 0, queued: 0 });
      const proxyPathA = pmgr.peekProxy({
        fingerprint: assetA.sha256,
        fps:
          assetA.duration && assetA.duration.rateDenominator > 0
            ? assetA.duration.rateNumerator / assetA.duration.rateDenominator
            : 30,
      });
      const proxyPathB = pmgr.peekProxy({
        fingerprint: assetB.sha256,
        fps:
          assetB.duration && assetB.duration.rateDenominator > 0
            ? assetB.duration.rateNumerator / assetB.duration.rateDenominator
            : 30,
      });
      expect(proxyPathA).not.toBeNull();
      expect(proxyPathB).not.toBeNull();

      // 1. An abandoned request releases the shared slot, cleans temp files, and unblocks asset B.
      const acA = new AbortController();
      const reqA = fetch(`${sheetUrlA}&meta=1`, { signal: acA.signal });
      expect(
        await waitUntil(
          () =>
            activeSharedMediaJobKind() === 'contact-sheet' &&
            pmgr.activeLeaseCount(proxyPathA!) === 1 &&
            listScratchDirs().some((name) => !scratchBefore.has(name)),
        ),
      ).toBe(true);

      const reqB = fetch(`${sheetUrlB}&meta=1`);
      expect(await waitUntil(() => pmgr.activeLeaseCount(proxyPathB!) === 1)).toBe(true);

      acA.abort();
      await expect(reqA).rejects.toThrow();

      const resB = await reqB;
      expect(resB.status).toBe(200);
      const metaB = (await resB.json()) as { assetId: string; frameCount: number };
      expect(metaB.assetId).toBe(assetB.assetId);
      expect(metaB.frameCount).toBe(35);

      expect(
        await waitUntil(() => {
          const stats = getSharedMediaJobStats();
          return (
            stats.running === 0 &&
            stats.queued === 0 &&
            pmgr.activeLeaseCount(proxyPathA!) === 0 &&
            pmgr.activeLeaseCount(proxyPathB!) === 0
          );
        }),
      ).toBe(true);
      const sheetsAfterA = fs.readdirSync(cacheDir).filter((n) => n.startsWith('kator-sheet-'));
      // Only asset B's sheet was published; asset A's abandoned build was never published.
      expect(sheetsAfterA).toHaveLength(1);
      expect(leftovers(cacheDir)).toEqual([]);
      expect(listScratchDirs().filter((name) => !scratchBefore.has(name))).toEqual([]);

      // 2. Duplicate requests for the same asset share one build: aborting the first does not
      //    interrupt the second consumer.
      fs.rmSync(path.join(cacheDir, sheetsAfterA[0]!));

      const dupAc1 = new AbortController();
      const dup1 = fetch(`${sheetUrlB}&meta=1`, { signal: dupAc1.signal });
      expect(
        await waitUntil(
          () =>
            activeSharedMediaJobKind() === 'contact-sheet' &&
            pmgr.activeLeaseCount(proxyPathB!) === 1 &&
            listScratchDirs().some((name) => !scratchBefore.has(name)),
        ),
      ).toBe(true);

      const dup2 = fetch(sheetUrlB);
      expect(await waitUntil(() => pmgr.activeLeaseCount(proxyPathB!) === 2)).toBe(true);
      expect(getSharedMediaJobStats().queued).toBe(0);

      dupAc1.abort();
      await expect(dup1).rejects.toThrow();

      const dup2Res = await dup2;
      expect(dup2Res.status).toBe(200);
      expect(dup2Res.headers.get('content-type')).toBe('image/jpeg');
      expect((await dup2Res.arrayBuffer()).byteLength).toBeGreaterThan(500);

      expect(
        await waitUntil(() => {
          const stats = getSharedMediaJobStats();
          return (
            stats.running === 0 && stats.queued === 0 && pmgr.activeLeaseCount(proxyPathB!) === 0
          );
        }),
      ).toBe(true);
      expect(leftovers(cacheDir)).toEqual([]);
      expect(listScratchDirs().filter((name) => !scratchBefore.has(name))).toEqual([]);
    } finally {
      await server.close();
      created.manager.close();
    }
  }, 120_000);
});
