import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import type { ProjectMetadata } from '@kator/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SessionManager } from './agent/session-manager.js';
import { MockProviderAdapter } from './agent/mock-adapter.js';
import {
  createDefaultServerConfig,
  startLocalServer,
  type LocalServerHandle,
  type ProjectManager,
} from './index.js';
import { receiveUpload, uploadFileName } from './media-upload.js';
import { ProjectLibrary } from './project-library.js';

const TOKEN = 'test-token-for-media-upload-0123456789abcdef';
let root: string;
let video: Buffer;
let handle: LocalServerHandle;

function fakeRequest(chunks: readonly (Buffer | Error)[], length: number): IncomingMessage {
  const stream = Readable.from(
    (async function* () {
      for (const chunk of chunks) {
        if (chunk instanceof Error) throw chunk;
        yield chunk;
      }
    })(),
  ) as unknown as IncomingMessage;
  Object.assign(stream, { headers: { 'content-length': String(length) } });
  return stream;
}

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kator-upload-')));
  const file = path.join(root, 'source.mp4');
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=d=1:s=160x120:r=25',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    file,
  ]);
  video = fs.readFileSync(file);
  fs.mkdirSync(path.join(root, 'roots'));
  const library = new ProjectLibrary({
    stateDir: path.join(root, 'state'),
    projectsDir: path.join(root, 'projects'),
    roots: [path.join(root, 'roots')],
  });
  handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
    library,
    createSessionManager: (manager: ProjectManager) =>
      new SessionManager(manager, { adapters: [new MockProviderAdapter()] }),
  });
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await handle.close();
  handle.currentRuntime()?.projectManager.close();
  // Windows can hold the SQLite file briefly after close.
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('upload names', () => {
  it('keeps a safe base name and refuses types that cannot be imported', () => {
    expect(uploadFileName('C:\\Users\\me\\Clip 1.MP4')).toBe('Clip 1.mp4');
    expect(uploadFileName('../../evil/ok.mov')).toBe('ok.mov');
    expect(uploadFileName('a<b>:c"|?*.wav')).toBe('abc.wav');
    expect(uploadFileName('ភាគ ១.mp4')).toBe('ភាគ ១.mp4');
    expect(uploadFileName('con.mp4')).toBe('media.mp4');
    expect(uploadFileName('.mp4')).toBeNull();
    expect(uploadFileName('notes.txt')).toBeNull();
    expect(uploadFileName('archive.mp4.exe')).toBeNull();
  });
});

describe('receiveUpload', () => {
  it('stores one read-only copy by content and never keeps a partial upload', async () => {
    const uploadsDir = path.join(root, 'unit-uploads');
    const data = Buffer.from('0123456789');
    const sha = createHash('sha256').update(data).digest('hex');
    const first = await receiveUpload(fakeRequest([data.subarray(0, 4), data.subarray(4)], 10), {
      uploadsDir,
      name: 'a.mp4',
    });
    expect(first).toBe(path.join(uploadsDir, sha, 'a.mp4'));
    expect(fs.readFileSync(first)).toEqual(data);
    expect(() => fs.writeFileSync(first, 'x')).toThrow();
    // Same content under another name is stored once.
    const again = await receiveUpload(fakeRequest([data], 10), { uploadsDir, name: 'b.mp4' });
    expect(again).toBe(first);

    // Short, long and broken bodies leave nothing behind.
    for (const req of [
      fakeRequest([data.subarray(0, 5)], 10),
      fakeRequest([data, data], 10),
      fakeRequest([data.subarray(0, 3), new Error('reset')], 10),
    ]) {
      await expect(receiveUpload(req, { uploadsDir, name: 'c.mp4' })).rejects.toMatchObject({
        code: 'UNSUPPORTED_MUTATION',
      });
    }
    expect(fs.readdirSync(path.join(uploadsDir, '.incoming'))).toEqual([]);
    expect(fs.readdirSync(uploadsDir).sort()).toEqual(['.incoming', sha]);

    await expect(
      receiveUpload(fakeRequest([data], 10), { uploadsDir, name: 'x.txt' }),
    ).rejects.toMatchObject({ statusCode: 415 });
    await expect(
      receiveUpload(fakeRequest([], 0), { uploadsDir, name: 'x.mp4' }),
    ).rejects.toMatchObject({ statusCode: 411 });
    await expect(
      receiveUpload(fakeRequest([], 64 * 1024 ** 3), { uploadsDir, name: 'x.mp4' }),
    ).rejects.toMatchObject({ statusCode: 413 });
  });
});

describe('POST /api/projects/:id/media-upload', () => {
  it('imports an uploaded copy from outside the project, revision-checked', async () => {
    vi.stubEnv('KATOR_STATE_DIR', path.join(root, 'state'));
    const created = await fetch(`${handle.url}/api/library/create`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Upload test', width: 1920, height: 1080 }),
    });
    expect(created.status).toBe(200);
    const { projectId } = (await created.json()) as { projectId: string };
    const upload = (
      query: Record<string, string>,
      body: Buffer,
      type = 'application/octet-stream',
    ) =>
      fetch(
        `${handle.url}/api/projects/${projectId}/media-upload?${new URLSearchParams(query).toString()}`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${TOKEN}`, 'content-type': type },
          body: new Uint8Array(body),
        },
      );

    expect(
      (await upload({ requestId: 'up-0', name: 'clip.mp4', baseRevision: 'rev-9999' }, video))
        .status,
    ).toBe(409);
    expect(
      (
        await upload(
          { requestId: 'up-0', name: 'clip.mp4', baseRevision: 'rev-0001' },
          video,
          'application/json',
        )
      ).status,
    ).toBe(415);

    const response = await upload(
      { requestId: 'up-1', name: 'My clip.mp4', baseRevision: 'rev-0001' },
      video,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      importedIds: string[];
      unreadable: string[];
      result: { metadata: ProjectMetadata };
    };
    expect(body.importedIds).toEqual(['asset-01']);
    expect(body.unreadable).toEqual([]);
    const asset = body.result.metadata.assets[0]!;
    const sha = createHash('sha256').update(video).digest('hex');
    expect(asset.locator).toBe(path.join(root, 'state', 'uploads', sha, 'My clip.mp4'));
    expect(asset.sha256).toBe(sha);
    // Nothing was written inside the project folder.
    const projectFiles = fs.readdirSync(path.join(root, 'projects'), { recursive: true });
    expect(projectFiles.some((f) => String(f).endsWith('.mp4'))).toBe(false);

    const again = await upload(
      { requestId: 'up-2', name: 'renamed.mp4', baseRevision: body.result.metadata.activeRevision },
      video,
    );
    expect(await again.json()).toMatchObject({ result: null, existingIds: ['asset-01'] });

    // The project uses the copy, so it is listed as used and cannot be removed.
    const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
    const listed = await fetch(`${handle.url}/api/uploads`, { headers });
    expect(await listed.json()).toMatchObject({
      totalBytes: video.length,
      uploads: [{ id: sha, name: 'My clip.mp4', usedBy: ['Upload test'] }],
    });
    const remove = (body: unknown, auth = headers) =>
      fetch(`${handle.url}/api/uploads/remove`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify(body),
      });
    expect((await remove({ ids: [sha] })).status).toBe(409);
    expect((await remove({ ids: 'all' })).status).toBe(400);
    expect((await remove({ ids: [sha] }, { ...headers, authorization: '' })).status).toBe(401);
    expect(fs.existsSync(asset.locator)).toBe(true);
    const usage = fs.readFileSync(path.join(root, 'state', 'uploads', 'usage.json'), 'utf8');
    expect(JSON.parse(usage)).toMatchObject({ uploads: { [sha]: [{ name: 'Upload test' }] } });

    const unauthorized = await fetch(`${handle.url}/api/projects/${projectId}/media-upload`, {
      method: 'POST',
      body: new Uint8Array(video),
    });
    expect(unauthorized.status).toBe(401);
  });
});
