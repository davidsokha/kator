import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', async (original) => {
  const { withScriptSpawn } = await import('./test-support/script-spawn.js');
  return withScriptSpawn(await original());
});
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { MediaExportManager, measurePeakDb } from './media-export.js';
import { sha256FileContents } from './media-import.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeClip(outPath: string, durationSec: number): void {
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=320x180:rate=30:d=${String(durationSec)}`,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=440:duration=${String(durationSec)}`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      outPath,
    ],
    { stdio: 'pipe' },
  );
}

function fileHash(p: string): string {
  return createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function buildMetadata(clipPath: string, durationFrames: number): ProjectMetadata {
  return {
    schemaVersion: 1,
    projectId: 'proj-rel-cleanup',
    name: 'Export Reliability',
    defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
    activeRevision: 'rev-0001',
    locks: [],
    assets: [
      {
        assetId: 'asset-01',
        aliasPath: `assets/originals/${path.basename(clipPath)}`,
        locator: clipPath,
        sha256: sha256FileContents(clipPath),
        duration: createRationalTime(durationFrames, 30, 1),
        codec: 'h264',
        width: 320,
        height: 180,
        readOnly: true,
      },
    ],
  } as ProjectMetadata;
}

function buildHtml(clipPath: string, durationSec: number): string {
  return `<!doctype html><html><head><meta name="viewport" content="width=320, height=180"></head><body><section id="v1"><video id="v" src="assets/originals/${path.basename(clipPath)}#t=0,${String(durationSec)}" at="0"></video></section></body></html>`;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('export cancellation, failure cleanup, and original preservation', () => {
  it('refuses invalid exact filenames and refuses overwriting originals directly, via hardlink, via symlink, or via mid-render TOCTOU swap', async () => {
    const dir = makeTempDir('kator-exp-orig-');
    const mediaDir = path.join(dir, 'media');
    const exportDir = path.join(dir, 'exports');
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.mkdirSync(exportDir, { recursive: true });

    const clip = path.join(mediaDir, 'orig.mp4');
    makeClip(clip, 3);
    const origHash = fileHash(clip);
    const metadata = buildMetadata(clip, 90);
    const html = buildHtml(clip, 3);

    const manager = new MediaExportManager({ exportDir });

    for (const bad of ['', '.', '..']) {
      expect(() =>
        manager.startExport({
          filmHtml: html,
          metadata,
          baseRevision: metadata.activeRevision,
          outputFilename: bad,
          exactFilename: true,
        }),
      ).toThrow('EXPORT_FILENAME_INVALID');
    }

    expect(() =>
      manager.startExport({
        filmHtml: html,
        metadata,
        baseRevision: metadata.activeRevision,
        outputDirectory: mediaDir,
        outputFilename: 'orig.mp4',
        exactFilename: true,
        overwrite: true,
      }),
    ).toThrow('EXPORT_WOULD_REPLACE_ORIGINAL');

    const hardlink = path.join(exportDir, 'hard.mp4');
    fs.linkSync(clip, hardlink);
    expect(() =>
      manager.startExport({
        filmHtml: html,
        metadata,
        baseRevision: metadata.activeRevision,
        outputFilename: 'hard.mp4',
        exactFilename: true,
        overwrite: true,
      }),
    ).toThrow('EXPORT_WOULD_REPLACE_ORIGINAL');
    fs.unlinkSync(hardlink);

    if (process.platform !== 'win32') {
      // Linking a file requires elevated privilege on Windows; directory junctions do not.
      const sym = path.join(exportDir, 'sym.mp4');
      fs.symlinkSync(clip, sym);
      expect(() =>
        manager.startExport({
          filmHtml: html,
          metadata,
          baseRevision: metadata.activeRevision,
          outputFilename: 'sym.mp4',
          exactFilename: true,
          overwrite: true,
        }),
      ).toThrow('EXPORT_FILE_EXISTS');
      fs.unlinkSync(sym);
    }

    const symDir = path.join(dir, 'sym-media');
    fs.symlinkSync(mediaDir, symDir, process.platform === 'win32' ? 'junction' : 'dir');
    expect(() =>
      manager.startExport({
        filmHtml: html,
        metadata,
        baseRevision: metadata.activeRevision,
        outputDirectory: symDir,
        outputFilename: 'orig.mp4',
        exactFilename: true,
        overwrite: true,
      }),
    ).toThrow('EXPORT_WOULD_REPLACE_ORIGINAL');

    const prevStreamCopy = process.env['KATOR_EXPORT_STREAM_COPY'];
    const prevEnc = process.env['KATOR_EXPORT_ENCODER'];
    process.env['KATOR_EXPORT_STREAM_COPY'] = 'off';
    process.env['KATOR_EXPORT_ENCODER'] = 'software';
    const racePath = path.join(exportDir, 'toctou.mp4');
    try {
      const job = manager.startExport({
        filmHtml: html,
        metadata,
        baseRevision: metadata.activeRevision,
        outputFilename: 'toctou.mp4',
        exactFilename: true,
        overwrite: true,
      });
      const deadline = Date.now() + 10_000;
      let sawTmp = false;
      while (Date.now() < deadline) {
        if (fs.readdirSync(exportDir).some((f) => f.includes('.tmp.'))) {
          sawTmp = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(sawTmp).toBe(true);
      fs.linkSync(clip, racePath);
      const done = await manager.waitForJob(job.jobId);
      expect(done?.status).toBe('failed');
      expect(done?.error).toContain('EXPORT_WOULD_REPLACE_ORIGINAL');
      expect(fileHash(clip)).toBe(origHash);
      expect(fileHash(racePath)).toBe(origHash);
      expect(fs.readdirSync(exportDir).filter((f) => f.includes('.tmp.'))).toEqual([]);
    } finally {
      if (prevStreamCopy === undefined) delete process.env['KATOR_EXPORT_STREAM_COPY'];
      else process.env['KATOR_EXPORT_STREAM_COPY'] = prevStreamCopy;
      if (prevEnc === undefined) delete process.env['KATOR_EXPORT_ENCODER'];
      else process.env['KATOR_EXPORT_ENCODER'] = prevEnc;
    }

    expect(fileHash(clip)).toBe(origHash);
  }, 30_000);

  it('preserves existing overwrite target bytes when export fails or cancels mid-render', async () => {
    const dir = makeTempDir('kator-exp-overwrite-');
    const mediaDir = path.join(dir, 'media');
    const exportDir = path.join(dir, 'exports');
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.mkdirSync(exportDir, { recursive: true });

    const clip = path.join(mediaDir, 'clip.mp4');
    makeClip(clip, 4);
    const origHash = fileHash(clip);
    const metadata = buildMetadata(clip, 120);
    const html = buildHtml(clip, 4);

    const existing = path.join(exportDir, 'target.mp4');
    const sentinel = Buffer.from('preserve-existing-export-bytes');
    fs.writeFileSync(existing, sentinel);

    const manager = new MediaExportManager({ exportDir });
    const prevStreamCopy = process.env['KATOR_EXPORT_STREAM_COPY'];
    const prevEnc = process.env['KATOR_EXPORT_ENCODER'];
    process.env['KATOR_EXPORT_STREAM_COPY'] = 'off';
    process.env['KATOR_EXPORT_ENCODER'] = 'software';
    try {
      const cancelJob = manager.startExport({
        filmHtml: html,
        metadata,
        baseRevision: metadata.activeRevision,
        outputFilename: 'target.mp4',
        exactFilename: true,
        overwrite: true,
      });
      const deadline = Date.now() + 10_000;
      let sawCancelTmp = false;
      while (Date.now() < deadline) {
        if (fs.readdirSync(exportDir).some((f) => f.includes('.tmp.'))) {
          sawCancelTmp = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(sawCancelTmp).toBe(true);
      expect(manager.cancel(cancelJob.jobId)).toBe(true);
      const cancelled = await manager.waitForJob(cancelJob.jobId);
      expect(cancelled?.status).toBe('cancelled');
      expect(fs.readFileSync(existing)).toEqual(sentinel);
      expect(fs.readdirSync(exportDir).filter((f) => f.includes('.tmp.'))).toEqual([]);

      const tamperJob = manager.startExport({
        filmHtml: html,
        metadata,
        baseRevision: metadata.activeRevision,
        outputFilename: 'target.mp4',
        exactFilename: true,
        overwrite: true,
      });
      const tamperDeadline = Date.now() + 10_000;
      let sawTamperTmp = false;
      while (Date.now() < tamperDeadline) {
        if (fs.readdirSync(exportDir).some((f) => f.includes('.tmp.'))) {
          sawTamperTmp = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(sawTamperTmp).toBe(true);
      fs.appendFileSync(clip, Buffer.from([0xca, 0xfe]));
      const tampered = await manager.waitForJob(tamperJob.jobId);
      expect(tampered?.status).toBe('failed');
      expect(tampered?.error).toContain('ORIGINAL_MEDIA_MODIFIED_DURING_EXPORT');
      expect(fs.readFileSync(existing)).toEqual(sentinel);
      expect(fs.readdirSync(exportDir).filter((f) => f.includes('.tmp.'))).toEqual([]);
      expect(fileHash(clip)).not.toBe(origHash);
    } finally {
      if (prevStreamCopy === undefined) delete process.env['KATOR_EXPORT_STREAM_COPY'];
      else process.env['KATOR_EXPORT_STREAM_COPY'] = prevStreamCopy;
      if (prevEnc === undefined) delete process.env['KATOR_EXPORT_ENCODER'];
      else process.env['KATOR_EXPORT_ENCODER'] = prevEnc;
    }
  }, 30_000);

  it('aborts and reaps sibling chunk subprocesses when one chunk fails, leaving no temp artifacts or live children', async () => {
    const dir = makeTempDir('kator-exp-chunk-abort-');
    const mediaDir = path.join(dir, 'media');
    const exportDir = path.join(dir, 'exports');
    const pidLog = path.join(dir, 'pids.log');
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.mkdirSync(exportDir, { recursive: true });

    const clip = path.join(mediaDir, 'clip.mp4');
    makeClip(clip, 4);
    const metadata = buildMetadata(clip, 120);
    const html = buildHtml(clip, 4);

    const stub = path.join(dir, 'fake-ffmpeg.mjs');
    fs.writeFileSync(
      stub,
      [
        '#!/usr/bin/env node',
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        'const args = process.argv.slice(2);',
        "const base = path.basename(args[args.length - 1] || '');",
        "if (args.includes('color=c=black:s=256x256:r=30:d=0.1')) process.exit(1);",
        "if (base === 'chunk-0.mp4') {",
        `  fs.appendFileSync(${JSON.stringify(pidLog)}, process.pid + '\\n');`,
        "  setTimeout(() => { process.stderr.write('SIMULATED_CHUNK_0_FAILURE\\n'); process.exit(1); }, 300);",
        "} else if (base === 'chunk-1.mp4' || base === 'audio.m4a') {",
        `  fs.appendFileSync(${JSON.stringify(pidLog)}, process.pid + '\\n');`,
        '  setTimeout(() => process.exit(0), 15_000);',
        '} else {',
        "  process.stderr.write('SINGLE_PASS_FALLBACK_FAILED\\n');",
        '  process.exit(1);',
        '}',
      ].join('\n'),
      { mode: 0o755 },
    );

    const manager = new MediaExportManager({ exportDir, ffmpegBin: stub });
    const prevStreamCopy = process.env['KATOR_EXPORT_STREAM_COPY'];
    const prevEnc = process.env['KATOR_EXPORT_ENCODER'];
    const prevChunks = process.env['KATOR_EXPORT_CHUNKS'];
    process.env['KATOR_EXPORT_STREAM_COPY'] = 'off';
    process.env['KATOR_EXPORT_ENCODER'] = 'software';
    process.env['KATOR_EXPORT_CHUNKS'] = '2';
    try {
      const job = manager.startExport({
        filmHtml: html,
        metadata,
        baseRevision: metadata.activeRevision,
        outputFilename: 'chunk-fail.mp4',
      });
      const t0 = Date.now();
      const done = await manager.waitForJob(job.jobId);
      const elapsedMs = Date.now() - t0;
      expect(done?.status).toBe('failed');
      expect(elapsedMs).toBeLessThan(5_000);
      const pids = fs.readFileSync(pidLog, 'utf8').trim().split('\n').filter(Boolean).map(Number);
      expect(pids.length).toBeGreaterThanOrEqual(2);
      for (const pid of pids) {
        expect(isPidAlive(pid), `sibling PID ${String(pid)} must be dead before settlement`).toBe(
          false,
        );
      }
      expect(fs.readdirSync(exportDir).filter((f) => f.includes('.tmp.'))).toEqual([]);
      expect(manager.hasRunningJob()).toBe(false);
    } finally {
      if (prevStreamCopy === undefined) delete process.env['KATOR_EXPORT_STREAM_COPY'];
      else process.env['KATOR_EXPORT_STREAM_COPY'] = prevStreamCopy;
      if (prevEnc === undefined) delete process.env['KATOR_EXPORT_ENCODER'];
      else process.env['KATOR_EXPORT_ENCODER'] = prevEnc;
      if (prevChunks === undefined) delete process.env['KATOR_EXPORT_CHUNKS'];
      else process.env['KATOR_EXPORT_CHUNKS'] = prevChunks;
    }
  }, 20_000);

  it('waits for measurePeakDb child exit on abort before resolving', async () => {
    const dir = makeTempDir('kator-peak-abort-');
    const pidFile = path.join(dir, 'peak.pid');
    const stub = path.join(dir, 'fake-peak.mjs');
    fs.writeFileSync(
      stub,
      `#!/usr/bin/env node
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
setTimeout(() => process.exit(0), 15_000);
`,
      { mode: 0o755 },
    );

    const controller = new AbortController();
    const promise = measurePeakDb(path.join(dir, 'dummy.mp4'), stub, controller.signal);
    const deadline = Date.now() + 5_000;
    while (!fs.existsSync(pidFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15));
    }
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    expect(isPidAlive(pid)).toBe(true);
    controller.abort();
    const result = await promise;
    expect(result).toBeUndefined();
    expect(isPidAlive(pid)).toBe(false);
  }, 15_000);
});
