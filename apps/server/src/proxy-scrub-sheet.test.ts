import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MediaProxyManager,
  buildProxyScrubTileArgs,
  firstShowinfoTime,
  scrubSheetLayout,
  scrubTileTimeMatches,
} from './media-proxy.js';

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
const leftovers = (dir: string) => fs.readdirSync(dir).filter((name) => name.includes('.tmp.'));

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
});
