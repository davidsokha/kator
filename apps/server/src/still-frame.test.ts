import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MediaAssetRecord, ProjectMetadata } from '@kator/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SessionManager } from './agent/session-manager.js';
import { MockProviderAdapter } from './agent/mock-adapter.js';
import {
  createDefaultServerConfig,
  startLocalServer,
  type LocalServerHandle,
  type ProjectManager,
} from './index.js';
import { buildCompositionFfmpegArgs, buildCompositionRenderPlan } from './media-export.js';
import { probeFileForImport, sha256FileContents } from './media-import.js';
import { ProjectLibrary } from './project-library.js';
import { saveStillFrame } from './still-frame.js';

const TOKEN = 'test-token-for-still-frames-0123456789abcdef';
let root: string;

const ffmpeg = (...args: string[]) =>
  execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...args]);
/** One flat grey per frame, 6 levels apart, so a frame can be told from its neighbours. */
function greys(name: string, rate: number, output: string[] = []): string {
  const file = path.join(root, name);
  const source = `color=black:s=320x180:r=${String(rate)}:d=1,format=gray,geq=lum=40+6*N`;
  ffmpeg(
    ...['-f', 'lavfi', '-i', source, '-pix_fmt', 'yuv420p', '-c:v', 'libx264'],
    ...output,
    file,
  );
  return file;
}
const mean = (file: string, format: string, from = 0) =>
  [
    ...ffmpeg(
      ...['-ss', String(from), '-i', file, '-frames:v', '1'],
      ...['-vf', 'scale=1:1:flags=area', '-pix_fmt', format, '-f', 'rawvideo', '-'],
    ),
  ].slice(0, 3);
async function assetOf(file: string, assetId = 'v'): Promise<MediaAssetRecord> {
  const probed = await probeFileForImport(file);
  return { ...probed!.record, assetId, aliasPath: `assets/originals/${path.basename(file)}` };
}

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kator-still-')));
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('saveStillFrame', () => {
  it.each([
    ['the first frame', 0, 0],
    ['a frame whose time was rounded down', 0.0666, 2],
    ['a frame whose time was rounded up', 0.334, 10],
    ['the frame still on screen between two', 0.35, 10],
    ['the last frame', 29 / 30, 29],
    ['the last frame when asked for the end', 1, 29],
  ])('takes %s', async (_name, atSeconds, frame) => {
    const file = greys('greys.mp4', 30);
    const before = sha256FileContents(file);
    const still = await saveStillFrame({
      asset: await assetOf(file),
      atSeconds,
      runtimeDir: path.join(root, 'runtime'),
    });
    const [grey] = mean(still, 'gray');
    expect(Math.round((grey! * 219) / 255 + 16 - 40) / 6).toBeCloseTo(frame, 0);
    expect(sha256FileContents(file)).toBe(before);
  });

  it('keeps one copy, turned the way the video is shown', async () => {
    const upright = path.join(root, 'phone.mp4');
    ffmpeg('-display_rotation', '90', '-i', greys('flat.mp4', 10), '-c', 'copy', upright);
    const asset = await assetOf(upright);
    expect([asset.width, asset.height]).toEqual([180, 320]);
    const runtimeDir = path.join(root, 'phone');
    const take = () => saveStillFrame({ asset, atSeconds: 0.5, runtimeDir });
    const still = await take();
    expect(await take()).toBe(still);
    expect(fs.readdirSync(path.join(runtimeDir, 'still-frames'))).toHaveLength(1);
    expect((await probeFileForImport(still))?.record).toMatchObject({ width: 180, height: 320 });
  });
});

describe('a freeze frame in an export', () => {
  it.each([
    ['HD video', '1280x720', 'bt709', ['-colorspace', 'bt709']],
    ['HD video that does not say how it stores colour', '1280x720', 'bt709', []],
    ['small video', '640x360', 'bt601', ['-colorspace', 'smpte170m']],
  ])('has the colours of the %s around it', async (_name, size, matrix, tags) => {
    const file = path.join(root, `${size}-${String(tags.length)}.mp4`);
    ffmpeg(
      ...['-f', 'lavfi', '-i', `color=0xC04030:s=${size}:r=30:d=1,format=gbrp`],
      '-vf',
      `scale=out_color_matrix=${matrix}:out_range=tv,format=yuv420p${tags.length ? '' : ',setparams=colorspace=unknown'}`,
      ...[...tags, '-c:v', 'libx264', '-crf', '8', file],
    );
    const video = await assetOf(file);
    const still = await saveStillFrame({
      asset: video,
      atSeconds: 0.5,
      runtimeDir: path.join(root, 'colour'),
    });
    // The picture itself has the real colour, which is what the preview shows.
    mean(still, 'rgb24').forEach((value, i) =>
      expect(Math.abs(value - [0xc0, 0x40, 0x30][i]!)).toBeLessThan(6),
    );
    const picture = await assetOf(still, 'still');
    const [width, height] = size.split('x');
    const html = `<!doctype html><html><head><meta name="viewport" content="width=${width}, height=${height}"></head><body>
<section id="v1"><video id="a" src="${video.aliasPath}#t=0,0.5" at="0"></video><img id="b" src="${picture.aliasPath}#t=0,1" at="0.5"></section></body></html>`;
    const metadata = {
      schemaVersion: 1,
      projectId: 'p',
      name: 'Test',
      defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
      activeRevision: 'rev',
      locks: [],
      assets: [video, picture],
    } as unknown as ProjectMetadata;
    const out = path.join(root, `out-${path.basename(file)}`);
    const plan = await buildCompositionRenderPlan(html, metadata);
    execFileSync('ffmpeg', buildCompositionFfmpegArgs(plan, out, { videoEncoder: 'libx264' }), {
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    const [playing, frozen] = [mean(out, 'yuv444p', 0.2), mean(out, 'yuv444p', 1)];
    const footage = mean(file, 'yuv444p');
    playing.forEach((value, i) => expect(Math.abs(value - footage[i]!)).toBeLessThan(3));
    frozen.forEach((value, i) => expect(Math.abs(value - playing[i]!)).toBeLessThan(3));
  });
});

describe('POST /api/projects/:id/still-frame', () => {
  it('adds the frame to the media, revision-checked, and leaves the timeline alone', async () => {
    const library = new ProjectLibrary({
      stateDir: path.join(root, 'state'),
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    const handle: LocalServerHandle = await startLocalServer(
      createDefaultServerConfig(0, TOKEN),
      undefined,
      {
        library,
        createSessionManager: (manager: ProjectManager) =>
          new SessionManager(manager, { adapters: [new MockProviderAdapter()] }),
      },
    );
    try {
      const post = async (url: string, body: unknown, token = TOKEN) => {
        const res = await fetch(`${handle.url}${url}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return { status: res.status, body: (await res.json()) as any };
      };
      const created = await post('/api/library/create', { name: 'F', width: 320, height: 180 });
      const base = `/api/projects/${String(created.body.projectId)}`;
      const imported = await post(`${base}/media`, {
        requestId: 'i',
        baseRevision: 'rev-0001',
        paths: [greys('talk.mp4', 30)],
      });
      const revision = imported.body.result.metadata.activeRevision as string;
      const request = {
        requestId: 's',
        baseRevision: revision,
        assetId: 'asset-01',
        atSeconds: 0.5,
      };
      const url = `${base}/still-frame`;

      expect((await post(url, { ...request, baseRevision: 'rev-0001' })).status).toBe(409);
      expect((await post(url, { ...request, assetId: 'asset-09' })).status).toBe(404);
      expect((await post(url, { ...request, atSeconds: -1 })).status).toBe(400);
      expect((await post(url, request, 'wrong')).status).toBe(401);

      const taken = await post(url, request);
      expect(taken.status).toBe(200);
      expect(taken.body.importedIds).toEqual(['asset-02']);
      const { metadata, document } = taken.body.result;
      expect(metadata.assets[1]).toMatchObject({
        aliasPath: 'assets/originals/talk 00-00-50.png',
        codec: 'png',
        width: 320,
        height: 180,
      });
      expect(document.tracks.flatMap((track: { clips: unknown[] }) => track.clips)).toEqual([]);

      // The same frame again reuses the picture, and a picture has no frames of its own.
      const now = { ...request, baseRevision: metadata.activeRevision as string };
      expect((await post(url, now)).body).toMatchObject({
        result: null,
        existingIds: ['asset-02'],
      });
      expect((await post(url, { ...now, assetId: 'asset-02' })).status).toBe(400);
    } finally {
      await handle.close();
      handle.currentRuntime()?.projectManager.close();
    }
  });
});
