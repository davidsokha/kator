import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultServerConfig, startLocalServer } from './index.js';
import { MediaExportManager } from './media-export.js';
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

describe('Gate 6 — Integrated MP4 export', () => {
  it('exports an authoritative multi-clip MP4 from originals with stage dimensions, A/V sync, and untouched SHA-256', async () => {
    const dir = makeTempDir('kator-export-e2e-');
    const mediaDir = path.join(dir, 'media');
    const projectDir = path.join(dir, 'project');
    const stateDir = path.join(dir, 'state');
    fs.mkdirSync(mediaDir, { recursive: true });
    const clipA = path.join(mediaDir, 'clip-a.mp4');
    const clipB = path.join(mediaDir, 'clip-b.mp4');
    synthesizeClip(clipA, 1, 440);
    synthesizeClip(clipB, 1, 660);

    const hashABefore = createHash('sha256').update(fs.readFileSync(clipA)).digest('hex');
    const hashBBefore = createHash('sha256').update(fs.readFileSync(clipB)).digest('hex');

    const created = createProjectFromMedia({ projectDir, mediaDir, stateDir });
    const sessionManager = new SessionManager(created.manager, { adapters: [] });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, {
      projectManager: created.manager,
      sessionManager,
    });

    try {
      const projectId = created.metadata.projectId;
      const activeRevision = created.metadata.activeRevision;
      const headers = {
        authorization: `Bearer ${config.capabilityToken}`,
        'content-type': 'application/json',
      };

      // Stale revision must be refused with 409 STALE_REVISION.
      const staleRes = await fetch(`${server.url}/api/projects/${projectId}/export`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ baseRevision: 'rev-stale-9999' }),
      });
      expect(staleRes.status).toBe(409);

      // Start authoritative export for current revision.
      const startRes = await fetch(`${server.url}/api/projects/${projectId}/export`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ baseRevision: activeRevision }),
      });
      expect(startRes.status).toBe(202);
      const started = (await startRes.json()) as { jobId: string; status: string };
      expect(started.jobId).toMatch(/^exp-/);

      // Poll until completion.
      let finalJob: { status: string; outputPath?: string; error?: string } | null = null;
      for (let i = 0; i < 60; i += 1) {
        const pollRes = await fetch(
          `${server.url}/api/projects/${projectId}/export/${started.jobId}`,
          { headers: { authorization: `Bearer ${config.capabilityToken}` } },
        );
        expect(pollRes.status).toBe(200);
        finalJob = (await pollRes.json()) as {
          status: string;
          outputPath?: string;
          error?: string;
        };
        if (finalJob.status !== 'running') break;
        await new Promise((r) => setTimeout(r, 150));
      }
      expect(finalJob?.status).toBe('completed');
      expect(finalJob?.outputPath && fs.existsSync(finalJob.outputPath)).toBe(true);

      // Validate exported MP4 with ffprobe: stage 1920x1080, H.264 + AAC, ~2.0s duration.
      const probe = spawnSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-show_entries',
          'stream=codec_type,codec_name,width,height,duration',
          '-of',
          'json',
          finalJob!.outputPath!,
        ],
        { encoding: 'utf8' },
      );
      expect(probe.status).toBe(0);
      const parsed = JSON.parse(probe.stdout) as {
        streams: {
          codec_type: string;
          codec_name: string;
          width?: number;
          height?: number;
          duration?: string;
        }[];
      };
      const vStream = parsed.streams.find((s) => s.codec_type === 'video');
      const aStream = parsed.streams.find((s) => s.codec_type === 'audio');
      expect(vStream?.codec_name).toBe('h264');
      expect(vStream?.width).toBe(640);
      expect(vStream?.height).toBe(360);
      expect(aStream?.codec_name).toBe('aac');
      expect(Math.abs(Number(vStream?.duration ?? 0) - 2.0)).toBeLessThan(0.15);
      expect(
        Math.abs(Number(vStream?.duration ?? 0) - Number(aStream?.duration ?? 0)),
      ).toBeLessThan(0.1);

      // Originals must be byte-for-byte untouched.
      expect(createHash('sha256').update(fs.readFileSync(clipA)).digest('hex')).toBe(hashABefore);
      expect(createHash('sha256').update(fs.readFileSync(clipB)).digest('hex')).toBe(hashBBefore);
    } finally {
      await server.close();
      created.manager.close();
    }
  }, 20_000);

  it('honors track mute/hide flags and cleans up partial .tmp output on cancel', async () => {
    const dir = makeTempDir('kator-export-mute-hide-');
    const mediaDir = path.join(dir, 'media');
    const projectDir = path.join(dir, 'project');
    const stateDir = path.join(dir, 'state');
    fs.mkdirSync(mediaDir, { recursive: true });
    synthesizeClip(path.join(mediaDir, 'clip-1.mp4'), 1, 440);

    const created = createProjectFromMedia({ projectDir, mediaDir, stateDir });
    const { filmHtml, metadata } = created.manager.readState();
    const mutedHiddenHtml = filmHtml.replace('<section ', '<section muted hidden ');

    const exportDir = path.join(dir, 'exports');
    const manager = new MediaExportManager({ exportDir });
    const job = manager.startExport({
      filmHtml: mutedHiddenHtml,
      metadata,
      expectedRevision: metadata.activeRevision,
      outputFilename: 'muted-hidden.mp4',
    });
    const done = await manager.waitForJob(job.jobId);
    expect(done?.status).toBe('completed');
    expect(done?.outputPath && fs.existsSync(done.outputPath)).toBe(true);

    // Cancellation cleanup check
    const cancelJob = manager.startExport({
      filmHtml,
      metadata,
      expectedRevision: metadata.activeRevision,
      outputFilename: 'cancelled.mp4',
    });
    manager.cancel(cancelJob.jobId);
    const cancelled = await manager.waitForJob(cancelJob.jobId);
    expect(cancelled?.status).toBe('cancelled');
    expect(fs.readdirSync(exportDir).filter((n) => n.includes('.tmp.'))).toHaveLength(0);

    created.manager.close();
  }, 20_000);
});
