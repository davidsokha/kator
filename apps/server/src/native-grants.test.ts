import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  startLocalServer,
} from './index.js';
import { ProjectLibrary } from './project-library.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('native path grants', () => {
  it('requires the trusted native-shell secret and adds only explicitly selected paths', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-native-grants-'));
    tempDirs.push(root);
    const mediaFile = path.join(root, 'clip.mp4');
    fs.writeFileSync(mediaFile, 'not real media');
    const library = new ProjectLibrary({ stateDir: path.join(root, 'state'), roots: [] });
    const token = createLoopbackCapabilityToken();
    const secret = 'native-shell-only-secret';
    const config = {
      ...createDefaultServerConfig(0, token, []),
      nativeGrantSecret: secret,
    };
    const handle = await startLocalServer(config, undefined, {
      library,
      createSessionManager: () => {
        throw new Error('not used');
      },
    });
    try {
      const request = (headers: Record<string, string>, paths: unknown) =>
        fetch(`${handle.url}/api/library/native-grants`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify({ paths }),
        });
      expect((await request({}, [mediaFile])).status).toBe(401);
      expect((await request({ authorization: `Bearer ${token}` }, [mediaFile])).status).toBe(403);
      expect(
        (
          await request({ authorization: `Bearer ${token}`, 'x-kator-native-grant': secret }, [
            'relative/clip.mp4',
          ])
        ).status,
      ).toBe(403);

      const granted = await request(
        { authorization: `Bearer ${token}`, 'x-kator-native-grant': secret },
        [mediaFile],
      );
      expect(granted.status).toBe(200);
      expect(await granted.json()).toEqual({ roots: [fs.realpathSync(mediaFile)] });
      expect(library.roots).toContain(fs.realpathSync(mediaFile));
    } finally {
      await handle.close();
    }
  });
});
