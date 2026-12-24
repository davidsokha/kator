import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  startLocalServer,
} from './index.js';
import { projectMediaManager, setMediaCacheProfile } from './media-proxy.js';
import { readPreviewStorage } from './preview-storage.js';
import { ProjectLibrary } from './project-library.js';

let root: string;

beforeEach(() => {
  // Beside the package: the OS temp folder may be RAM-backed, where 2 GB is refused.
  root = fs.mkdtempSync(path.join(process.cwd(), '.kator-preview-storage-'));
});
afterEach(() => {
  setMediaCacheProfile(undefined);
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

it('saves the preview storage choice and refuses anything else', async () => {
  const stateDir = path.join(root, 'state');
  vi.stubEnv('KATOR_STATE_DIR', stateDir);
  vi.stubEnv('KATOR_MEDIA_CACHE_PROFILE', '');
  const token = createLoopbackCapabilityToken();
  const handle = await startLocalServer(createDefaultServerConfig(0, token, []), undefined, {
    library: new ProjectLibrary({ stateDir, projectsDir: path.join(root, 'projects'), roots: [] }),
    createSessionManager: () => {
      throw new Error('not used');
    },
  });
  try {
    const call = (body?: unknown, auth = `Bearer ${token}`) =>
      fetch(`${handle.url}/api/preview-storage`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: auth, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    expect(await (await call()).json()).toEqual({ size: 'standard' });
    expect((await call({ size: 'huge' })).status).toBe(400);
    expect((await call({ size: 'extended' }, '')).status).toBe(401);
    expect(readPreviewStorage(stateDir)).toBeUndefined();
    expect(await (await call({ size: 'extended' })).json()).toEqual({ size: 'extended' });
    expect(await (await call()).json()).toEqual({ size: 'extended' });
    expect(readPreviewStorage(stateDir)).toBe('extended');
  } finally {
    await handle.close();
  }
});

it('frees the larger storage again, touching only the previews Kator made', () => {
  const runtimeDir = path.join(root, 'runtime');
  const owner = () => ({ runtimeDir, projectDir: path.join(os.tmpdir(), 'elsewhere') });
  setMediaCacheProfile('extended');
  const large = projectMediaManager(owner(), 'preview-storage-test').cacheConfig;
  const dir = path.join(runtimeDir, 'derived', 'proxy');
  if (!large.fallbackReason) expect(large).toMatchObject({ profile: 'extended', cacheDir: dir });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'kator-proxy-old.mp4'), 'preview');
  fs.writeFileSync(path.join(dir, 'mine.mp4'), 'not a preview');
  setMediaCacheProfile('standard');
  const small = projectMediaManager(owner(), 'preview-storage-test').cacheConfig;
  expect(small.profile).toBe('standard');
  expect(fs.readdirSync(dir)).toEqual(['mine.mp4']);
  fs.rmSync(small.cacheDir, { recursive: true, force: true });
});
