import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EditCommand, ProjectMetadata } from '@kator/contracts';
import { DEFAULT_CAPTION_STYLE, createRationalTime } from '@kator/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SessionManager } from './agent/session-manager.js';
import { MockProviderAdapter } from './agent/mock-adapter.js';
import { buildCaptionAss, layoutCaption } from './captions/caption-render.js';
import {
  createDefaultServerConfig,
  startLocalServer,
  type LocalServerHandle,
  type ProjectManager,
} from './index.js';
import { MediaProxyManager } from './media-proxy.js';
import { ProjectLibrary, listFolder } from './project-library.js';

const TOKEN = 'test-token-for-reel-workflow-0123456789abcdef';
const CAPTION = 'ខ្ញុំស្រឡាញ់អ្នកខ្លាំងណាស់ EP 12';

let root: string;
let media: string;
let handle: LocalServerHandle;

/** Awkward to quote on every system; Windows does not allow `"` in a name. */
const EPISODE =
  process.platform === 'win32' ? "Episode 1 & 'pilot'.mp4" : 'Episode 1 & "pilot".mp4';

function ffmpeg(args: readonly string[]): Buffer {
  return execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...args], {
    maxBuffer: 64 * 1024 * 1024,
  });
}

async function api<T>(route: string, body?: unknown): Promise<{ status: number; body: T }> {
  const response = await fetch(`${handle.url}${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as T };
}

/** One decoded RGB frame of a video. */
function frameAt(file: string, seconds: number, width: number, height: number) {
  const raw = ffmpeg([
    '-ss',
    String(seconds),
    '-i',
    file,
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-',
  ]);
  expect(raw.length).toBe(width * height * 3);
  return (x: number, y: number) => {
    const at = (Math.round(y) * width + Math.round(x)) * 3;
    return [raw[at]!, raw[at + 1]!, raw[at + 2]!] as const;
  };
}

/** Mean volume in dB of part of a file. */
function meanVolume(file: string, start: number, duration: number): number {
  const run = spawnSync(
    'ffmpeg',
    [
      '-nostdin',
      '-ss',
      String(start),
      '-t',
      String(duration),
      '-i',
      file,
      '-vn',
      '-af',
      'volumedetect',
      '-f',
      'null',
      '-',
    ],
    { encoding: 'utf8' },
  );
  return Number(/mean_volume: (-?[\d.]+) dB/.exec(run.stderr)![1]);
}

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kator-reel-')));
  media = path.join(root, 'media');
  fs.mkdirSync(path.join(media, 'music'), { recursive: true });
  // Landscape "episode": left half red, right half blue, white subtitle bar near the bottom.
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=640x360:r=25:d=4',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=4:sample_rate=48000',
    '-vf',
    'drawbox=x=320:y=0:w=320:h=360:color=blue:t=fill,drawbox=x=160:y=300:w=320:h=30:color=white:t=fill',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    path.join(media, EPISODE),
  ]);
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=48000:cl=mono',
    '-t',
    '2',
    path.join(media, 'music', 'voice.wav'),
  ]);
  fs.writeFileSync(path.join(media, 'notes.txt'), 'not media');
  fs.writeFileSync(path.join(media, 'broken.mp4'), 'not a video');

  const library = new ProjectLibrary({
    stateDir: path.join(root, 'state'),
    projectsDir: path.join(root, 'projects'),
    roots: [root],
  });
  handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
    library,
    createSessionManager: (manager: ProjectManager) =>
      new SessionManager(manager, { adapters: [new MockProviderAdapter()] }),
  });
});

afterAll(async () => {
  await handle.close();
  handle.currentRuntime()?.projectManager.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('caption renderer', () => {
  it('renders for a second caller when the first caller cancels the same caption', async () => {
    const manager = new MediaProxyManager({ cacheDir: path.join(root, 'caption-retry-cache') });
    const input = { text: CAPTION, style: DEFAULT_CAPTION_STYLE, width: 540, height: 960 };
    const controller = new AbortController();
    const cancelled = manager.ensureCaptionRaster({ ...input, signal: controller.signal });
    const stillWanted = manager.ensureCaptionRaster(input);
    controller.abort();

    await expect(cancelled).rejects.toThrow(/aborted/i);
    const { imagePath } = await stillWanted;
    expect(fs.readFileSync(imagePath).subarray(1, 4).toString()).toBe('PNG');
  });

  it('draws Khmer and Latin with their own pinned font and never breaks a word', () => {
    const stage = { width: 1080, height: 1920 };
    const long = 'ខ្ញុំស្រឡាញ់អ្នកខ្លាំងណាស់ហើយខ្ញុំនឹងមិនភ្លេចអ្នកទេនៅក្នុងជីវិតនេះ';
    const layout = layoutCaption(long, DEFAULT_CAPTION_STYLE, stage);
    expect(layout.lines.length).toBeGreaterThan(1);
    expect(layout.lines.join('')).toBe(long);
    const words = new Set<number>();
    for (const s of new Intl.Segmenter('km', { granularity: 'word' }).segment(long)) {
      words.add(s.index);
    }
    let at = 0;
    for (const line of layout.lines) {
      expect(words.has(at)).toBe(true);
      at += line.length;
    }
    const ass = buildCaptionAss({
      cues: [{ clipId: 'c', startMs: 1000, endMs: 2000, text: 'សួស្តី EP' }],
      style: DEFAULT_CAPTION_STYLE,
      ...stage,
      fps: 25,
    });
    expect(ass).toMatch(/\\fnNoto Sans Khmer\\fs\d+}សួស្តី {\\b0\\fnInter SemiBold\\fs\d+}EP/);
    expect(ass).toContain('0:00:01.00,0:00:02.00');
  });
});

describe('media browsing', () => {
  it('lists folders and media only, inside the allowed folders', () => {
    const listing = listFolder(media, [root]);
    expect(listing.entries.map((e) => e.name)).toEqual(['music', 'broken.mp4', EPISODE]);
    expect(() => listFolder(os.tmpdir(), [root])).toThrow(/can only browse/);
    fs.symlinkSync(os.tmpdir(), path.join(media, 'escape'), 'junction');
    expect(() => listFolder(path.join(media, 'escape'), [root])).toThrow(/can only browse/);
    fs.unlinkSync(path.join(media, 'escape'));
  });

  it('refuses requests without the capability token', async () => {
    const response = await fetch(`${handle.url}/api/library/files`);
    expect(response.status).toBe(401);
  });
});

describe('short drama to Reel, through the server only', () => {
  it('creates, imports, reframes, masks, captions, ducks and exports', async () => {
    const created = await api<{ projectId: string }>('/api/library/create', {
      name: 'ភាគ ១: Love/Hate',
      width: 540,
      height: 960,
    });
    expect(created.status).toBe(200);
    const projectId = created.body.projectId;
    const base = `/api/projects/${projectId}`;
    expect(fs.readdirSync(path.join(root, 'projects'))).toEqual(['ភាគ ១- Love-Hate']);

    const episode = path.join(media, EPISODE);
    const before = fs.readFileSync(episode);
    const voice = path.join(media, 'music', 'voice.wav');
    const imported = await api<{
      result: { metadata: ProjectMetadata };
      importedIds: string[];
      unreadable: string[];
    }>(`${base}/media`, {
      requestId: 'import-1',
      baseRevision: 'rev-0001',
      paths: [episode, voice, path.join(media, 'broken.mp4')],
    });
    expect(imported.status).toBe(200);
    expect(imported.body.importedIds).toEqual(['asset-01', 'asset-02']);
    expect(imported.body.unreadable).toEqual(['broken.mp4']);
    const { metadata } = imported.body.result;
    // The empty project takes the episode's frame rate, and the file is linked, not copied.
    expect(metadata.defaultTimebase).toEqual({ rateNumerator: 25, rateDenominator: 1 });
    expect(metadata.assets[0]!.locator).toBe(episode);

    const again = await api<{ result: null; existingIds: string[] }>(`${base}/media`, {
      requestId: 'import-2',
      baseRevision: metadata.activeRevision,
      paths: [episode],
    });
    expect(again.body).toMatchObject({ result: null, existingIds: ['asset-01'] });

    const t = (sec: number) => createRationalTime(Math.round(sec * 25), 25, 1);
    const commands: EditCommand[] = [
      {
        kind: 'insertClip',
        clipId: 'clip-01',
        mediaId: 'asset-01',
        trackId: 'v1',
        at: t(0),
        sourceIn: t(0),
        sourceOut: t(4),
      },
      {
        kind: 'insertClip',
        clipId: 'vo-01',
        mediaId: 'asset-02',
        trackId: 'a1',
        at: t(2),
        sourceIn: t(0),
        sourceOut: t(2),
      },
      // Fill 9:16 and pan right, so only the blue half is in frame.
      { kind: 'setFraming', clipId: 'clip-01', framing: { mode: 'fill', zoom: 1, x: -0.6, y: 0 } },
      {
        kind: 'setMasks',
        clipId: 'clip-01',
        masks: [{ x: 0.2, y: 0.8, width: 0.6, height: 0.15, mode: 'solid' }],
      },
      { kind: 'setClipAudio', clipId: 'vo-01', volume: 100, duckOthers: 10 },
      {
        kind: 'setCaptions',
        trackId: 't-captions',
        cues: [{ clipId: 'cap-01', startMs: 1000, endMs: 3000, text: CAPTION }],
        style: { ...DEFAULT_CAPTION_STYLE, bottom: 50, size: 8 },
      },
    ];
    const edited = await api<{ metadata: ProjectMetadata }>(`${base}/commands`, {
      projectId,
      baseRevision: metadata.activeRevision,
      requestId: 'edit-1',
      actor: 'human',
      commands,
    });
    expect(edited.status).toBe(200);

    const exported = async (body: Record<string, unknown>) => {
      const started = await api<{ jobId: string }>(`${base}/export`, {
        baseRevision: edited.body.metadata.activeRevision,
        ...body,
      });
      expect(started.status).toBe(202);
      for (;;) {
        const job = await api<{
          status: string;
          error?: string;
          outputPath?: string;
          downloadPath?: string;
        }>(`${base}/export/${started.body.jobId}`);
        if (job.body.status === 'running') {
          await new Promise((resolve) => setTimeout(resolve, 100));
          continue;
        }
        expect(job.body).toMatchObject({ status: 'completed' });
        return job.body as { outputPath: string; downloadPath: string };
      }
    };

    const full = await exported({ outputFilename: 'reel.mp4' });
    const customDir = path.join(root, 'custom-exports');
    fs.mkdirSync(customDir, { recursive: true });
    const custom = await exported({
      outputFilename: 'custom.mp4',
      outputDirectory: customDir,
    });
    expect(custom.outputPath).toBe(path.join(fs.realpathSync(customDir), 'custom.mp4'));
    expect(fs.existsSync(custom.outputPath)).toBe(true);
    const denied = await api<{ error?: string }>(`${base}/export`, {
      baseRevision: edited.body.metadata.activeRevision,
      outputFilename: 'outside.mp4',
      outputDirectory: path.join(os.tmpdir(), 'kator-outside-not-granted'),
    });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe('EXPORT_DIRECTORY_INVALID');
    const plain = frameAt(full.outputPath, 0.5, 540, 960);
    const captioned = frameAt(full.outputPath, 1.5, 540, 960);
    // Blue fills the height: no letterbox bars, and the red half is panned out.
    for (const y of [10, 480, 700]) {
      const [r, , b] = plain(270, y);
      expect(b).toBeGreaterThan(200);
      expect(r).toBeLessThan(40);
    }
    // The white burned-in subtitle (source y 300-330) is covered with black.
    expect(Math.max(...plain(60, (315 / 360) * 960))).toBeLessThan(30);

    // The exported caption matches the preview PNG pixel for pixel, within video compression.
    const png = await fetch(`${handle.url}${base}/captions/render`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        text: CAPTION,
        style: { ...DEFAULT_CAPTION_STYLE, bottom: 50, size: 8 },
        width: 540,
        height: 960,
      }),
    });
    expect(png.status).toBe(200);
    const pngPath = path.join(root, 'caption.png');
    fs.writeFileSync(pngPath, Buffer.from(await png.arrayBuffer()));
    const rgba = ffmpeg(['-i', pngPath, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
    let white = 0;
    let matching = 0;
    for (let y = 2; y < 958; y += 1) {
      for (let x = 2; x < 538; x += 1) {
        const at = (y * 540 + x) * 4;
        if (rgba[at + 3] !== 255 || rgba[at]! < 250) continue;
        white += 1;
        const [r, g] = captioned(x, y);
        if (r > 190 && g > 190) matching += 1;
        expect(plain(x, y)[0]).toBeLessThan(60);
      }
    }
    expect(white).toBeGreaterThan(1500);
    expect(matching / white).toBeGreaterThan(0.9);

    // The episode's sound drops to 10 % (-20 dB) under the silent voiceover.
    const loud = meanVolume(full.outputPath, 0.5, 1);
    const ducked = meanVolume(full.outputPath, 2.5, 1);
    expect(loud - ducked).toBeGreaterThan(18);
    expect(loud - ducked).toBeLessThan(22);

    // A range export is cut on exact frames and keeps the caption at the right time.
    const part = await exported({ range: { startSec: 1, endSec: 2 } });
    const probe = execFileSync(
      'ffprobe',
      ['-v', 'error', '-count_frames', '-select_streams', 'v', '-show_entries'].concat([
        'stream=nb_read_frames',
        '-of',
        'csv=p=0',
        part.outputPath,
      ]),
      { encoding: 'utf8' },
    );
    expect(Number.parseInt(probe, 10)).toBe(25);

    // The finished file is downloadable only with its own grant.
    const file = await fetch(`${handle.url}${full.downloadPath}&download=1`);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-disposition')).toContain('reel.mp4');
    expect((await file.arrayBuffer()).byteLength).toBe(fs.statSync(full.outputPath).size);
    expect((await fetch(`${handle.url}${base}/exports/x?grant=bad`)).status).toBe(401);

    expect(fs.readFileSync(episode).equals(before)).toBe(true);
  }, 60_000);

  it('switches projects and lists recent ones', async () => {
    const first = await api<{ projects: { name: string; path: string }[] }>('/api/library');
    expect(first.body.projects.map((p) => p.name)).toEqual(['ភាគ ១: Love/Hate']);
    const second = await api<{ projectId: string }>('/api/library/create', { name: 'Two' });
    const reopened = await api<{ projectId: string }>('/api/library/open', {
      path: first.body.projects[0]!.path,
    });
    expect(reopened.body.projectId).not.toBe(second.body.projectId);
    const snapshot = await api<{ metadata: ProjectMetadata }>(
      `/api/projects/${reopened.body.projectId}`,
    );
    expect(snapshot.body.metadata.assets).toHaveLength(2);
    expect((await api('/api/library/open', { path: os.tmpdir() })).status).toBe(403);

    // The home screen's picture of a project that is not the open one.
    const cover = (target: string) =>
      api<{ image: string }>(
        `/api/library/cover?${new URLSearchParams({ path: target }).toString()}`,
      );
    const listed = await cover(first.body.projects[0]!.path);
    expect(listed.body.image).toMatch(/^data:image\/jpeg;base64,/);
    // Only projects in the recent list are read.
    expect((await cover(root)).status).toBe(404);
  });
});
