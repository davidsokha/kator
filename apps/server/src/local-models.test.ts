import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LOCAL_MODEL_INVENTORY,
  LOCAL_MODEL_INVENTORY_BYTES,
  LOCAL_MODEL_INVENTORY_BYTES_WITHOUT_VOXCPM2,
  type LocalModelArtifact,
  type LocalModelPackage,
} from '@kator/contracts';
import { LocalModelManager } from './local-models.js';
import type { LocalTaskSupervisor } from './local-tasks.js';
import { createDefaultServerConfig, startLocalServer, ServerOperationError } from './index.js';
import { ProjectLibrary } from './project-library.js';
import type { SessionManager } from './agent/session-manager.js';

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `kator-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

function sha256(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

function artifactFixture(content: string): { content: Buffer; artifact: LocalModelArtifact } {
  const buffer = Buffer.from(content, 'utf8');
  return {
    content: buffer,
    artifact: {
      relativePath: 'weights/model.onnx',
      bytes: buffer.length,
      sha256: sha256(buffer),
    },
  };
}

function packageFixture(
  content: string,
  overrides: Partial<LocalModelPackage> = {},
): { model: LocalModelPackage; content: Buffer } {
  const fixture = artifactFixture(content);
  return {
    content: fixture.content,
    model: {
      id: 'pp-ocrv6-small',
      capability: 'Subtitle recognition',
      model: 'Fixture OCR',
      runtime: 'fixture',
      description: 'Read fixture subtitles.',
      artifacts: [fixture.artifact],
      totalBytes: fixture.artifact.bytes,
      license: 'MIT',
      distribution: 'cleared',
      acceptance: 'accepted',
      installable: true,
      ...overrides,
    },
  };
}

async function writePackage(
  root: string,
  model: LocalModelPackage,
  content: Buffer,
): Promise<string> {
  const dir = path.join(root, model.id);
  const file = path.join(dir, ...model.artifacts[0]!.relativePath.split('/'));
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, content);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('frozen local model inventory', () => {
  it('contains every package with verified artifact metadata and exact sums', () => {
    expect(LOCAL_MODEL_INVENTORY.map((model) => model.id)).toEqual([
      'pp-ocrv6-small',
      'cohere-transcribe-2-nano',
      'whisper-large-v3-turbo',
      'pyannote-campplus',
      'htdemucs',
      'voxpocket-v6.3',
      'voxcpm2',
      'voxpocket-cuda',
      'kokoro-82m',
      'kokoro-voices-en',
    ]);
    for (const model of LOCAL_MODEL_INVENTORY) {
      expect(model.artifacts.length).toBeGreaterThan(0);
      for (const artifact of model.artifacts) {
        expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(artifact.bytes).toBeGreaterThan(0);
        expect(path.isAbsolute(artifact.relativePath)).toBe(false);
        expect(artifact.relativePath.split('/')).not.toContain('..');
      }
      expect(model.totalBytes).toBe(
        model.artifacts.reduce((sum, artifact) => sum + artifact.bytes, 0),
      );
    }
    const voxcpm2 = LOCAL_MODEL_INVENTORY.find((model) => model.id === 'voxcpm2');
    expect(voxcpm2?.installable).toBe(true);
    expect(LOCAL_MODEL_INVENTORY_BYTES - (voxcpm2?.totalBytes ?? 0)).toBe(
      LOCAL_MODEL_INVENTORY_BYTES_WITHOUT_VOXCPM2,
    );
    expect(LOCAL_MODEL_INVENTORY_BYTES).toBeGreaterThan(4_850_000_000);
  });
});

describe('LocalModelManager', () => {
  it('imports a verified package, verifies it again and removes only the installed copy', async () => {
    const { model, content } = packageFixture('verified ocr weights\n');
    const root = tempDir('models-source');
    const modelsDir = path.join(tempDir('state'), 'models');
    const sourceDir = await writePackage(root, model, content);
    const manager = new LocalModelManager({ modelsDir, inventory: [model] });

    const imported = await manager.importPackage(model.id, sourceDir);
    expect(imported.models[0]).toMatchObject({
      state: 'installed',
      owned: true,
      installedBytes: content.length,
      problem: null,
    });
    expect(imported.models[0]?.installedAt).toEqual(expect.any(String));
    expect(fs.readFileSync(path.join(sourceDir, 'weights', 'model.onnx'))).toEqual(content);
    expect(fs.existsSync(path.join(modelsDir, model.id, '.kator-model.json'))).toBe(true);
    expect(fs.existsSync(path.join(modelsDir, model.id, '.kator-owned.json'))).toBe(true);

    const verified = await manager.verifyPackage(model.id);
    expect(verified.models[0]?.state).toBe('installed');
    expect(verified.models[0]?.installedAt).toBeTruthy();

    const listed = await manager.list();
    expect(listed.models[0]?.state).toBe('installed');

    const removed = await manager.removePackage(model.id);
    expect(removed.models[0]?.state).toBe('not-installed');
    expect(fs.existsSync(path.join(modelsDir, model.id))).toBe(false);
    expect(fs.readFileSync(path.join(sourceDir, 'weights', 'model.onnx'))).toEqual(content);
  });

  it('rejects a changed package without leaving a published installation', async () => {
    const { model, content } = packageFixture('verified ocr weights\n');
    const root = tempDir('models-source');
    const sourceDir = await writePackage(root, model, content);
    await fsp.writeFile(path.join(sourceDir, 'weights', 'model.onnx'), 'tampered ocr weights\n');
    const modelsDir = path.join(tempDir('state'), 'models');
    const manager = new LocalModelManager({ modelsDir, inventory: [model] });

    await expect(manager.importPackage(model.id, sourceDir)).rejects.toMatchObject({
      code: 'MODEL_HASH_MISMATCH',
      statusCode: 400,
    });
    expect(fs.existsSync(path.join(modelsDir, model.id))).toBe(false);
    const staged = path.join(modelsDir, '.staging');
    expect(!fs.existsSync(staged) || fs.readdirSync(staged).length === 0).toBe(true);
    expect((await manager.list()).models[0]?.state).toBe('not-installed');
  });

  it('rejects missing files, unavailable models and overwriting an existing installation', async () => {
    const { model, content } = packageFixture('verified ocr weights\n');
    const root = tempDir('models-source');
    const modelsDir = path.join(tempDir('state'), 'models');
    const manager = new LocalModelManager({ modelsDir, inventory: [model] });
    const editable = path.join(root, model.id);
    await fsp.mkdir(path.join(editable, 'weights'), { recursive: true });
    await expect(manager.importPackage(model.id, editable)).rejects.toMatchObject({
      code: 'MODEL_INVALID',
      statusCode: 400,
    });

    const unavailable = packageFixture('premium voice\n', {
      id: 'voxcpm2',
      distribution: 'unresolved',
      acceptance: 'pending',
      installable: false,
    });
    const unavailableDir = await writePackage(root, unavailable.model, unavailable.content);
    const unavailableManager = new LocalModelManager({
      modelsDir,
      inventory: [unavailable.model],
    });
    await expect(
      unavailableManager.importPackage(unavailable.model.id, unavailableDir),
    ).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE', statusCode: 400 });

    const sourceDir = await writePackage(root, model, content);
    await manager.importPackage(model.id, sourceDir);
    await expect(manager.importPackage(model.id, sourceDir)).rejects.toMatchObject({
      code: 'MODEL_BUSY',
      statusCode: 409,
    });
  });

  it('keeps ownership after verification failure and removes a corrupted owned installation', async () => {
    const { model, content } = packageFixture('verified ocr weights\n');
    const root = tempDir('models-source');
    const modelsDir = path.join(tempDir('state'), 'models');
    const sourceDir = await writePackage(root, model, content);
    const manager = new LocalModelManager({ modelsDir, inventory: [model] });
    await manager.importPackage(model.id, sourceDir);
    const installDir = path.join(modelsDir, model.id);
    await fsp.writeFile(path.join(installDir, 'weights', 'model.onnx'), 'tampered ocr weights\n');

    await expect(manager.verifyPackage(model.id)).rejects.toMatchObject({
      code: 'MODEL_HASH_MISMATCH',
      statusCode: 400,
    });
    expect(fs.existsSync(path.join(installDir, '.kator-owned.json'))).toBe(true);
    expect(fs.existsSync(path.join(installDir, '.kator-model.json'))).toBe(false);
    const status = (await manager.list()).models[0];
    expect(status).toMatchObject({ state: 'invalid', owned: true });
    expect(status?.problem).toBeTruthy();
    await expect(manager.verifyPackage(model.id)).rejects.toMatchObject({
      code: 'MODEL_INVALID',
    });
    await manager.removePackage(model.id);
    expect((await manager.list()).models[0]).toMatchObject({
      state: 'not-installed',
      owned: false,
    });
    expect(fs.existsSync(installDir)).toBe(false);
  });

  it('refuses to remove an unmanaged folder and leaves unrelated files untouched', async () => {
    const { model } = packageFixture('verified ocr weights\n');
    const modelsDir = path.join(tempDir('state'), 'models');
    const unmanagedDir = path.join(modelsDir, model.id);
    await fsp.mkdir(path.join(unmanagedDir, 'personal'), { recursive: true });
    await fsp.writeFile(path.join(unmanagedDir, 'personal', 'notes.txt'), 'keep these files');
    const manager = new LocalModelManager({ modelsDir, inventory: [model] });

    expect((await manager.list()).models[0]).toMatchObject({
      state: 'unmanaged',
      owned: false,
    });
    await expect(manager.removePackage(model.id)).rejects.toMatchObject({
      code: 'MODEL_UNOWNED',
      statusCode: 409,
    });
    expect(fs.readFileSync(path.join(unmanagedDir, 'personal', 'notes.txt'), 'utf8')).toBe(
      'keep these files',
    );
    expect((await manager.list()).models[0]).toMatchObject({
      state: 'unmanaged',
      owned: false,
    });
  });

  it('refuses to remove an owned folder with an unrelated file and allows retry after cleanup', async () => {
    const { model, content } = packageFixture('verified ocr weights\n');
    const root = tempDir('models-source');
    const modelsDir = path.join(tempDir('state'), 'models');
    const sourceDir = await writePackage(root, model, content);
    const manager = new LocalModelManager({ modelsDir, inventory: [model] });
    await manager.importPackage(model.id, sourceDir);
    const installDir = path.join(modelsDir, model.id);
    const extra = path.join(installDir, 'my-notes.txt');
    await fsp.writeFile(extra, 'unrelated file');

    await expect(manager.removePackage(model.id)).rejects.toMatchObject({
      code: 'MODEL_UNOWNED',
      statusCode: 409,
    });
    expect(fs.existsSync(extra)).toBe(true);
    expect(fs.existsSync(path.join(installDir, 'weights', 'model.onnx'))).toBe(true);
    expect(fs.existsSync(path.join(installDir, '.kator-owned.json'))).toBe(true);

    await fsp.rm(extra);
    const removed = await manager.removePackage(model.id);
    expect(removed.models[0]).toMatchObject({ state: 'not-installed', owned: false });
    expect(fs.existsSync(installDir)).toBe(false);
  });

  it('rejects concurrent import, verification and removal requests for one model', async () => {
    const { model, content } = packageFixture('verified ocr weights\n');
    const root = tempDir('models-source');
    const modelsDir = path.join(tempDir('state'), 'models');
    const sourceDir = await writePackage(root, model, content);
    const manager = new LocalModelManager({ modelsDir, inventory: [model] });

    const importing = manager.importPackage(model.id, sourceDir);
    const verifyDuringImport = manager.verifyPackage(model.id);
    const removeDuringImport = manager.removePackage(model.id);
    await expect(verifyDuringImport).rejects.toMatchObject({ code: 'MODEL_BUSY', statusCode: 409 });
    await expect(removeDuringImport).rejects.toMatchObject({ code: 'MODEL_BUSY', statusCode: 409 });
    await expect(importing).resolves.toMatchObject({
      models: [{ state: 'installed', owned: true }],
    });

    const verifying = manager.verifyPackage(model.id);
    const importDuringVerify = manager.importPackage(model.id, sourceDir);
    const removeDuringVerify = manager.removePackage(model.id);
    await expect(importDuringVerify).rejects.toMatchObject({ code: 'MODEL_BUSY', statusCode: 409 });
    await expect(removeDuringVerify).rejects.toMatchObject({ code: 'MODEL_BUSY', statusCode: 409 });
    await expect(verifying).resolves.toMatchObject({
      models: [{ state: 'installed', owned: true }],
    });

    const removing = manager.removePackage(model.id);
    const importDuringRemove = manager.importPackage(model.id, sourceDir);
    const verifyDuringRemove = manager.verifyPackage(model.id);
    await expect(importDuringRemove).rejects.toMatchObject({ code: 'MODEL_BUSY', statusCode: 409 });
    await expect(verifyDuringRemove).rejects.toMatchObject({ code: 'MODEL_BUSY', statusCode: 409 });
    await expect(removing).resolves.toMatchObject({
      models: [{ state: 'not-installed', owned: false }],
    });
  });

  it('releases the per-model lock after failed import and verification operations', async () => {
    const { model, content } = packageFixture('verified ocr weights\n');
    const goodRoot = tempDir('models-source');
    const badRoot = tempDir('models-source-bad');
    const modelsDir = path.join(tempDir('state'), 'models');
    const goodSource = await writePackage(goodRoot, model, content);
    const badSource = await writePackage(badRoot, model, content);
    await fsp.writeFile(path.join(badSource, 'weights', 'model.onnx'), 'tampered ocr weights\n');
    const manager = new LocalModelManager({ modelsDir, inventory: [model] });

    await expect(manager.importPackage(model.id, badSource)).rejects.toMatchObject({
      code: 'MODEL_HASH_MISMATCH',
    });
    await expect(manager.importPackage(model.id, goodSource)).resolves.toMatchObject({
      models: [{ state: 'installed', owned: true }],
    });

    const installDir = path.join(modelsDir, model.id);
    await fsp.writeFile(path.join(installDir, 'weights', 'model.onnx'), 'tampered ocr weights\n');
    await expect(manager.verifyPackage(model.id)).rejects.toMatchObject({
      code: 'MODEL_HASH_MISMATCH',
    });
    await expect(manager.removePackage(model.id)).resolves.toMatchObject({
      models: [{ state: 'not-installed', owned: false }],
    });
  });

  it('requires a known model id', async () => {
    const manager = new LocalModelManager({
      modelsDir: path.join(tempDir('state'), 'models'),
    });
    await expect(manager.removePackage('not-a-model')).rejects.toMatchObject({
      code: 'MODEL_NOT_FOUND',
      statusCode: 404,
    });
  });
});

describe('local model API routes', () => {
  it('authenticates, validates browsable package paths and manages an installation', async () => {
    const { model, content } = packageFixture('verified ocr weights\n');
    const root = tempDir('models-source');
    const sourceDir = await writePackage(root, model, content);
    const outside = tempDir('outside-source');
    await writePackage(outside, model, content);
    const stateDir = tempDir('state');
    const modelsDir = path.join(stateDir, 'models');
    const manager = new LocalModelManager({ modelsDir, inventory: [model] });
    const config = createDefaultServerConfig(0);
    const handle = await startLocalServer(config, undefined, {
      library: new ProjectLibrary({ stateDir, roots: [root] }),
      createSessionManager: (() => {
        throw new Error('No sessions are opened by the model API test.');
      }) as unknown as () => SessionManager,
      localModels: manager,
    });
    const auth = { authorization: `Bearer ${config.capabilityToken}` };
    const post = (name: string, body: unknown) =>
      fetch(`${handle.url}/api/models/${name}`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    try {
      expect((await fetch(`${handle.url}/api/models`)).status).toBe(401);
      const response = await fetch(`${handle.url}/api/models`, { headers: auth });
      expect(response.status).toBe(200);
      expect((await response.json()) as unknown).toMatchObject({
        models: [{ state: 'not-installed', package: { id: 'pp-ocrv6-small' } }],
        storageDir: modelsDir,
      });

      const refused = await post('import', { modelId: model.id, sourceDir: outside });
      expect(refused.status).toBe(403);
      expect(((await refused.json()) as { error: string }).error).toBe('PERMISSION_DENIED');

      const imported = await post('import', { modelId: model.id, sourceDir });
      expect(imported.status).toBe(200);
      expect(
        ((await imported.json()) as { models: Array<{ state: string }> }).models[0]?.state,
      ).toBe('installed');

      const verified = await post('verify', { modelId: model.id });
      expect(verified.status).toBe(200);
      const removed = await post('remove', { modelId: model.id });
      expect(removed.status).toBe(200);
      expect(
        ((await removed.json()) as { models: Array<{ state: string }> }).models[0]?.state,
      ).toBe('not-installed');
    } finally {
      await handle.close();
    }
  });

  it('installs NVIDIA acceleration only when supported, says why not, and stops its worker before removal', async () => {
    const { model: base, content } = packageFixture('cuda worker\n');
    const model = { ...base, id: 'voxpocket-cuda' as const };
    const root = tempDir('cuda-source');
    const sourceDir = await writePackage(root, model, content);
    const stateDir = tempDir('state');
    const manager = new LocalModelManager({
      modelsDir: path.join(stateDir, 'models'),
      inventory: [model],
    });
    let offered = false;
    const removing: string[] = [];
    const config = createDefaultServerConfig(0);
    const handle = await startLocalServer(config, undefined, {
      library: new ProjectLibrary({ stateDir, roots: [root] }),
      createSessionManager: (() => {
        throw new Error('No sessions are opened by this test.');
      }) as unknown as () => SessionManager,
      localModels: manager,
      localTasks: {
        cudaVoiceUnavailable: async () => (offered ? null : 'gpu'),
        removingCudaVoice: async (bin: string, remove: () => Promise<unknown>) => {
          removing.push(bin);
          return remove();
        },
        close: async () => undefined,
      } as unknown as LocalTaskSupervisor,
    });
    const call = async (name: string, body?: unknown) => {
      const response = await fetch(`${handle.url}/api/models${name}`, {
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        headers: {
          authorization: `Bearer ${config.capabilityToken}`,
          'content-type': 'application/json',
        },
      });
      const json = (await response.json()) as {
        models?: Array<{ state: string; unavailable?: string }>;
      };
      return {
        status: response.status,
        states: json.models?.map((m) => (m.unavailable ? `${m.state}:${m.unavailable}` : m.state)),
      };
    };
    try {
      expect((await call('')).states).toEqual(['not-installed:gpu']);
      expect((await call('/import', { modelId: model.id, sourceDir })).status).toBe(400);
      offered = true;
      expect((await call('')).states).toEqual(['not-installed']);
      expect((await call('/import', { modelId: model.id, sourceDir })).states).toEqual([
        'installed',
      ]);
      // Still listed, so it can be removed after the GPU changes.
      offered = false;
      expect((await call('')).states).toEqual(['installed']);
      expect((await call('/remove', { modelId: model.id })).states).toEqual(['not-installed:gpu']);
      expect(removing).toEqual([path.join(manager.directoryFor(model.id), 'voxcpm_tts.exe')]);
    } finally {
      await handle.close();
    }
  });

  it('always lists Krama, and refuses to install it without its worker', async () => {
    vi.stubEnv('KATOR_RUNTIME_ROOT', tempDir('no-krama-worker'));
    vi.stubEnv('KATOR_KRAMA_HOME', '');
    const root = tempDir('krama-source');
    const stateDir = tempDir('state');
    const manager = new LocalModelManager({ modelsDir: path.join(stateDir, 'models') });
    const config = createDefaultServerConfig(0);
    const handle = await startLocalServer(config, undefined, {
      library: new ProjectLibrary({ stateDir, roots: [root] }),
      createSessionManager: (() => {
        throw new Error('No sessions are opened by this test.');
      }) as unknown as () => SessionManager,
      localModels: manager,
    });
    const headers = {
      authorization: `Bearer ${config.capabilityToken}`,
      'content-type': 'application/json',
    };
    try {
      const list = (await (await fetch(`${handle.url}/api/models`, { headers })).json()) as {
        models: Array<{ package: { id: string }; unavailable?: string }>;
      };
      expect(list.models.find((m) => m.package.id === 'krama-km')?.unavailable).toBe('windows-app');
      expect(list.models.find((m) => m.package.id === 'voxcpm2')?.unavailable).toBeUndefined();
      for (const [route, body] of [
        ['download', { modelId: 'krama-km', consent: true, background: true }],
        ['import', { modelId: 'krama-km', sourceDir: root }],
      ] as const) {
        const refused = await fetch(`${handle.url}/api/models/${route}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        expect(refused.status).toBe(400);
        expect(JSON.stringify(await refused.json())).toContain('MODEL_UNAVAILABLE');
      }
    } finally {
      vi.unstubAllEnvs();
      await handle.close();
    }
  });

  it('maps manager errors to closed status codes', () => {
    const error = new ServerOperationError('MODEL_INVALID', 'Bad package', 400);
    expect(error.statusCode).toBe(400);
  });
});
