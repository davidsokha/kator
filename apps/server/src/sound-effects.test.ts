import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SOUND_EFFECTS, isSoundEffectId, type ProjectMetadata } from '@kator/contracts';
import { rationalTimeToSeconds } from '@kator/core';
import {
  MockProviderAdapter,
  ProjectManager,
  SessionManager,
  createDefaultServerConfig,
  sha256Hex,
  startLocalServer,
} from './index.js';
import { probeFileForImport } from './media-import.js';
import { keepSoundEffect, soundEffectFile } from './sound-effects.js';
import { closeTrackedProjects, trackProject } from './test-support/tracked-projects.js';

const roots: string[] = [];
const tempRoot = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-sounds-'));
  roots.push(root);
  return root;
};
afterEach(() => {
  closeTrackedProjects();
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('bundled sound effects', () => {
  it('are exactly the files whose source and licence are recorded', () => {
    const dir = path.dirname(soundEffectFile('pop'));
    const record = fs.readFileSync(path.join(dir, 'PROVENANCE.md'), 'utf8');
    const files = fs.readdirSync(dir).filter((name) => name !== 'PROVENANCE.md');
    expect(files.sort()).toEqual(SOUND_EFFECTS.map(({ id }) => `${id}.ogg`).sort());
    for (const { id } of SOUND_EFFECTS) {
      const row = record.split('\n').find((line) => line.startsWith(`| \`${id}.ogg\` |`));
      expect(row).toContain(sha256Hex(fs.readFileSync(soundEffectFile(id))));
      expect(row).toContain('https://freesound.org/people/');
    }
  });

  it('can be imported and are as long as the library says', async () => {
    const runtimeDir = tempRoot();
    for (const { id, seconds } of SOUND_EFFECTS) {
      const probed = await probeFileForImport(await keepSoundEffect(id, runtimeDir));
      expect(rationalTimeToSeconds(probed!.record.duration)).toBeCloseTo(seconds, 1);
    }
    // Forty short FFmpeg and ffprobe runs.
  }, 60_000);

  it('are kept once in the project, apart from the app', async () => {
    const runtimeDir = tempRoot();
    const kept = await keepSoundEffect('pop', runtimeDir);
    expect(await keepSoundEffect('pop', runtimeDir)).toBe(kept);
    expect(fs.readdirSync(path.dirname(kept))).toHaveLength(1);
    expect(isSoundEffectId('../../secret')).toBe(false);
  });
});

describe('sound effect routes', () => {
  it('play a sound and add it to the project, and refuse anything else', async () => {
    const root = tempRoot();
    const metadata: ProjectMetadata = {
      schemaVersion: 1,
      projectId: 'proj-sounds',
      name: 'Sounds',
      defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
      activeRevision: 'rev-0001',
      locks: [],
      assets: [],
    };
    const manager = trackProject(
      ProjectManager.initialize({
        projectDir: path.join(root, 'Proj.kator'),
        runtimeDir: path.join(root, 'runtime'),
        metadata,
        initialFilmHtml:
          '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n</head>\n<body>\n<section id="a1">\n</section>\n</body>\n</html>\n',
      }),
    );
    const sessions = new SessionManager(manager, { adapters: [new MockProviderAdapter()] });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, {
      projectManager: manager,
      sessionManager: sessions,
    });
    const route = `${server.url}/api/projects/proj-sounds/sound-effect`;
    const headers = {
      authorization: `Bearer ${config.capabilityToken}`,
      'content-type': 'application/json',
    };
    const add = (soundId: unknown, baseRevision: string) =>
      fetch(route, {
        method: 'POST',
        headers,
        body: JSON.stringify({ requestId: `r-${baseRevision}`, soundId, baseRevision }),
      });
    try {
      expect((await fetch(`${route}?id=pop`)).status).toBe(401);
      expect((await fetch(`${route}?id=..%2Fpop`, { headers })).status).toBe(404);
      const heard = await fetch(`${route}?id=pop`, { headers });
      expect(heard.headers.get('content-type')).toBe('audio/ogg');
      expect(Buffer.from(await heard.arrayBuffer())).toEqual(
        fs.readFileSync(soundEffectFile('pop')),
      );

      expect((await add('../pop', 'rev-0001')).status).toBe(400);
      expect((await add('pop', 'rev-0000')).status).toBe(409);
      expect(manager.readState().metadata.assets).toHaveLength(0);

      const first = (await (await add('pop', 'rev-0001')).json()) as { importedIds: string[] };
      const { assets, activeRevision } = manager.readState().metadata;
      expect(assets).toHaveLength(1);
      expect(first.importedIds).toEqual([assets[0]!.assetId]);
      expect(assets[0]!.aliasPath).toBe('assets/originals/pop.wav');
      expect(assets[0]!.locator).toContain(path.join(manager.madeMediaDir, 'sound-effects'));

      const again = (await (await add('pop', activeRevision)).json()) as { existingIds: string[] };
      expect(again.existingIds).toEqual(first.importedIds);
      expect(manager.readState().metadata.assets).toHaveLength(1);
    } finally {
      await server.close();
    }
  });
});
