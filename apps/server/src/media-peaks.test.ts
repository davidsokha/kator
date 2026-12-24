import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MediaBeats, ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { buildSyntheticWavBuffer } from './dev-timeline.js';
import {
  MockProviderAdapter,
  ProjectManager,
  SessionManager,
  createDefaultServerConfig,
  sha256Hex,
  startLocalServer,
} from './index.js';
import { PeakAccumulator } from './media-peaks.js';

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
import { closeTrackedProjects, trackProject } from './test-support/tracked-projects.js';

const tempDirs: string[] = [];
afterEach(() => {
  closeTrackedProjects();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function get(url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
        );
      })
      .on('error', reject);
  });
}

describe('peak accumulator', () => {
  it('keeps the loudest sample per bucket across chunk boundaries', () => {
    const samples = Int16Array.from([100, -16384, 50, 8192, -32768, 0, 10]);
    const bytes = Buffer.from(samples.buffer);
    const acc = new PeakAccumulator(2);
    // Split mid-sample to exercise the carry.
    acc.push(bytes.subarray(0, 3));
    acc.push(bytes.subarray(3));
    expect(Array.from(acc.finish()!)).toEqual([128, 64, 255, 0]);
  });

  it('reports silence as no audible audio', () => {
    const acc = new PeakAccumulator(4);
    acc.push(Buffer.from(new Int16Array(16).buffer));
    expect(acc.finish()).toBeNull();
  });
});

describe.skipIf(!hasFfmpeg())('server waveform peaks', () => {
  it('serves peaks and beats through the media grant, and none for a file without audio', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-peaks-'));
    tempDirs.push(root);
    const wavPath = path.join(root, 'bed.wav');
    fs.writeFileSync(wavPath, buildSyntheticWavBuffer(2));
    const silentPath = path.join(root, 'picture.mp4');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=64x36:rate=10:duration=1',
      '-pix_fmt',
      'yuv420p',
      silentPath,
    ]);
    // A short 60 Hz thump every half second.
    const clicksPath = path.join(root, 'clicks.wav');
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-f', 'lavfi', '-i'],
      'aevalsrc=0.8*sin(2*PI*60*t)*exp(-25*mod(t\\,0.5)):s=22050:d=12',
      clicksPath,
    ]);
    const asset = (assetId: string, locator: string, codec: string, frames: number) => ({
      assetId,
      aliasPath: `assets/originals/${path.basename(locator)}`,
      locator,
      sha256: sha256Hex(fs.readFileSync(locator)),
      duration: createRationalTime(String(frames), 10, 1),
      codec,
      width: 64,
      height: 36,
      readOnly: true as const,
    });
    const metadata: ProjectMetadata = {
      schemaVersion: 1,
      projectId: 'proj-peaks',
      name: 'Peaks',
      defaultTimebase: { rateNumerator: 10, rateDenominator: 1 },
      activeRevision: 'rev-0001',
      locks: [],
      assets: [
        asset('a-bed', wavPath, 'pcm_s16le', 20),
        asset('a-pic', silentPath, 'h264', 10),
        asset('a-clicks', clicksPath, 'pcm_s16le', 120),
        asset('a-long', wavPath, 'pcm_s16le', 12_010),
      ],
    };
    const pm = trackProject(
      ProjectManager.initialize({
        projectDir: path.join(root, 'Proj.kator'),
        runtimeDir: path.join(root, 'runtime'),
        metadata,
        initialFilmHtml:
          '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n</head>\n<body>\n<section id="a1">\n</section>\n</body>\n</html>\n',
      }),
    );
    const sm = new SessionManager(pm, { adapters: [new MockProviderAdapter()] });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, { projectManager: pm, sessionManager: sm });
    const base = `${server.url}/api/projects/proj-peaks`;
    try {
      expect((await get(`${base}/media/a-bed/peaks`)).status).toBe(401);
      const issued = await new Promise<string>((resolve, reject) => {
        const req = http.request(`${base}/media-grants`, {
          method: 'POST',
          headers: { authorization: `Bearer ${config.capabilityToken}` },
        });
        req.on('response', (res) => {
          let body = '';
          res.on('data', (c: Buffer) => (body += c.toString()));
          res.on('end', () => resolve(body));
        });
        req.on('error', reject);
        req.end();
      });
      const grants = (JSON.parse(issued) as { grants: { assetId: string; path: string }[] }).grants;
      const pathFor = (id: string) => grants.find((g) => g.assetId === id)!.path;

      // A grant for one asset does not open another's peaks.
      const crossed = pathFor('a-pic').replace('a-pic', 'a-bed');
      expect((await get(`${server.url}${crossed.replace('?', '/peaks?')}`)).status).toBe(401);

      const bed = await get(`${server.url}${pathFor('a-bed').replace('?', '/peaks?')}`);
      expect(bed.status).toBe(200);
      const parsed = JSON.parse(bed.body) as { peaksPerSecond: number; peaks: string };
      expect(parsed.peaksPerSecond).toBe(100);
      const levels = Buffer.from(parsed.peaks, 'base64');
      expect(levels.length).toBe(200);
      expect(Math.max(...levels)).toBe(255);

      // Beats: same grant, worked out from the same sound.
      expect((await get(`${base}/media/a-bed/beats`)).status).toBe(401);
      const beatsOf = (id: string) =>
        get(`${server.url}${pathFor(id).replace('?', '/beats?')}`).then(({ status, body }) => ({
          status,
          body: JSON.parse(body) as MediaBeats,
        }));
      const clicks = await beatsOf('a-clicks');
      expect(clicks.status).toBe(200);
      expect(clicks.body.certainty).toBe('clear');
      expect(clicks.body.bpm).toBeCloseTo(120, 0);
      const nearest = Math.min(...clicks.body.beats.map((beat) => Math.abs(beat - 5)));
      expect(nearest).toBeLessThan(0.03);
      expect(await beatsOf('a-pic')).toEqual({
        status: 200,
        body: { beats: [], bpm: null, certainty: 'none' },
      });
      expect(await beatsOf('a-long')).toEqual({ status: 422, body: { error: 'AUDIO_TOO_LONG' } });

      const pic = await get(`${server.url}${pathFor('a-pic').replace('?', '/peaks?')}`);
      expect(pic.status).toBe(200);
      expect(JSON.parse(pic.body)).toEqual({ peaksPerSecond: 0, peaks: null });
    } finally {
      await server.close();
    }
  });
});
