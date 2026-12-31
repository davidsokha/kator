import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PHASE_0_PROJECT_SCHEMA_VERSION } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { SessionManager } from './agent/session-manager.js';
import { createDefaultServerConfig, startLocalServer } from './index.js';
import { MEDIA_GRANT_TTL_SECONDS, MediaGrantSigner } from './media-access.js';
import {
  MediaExportManager,
  buildCompositionRenderPlan,
  validateExportedMp4,
} from './media-export.js';
import { MediaProxyManager, serveDerivedFile } from './media-proxy.js';
import { ProjectManager } from './project/project-manager.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256File(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('Gate 6 G6-D: integrated reliability, security, and lifecycle cleanup', () => {
  it('rejects genuinely expired signed grants with HTTP 401 while accepting valid grants', async () => {
    const dir = makeTempDir('kator-g6d-grant-');
    const mediaPath = path.join(dir, 'sample.mp4');
    // Minimal valid file bytes for media route testing (ffprobe not needed for raw media route).
    fs.writeFileSync(mediaPath, Buffer.alloc(1024, 0xaa));

    const pm = ProjectManager.initialize({
      projectDir: path.join(dir, 'project'),
      runtimeDir: path.join(dir, 'runtime'),
      metadata: {
        schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
        projectId: 'proj-grant-expiry',
        name: 'GrantExpiry',
        activeRevision: 'rev-0001',
        defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
        assets: [
          {
            assetId: 'asset-1',
            aliasPath: 'assets/originals/sample.mp4',
            locator: mediaPath,
            sha256: sha256File(mediaPath),
            duration: createRationalTime('60', 30, 1),
            codec: 'h264',
            width: 320,
            height: 180,
            readOnly: true,
          },
        ],
        locks: [],
      },
      initialFilmHtml:
        '<!doctype html><html><head><meta charset="utf-8"></head><body>' +
        '<section id="v1"><video id="c1" src="assets/originals/sample.mp4#t=0,2" at="0"></video></section>' +
        '</body></html>',
    });

    const signer = new MediaGrantSigner();
    const sessionManager = new SessionManager(pm, { adapters: [] });
    const cfg = createDefaultServerConfig(0);
    const srv = await startLocalServer(cfg, {
      projectManager: pm,
      sessionManager,
      mediaGrantSigner: signer,
    });
    try {
      const nowSec = Math.floor(Date.now() / 1000);
      const valid = signer.issue('proj-grant-expiry', 'asset-1', nowSec);
      const expired = signer.issue(
        'proj-grant-expiry',
        'asset-1',
        nowSec - MEDIA_GRANT_TTL_SECONDS - 10,
      );

      // Verify valid grant succeeds (200) and genuinely expired grant fails (401).
      const okRes = await fetch(
        `${srv.url}/api/projects/proj-grant-expiry/media/asset-1?grant=${encodeURIComponent(valid.grant)}`,
      );
      expect(okRes.status).toBe(200);
      await okRes.arrayBuffer();

      const expRes = await fetch(
        `${srv.url}/api/projects/proj-grant-expiry/media/asset-1?grant=${encodeURIComponent(expired.grant)}`,
      );
      expect(expRes.status).toBe(401);
      expect(signer.verify(expired.grant, 'proj-grant-expiry', 'asset-1', nowSec)).toBe(false);
    } finally {
      await srv.close();
      pm.close();
    }
  });

  it('releases media lease and destroys read stream on confirmed mid-flight HTTP disconnect', async () => {
    const dir = makeTempDir('kator-g6d-disconnect-');
    const derivedFile = path.join(dir, 'derived.mp4');
    // 4 MB file so streaming spans multiple chunks and can be aborted mid-flight.
    fs.writeFileSync(derivedFile, Buffer.alloc(4 * 1024 * 1024, 0x55));

    const signer = new MediaGrantSigner();
    const grant = signer.issue('proj-stream', 'asset-1').grant;
    const metadata = {
      schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
      projectId: 'proj-stream',
      name: 'StreamDisconnect',
      activeRevision: 'rev-0001',
      defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
      assets: [],
      locks: [],
    };

    let activeLeases = 0;
    let totalAcquired = 0;
    let totalReleased = 0;
    let streamStartedResolve: (() => void) | null = null;
    const streamStarted = new Promise<void>((r) => {
      streamStartedResolve = r;
    });

    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      serveDerivedFile(req, res, {
        url,
        metadata,
        projectId: 'proj-stream',
        assetId: 'asset-1',
        signer,
        filePath: derivedFile,
        contentType: 'video/mp4',
        acquireLease: () => {
          activeLeases += 1;
          totalAcquired += 1;
          streamStartedResolve?.();
          let released = false;
          return () => {
            if (!released) {
              released = true;
              activeLeases -= 1;
              totalReleased += 1;
            }
          };
        },
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      await new Promise<void>((resolve, reject) => {
        const req = http.get(
          `http://127.0.0.1:${String(port)}/derived?grant=${encodeURIComponent(grant)}`,
          (res) => {
            expect(res.statusCode).toBe(200);
            res.once('data', async () => {
              await streamStarted;
              expect(activeLeases).toBe(1);
              // Confirmed active-stream disconnect: destroy the client socket mid-flight.
              req.destroy();
              resolve();
            });
          },
        );
        req.on('error', (err) => {
          // Ignore ECONNRESET from our own req.destroy().
          if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err);
        });
      });

      // Wait briefly for server-side 'close' handler to run and release lease.
      for (let i = 0; i < 40 && activeLeases > 0; i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(totalAcquired).toBe(1);
      expect(totalReleased).toBe(1);
      expect(activeLeases).toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('releases pre-acquired lease if serveDerivedFile throws during stream setup', () => {
    const dir = makeTempDir('kator-g6d-setup-err-');
    const derivedFile = path.join(dir, 'derived.mp4');
    fs.writeFileSync(derivedFile, Buffer.alloc(1024, 0x11));

    const signer = new MediaGrantSigner();
    const grant = signer.issue('proj-setup', 'asset-1').grant;
    const metadata = {
      schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
      projectId: 'proj-setup',
      name: 'SetupError',
      activeRevision: 'rev-0001',
      defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
      assets: [],
      locks: [],
    };

    let activeLeases = 0;
    const openedFds: number[] = [];
    const closedFds: { readonly fd: number; readonly ok: boolean }[] = [];
    const realOpenSync = fs.openSync.bind(fs);
    const realCloseSync = fs.closeSync.bind(fs);
    const openSpy = vi.spyOn(fs, 'openSync').mockImplementation((...args) => {
      const fd = realOpenSync(...args);
      openedFds.push(fd);
      return fd;
    });
    const closeSpy = vi.spyOn(fs, 'closeSync').mockImplementation((fd) => {
      try {
        realCloseSync(fd);
        closedFds.push({ fd, ok: true });
      } catch (err) {
        closedFds.push({ fd, ok: false });
        throw err;
      }
    });
    const fakeReq = {
      method: 'GET',
      headers: {},
    } as unknown as IncomingMessage;
    const fakeRes = Object.assign(new EventEmitter(), {
      headersSent: false,
      destroyed: false,
      writableEnded: false,
      writeHead: () => {
        throw new Error('SIMULATED_WRITE_HEAD_FAILURE');
      },
      end: () => undefined,
      destroy: () => undefined,
    }) as unknown as ServerResponse;

    try {
      expect(() =>
        serveDerivedFile(fakeReq, fakeRes, {
          url: new URL(`http://127.0.0.1/derived?grant=${encodeURIComponent(grant)}`),
          metadata,
          projectId: 'proj-setup',
          assetId: 'asset-1',
          signer,
          filePath: derivedFile,
          contentType: 'video/mp4',
          acquireLease: () => {
            activeLeases += 1;
            return () => {
              activeLeases -= 1;
            };
          },
        }),
      ).toThrow('SIMULATED_WRITE_HEAD_FAILURE');
      expect(activeLeases).toBe(0);
      expect(openedFds.length).toBe(1);
      const case1Fd = openedFds[0]!;
      expect(closedFds).toEqual([{ fd: case1Fd, ok: true }]);

      // Case 2: createReadStream throws after writeHead succeeds -> must still close fd and release lease.
      // Reset per-case close log because Case 2 may legitimately reuse Case 1's numeric fd.
      closedFds.length = 0;
      const fakeRes2 = Object.assign(new EventEmitter(), {
        headersSent: false,
        destroyed: false,
        writableEnded: false,
        writeHead: () => fakeRes2,
        end: () => undefined,
        destroy: () => undefined,
      }) as unknown as ServerResponse;
      vi.spyOn(fs, 'createReadStream').mockImplementationOnce(() => {
        throw new Error('SIMULATED_STREAM_CREATE_FAILURE');
      });

      expect(() =>
        serveDerivedFile(fakeReq, fakeRes2, {
          url: new URL(`http://127.0.0.1/derived?grant=${encodeURIComponent(grant)}`),
          metadata,
          projectId: 'proj-setup',
          assetId: 'asset-1',
          signer,
          filePath: derivedFile,
          contentType: 'video/mp4',
          acquireLease: () => {
            activeLeases += 1;
            return () => {
              activeLeases -= 1;
            };
          },
        }),
      ).toThrow('SIMULATED_STREAM_CREATE_FAILURE');
      expect(activeLeases).toBe(0);
      expect(openedFds.length).toBe(2);
      const case2Fd = openedFds[1]!;
      expect(closedFds).toEqual([{ fd: case2Fd, ok: true }]);
    } finally {
      closeSpy.mockRestore();
      openSpy.mockRestore();
      vi.restoreAllMocks();
    }
  });

  it.skipIf(!hasFfmpeg())(
    'cancels an active FFmpeg export mid-render with zero .tmp artifacts, slot reuse, and clean recovery',
    async () => {
      const dir = makeTempDir('kator-g6d-export-cancel-');
      const srcVid = path.join(dir, 'long.mp4');
      // 8-second 720p video so FFmpeg is actively encoding when cancelled.
      execFileSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc=s=1280x720:r=30:d=8',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          srcVid,
        ],
        { stdio: 'pipe' },
      );

      const exportDir = path.join(dir, 'exports');
      const pm = ProjectManager.initialize({
        projectDir: path.join(dir, 'project'),
        runtimeDir: path.join(dir, 'runtime'),
        metadata: {
          schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
          projectId: 'proj-cancel',
          name: 'CancelExport',
          activeRevision: 'rev-0001',
          defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
          assets: [
            {
              assetId: 'v1-long',
              aliasPath: 'assets/originals/long.mp4',
              locator: srcVid,
              sha256: sha256File(srcVid),
              duration: createRationalTime('240', 30, 1),
              codec: 'h264',
              width: 1280,
              height: 720,
              readOnly: true,
            },
          ],
          locks: [],
        },
        initialFilmHtml:
          '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1280, height=720"></head><body>' +
          '<section id="v1"><video id="c1" src="assets/originals/long.mp4#t=0,8" at="0"></video></section>' +
          '</body></html>',
      });

      const prevStreamCopy = process.env['KATOR_EXPORT_STREAM_COPY'];
      process.env['KATOR_EXPORT_STREAM_COPY'] = 'off';
      const exp = new MediaExportManager({ exportDir });
      try {
        const state = pm.readState();
        const job = exp.startExport({
          filmHtml: state.filmHtml,
          metadata: state.metadata,
          baseRevision: state.metadata.activeRevision,
          outputFilename: 'cancelled-out.mp4',
        });

        // Poll until FFmpeg -progress pipe:1 reports active encoding (progress > 0)
        // and the temporary output file exists on disk before cancelling.
        const deadline = Date.now() + 10_000;
        let observedProgress = 0;
        while (Date.now() < deadline) {
          const current = exp.getJob(job.jobId);
          const dirFiles = fs.existsSync(exportDir) ? fs.readdirSync(exportDir) : [];
          if (
            current &&
            current.status === 'running' &&
            current.progress > 0 &&
            dirFiles.some((f) => f.includes('.tmp'))
          ) {
            observedProgress = current.progress;
            break;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(observedProgress).toBeGreaterThan(0);
        expect(observedProgress).toBeLessThan(1);

        expect(exp.cancel(job.jobId)).toBe(true);
        const done = await exp.waitForJob(job.jobId);
        expect(done?.status).toBe('cancelled');

        // Zero leftover .tmp or output files on disk.
        const files = fs.existsSync(exportDir) ? fs.readdirSync(exportDir) : [];
        expect(files).toEqual([]);

        // Subsequent export on the exact same filename succeeds (slot was cleanly released).
        const job2 = exp.startExport({
          filmHtml: state.filmHtml,
          metadata: state.metadata,
          baseRevision: state.metadata.activeRevision,
          outputFilename: 'cancelled-out.mp4',
        });
        const done2 = await exp.waitForJob(job2.jobId);
        expect(done2?.status, done2?.error).toBe('completed');
        expect(fs.existsSync(done2!.outputPath!)).toBe(true);

        // Atomic no-overwrite publication: pre-existing destination rejects at startExport()
        // and racing destination creation mid-render rejects at fs.linkSync() with zero .tmp artifacts.
        const existingPath = path.join(exportDir, 'existing-out.mp4');
        const sentinel = Buffer.from('existing-export-sentinel-bytes');
        fs.writeFileSync(existingPath, sentinel);
        expect(() =>
          exp.startExport({
            filmHtml: state.filmHtml,
            metadata: state.metadata,
            baseRevision: state.metadata.activeRevision,
            outputFilename: 'existing-out.mp4',
          }),
        ).toThrow('EXPORT_FILE_EXISTS');
        expect(fs.readFileSync(existingPath)).toEqual(sentinel);

        const racePath = path.join(exportDir, 'race-out.mp4');
        const raceSentinel = Buffer.from('race-export-sentinel-bytes');
        const raceJob = exp.startExport({
          filmHtml: state.filmHtml,
          metadata: state.metadata,
          baseRevision: state.metadata.activeRevision,
          outputFilename: 'race-out.mp4',
        });
        const raceDeadline = Date.now() + 10_000;
        while (Date.now() < raceDeadline) {
          const dirFiles = fs.existsSync(exportDir) ? fs.readdirSync(exportDir) : [];
          if (dirFiles.some((f) => f.includes('.tmp'))) {
            break;
          }
          await new Promise((r) => setTimeout(r, 15));
        }
        fs.writeFileSync(racePath, raceSentinel);
        const doneRace = await exp.waitForJob(raceJob.jobId);
        expect(doneRace?.status).toBe('failed');
        expect(doneRace?.error).toContain('EXPORT_FILE_EXISTS');
        expect(fs.readFileSync(racePath)).toEqual(raceSentinel);
        const leftoverTmp = fs.readdirSync(exportDir).filter((f) => f.includes('.tmp'));
        expect(leftoverTmp).toEqual([]);

        // Original tamper check: modifying original fails closed without writing output.
        fs.appendFileSync(srcVid, Buffer.from([0xde, 0xad, 0xbe, 0xef]));
        const job3 = exp.startExport({
          filmHtml: state.filmHtml,
          metadata: state.metadata,
          baseRevision: state.metadata.activeRevision,
          outputFilename: 'tampered-out.mp4',
        });
        const done3 = await exp.waitForJob(job3.jobId);
        expect(done3?.status).toBe('failed');
        expect(done3?.error).toContain('ORIGINAL_MEDIA_CHANGED');
        expect(fs.existsSync(path.join(exportDir, 'tampered-out.mp4'))).toBe(false);
      } finally {
        if (prevStreamCopy === undefined) delete process.env['KATOR_EXPORT_STREAM_COPY'];
        else process.env['KATOR_EXPORT_STREAM_COPY'] = prevStreamCopy;
        await exp.cancelAllAndWait();
        pm.close();
      }

      // Proxy manager cancelAllAndWait cleanly releases all leases on shutdown.
      const proxyMgr = new MediaProxyManager({ cacheDir: path.join(dir, 'proxy-cache') });
      await proxyMgr.cancelAllAndWait();
    },
    30_000,
  );

  it.skipIf(process.platform === 'win32')(
    'ignores high-volume ffprobe stderr in validateExportedMp4 and buildCompositionRenderPlan without deadlock or leakage',
    async () => {
      const dir = makeTempDir('kator-g6d-ffprobe-stderr-');
      const mediaFile = path.join(dir, 'clip.mp4');
      fs.writeFileSync(mediaFile, Buffer.alloc(1024, 0x22));
      const sentinel = 'PRIVATE_STDERR_SENTINEL_12345';
      const fakeFfprobe = path.join(dir, 'fake-ffprobe');
      fs.writeFileSync(
        fakeFfprobe,
        `#!/usr/bin/env node
const fail = process.env.KATOR_TEST_FFPROBE_FAIL === '1';
const payload = Buffer.from(${JSON.stringify(sentinel)} + '\\n' + 'e'.repeat(256 * 1024));
process.stderr.write(payload, () => {
  if (fail) process.exit(1);
  if (process.argv.includes('csv=p=0')) {
    process.stdout.write('audio\\n');
  } else {
    process.stdout.write(JSON.stringify({
      streams: [
        {
          codec_type: 'video',
          codec_name: 'h264',
          width: 320,
          height: 180,
          r_frame_rate: '30/1',
          duration: '1.0',
          nb_frames: '30',
        },
        {
          codec_type: 'audio',
          codec_name: 'aac',
          duration: '1.0',
        },
      ],
    }));
  }
  process.exit(0);
});
`,
        { mode: 0o755 },
      );

      // High-volume stderr with exit 0 must succeed promptly without blocking on the pipe buffer.
      const validated = await validateExportedMp4(
        mediaFile,
        { width: 320, height: 180, fpsNumerator: 30, fpsDenominator: 1, totalDurationSec: 1 },
        { ffprobeBin: fakeFfprobe, timeoutMs: 2_000 },
      );
      expect(validated.frameCount).toBe(30);

      const filmHtml =
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=320, height=180"></head><body>' +
        '<section id="v1"><video id="c1" src="assets/originals/clip.mp4#t=0,1" at="0"></video></section>' +
        '</body></html>';
      const metadata = {
        schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
        projectId: 'proj-ffprobe-stderr',
        name: 'FfprobeStderr',
        activeRevision: 'rev-0001',
        defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
        locks: [],
        assets: [
          {
            assetId: 'a1',
            aliasPath: 'assets/originals/clip.mp4',
            locator: mediaFile,
            sha256: sha256File(mediaFile),
            duration: createRationalTime('30', 30, 1),
            codec: 'h264',
            width: 320,
            height: 180,
            readOnly: true as const,
          },
        ],
      };
      const plan = await buildCompositionRenderPlan(filmHtml, metadata, {
        ffprobeBin: fakeFfprobe,
        signal: AbortSignal.timeout(2_000),
      });
      expect(plan.clips[0]?.hasAudio).toBe(true);

      // Non-zero exit must fail closed without exposing stderr content.
      const prevFail = process.env['KATOR_TEST_FFPROBE_FAIL'];
      process.env['KATOR_TEST_FFPROBE_FAIL'] = '1';
      try {
        await expect(
          validateExportedMp4(
            mediaFile,
            { width: 320, height: 180, fpsNumerator: 30, fpsDenominator: 1, totalDurationSec: 1 },
            { ffprobeBin: fakeFfprobe, timeoutMs: 2_000 },
          ),
        ).rejects.toThrow(/^EXPORT_OUTPUT_VALIDATION_FAILED$/);
        await expect(
          buildCompositionRenderPlan(filmHtml, metadata, {
            ffprobeBin: fakeFfprobe,
            signal: AbortSignal.timeout(2_000),
          }),
        ).rejects.not.toThrow(sentinel);
      } finally {
        if (prevFail === undefined) delete process.env['KATOR_TEST_FFPROBE_FAIL'];
        else process.env['KATOR_TEST_FFPROBE_FAIL'] = prevFail;
      }
    },
    10_000,
  );
});
