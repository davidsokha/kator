import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CONNECTION_BOOTSTRAP_ROUTE,
  LEGACY_CONNECTION_BOOTSTRAP_ROUTE,
  resolveWebAssetsRoot,
  WEB_SECURITY_HEADERS,
} from './web-assets.js';
import {
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  startLocalServer,
} from './index.js';

const tempDirs: string[] = [];

function scratch(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-web-assets-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function rawGet(
  port: number,
  requestPath: string,
  headers: Record<string, string> = {},
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: requestPath, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        body += chunk;
      });
      res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('production web assets', () => {
  it('resolves a built web root relative to the module and validates overrides', () => {
    const root = scratch();
    const modulePath = path.join(root, 'apps', 'server', 'dist', 'web-assets.js');
    const index = path.join(root, 'apps', 'web', 'dist', 'index.html');
    fs.mkdirSync(path.dirname(index), { recursive: true });
    fs.writeFileSync(index, '<div id="root"></div>');
    expect(resolveWebAssetsRoot({ env: {}, moduleUrl: pathToFileURL(modulePath).href })).toBe(
      path.join(root, 'apps', 'web', 'dist'),
    );
    expect(
      resolveWebAssetsRoot({
        env: { KATOR_WEB_ROOT: path.join(root, 'apps', 'web', 'dist') },
        moduleUrl: pathToFileURL(modulePath).href,
      }),
    ).toBe(path.join(root, 'apps', 'web', 'dist'));
    expect(() =>
      resolveWebAssetsRoot({ env: { KATOR_WEB_ROOT: path.join(root, 'missing') } }),
    ).toThrow(/does not contain index\.html/);
    expect(
      resolveWebAssetsRoot({
        env: {},
        moduleUrl: pathToFileURL(path.join(root, 'other', 'module.js')).href,
      }),
    ).toBeNull();
  });

  it('serves the built editor and connection bootstrap without exposing API auth', async () => {
    const root = scratch();
    const outside = path.join(root, 'secret.txt');
    fs.writeFileSync(outside, 'do not serve');
    const webRoot = path.join(root, 'dist');
    fs.mkdirSync(path.join(webRoot, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(webRoot, 'index.html'),
      '<!doctype html><div id="root"></div><script type="module" src="/assets/app.js"></script>',
    );
    fs.writeFileSync(path.join(webRoot, 'assets', 'app.js'), 'console.log("kator");\n');

    const token = createLoopbackCapabilityToken();
    const config = createDefaultServerConfig(0, token, [], webRoot, true);
    const handle = await startLocalServer(config);
    try {
      const rootResponse = await fetch(`${handle.url}/`);
      expect(rootResponse.status).toBe(200);
      expect(rootResponse.headers.get('content-type')).toContain('text/html');
      expect(rootResponse.headers.get('cache-control')).toBe('no-store');
      expect(rootResponse.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect(rootResponse.headers.get('x-content-type-options')).toBe('nosniff');
      expect(rootResponse.headers.get('x-frame-options')).toBe('DENY');
      expect(await rootResponse.text()).toContain('<div id="root"></div>');

      const assetResponse = await fetch(`${handle.url}/assets/app.js`);
      expect(assetResponse.status).toBe(200);
      expect(assetResponse.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
      expect(assetResponse.headers.get('cache-control')).toContain('immutable');
      expect(await assetResponse.text()).toContain('kator');

      for (const route of [LEGACY_CONNECTION_BOOTSTRAP_ROUTE, CONNECTION_BOOTSTRAP_ROUTE]) {
        const connectionResponse = await fetch(`${handle.url}${route}`);
        expect(connectionResponse.status).toBe(200);
        expect(connectionResponse.headers.get('cache-control')).toBe('no-store');
        expect(connectionResponse.headers.get('access-control-allow-origin')).toBeNull();
        expect(connectionResponse.headers.get('content-security-policy')).toBe(
          WEB_SECURITY_HEADERS['content-security-policy'],
        );
        expect(await connectionResponse.json()).toEqual({
          serverUrl: handle.url,
          projectId: '',
          token,
        });
      }

      const crossSite = await fetch(`${handle.url}${LEGACY_CONNECTION_BOOTSTRAP_ROUTE}`, {
        headers: { 'sec-fetch-site': 'cross-site' },
      });
      expect(crossSite.status).toBe(403);
      const wrongOrigin = await fetch(`${handle.url}${LEGACY_CONNECTION_BOOTSTRAP_ROUTE}`, {
        headers: { Origin: `http://localhost:${String(handle.port)}` },
      });
      expect(wrongOrigin.status).toBe(403);
      const sameOrigin = await fetch(`${handle.url}${LEGACY_CONNECTION_BOOTSTRAP_ROUTE}`, {
        headers: {
          Origin: `http://127.0.0.1:${String(handle.port)}`,
          'sec-fetch-site': 'same-origin',
        },
      });
      expect(sameOrigin.status).toBe(200);
      const postBootstrap = await fetch(`${handle.url}${LEGACY_CONNECTION_BOOTSTRAP_ROUTE}`, {
        method: 'POST',
      });
      expect(postBootstrap.status).toBe(405);

      // API and health routes are not served by the static handler and still require the token.
      const health = await fetch(`${handle.url}/health`);
      expect(health.status).toBe(401);
      const api = await fetch(`${handle.url}/api/library`);
      expect(api.status).toBe(401);
      const missing = await fetch(`${handle.url}/assets/missing.js`);
      expect(missing.status).toBe(404);

      for (const traversalPath of [
        '/%2e%2e/secret.txt',
        '/..%2fsecret.txt',
        '/..%5csecret.txt',
        '/assets/..%2f..%2fsecret.txt',
      ]) {
        const response = await rawGet(handle.port, traversalPath);
        expect(response.statusCode).toBeGreaterThanOrEqual(400);
        expect(response.body).not.toContain('do not serve');
      }
    } finally {
      await handle.close();
    }
  });

  it('keeps the connection bootstrap disabled without an explicit opt-in', async () => {
    const root = scratch();
    const webRoot = path.join(root, 'dist');
    fs.mkdirSync(webRoot, { recursive: true });
    fs.writeFileSync(path.join(webRoot, 'index.html'), '<div id="root"></div>');
    const token = createLoopbackCapabilityToken();
    const configs = [
      createDefaultServerConfig(0, token, []),
      createDefaultServerConfig(0, token, [], webRoot),
      createDefaultServerConfig(0, token, [], undefined, true),
    ];
    for (const config of configs) {
      const handle = await startLocalServer(config);
      try {
        for (const route of [LEGACY_CONNECTION_BOOTSTRAP_ROUTE, CONNECTION_BOOTSTRAP_ROUTE]) {
          const response = await fetch(`${handle.url}${route}`);
          expect(response.status).toBe(404);
          expect(await response.text()).not.toContain(token);
        }
        const health = await fetch(`${handle.url}/health`, {
          headers: { authorization: `Bearer ${token}` },
        });
        expect(health.status).toBe(200);
        if (config.webRoot) {
          expect((await fetch(`${handle.url}/`)).status).toBe(200);
        }
      } finally {
        await handle.close();
      }
    }
  });
});
