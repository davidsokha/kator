import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MediaAssetRecord, ProjectMetadata } from '@kator/contracts';
import {
  CONTACT_SHEET_ALGORITHM_VERSION,
  MediaProxyManager,
  assertSelectedFrameTimes,
  assertSupportedSourceTiming,
  buildDerivedCacheKey,
  projectMediaManager,
} from '../media-proxy.js';
import { sha256FileContents } from '../media-import.js';
import { ServerOperationError } from '../project/project-manager.js';
import { createProjectFromMedia } from '../project-launch.js';
import { handleMcpMessage } from './claude-mcp-socket.js';
import { KATOR_NATIVE_TOOLS, MAX_TEXT_RESULT_BYTES, callNativeKatorTool } from './cli-runner.js';
import { codexToolResult } from './codex-adapter.js';
import {
  MAX_CANDIDATES_PER_ASSET,
  MAX_LISTED_ASSETS,
  MAX_LISTED_CANDIDATES,
  MAX_SHEET_BYTES,
  findShots,
  getContactSheet,
} from './media-context.js';
import type { ProviderTurnContext } from './provider-adapter.js';
import { ScopedProjectToolRouter } from './tool-router.js';

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const asset = (overrides: Partial<MediaAssetRecord>): MediaAssetRecord => ({
  assetId: 'asset-a',
  aliasPath: 'media/a.mp4',
  locator: '/media/a.mp4',
  sha256: 'a'.repeat(64),
  duration: { ticks: '299', rateNumerator: 30000, rateDenominator: 1001 },
  codec: 'h264',
  width: 1920,
  height: 1080,
  readOnly: true,
  ...overrides,
});

const project = (assets: readonly MediaAssetRecord[]): ProjectMetadata => ({
  schemaVersion: 1,
  projectId: 'proj-test',
  name: 'Test',
  defaultTimebase: { rateNumerator: 30000, rateDenominator: 1001 },
  activeRevision: 'rev-0001',
  locks: [],
  assets,
});

const present = () => true;
type Shots = ReturnType<typeof findShots>;

describe('shot candidates', () => {
  it('cuts each asset into contiguous whole-tick ranges with stable ids and labels', () => {
    const metadata = project([asset({})]);
    const first = findShots(metadata, {}, present);
    expect(findShots(metadata, {}, present)).toEqual(first);

    const [shots] = first.assets;
    // 299 frames at 29.97 fps is 9.977 s: three ~4 s slices.
    expect(shots!.candidates.map((c) => [c.label, c.sourceIn.ticks, c.sourceOut.ticks])).toEqual([
      ['A1-01', '0', '99'],
      ['A1-02', '99', '199'],
      ['A1-03', '199', '299'],
    ]);
    expect(shots!.candidates[0]).toMatchObject({
      assetId: 'asset-a',
      sourceIn: { rateNumerator: 30000, rateDenominator: 1001 },
      startSeconds: 0,
      endSeconds: 3.303,
      frameSeconds: 1.635,
    });
    expect(shots!.candidates.every((c) => /^shot_[0-9a-f]{12}$/.test(c.shotId))).toBe(true);
    expect(new Set(shots!.candidates.map((c) => c.shotId)).size).toBe(3);

    // A different fingerprint (re-imported content) gives different ids for the same ranges.
    const changed = findShots(project([asset({ sha256: 'b'.repeat(64) })]), {}, present);
    expect(changed.assets[0]!.candidates[0]!.shotId).not.toBe(shots!.candidates[0]!.shotId);
    // Asset order sets the label, not the id.
    const reordered = findShots(
      project([asset({ assetId: 'asset-z', sha256: 'c'.repeat(64) }), asset({})]),
      {},
      present,
    );
    expect(reordered.assets[1]!.candidates.map((c) => c.shotId)).toEqual(
      shots!.candidates.map((c) => c.shotId),
    );
    expect(reordered.assets[1]!.candidates[0]!.label).toBe('A2-01');
  });

  it('bounds candidates per asset and per reply, and handles stills, audio and tiny assets', () => {
    const hour = asset({ duration: { ticks: '108000', rateNumerator: 30, rateDenominator: 1 } });
    expect(findShots(project([hour]), {}, present).assets[0]!.candidates).toHaveLength(
      MAX_CANDIDATES_PER_ASSET,
    );

    const still = asset({
      aliasPath: 'media/still.png',
      codec: 'png',
      duration: { ticks: '5', rateNumerator: 1, rateDenominator: 1 },
    });
    expect(
      findShots(project([still]), {}, present).assets[0]!.candidates.map((c) => [
        c.sourceIn.ticks,
        c.sourceOut.ticks,
      ]),
    ).toEqual([['0', '5']]);
    // A 1 fps video shares the still's 1/1 timebase but is sampled as a video.
    const oneFps = asset({ duration: { ticks: '8', rateNumerator: 1, rateDenominator: 1 } });
    expect(
      findShots(project([oneFps]), {}, present).assets[0]!.candidates.map((c) => [
        c.sourceIn.ticks,
        c.sourceOut.ticks,
        c.frameSeconds,
      ]),
    ).toEqual([
      ['0', '4', 2],
      ['4', '8', 6],
    ]);

    const audio = asset({
      aliasPath: 'media/music.wav',
      codec: 'pcm_s16le',
      width: 0,
      height: 0,
      duration: { ticks: '3000', rateNumerator: 1000, rateDenominator: 1 },
    });
    expect(findShots(project([audio]), {}, present).assets[0]).toMatchObject({ kind: 'audio' });

    const twoFrames = asset({ duration: { ticks: '2', rateNumerator: 60, rateDenominator: 1 } });
    expect(findShots(project([twoFrames]), {}, present).assets[0]!.candidates).toHaveLength(1);
  });

  it('pages large projects without splitting an asset and without needing asset ids', () => {
    const hour = asset({ duration: { ticks: '108000', rateNumerator: 30, rateDenominator: 1 } });
    const long = Array.from({ length: 6 }, (_, i) =>
      asset({ ...hour, assetId: `asset-${String(i)}`, sha256: String(i).repeat(64) }),
    );
    const first = findShots(project(long), {}, present);
    expect(first.assets.map((a) => a.assetId)).toEqual([
      'asset-0',
      'asset-1',
      'asset-2',
      'asset-3',
    ]);
    expect(first.assets.flatMap((a) => a.candidates)).toHaveLength(MAX_LISTED_CANDIDATES);
    expect(first).toMatchObject({ totalAssets: 6, nextCursor: '4' });
    const second = findShots(project(long), { cursor: first.nextCursor }, present);
    expect(second.assets.map((a) => a.assetId)).toEqual(['asset-4', 'asset-5']);
    expect(second.nextCursor).toBeUndefined();

    // Many short assets: at most 32 per page, every page under the text bound, all reachable.
    const many = Array.from({ length: 200 }, (_, i) =>
      asset({
        assetId: `asset-${String(i).padStart(3, '0')}`,
        aliasPath: `media/a-rather-long-folder-name/clip-${String(i).padStart(3, '0')}.mp4`,
        sha256: (i % 16).toString(16).repeat(64),
        duration: { ticks: '30', rateNumerator: 30, rateDenominator: 1 },
      }),
    );
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = findShots(project(many), cursor === undefined ? {} : { cursor }, present);
      expect(page.assets.length).toBeLessThanOrEqual(MAX_LISTED_ASSETS);
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(MAX_TEXT_RESULT_BYTES);
      seen.push(...page.assets.map((a) => a.assetId));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== undefined);
    expect(pages).toBe(Math.ceil(200 / MAX_LISTED_ASSETS));
    expect(seen).toEqual(many.map((a) => a.assetId));

    expect(() => findShots(project(many), { cursor: '200' }, present)).toThrow(
      ServerOperationError,
    );
    expect(() => findShots(project(many), { cursor: '-1' }, present)).toThrow(ServerOperationError);
    expect(() => findShots(project(many), { cursor: 3 }, present)).toThrow(ServerOperationError);

    // One asset at a time stays within the bound.
    const one = findShots(project(long), { assetId: 'asset-5' }, present);
    expect(one.assets.map((a) => [a.assetId, a.candidates.length])).toEqual([
      ['asset-5', MAX_CANDIDATES_PER_ASSET],
    ]);
  });

  it('lists missing originals as unavailable without candidates and rejects unknown assets', () => {
    const shots = findShots(project([asset({})]), {}, () => false);
    expect(shots.assets[0]).toMatchObject({ available: false, candidates: [] });
    expect(() => findShots(project([asset({})]), { assetId: 'asset-other' }, present)).toThrow(
      expect.objectContaining({ code: 'MISSING_ASSET' }),
    );
    expect(() => findShots(project([asset({})]), { assetId: 7 }, present)).toThrow(
      ServerOperationError,
    );
  });
});

describe('provider delivery of visual context', () => {
  const image = { mimeType: 'image/jpeg' as const, base64: '/9j/AAAA' };

  it('sends the image itself to Codex and Claude, never a path', async () => {
    expect(codexToolResult({ isError: false, text: '{"tiles":[]}', image })).toEqual({
      success: true,
      contentItems: [
        { type: 'inputText', text: '{"tiles":[]}' },
        { type: 'inputImage', imageUrl: 'data:image/jpeg;base64,/9j/AAAA' },
      ],
    });
    // Codex code mode joins text and image into one string; the description says how to show it.
    expect(KATOR_NATIVE_TOOLS.find((t) => t.name === 'get_contact_sheet')!.description).toContain(
      'image(...)',
    );
    expect(codexToolResult({ isError: false, text: '{}' })).toEqual({
      success: true,
      contentItems: [{ type: 'inputText', text: '{}' }],
    });
    expect(codexToolResult({ isError: true, text: 'no' })).toEqual({
      success: false,
      errorMessage: 'no',
    });

    const reply = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'get_contact_sheet', arguments: { assetId: 'asset-a' } },
      },
      KATOR_NATIVE_TOOLS,
      () => Promise.resolve({ isError: false, text: '{"tiles":[]}', image }),
    );
    expect(reply).toEqual({
      jsonrpc: '2.0',
      id: 4,
      result: {
        isError: false,
        content: [
          { type: 'text', text: '{"tiles":[]}' },
          { type: 'image', data: '/9j/AAAA', mimeType: 'image/jpeg' },
        ],
      },
    });
  });

  it('passes tool arguments through, keeps the image out of the text and bounds text replies', async () => {
    const calls: [string, Record<string, unknown>][] = [];
    let findShotsResult: unknown = { assets: [] };
    const ctx = {
      provider: 'codex',
      callTool: (name: string, args: Record<string, unknown>) => {
        calls.push([name, args]);
        return Promise.resolve(
          name === 'get_contact_sheet' ? { legend: { tiles: [] }, image } : findShotsResult,
        );
      },
    } as unknown as ProviderTurnContext;
    const state = { toolCalls: 0 };

    const sheet = await callNativeKatorTool(ctx, state, 'get_contact_sheet', {
      assetId: 'asset-a',
    });
    expect(sheet).toEqual({ isError: false, text: '{"tiles":[]}', image });
    await callNativeKatorTool(ctx, state, 'find_shots', { assetId: 'asset-a' });
    expect(calls).toEqual([
      ['get_contact_sheet', { assetId: 'asset-a' }],
      ['find_shots', { assetId: 'asset-a' }],
    ]);

    findShotsResult = { filler: 'x'.repeat(MAX_TEXT_RESULT_BYTES) };
    expect(await callNativeKatorTool(ctx, state, 'find_shots', {})).toMatchObject({
      isError: true,
    });
  });
});

describe('contact sheet guards', () => {
  let scratch: string;
  beforeEach(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-sheet-guard-'));
  });
  afterEach(() => {
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it('accepts only the requested frames at their stated times, within half a frame', () => {
    const line = (n: number, time: number) =>
      `[Parsed_showinfo_1 @ 0x7e2d3c004000] n:${String(n).padStart(4)} pts:${String(Math.round(time * 15360)).padStart(7)} pts_time:${String(time)} duration:512`;
    const rate = { rateNumerator: 30, rateDenominator: 1 };
    const log = (times: number[]) =>
      ['Input #0, mov', ...times.map((t, i) => line(i, t)), 'done'].join('\n');
    expect(() => assertSelectedFrameTimes(log([2, 6]), [60, 180], rate)).not.toThrow();
    // Within rounding: under half a frame (1/60 s) away.
    expect(() => assertSelectedFrameTimes(log([2.016, 5.99]), [60, 180], rate)).not.toThrow();
    // The dropped-frame case: frame 59 at 239/8 fps should be 1.975 s but decodes at 2 s.
    expect(() =>
      assertSelectedFrameTimes(log([2, 6]), [59, 179], { rateNumerator: 239, rateDenominator: 8 }),
    ).toThrow('FRAME_TIME_MISMATCH');
    expect(() => assertSelectedFrameTimes(log([2, 6.02]), [60, 180], rate)).toThrow(
      'FRAME_TIME_MISMATCH',
    );
    // Missing, extra and unlogged frames.
    expect(() => assertSelectedFrameTimes(log([2]), [60, 180], rate)).toThrow(
      'FRAME_TIME_MISMATCH',
    );
    expect(() => assertSelectedFrameTimes(log([2, 6, 8]), [60, 180], rate)).toThrow(
      'FRAME_TIME_MISMATCH',
    );
    expect(() => assertSelectedFrameTimes('', [60], rate)).toThrow('FRAME_TIME_MISMATCH');
  });

  it('refuses audio, missing originals and oversized sheets without sending anything', async () => {
    const big = path.join(scratch, 'big.jpg');
    fs.writeFileSync(big, Buffer.alloc(MAX_SHEET_BYTES + 1));
    const manager = {
      ensureFrameSheet: () => Promise.resolve({ key: 'k', imagePath: big }),
      acquireLease: () => () => {},
    } as unknown as MediaProxyManager;
    const audio = asset({ aliasPath: 'media/music.wav', codec: 'aac', width: 0, height: 0 });

    await expect(
      getContactSheet(project([audio]), { assetId: 'asset-a' }, manager, present),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_MUTATION' });
    await expect(
      getContactSheet(project([asset({})]), { assetId: 'asset-a' }, manager, () => false),
    ).rejects.toMatchObject({ code: 'MISSING_ASSET' });
    await expect(getContactSheet(project([asset({})]), {}, manager, present)).rejects.toMatchObject(
      { code: 'MISSING_ASSET' },
    );
    await expect(
      getContactSheet(project([asset({})]), { assetId: 'asset-a' }, manager, present),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_MUTATION', statusCode: 413 });
  });
});

describe.skipIf(!hasFfmpeg())('contact sheets from real synthetic media', () => {
  let fixtures: string;
  let scratch: string;
  const cacheDirs: string[] = [];
  const ffmpeg = (args: string[]) =>
    execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'ignore' });
  const clip = (source: string, out: string) =>
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      `${source}=size=320x180:rate=30:duration=10`,
      '-pix_fmt',
      'yuv420p',
      out,
    ]);

  // Encode the small synthetic originals once; each project gets its own copies.
  beforeAll(() => {
    fixtures = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-media-context-fixtures-'));
    clip('testsrc2', path.join(fixtures, 'clip.mp4'));
    clip('testsrc', path.join(fixtures, 'other.mp4'));
    ffmpeg(['-f', 'lavfi', '-i', 'sine=d=1', path.join(fixtures, 'music.wav')]);
    // Timing fixtures: variable frame rate, audio outlasting video, and a real 1 fps video.
    const tiny = 'testsrc2=size=160x90:rate=30:duration=4';
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      tiny,
      '-vf',
      "setpts='if(lt(N,60),N,60+(N-60)*3)/(30*TB)'",
      '-fps_mode',
      'vfr',
      '-pix_fmt',
      'yuv420p',
      path.join(fixtures, 'vfr.mp4'),
    ]);
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      tiny,
      '-f',
      'lavfi',
      '-i',
      'sine=d=8',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      path.join(fixtures, 'long-audio.mp4'),
    ]);
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x90:rate=1:duration=8',
      '-pix_fmt',
      'yuv420p',
      path.join(fixtures, 'one-fps.mp4'),
    ]);
    // Near-constant rate: one frame dropped with original timestamps kept (avg 239/8 vs 30 fps,
    // inside the 2% screen), so later frame indices no longer equal their times.
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x90:rate=30:duration=8',
      '-vf',
      "select='not(eq(n\\,45))'",
      '-fps_mode',
      'passthrough',
      '-pix_fmt',
      'yuv420p',
      path.join(fixtures, 'dropped-frame.mp4'),
    ]);
  });
  afterAll(() => {
    fs.rmSync(fixtures, { recursive: true, force: true });
  });
  beforeEach(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-media-context-'));
  });
  afterEach(() => {
    fs.rmSync(scratch, { recursive: true, force: true });
    for (const dir of cacheDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  const makeProject = (name: string) => {
    const mediaDir = path.join(scratch, `${name}-media`);
    fs.mkdirSync(mediaDir);
    fs.copyFileSync(path.join(fixtures, 'clip.mp4'), path.join(mediaDir, 'a_clip.mp4'));
    fs.copyFileSync(path.join(fixtures, 'music.wav'), path.join(mediaDir, 'b_music.wav'));
    const created = createProjectFromMedia({
      projectDir: path.join(scratch, `${name}.kator`),
      mediaDir,
      stateDir: path.join(scratch, 'state'),
    });
    cacheDirs.push(path.join(os.tmpdir(), 'kator-derived-cache', created.metadata.projectId));
    return created;
  };

  const sheetsIn = (dir: string) =>
    fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((n) => n.startsWith('kator-sheet-') && n.endsWith('.jpg'))
      : [];

  it('returns a cached labeled sheet through the scoped tool router and keeps originals intact', async () => {
    const { manager, metadata } = makeProject('one');
    try {
      const video = metadata.assets.find((a) => a.aliasPath.endsWith('a_clip.mp4'))!;
      const original = sha256FileContents(video.locator);
      const router = new ScopedProjectToolRouter(manager);
      const run = (toolName: string, args: Record<string, unknown>) =>
        router.execute({ sessionId: 'sess-1', toolName, args });

      const shots = (await run('find_shots', {})).result as Shots;
      const candidates = shots.assets.find((a) => a.assetId === video.assetId)!.candidates;
      expect(candidates).toHaveLength(3);
      expect(shots.assets.find((a) => a.assetId !== video.assetId)).toMatchObject({
        kind: 'audio',
      });

      const { legend, image } = (await run('get_contact_sheet', { assetId: video.assetId }))
        .result as Awaited<ReturnType<typeof getContactSheet>>;
      expect(image.mimeType).toBe('image/jpeg');
      const bytes = Buffer.from(image.base64, 'base64');
      expect(bytes.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
      expect(bytes.length).toBeLessThanOrEqual(MAX_SHEET_BYTES);
      expect(legend).toMatchObject({ grid: { cols: 3, rows: 1, tileWidth: 256, tileHeight: 144 } });
      const tiles = legend['tiles'] as { shotId: string; cell: number }[];
      expect(tiles.map((t) => t.shotId)).toEqual(candidates.map((c) => c.shotId));
      expect(JSON.stringify(legend)).not.toContain(video.locator);

      const sheetFile = path.join(scratch, 'sheet.jpg');
      fs.writeFileSync(sheetFile, bytes);
      expect(
        execFileSync('ffprobe', [
          '-v',
          'error',
          '-show_entries',
          'stream=width,height',
          '-of',
          'csv=p=0',
          sheetFile,
        ])
          .toString()
          .trim(),
      ).toBe('768,144');

      // Served from the cache the second time: same single file, unchanged.
      const cacheDir = cacheDirs.at(-1)!;
      const [cached] = sheetsIn(cacheDir);
      const mtime = fs.statSync(path.join(cacheDir, cached!)).mtimeMs;
      const again = (await run('get_contact_sheet', { assetId: video.assetId })).result as {
        image: { base64: string };
      };
      expect(again.image.base64).toBe(image.base64);
      expect(sheetsIn(cacheDir)).toEqual([cached]);
      expect(fs.statSync(path.join(cacheDir, cached!)).mtimeMs).toBe(mtime);

      await expect(run('get_contact_sheet', { assetId: 'asset-elsewhere' })).rejects.toMatchObject({
        code: 'MISSING_ASSET',
      });
      expect(sha256FileContents(video.locator)).toBe(original);
    } finally {
      manager.close();
    }
    // Real FFmpeg work; generous under a loaded parallel run.
  }, 30_000);

  it('invalidates by fingerprint, refuses changed or missing originals and isolates projects', async () => {
    const one = makeProject('one');
    const two = makeProject('two');
    try {
      const video = one.metadata.assets.find((a) => a.aliasPath.endsWith('a_clip.mp4'))!;
      const media = projectMediaManager(one.manager, one.metadata.projectId);
      expect(projectMediaManager(one.manager, one.metadata.projectId)).toBe(media);
      expect(projectMediaManager(two.manager, two.metadata.projectId)).not.toBe(media);
      const cacheOne = cacheDirs[0]!;
      const cacheTwo = cacheDirs[1]!;

      // Content changed on disk before any sheet exists: refused, nothing published.
      const saved = path.join(scratch, 'saved.mp4');
      fs.copyFileSync(video.locator, saved);
      fs.copyFileSync(path.join(fixtures, 'other.mp4'), video.locator);
      await expect(
        getContactSheet(one.metadata, { assetId: video.assetId }, media),
      ).rejects.toMatchObject({ code: 'ASSET_FINGERPRINT_MISMATCH' });
      expect(sheetsIn(cacheOne)).toEqual([]);

      // A re-import with the new fingerprint gets its own sheet and its own shot ids.
      const reimported = {
        ...one.metadata,
        assets: one.metadata.assets.map((a) =>
          a.assetId === video.assetId ? { ...a, sha256: sha256FileContents(video.locator) } : a,
        ),
      };
      const fresh = await getContactSheet(reimported, { assetId: video.assetId }, media);
      fs.copyFileSync(saved, video.locator);
      const restored = await getContactSheet(one.metadata, { assetId: video.assetId }, media);
      expect(sheetsIn(cacheOne)).toHaveLength(2);
      expect(fresh.image.base64).not.toBe(restored.image.base64);
      expect((fresh.legend['tiles'] as { shotId: string }[])[0]!.shotId).not.toBe(
        (restored.legend['tiles'] as { shotId: string }[])[0]!.shotId,
      );
      // Project two's cache is untouched by project one's work.
      expect(sheetsIn(cacheTwo)).toEqual([]);

      // Missing original.
      fs.rmSync(video.locator);
      expect(findShots(one.metadata, { assetId: video.assetId }).assets[0]).toMatchObject({
        available: false,
        candidates: [],
      });
      await expect(
        getContactSheet(one.metadata, { assetId: video.assetId }, media),
      ).rejects.toMatchObject({ code: 'MISSING_ASSET' });
    } finally {
      one.manager.close();
      two.manager.close();
    }
  }, 30_000);

  it('refuses sheets whose frames cannot match their times, and samples 1 fps video normally', async () => {
    const mediaDir = path.join(scratch, 'timing-media');
    fs.mkdirSync(mediaDir);
    for (const name of ['vfr.mp4', 'long-audio.mp4', 'one-fps.mp4', 'dropped-frame.mp4']) {
      fs.copyFileSync(path.join(fixtures, name), path.join(mediaDir, name));
    }
    const { manager, metadata } = createProjectFromMedia({
      projectDir: path.join(scratch, 'timing.kator'),
      mediaDir,
      stateDir: path.join(scratch, 'state'),
    });
    const cacheDir = path.join(os.tmpdir(), 'kator-derived-cache', metadata.projectId);
    cacheDirs.push(cacheDir);
    try {
      const media = projectMediaManager(manager, metadata.projectId);
      const byName = (name: string) => metadata.assets.find((a) => a.aliasPath.endsWith(name))!;

      // Variable frame rate, and a container (8 s of audio) longer than its 4 s video stream:
      // the middle frame of the last candidate does not exist.
      for (const name of ['vfr.mp4', 'long-audio.mp4']) {
        expect(
          findShots(metadata, { assetId: byName(name).assetId }).assets[0]!.candidates.length,
        ).toBeGreaterThan(0);
        await expect(
          getContactSheet(metadata, { assetId: byName(name).assetId }, media),
        ).rejects.toMatchObject({ code: 'INVALID_TIME_BASE' });
      }
      // A dropped frame passes the cheap timing screen, but the decoded timestamps of the
      // selected frames do not match the legend, so the sheet is refused.
      const dropped = byName('dropped-frame.mp4');
      expect(dropped.duration).toMatchObject({ rateNumerator: 239, rateDenominator: 8 });
      await expect(assertSupportedSourceTiming(dropped.locator)).resolves.toMatchObject({
        fps: 239 / 8,
      });
      // A sheet cached under the previous, unverified version is never reused.
      const frames = [59, 179];
      const v1Key = buildDerivedCacheKey({
        fingerprint: dropped.sha256,
        profile: `frames-256x144-2x1-${frames.join('.')}-r239/8`,
        algorithmVersion: CONTACT_SHEET_ALGORITHM_VERSION,
      });
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(path.join(cacheDir, `kator-sheet-${v1Key}.jpg`), 'stale unverified sheet');
      const candidates = findShots(metadata, { assetId: dropped.assetId }).assets[0]!.candidates;
      expect(candidates.map((c) => c.frameSeconds)).toEqual(
        frames.map((n) => Math.round((n * 8000) / 239) / 1000),
      );
      await expect(
        getContactSheet(metadata, { assetId: dropped.assetId }, media),
      ).rejects.toMatchObject({ code: 'INVALID_TIME_BASE' });
      expect(sheetsIn(cacheDir)).toEqual([`kator-sheet-${v1Key}.jpg`]);
      fs.rmSync(path.join(cacheDir, `kator-sheet-${v1Key}.jpg`));

      // A registered rate that differs from the stream's is refused too.
      const oneFps = byName('one-fps.mp4');
      const wrongRate = {
        ...metadata,
        assets: metadata.assets.map((a) =>
          a === oneFps
            ? { ...a, duration: { ticks: '16', rateNumerator: 2, rateDenominator: 1 } }
            : a,
        ),
      };
      await expect(
        getContactSheet(wrongRate, { assetId: oneFps.assetId }, media),
      ).rejects.toMatchObject({ code: 'INVALID_TIME_BASE' });
      expect(sheetsIn(cacheDir)).toEqual([]);

      // 1 fps video shares the still timebase but gets one tile per 4 s candidate.
      expect(oneFps.duration).toMatchObject({ ticks: '8', rateNumerator: 1, rateDenominator: 1 });
      const sheet = await getContactSheet(metadata, { assetId: oneFps.assetId }, media);
      expect(sheet.legend).toMatchObject({ grid: { cols: 2, rows: 1 } });
      expect(
        (sheet.legend['tiles'] as { frameSeconds: number }[]).map((t) => t.frameSeconds),
      ).toEqual([2, 6]);
      expect(sheetsIn(cacheDir)).toHaveLength(1);
    } finally {
      manager.close();
    }
  }, 30_000);
});
