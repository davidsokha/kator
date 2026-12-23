import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PHASE_0_PROJECT_SCHEMA_VERSION } from '@kator/contracts';
import {
  assertLoopbackHost,
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  createServerHealthPayload,
  formatLoopbackHostForUrl,
  handleLocalRequest,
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

function invokeSyntheticRequest(
  reqInit: { method?: string; url?: string; headers?: Record<string, string> },
  config: ReturnType<typeof createDefaultServerConfig>,
  actualPort: number,
): { statusCode: number; body: unknown } {
  let statusCode = 0;
  let rawBody = '';
  const fakeReq = {
    method: reqInit.method ?? 'GET',
    url: reqInit.url ?? '/',
    headers: reqInit.headers ?? {},
  } as unknown as IncomingMessage;
  const fakeRes = {
    writeHead(code: number) {
      statusCode = code;
      return fakeRes;
    },
    end(chunk?: string | Buffer) {
      if (chunk) rawBody += String(chunk);
    },
  } as unknown as ServerResponse;

  handleLocalRequest(fakeReq, fakeRes, config, actualPort);
  return { statusCode, body: rawBody ? JSON.parse(rawBody) : null };
}

describe('@kator/server Phase 0 security boundary', () => {
  it('defaults to loopback 127.0.0.1 and formats IPv6 URLs safely', () => {
    const config = createDefaultServerConfig();
    expect(config.host).toBe('127.0.0.1');
    expect(config.capabilityToken.length).toBeGreaterThanOrEqual(40);
    expect(createLoopbackCapabilityToken()).not.toBe(config.capabilityToken);
    expect(formatLoopbackHostForUrl('::1')).toBe('[::1]');
    expect(formatLoopbackHostForUrl('[::1]')).toBe('[::1]');
    expect(formatLoopbackHostForUrl('127.0.0.1')).toBe('127.0.0.1');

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
    expect(isAllowedOriginHeader('http://[::1]:5173', [4173, 5173])).toBe(true);
    expect(isAllowedOriginHeader('https://evil.example', [4173, 5173])).toBe(false);
    expect(isAllowedOriginHeader('null', [4173, 5173])).toBe(false);
  });

  it('rejects traversal, existing external symlinks, and dangling symlink escapes', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-containment-'));
    tempDirs.push(base);
    const approvedRoot = path.join(base, 'approved');
    const outsideDir = path.join(base, 'outside');
    fs.mkdirSync(approvedRoot);
    fs.mkdirSync(outsideDir);
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret');

    // Junctions on Windows, where they need no privilege; ordinary links elsewhere.
    // Existing symlink pointing to existing outside directory
    fs.symlinkSync(outsideDir, path.join(approvedRoot, 'escape-link'), 'junction');
    // Dangling symlinks pointing to nonexistent targets outside approvedRoot
    fs.symlinkSync(
      path.join(outsideDir, 'nonexistent-file.mp4'),
      path.join(approvedRoot, 'dangling-file'),
      'junction',
    );
    fs.symlinkSync(
      path.join(outsideDir, 'nonexistent-dir'),
      path.join(approvedRoot, 'dangling-dir'),
      'junction',
    );
    // Chained internal symlink -> dangling external symlink
    fs.mkdirSync(path.join(approvedRoot, 'nested'));
    fs.symlinkSync('../dangling-dir', path.join(approvedRoot, 'nested', 'hop-link'), 'junction');
    // Symlink cycle inside approvedRoot
    fs.symlinkSync('cycle-b', path.join(approvedRoot, 'cycle-a'), 'junction');
    fs.symlinkSync('cycle-a', path.join(approvedRoot, 'cycle-b'), 'junction');
    // Valid internal symlink and folder prefixed with '..'
    fs.mkdirSync(path.join(approvedRoot, 'clips'));
    fs.symlinkSync('clips', path.join(approvedRoot, 'clips-alias'), 'junction');

    const allowedFile = resolveContainedPath(approvedRoot, 'clips/clip-01.mp4');
    expect(allowedFile.startsWith(fs.realpathSync(approvedRoot))).toBe(true);
    expect(resolveContainedPath(approvedRoot, '..hidden/clip.mp4')).toBe(
      path.join(fs.realpathSync(approvedRoot), '..hidden', 'clip.mp4'),
    );
    expect(resolveContainedPath(approvedRoot, 'clips-alias/new.mp4')).toBe(
      path.join(fs.realpathSync(approvedRoot), 'clips', 'new.mp4'),
    );

    expect(() => resolveContainedPath(approvedRoot, '../outside/secret.txt')).toThrow();
    expect(() => resolveContainedPath(approvedRoot, '../outside/nonexistent.txt')).toThrow();
    expect(() => resolveContainedPath(approvedRoot, 'escape-link/secret.txt')).toThrow();
    expect(() => resolveContainedPath(approvedRoot, 'escape-link/new-file.mp4')).toThrow();
    expect(() => resolveContainedPath(approvedRoot, 'dangling-file')).toThrow();
    expect(() => resolveContainedPath(approvedRoot, 'dangling-dir')).toThrow();
    expect(() => resolveContainedPath(approvedRoot, 'dangling-dir/child.mp4')).toThrow();
    expect(() => resolveContainedPath(approvedRoot, 'nested/hop-link/child.mp4')).toThrow();
    expect(() => resolveContainedPath(approvedRoot, 'cycle-a/file.mp4')).toThrow();
    expect(() => resolveContainedPath(approvedRoot, 'bad\0path')).toThrow();
  });

  it('handles IPv6 ::1 host config and malformed request URLs safely without throwing', () => {
    const ipv6Config = {
      ...createDefaultServerConfig(4173),
      host: '::1',
    };

    const okHealth = invokeSyntheticRequest(
      {
        method: 'GET',
        url: '/health',
        headers: {
          host: '[::1]:4173',
          authorization: `Bearer ${ipv6Config.capabilityToken}`,
          origin: 'http://[::1]:5173',
        },
      },
      ipv6Config,
      4173,
    );
    expect(okHealth.statusCode).toBe(200);
    expect(okHealth.body).toEqual({
      status: 'ready',
      schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
      bindHost: '::1',
      phase: 'phase-0',
    });

    const malformedUrl = invokeSyntheticRequest(
      {
        method: 'GET',
        url: 'http://[::invalid',
        headers: {
          host: '[::1]:4173',
          authorization: `Bearer ${ipv6Config.capabilityToken}`,
        },
      },
      ipv6Config,
      4173,
    );
    expect(malformedUrl.statusCode).toBe(400);
    expect(malformedUrl.body).toEqual({ error: 'BAD_REQUEST' });

    const proxyAbsoluteUrl = invokeSyntheticRequest(
      {
        method: 'GET',
        url: 'http://evil.example/health',
        headers: {
          host: '[::1]:4173',
          authorization: `Bearer ${ipv6Config.capabilityToken}`,
        },
      },
      ipv6Config,
      4173,
    );
    expect(proxyAbsoluteUrl.statusCode).toBe(400);
    expect(proxyAbsoluteUrl.body).toEqual({ error: 'BAD_REQUEST' });
  });

  it('enforces auth, Host, and Origin over live IPv4 and IPv6 loopback HTTP listeners', async () => {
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

      // Allowed origins get a cacheable preflight; others are refused.
      const preflight = await fetch(`${handle.url}/api/projects/x/commands`, {
        method: 'OPTIONS',
        headers: { Origin: `http://127.0.0.1:${String(handle.port)}` },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-max-age')).toBe('600');
      // The browser saves transcript reviews with PUT, edits dubbing cues with PATCH and removes
      // voices and models with DELETE; without these the requests are blocked.
      expect(preflight.headers.get('access-control-allow-methods')).toBe(
        'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      );
      expect(preflight.headers.get('access-control-allow-headers')).toContain('range');
      expect(preflight.headers.get('access-control-expose-headers')).toContain('content-range');
      const badPreflight = await fetch(`${handle.url}/api/projects/x/commands`, {
        method: 'OPTIONS',
        headers: { Origin: 'http://192.168.1.50:5173' },
      });
      expect(badPreflight.status).toBe(403);
      expect(badPreflight.headers.get('access-control-allow-origin')).toBeNull();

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

    const ipv6Config = {
      ...createDefaultServerConfig(0),
      host: '::1',
    };
    const ipv6Handle = await startLocalServer(ipv6Config);
    try {
      expect(ipv6Handle.url).toBe(`http://[::1]:${String(ipv6Handle.port)}`);
      const ipv6Res = await fetch(`${ipv6Handle.url}/health`, {
        headers: {
          authorization: `Bearer ${ipv6Config.capabilityToken}`,
        },
      });
      expect(ipv6Res.status).toBe(200);
    } finally {
      await ipv6Handle.close();
    }
  });
});
