import { afterEach, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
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
  await expect(manager.installDownload('whisper-large-v3-turbo', false)).rejects.toMatchObject({
    code: 'MODEL_INVALID',
  });
  expect(request).not.toHaveBeenCalled();
  request
    .mockResolvedValueOnce(new Response('abc'))
    .mockResolvedValueOnce(
      new Response('def', { status: 206, headers: { 'Content-Range': 'bytes 3-5/6' } }),
    );
  await expect(manager.installDownload('whisper-large-v3-turbo', true)).rejects.toMatchObject({
    code: 'MODEL_UNAVAILABLE',
  });
  expect((await manager.installDownload('whisper-large-v3-turbo', true)).models[0]?.state).toBe(
    'installed',
  );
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
    await expect(manager.installDownload('whisper-large-v3-turbo', true)).rejects.toMatchObject({
      code,
    });
    expect((await manager.list()).models[0]?.state).toBe('not-installed');
  }
  expect((await manager.installDownload('whisper-large-v3-turbo', true)).models[0]?.state).toBe(
    'installed',
  );
});
it('resumes the second SenseVoice artifact without exposing a partial installation', async () => {
  const modelsDir = tempRoot();
  const model = LOCAL_MODEL_INVENTORY.find((m) => m.id === 'sensevoice-small')!;
  const manager = new LocalModelManager({
    modelsDir,
    inventory: [
      {
        ...model,
        totalBytes: 6,
        artifacts: model.artifacts.map((a, i) => ({
          ...a,
          bytes: 3,
          sha256: createHash('sha256')
            .update(i ? 'def' : 'abc')
            .digest('hex'),
        })),
      },
    ],
  });
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('abc'))
    .mockResolvedValueOnce(new Response('d'))
    .mockResolvedValueOnce(
      new Response('ef', { status: 206, headers: { 'Content-Range': 'bytes 1-2/3' } }),
    );
  vi.stubGlobal('fetch', request);
  await expect(manager.installDownload(model.id, true)).rejects.toMatchObject({
    code: 'MODEL_UNAVAILABLE',
  });
  expect((await manager.list()).models[0]?.state).toBe('not-installed');
  expect((await manager.installDownload(model.id, true)).models[0]?.state).toBe('installed');
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual([
    'model.int8.onnx',
    'tokens.txt',
    'tokens.txt',
  ]);
  expect(request.mock.calls[2]?.[1]?.headers).toMatchObject({ Range: 'bytes=1-' });
});
function tempRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-download-'));
  roots.push(dir);
  return dir;
}
it('never fetches private packages or unconfirmed downloads', async () => {
  const manager = new LocalModelManager({ modelsDir: tempRoot() });
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  for (const pkg of LOCAL_MODEL_INVENTORY) {
    const allowed = [
      'whisper-large-v3-turbo',
      'pp-ocrv6-small',
      'sensevoice-small',
      'htdemucs',
      'voxpocket-v6.3',
      'voxcpm2',
      'voxpocket-cuda',
    ].includes(pkg.id);
    await expect(manager.installDownload(pkg.id, !allowed)).rejects.toMatchObject({
      code: 'MODEL_INVALID',
    });
  }
  expect(request).not.toHaveBeenCalled();
});
it('rejects a corrupt Paddle dictionary source before installing OCR', async () => {
  const model = LOCAL_MODEL_INVENTORY.find((m) => m.id === 'pp-ocrv6-small')!;
  const manager = new LocalModelManager({
    modelsDir: tempRoot(),
    inventory: [{ ...model, artifacts: model.artifacts.map((a) => ({ ...a, bytes: 1 })) }],
  });
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('a'))
    .mockResolvedValueOnce(new Response('b'))
    .mockResolvedValueOnce(new Response(new Uint8Array(150579)));
  vi.stubGlobal('fetch', request);
  await expect(manager.installDownload(model.id, true)).rejects.toMatchObject({
    code: 'MODEL_UNAVAILABLE',
  });
  expect(request.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual([
    'inference.onnx',
    'inference.onnx',
    'inference.yml',
  ]);
  expect((await manager.list()).models[0]?.state).toBe('not-installed');
});
it('requests only the pinned public Kator GGUF and rejects unverified bytes', async () => {
  const manager = new LocalModelManager({ modelsDir: tempRoot() });
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('short'));
  vi.stubGlobal('fetch', request);
  await expect(manager.installDownload('voxpocket-v6.3', true)).rejects.toMatchObject({
    code: 'MODEL_UNAVAILABLE',
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(String(request.mock.calls[0]?.[0])).toBe(
    'https://huggingface.co/kator-app/VoxPocket-Khmer-GGUF/resolve/946842acf454d8b033f4b6a71e8f64a5c0252bc1/voxpocket-v6.3-Q8_0.gguf',
  );
  expect(request.mock.calls[0]?.[1]?.credentials).toBe('omit');
  expect((await manager.list()).models.find((m) => m.package.id === 'voxpocket-v6.3')?.state).toBe(
    'not-installed',
  );
});

it('requests only the pinned public VoxCPM2 GGUF and rejects unverified bytes', async () => {
  const manager = new LocalModelManager({ modelsDir: tempRoot() });
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('short'));
  vi.stubGlobal('fetch', request);
  await expect(manager.installDownload('voxcpm2', true)).rejects.toMatchObject({
    code: 'MODEL_UNAVAILABLE',
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(String(request.mock.calls[0]?.[0])).toBe(
    'https://huggingface.co/kator-app/VoxCPM2-GGUF/resolve/c473db762d5bcc662433b371e5a39dcd3165081e/voxcpm2-Q8_0.gguf',
  );
  expect(request.mock.calls[0]?.[1]?.credentials).toBe('omit');
  expect((await manager.list()).models.find((m) => m.package.id === 'voxcpm2')?.state).toBe(
    'not-installed',
  );
});

it('downloads NVIDIA acceleration from Hugging Face and NVIDIA, resuming and bounding NVIDIA ranges', async () => {
  const pkg = LOCAL_MODEL_INVENTORY.find((m) => m.id === 'voxpocket-cuda')!;
  const bodies = pkg.artifacts.map((a) => Buffer.from(a.relativePath));
  const artifacts = pkg.artifacts.map((a, i) => ({
    ...a,
    bytes: bodies[i]!.length,
    sha256: createHash('sha256').update(bodies[i]!).digest('hex'),
  }));
  const model = {
    ...pkg,
    artifacts,
    totalBytes: artifacts.reduce((sum, a) => sum + a.bytes, 0),
    distribution: 'cleared' as const,
  };
  const shipped = new LocalModelManager({ modelsDir: tempRoot() });
  expect((await shipped.list()).models.find((m) => m.package.id === pkg.id)?.downloadable).toBe(
    true,
  );
  // Both cuBLAS files sit inside one NVIDIA archive, after 5 bytes of unrelated data.
  const archive =
    'https://developer.download.nvidia.com/compute/cuda/redist/libcublas/test-archive.zip';
  const packed = artifacts.map((a, i) =>
    a.relativePath.startsWith('cublas') ? deflateRawSync(bodies[i]!) : null,
  );
  const zip = Buffer.concat([Buffer.from('-zip-'), ...packed.flatMap((b) => (b ? [b] : []))]);
  let interrupt = true;
  const nvidiaRanges: string[] = [];
  const request = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url) !== archive) return new Response(String(url).split('/').pop() ?? '');
    const range = (init?.headers as Record<string, string>)['Range']!;
    nvidiaRanges.push(range);
    const [from, to] = range.slice(6).split('-').map(Number) as [number, number];
    const cut = interrupt ? 4 : undefined;
    interrupt = false;
    return new Response(zip.subarray(from, to + 1).subarray(0, cut), {
      status: 206,
      headers: { 'Content-Range': `bytes ${from}-${to}/${zip.length}` },
    });
  });
  vi.stubGlobal('fetch', request);
  let start = 5;
  const sourceFor = (i: number) => {
    const body = packed[i];
    if (!body)
      return `https://huggingface.co/kator-app/test/resolve/pin/${artifacts[i]!.relativePath}`;
    const member = { archive, archiveBytes: zip.length, start, compressedBytes: body.length };
    start += body.length;
    return member;
  };

  const manager = new LocalModelManager({
    modelsDir: tempRoot(),
    inventory: [model],
    downloadSources: {
      [pkg.id]: Object.fromEntries(artifacts.map((a, i) => [a.relativePath, sourceFor(i)])),
    },
  });
  expect(await manager.installedFile(pkg.id, 'voxcpm_tts.exe')).toBeNull();
  await expect(manager.installDownload(pkg.id, true)).rejects.toMatchObject({
    code: 'MODEL_UNAVAILABLE',
  });
  const installed = await manager.installDownload(pkg.id, true);
  expect(nvidiaRanges.slice(0, 2).map((r) => r.split('-')[0])).toEqual(['bytes=5', 'bytes=9']);
  expect(installed.models[0]).toMatchObject({ state: 'installed', downloadable: true });
  expect(await manager.installedFile(pkg.id, 'voxcpm_tts.exe')).toBe(
    path.join(manager.directoryFor(pkg.id), 'voxcpm_tts.exe'),
  );
  // A newer Kator pins other digests, so the old worker no longer counts as installed.
  const updated = new LocalModelManager({
    modelsDir: manager.modelsDir,
    inventory: [{ ...model, artifacts: artifacts.map((a) => ({ ...a, sha256: '0'.repeat(64) })) }],
  });
  expect(await updated.installedFile(pkg.id, 'voxcpm_tts.exe')).toBeNull();
  expect((await updated.list()).models[0]?.state).toBe('invalid');
});

it('keeps NVIDIA downloads on the NVIDIA host and refuses whole-archive replies', async () => {
  const pkg = LOCAL_MODEL_INVENTORY.find((m) => m.id === 'voxpocket-cuda')!;
  const artifact = { relativePath: 'cublas64_13.dll', bytes: 3, sha256: '0'.repeat(64) };
  const manager = new LocalModelManager({
    modelsDir: tempRoot(),
    inventory: [{ ...pkg, artifacts: [artifact], totalBytes: 3 }],
    downloadSources: {
      [pkg.id]: {
        'cublas64_13.dll': {
          archive: 'https://developer.download.nvidia.com/a.zip',
          archiveBytes: 100,
          start: 10,
          compressedBytes: 5,
        },
      },
    },
  });
  const oversized = deflateRawSync(Buffer.alloc(5000));
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.redirect('https://huggingface.co/a.zip'))
    .mockResolvedValueOnce(new Response('12345'))
    .mockResolvedValueOnce(
      new Response(oversized.subarray(0, 5), {
        status: 206,
        headers: { 'Content-Range': 'bytes 10-14/100' },
      }),
    );
  vi.stubGlobal('fetch', request);
  for (let i = 0; i < 3; i++)
    await expect(manager.installDownload(pkg.id, true)).rejects.toMatchObject({
      code: 'MODEL_UNAVAILABLE',
    });
  expect(request).toHaveBeenCalledTimes(3);
  expect((await manager.list()).models[0]?.state).toBe('not-installed');
});
