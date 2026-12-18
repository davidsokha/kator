import { afterEach, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LOCAL_MODEL_INVENTORY } from '@kator/contracts';
import { LocalModelManager } from './local-models.js';
const roots: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function setup() {
  const modelsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-download-'));
  roots.push(modelsDir);
  const pkg = LOCAL_MODEL_INVENTORY.find((p) => p.id === 'whisper-large-v3-turbo')!;
  const manager = new LocalModelManager({
    modelsDir,
    inventory: [
      {
        ...pkg,
        totalBytes: 6,
        artifacts: [
          {
            relativePath: 'ggml-large-v3-turbo-q5_0.bin',
            bytes: 6,
            sha256: createHash('sha256').update('abcdef').digest('hex'),
          },
        ],
      },
    ],
  });
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', request);
  return { manager, request };
}
it('requires consent and resumes an interrupted Whisper download before verified install', async () => {
  const { manager, request } = setup();
  await expect(manager.installWhisper(false)).rejects.toMatchObject({ code: 'MODEL_INVALID' });
  expect(request).not.toHaveBeenCalled();
  request
    .mockResolvedValueOnce(new Response('abc'))
    .mockResolvedValueOnce(
      new Response('def', { status: 206, headers: { 'Content-Range': 'bytes 3-5/6' } }),
    );
  await expect(manager.installWhisper(true)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
  expect((await manager.installWhisper(true)).models[0]?.state).toBe('installed');
  expect(request.mock.calls[1]?.[1]?.headers).toMatchObject({ Range: 'bytes=3-' });
});
it('rejects unsafe redirects, oversized responses and corrupt bytes without installing', async () => {
  const { manager, request } = setup();
  request
    .mockResolvedValueOnce(Response.redirect('https://example.org/file'))
    .mockResolvedValueOnce(new Response('abcdefg'))
    .mockResolvedValueOnce(new Response('abcdeX'))
    .mockResolvedValueOnce(new Response('abcdef'));
  for (const code of ['MODEL_UNAVAILABLE', 'MODEL_UNAVAILABLE', 'MODEL_HASH_MISMATCH']) {
    await expect(manager.installWhisper(true)).rejects.toMatchObject({ code });
    expect((await manager.list()).models[0]?.state).toBe('not-installed');
  }
  expect((await manager.installWhisper(true)).models[0]?.state).toBe('installed');
});
