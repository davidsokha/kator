import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import {
  MEDIA_GRANT_TTL_SECONDS,
  MediaGrantSigner,
  MockProviderAdapter,
  ProjectManager,
  SessionManager,
  createDefaultServerConfig,
  parseByteRange,
  sha256Hex,
  startLocalServer,
} from './index.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

const CLIP_BYTES = Buffer.from('0123456789abcdefghij');

function setupProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-media-'));
  tempDirs.push(root);
  const originalsDir = path.join(root, 'originals');
  fs.mkdirSync(originalsDir, { recursive: true });
  const clipPath = path.join(originalsDir, 'clip-01.mp4');
  fs.writeFileSync(clipPath, CLIP_BYTES);
  fs.chmodSync(clipPath, 0o444);
  // Registered asset whose file has gone missing.
  const missingPath = path.join(originalsDir, 'gone.mp4');
  // File in the same folder that is not a registered asset.
  fs.writeFileSync(path.join(originalsDir, 'secret.mp4'), 'not registered');

  const asset = (assetId: string, name: string, locator: string, bytes: Buffer) => ({
    assetId,
    aliasPath: `assets/originals/${name}`,
    locator,
    sha256: sha256Hex(bytes),
    duration: createRationalTime('30', 30, 1),
    codec: 'h264',
    width: 320,
    height: 180,
    readOnly: true as const,
  });
  const metadata: ProjectMetadata = {
    schemaVersion: 1,
    projectId: 'proj-media',
    name: 'Media Access',
    defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
    activeRevision: 'rev-0001',
    locks: [],
    assets: [
      asset('asset-01', 'clip-01.mp4', clipPath, CLIP_BYTES),
      asset('asset-02', 'gone.mp4', missingPath, Buffer.from('gone')),
    ],
  };
  const pm = ProjectManager.initialize({
    projectDir: path.join(root, 'Proj.kator'),
    runtimeDir: path.join(root, 'runtime'),
    metadata,
    initialFilmHtml: `<!doctype html>
<html>
<head>
<meta charset="utf-8">
</head>
<body>
<section id="v1">
  <video id="clip-01" src="assets/originals/clip-01.mp4#t=0,0.5" at="0"></video>
</section>
</body>
</html>
`,
  });
  return { pm, clipPath };
}

function request(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: options.method ?? 'GET', headers: options.headers });
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
      );
    });
    req.on('error', reject);
    req.end(options.body);
  });
}

describe('media grants', () => {
  it('accepts only an unexpired grant for the same project and asset', () => {
    const signer = new MediaGrantSigner();
    const now = 1_800_000_000;
    const { grant, expiresAt } = signer.issue('proj', 'asset-01', now);
    expect(expiresAt).toBe(now + MEDIA_GRANT_TTL_SECONDS);
    expect(signer.verify(grant, 'proj', 'asset-01', now)).toBe(true);
    expect(signer.verify(grant, 'proj', 'asset-02', now)).toBe(false);
    expect(signer.verify(grant, 'other', 'asset-01', now)).toBe(false);
    expect(signer.verify(grant, 'proj', 'asset-01', expiresAt)).toBe(false);
    expect(new MediaGrantSigner().verify(grant, 'proj', 'asset-01', now)).toBe(false);
    // Moving the expiry forward breaks the signature.
    const [, mac] = grant.split('.');
    expect(signer.verify(`${String(expiresAt + 60)}.${String(mac)}`, 'proj', 'asset-01', now)).toBe(
      false,
    );
    expect(signer.verify(null, 'proj', 'asset-01', now)).toBe(false);
    expect(signer.verify('garbage', 'proj', 'asset-01', now)).toBe(false);
  });

  it('parses single byte ranges and refuses the rest', () => {
    expect(parseByteRange(undefined, 20)).toBeNull();
    expect(parseByteRange('bytes=0-4', 20)).toEqual({ start: 0, end: 4 });
    expect(parseByteRange('bytes=15-', 20)).toEqual({ start: 15, end: 19 });
    expect(parseByteRange('bytes=-5', 20)).toEqual({ start: 15, end: 19 });
    expect(parseByteRange('bytes=10-99', 20)).toEqual({ start: 10, end: 19 });
    expect(parseByteRange('bytes=20-', 20)).toBe('unsatisfiable');
    expect(parseByteRange('bytes=5-2', 20)).toBe('unsatisfiable');
    expect(parseByteRange('bytes=0-1,4-5', 20)).toBe('unsatisfiable');
    expect(parseByteRange('bytes=-', 20)).toBe('unsatisfiable');
    expect(parseByteRange('bytes=-0', 20)).toBe('unsatisfiable');
    expect(parseByteRange('items=0-1', 20)).toBe('unsatisfiable');
  });
});

describe('server media route', () => {
  it('serves registered originals read-only through per-asset grants', async () => {
    const { pm, clipPath } = setupProject();
    const sm = new SessionManager(pm, { adapters: [new MockProviderAdapter()] });
    const config = createDefaultServerConfig(0);
    let stopServer: (() => Promise<void>) | undefined;
    try {
      const server = await startLocalServer(config, { projectManager: pm, sessionManager: sm });
      stopServer = server.close;
      const base = `${server.url}/api/projects/proj-media`;
      // Issuing grants needs the capability token.
      expect((await request(`${base}/media-grants`, { method: 'POST' })).status).toBe(401);
      const issued = await request(`${base}/media-grants`, {
        method: 'POST',
        headers: { authorization: `Bearer ${config.capabilityToken}` },
      });
      expect(issued.status).toBe(200);
      const { grants } = JSON.parse(issued.body.toString('utf8')) as {
        grants: Array<{ assetId: string; path: string; expiresAt: string; available: boolean }>;
      };
      expect(grants.map((grant) => grant.assetId)).toEqual(['asset-01', 'asset-02']);
      // The second original was never written: the editor is told it is missing.
      expect(grants.map((grant) => grant.available)).toEqual([true, false]);
      const clipUrl = `${server.url}${grants[0]!.path}`;
      expect(grants[0]!.path).not.toContain(config.capabilityToken);

      const whole = await request(clipUrl);
      expect(whole.status).toBe(200);
      expect(whole.body.equals(CLIP_BYTES)).toBe(true);
      expect(whole.headers['content-type']).toBe('video/mp4');
      expect(whole.headers['accept-ranges']).toBe('bytes');
      expect(whole.headers['cross-origin-resource-policy']).toBe('cross-origin');
      expect(whole.headers['x-content-type-options']).toBe('nosniff');

      const partial = await request(clipUrl, { headers: { range: 'bytes=5-9' } });
      expect(partial.status).toBe(206);
      expect(partial.body.toString()).toBe('56789');
      expect(partial.headers['content-range']).toBe('bytes 5-9/20');

      const head = await request(clipUrl, { method: 'HEAD' });
      expect(head.status).toBe(200);
      expect(head.headers['content-length']).toBe('20');

      expect((await request(clipUrl, { headers: { range: 'bytes=40-' } })).status).toBe(416);
      expect((await request(clipUrl, { method: 'POST' })).status).toBe(405);

      // No grant, a grant for another asset, or the capability token instead of a grant.
      expect((await request(`${base}/media/asset-01`)).status).toBe(401);
      expect(
        (await request(`${base}/media/asset-01?grant=${grants[1]!.path.split('grant=')[1]!}`))
          .status,
      ).toBe(401);
      expect(
        (
          await request(`${base}/media/asset-01`, {
            headers: { authorization: `Bearer ${config.capabilityToken}` },
          })
        ).status,
      ).toBe(401);

      // Other websites cannot embed it, even with a valid grant.
      expect((await request(clipUrl, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(
        403,
      );
      expect((await request(clipUrl, { headers: { origin: 'https://evil.example' } })).status).toBe(
        403,
      );
      expect((await request(clipUrl, { headers: { host: 'evil.example' } })).status).toBe(403);

      // A registered asset whose file is missing, and names that are not registered assets.
      expect((await request(`${server.url}${grants[1]!.path}`)).status).toBe(404);
      const signer = new MediaGrantSigner();
      const forged = signer.issue('proj-media', 'secret.mp4').grant;
      expect((await request(`${base}/media/secret.mp4?grant=${forged}`)).status).toBe(401);
      expect((await request(`${base}/media/..%2Fsecret.mp4?grant=${forged}`)).status).toBe(401);

      // Serving never changes the original.
      expect(fs.readFileSync(clipPath).equals(CLIP_BYTES)).toBe(true);
      expect(fs.statSync(clipPath).mode & 0o222).toBe(0);
    } finally {
      try {
        await stopServer?.();
      } finally {
        pm.close();
      }
    }
  });
});
