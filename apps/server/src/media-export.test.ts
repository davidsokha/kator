import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultServerConfig, startLocalServer } from './index.js';
import { MediaExportManager, type OpenFilmRenderInvocation } from './media-export.js';
import { createProjectFromMedia } from './project-launch.js';
import { SessionManager } from './agent/session-manager.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function synthesizeClip(outPath: string, durationSec: number, freq: number): void {
  const gen = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=duration=${String(durationSec)}:size=640x360:rate=30`,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${String(freq)}:duration=${String(durationSec)}`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      outPath,
    ],
    { stdio: 'pipe' },
  );
  if (gen.status !== 0) {
    throw new Error(`ffmpeg fixture synthesis failed: ${gen.stderr?.toString('utf8') ?? ''}`);
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore Windows temp SQLite locks.
    }
  }
});

describe('Gate 6 — Integrated OpenFilm MP4 export', () => {
  it('enforces mandatory baseRevision, stale revision (409), no-overwrite (409), single concurrency (409), and original SHA-256 verification', async () => {
    const dir = makeTempDir('kator-export-openfilm-');
    const mediaDir = path.join(dir, 'media');
    const projectDir = path.join(dir, 'project');
    const stateDir = path.join(dir, 'state');
    fs.mkdirSync(mediaDir, { recursive: true });
    const clipA = path.join(mediaDir, 'clip-a.mp4');
    synthesizeClip(clipA, 1, 440);
    const hashBefore = createHash('sha256').update(fs.readFileSync(clipA)).digest('hex');

    const created = createProjectFromMedia({ projectDir, mediaDir, stateDir });
    const { filmHtml, metadata } = created.manager.readState();
    const exportDir = path.join(dir, 'exports');

    const invocations: OpenFilmRenderInvocation[] = [];
    let releaseRender!: () => void;
    const renderGate = new Promise<void>((r) => {
      releaseRender = r;
    });

    const manager = new MediaExportManager({
      projectDir,
      exportDir,
      renderer: async (inv) => {
        invocations.push(inv);
        inv.onProgress(0.5);
        await renderGate;
        if (inv.signal.aborted) throw new Error('EXPORT_CANCELLED');
        fs.writeFileSync(inv.outputPath, Buffer.from('mock-mp4-bytes'));
        inv.onProgress(1);
      },
    });

    // Missing baseRevision rejected
    expect(() => manager.startExport({ filmHtml, metadata, baseRevision: '' })).toThrow(
      /BASE_REVISION_REQUIRED/,
    );

    // Stale baseRevision rejected
    expect(() =>
      manager.startExport({ filmHtml, metadata, baseRevision: 'rev-stale-9999' }),
    ).toThrow(/STALE_REVISION/);

    // Start valid export
    const job = manager.startExport({
      filmHtml,
      metadata,
      baseRevision: metadata.activeRevision,
      outputFilename: 'final.mp4',
    });
    expect(job.status).toBe('running');

    // Second concurrent export rejected
    expect(() =>
      manager.startExport({
        filmHtml,
        metadata,
        baseRevision: metadata.activeRevision,
        outputFilename: 'second.mp4',
      }),
    ).toThrow(/EXPORT_ALREADY_RUNNING/);

    releaseRender();
    const completed = await manager.waitForJob(job.jobId);
    expect(completed?.status).toBe('completed');
    expect(completed?.progress).toBe(1);
    expect(completed?.outputPath).toBe(path.join(exportDir, 'final.mp4'));
    expect(invocations).toHaveLength(1);
    // Must render inside an isolated immutable stage directory (not the live projectDir)
    expect(invocations[0]?.projectDir).not.toBe(projectDir);
    expect(invocations[0]?.projectDir).toContain('.render-stage-');
    // Stage directory must be cleaned up after completion
    expect(fs.existsSync(invocations[0]!.projectDir)).toBe(false);
    expect(invocations[0]?.fps).toBe('30/1');

    // Duplicate filename must not overwrite existing output
    expect(() =>
      manager.startExport({
        filmHtml,
        metadata,
        baseRevision: metadata.activeRevision,
        outputFilename: 'final.mp4',
      }),
    ).toThrow(/EXPORT_FILE_EXISTS/);

    // Original untouched
    expect(createHash('sha256').update(fs.readFileSync(clipA)).digest('hex')).toBe(hashBefore);
    created.manager.close();
  });

  it('cancels active export cleanly on cancelAllAndWait() and leaves zero .tmp files', async () => {
    const dir = makeTempDir('kator-export-cancel-');
    const mediaDir = path.join(dir, 'media');
    const projectDir = path.join(dir, 'project');
    const stateDir = path.join(dir, 'state');
    fs.mkdirSync(mediaDir, { recursive: true });
    synthesizeClip(path.join(mediaDir, 'clip-1.mp4'), 1, 440);

    const created = createProjectFromMedia({ projectDir, mediaDir, stateDir });
    const { filmHtml, metadata } = created.manager.readState();
    const exportDir = path.join(dir, 'exports');

    let renderStarted!: () => void;
    const startedPromise = new Promise<void>((r) => {
      renderStarted = r;
    });

    const manager = new MediaExportManager({
      projectDir,
      exportDir,
      renderer: (inv) =>
        new Promise<void>((_resolve, reject) => {
          fs.writeFileSync(inv.outputPath, Buffer.from('partial'));
          renderStarted();
          inv.signal.addEventListener('abort', () => reject(new Error('EXPORT_CANCELLED')), {
            once: true,
          });
        }),
    });

    const job = manager.startExport({
      filmHtml,
      metadata,
      baseRevision: metadata.activeRevision,
      outputFilename: 'cancelled.mp4',
    });
    await startedPromise;
    await manager.cancelAllAndWait();

    const finalState = manager.getJob(job.jobId);
    expect(finalState?.status).toBe('cancelled');
    expect(fs.readdirSync(exportDir).filter((n) => n.includes('.tmp.'))).toHaveLength(0);
    created.manager.close();
  });

  it('enforces HTTP 400 missing baseRevision and 409 stale revision on /api/projects/:id/export', async () => {
    const dir = makeTempDir('kator-export-http-');
    const mediaDir = path.join(dir, 'media');
    const projectDir = path.join(dir, 'project');
    const stateDir = path.join(dir, 'state');
    fs.mkdirSync(mediaDir, { recursive: true });
    synthesizeClip(path.join(mediaDir, 'clip-a.mp4'), 1, 440);

    const created = createProjectFromMedia({ projectDir, mediaDir, stateDir });
    const sessionManager = new SessionManager(created.manager, { adapters: [] });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, {
      projectManager: created.manager,
      sessionManager,
    });

    try {
      const projectId = created.metadata.projectId;
      const headers = {
        authorization: `Bearer ${config.capabilityToken}`,
        'content-type': 'application/json',
      };

      const missingRevRes = await fetch(`${server.url}/api/projects/${projectId}/export`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      expect(missingRevRes.status).toBe(400);

      const staleRevRes = await fetch(`${server.url}/api/projects/${projectId}/export`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ baseRevision: 'rev-stale-9999' }),
      });
      expect(staleRevRes.status).toBe(409);
    } finally {
      await server.close();
      created.manager.close();
    }
  });
});
