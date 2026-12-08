import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PHASE_0_PROJECT_SCHEMA_VERSION } from '@kator/contracts';
import {
  assertLoopbackHost,
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  createServerHealthPayload,
  isAllowedHostHeader,
  isAllowedOriginHeader,
  resolveContainedPath,
  startLocalServer,
  verifyCapabilityToken,
} from './index.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('@kator/server Phase 0 security boundary', () => {
  it('defaults to loopback 127.0.0.1 and generates high-entropy capability tokens', () => {
    const config = createDefaultServerConfig();
    expect(config.host).toBe('127.0.0.1');
    expect(config.capabilityToken.length).toBeGreaterThanOrEqual(40);
    expect(createLoopbackCapabilityToken()).not.toBe(config.capabilityToken);

    const health = createServerHealthPayload(config);
    expect(health).toEqual({
      status: 'ready',
      schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
      bindHost: '127.0.0.1',
      phase: 'phase-0',
    });
  });

  it('rejects wildcard, LAN, and malformed hosts', () => {
    expect(() => assertLoopbackHost('0.0.0.0')).toThrow();
    expect(() => assertLoopbackHost('::')).toThrow();
    expect(() => assertLoopbackHost('192.168.1.10')).toThrow();
    expect(() => assertLoopbackHost('localhost.evil.com')).toThrow();
    expect(assertLoopbackHost('localhost')).toBe('localhost');
    expect(assertLoopbackHost('::1')).toBe('::1');
    expect(assertLoopbackHost('[::1]')).toBe('::1');
  });

  it('verifies bearer tokens, Host headers, and Origin headers', () => {
    const token = createLoopbackCapabilityToken();
    expect(verifyCapabilityToken(`Bearer ${token}`, token)).toBe(true);
    expect(verifyCapabilityToken(`Bearer ${token}x`, token)).toBe(false);
    expect(verifyCapabilityToken(undefined, token)).toBe(false);

    expect(isAllowedHostHeader('127.0.0.1:4173', 4173)).toBe(true);
    expect(isAllowedHostHeader('localhost:4173', 4173)).toBe(true);
    expect(isAllowedHostHeader('[::1]:4173', 4173)).toBe(true);
    expect(isAllowedHostHeader('rebind.evil:4173', 4173)).toBe(false);
    expect(isAllowedHostHeader('127.0.0.1:9999', 4173)).toBe(false);

    expect(isAllowedOriginHeader(undefined, [4173])).toBe(true);
    expect(isAllowedOriginHeader('http://127.0.0.1:5173', [4173, 5173])).toBe(true);
    expect(isAllowedOriginHeader('https://evil.example', [4173, 5173])).toBe(false);
    expect(isAllowedOriginHeader('null', [4173, 5173])).toBe(false);
  });

  it('rejects directory traversal and symlink escapes outside approved roots', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-containment-'));
    tempDirs.push(base);
    const approvedRoot = path.join(base, 'approved');
    const outsideDir = path.join(base, 'outside');
    fs.mkdirSync(approvedRoot);
    fs.mkdirSync(outsideDir);
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret');
    fs.symlinkSync(outsideDir, path.join(approvedRoot, 'escape-link'));

    const allowedFile = resolveContainedPath(approvedRoot, 'clips/clip-01.mp4');
    expect(allowedFile.startsWith(fs.realpathSync(approvedRoot))).toBe(true);

    expect(() => resolveContainedPath(approvedRoot, '../outside/secret.txt')).toThrow();
    expect(() => resolveContainedPath(approvedRoot, 'escape-link/secret.txt')).toThrow();
    expect(() => resolveContainedPath(approvedRoot, 'escape-link/new-file.mp4')).toThrow();
    expect(() => resolveContainedPath(approvedRoot, 'bad\0path')).toThrow();
  });

  it('enforces auth, Host, and Origin over a live loopback HTTP listener', async () => {
    const config = createDefaultServerConfig(0);
    const handle = await startLocalServer(config);

    try {
      const unauthRes = await fetch(`${handle.url}/health`);
      expect(unauthRes.status).toBe(401);

      const badOriginRes = await fetch(`${handle.url}/health`, {
        headers: {
          authorization: `Bearer ${config.capabilityToken}`,
          origin: 'https://attacker.example',
        },
      });
      expect(badOriginRes.status).toBe(403);

      const okRes = await fetch(`${handle.url}/health`, {
        headers: {
          authorization: `Bearer ${config.capabilityToken}`,
          origin: `http://127.0.0.1:${String(handle.port)}`,
        },
      });
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await okRes.json()).toEqual({
        status: 'ready',
        schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
        bindHost: '127.0.0.1',
        phase: 'phase-0',
      });

      const rebindStatus = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port: handle.port,
            path: '/health',
            headers: {
              Host: `rebind.attacker:${String(handle.port)}`,
              Authorization: `Bearer ${config.capabilityToken}`,
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(rebindStatus).toBe(403);
    } finally {
      await handle.close();
    }
  });
});
