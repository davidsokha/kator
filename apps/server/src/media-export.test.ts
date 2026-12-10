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

describe('Gate 6 — Kator authoritative FFmpeg MP4 export (ADR-G6-01)', () => {
  it('preserves timeline gaps, stage dimensions, A/V sync, original SHA-256, and HTTP 400/409 checks', async () => {
    const dir = makeTempDir('kator-export-gap-');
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
    const { filmHtml, metadata } = created.manager.readState();
    // Move second clip from at="1" to at="2" to create a 1-second timeline gap (total duration = 3.0s).
    const gappedHtml = filmHtml.replace('at="1"', 'at="2"');

    const exportDir = path.join(dir, 'exports');
    const manager = new MediaExportManager({ exportDir });
    const job = manager.startExport({
      filmHtml: gappedHtml,
      metadata,
      baseRevision: metadata.activeRevision,
      outputFilename: 'gapped-3s.mp4',
    });
    const done = await manager.waitForJob(job.jobId);
    expect(done?.status).toBe('completed');
    expect(done?.outputPath && fs.existsSync(done.outputPath)).toBe(true);

    // Verify exported MP4 duration is ~3.0s (preserving the 1s gap, not 2.0s!).
    const probe = spawnSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type,codec_name,width,height,duration',
        '-of',
        'json',
        done!.outputPath!,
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
    expect(Math.abs(Number(vStream?.duration ?? 0) - 3.0)).toBeLessThan(0.15);
    expect(Math.abs(Number(vStream?.duration ?? 0) - Number(aStream?.duration ?? 0))).toBeLessThan(
      0.1,
    );

    // Duplicate filename must not overwrite existing output.
    expect(() =>
      manager.startExport({
        filmHtml: gappedHtml,
        metadata,
        baseRevision: metadata.activeRevision,
        outputFilename: 'gapped-3s.mp4',
      }),
    ).toThrow(/EXPORT_FILE_EXISTS/);

    // Originals byte-for-byte untouched.
    expect(createHash('sha256').update(fs.readFileSync(clipA)).digest('hex')).toBe(hashABefore);
    expect(createHash('sha256').update(fs.readFileSync(clipB)).digest('hex')).toBe(hashBBefore);

    // HTTP route check: 400 missing baseRevision, 409 stale revision.
    const sessionManager = new SessionManager(created.manager, { adapters: [] });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, {
      projectManager: created.manager,
      sessionManager,
    });
    try {
      const headers = {
        authorization: `Bearer ${config.capabilityToken}`,
        'content-type': 'application/json',
      };
      const missingRes = await fetch(`${server.url}/api/projects/${metadata.projectId}/export`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      expect(missingRes.status).toBe(400);

      const staleRes = await fetch(`${server.url}/api/projects/${metadata.projectId}/export`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ baseRevision: 'rev-stale-9999' }),
      });
      expect(staleRes.status).toBe(409);
    } finally {
      await server.close();
      created.manager.close();
    }
  }, 25_000);

  it('verifies decoded silence on muted tracks, black frames on hidden tracks, fail-closed on unsupported elements, and cancel cleanup', async () => {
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
      baseRevision: metadata.activeRevision,
      outputFilename: 'muted-hidden.mp4',
    });
    const done = await manager.waitForJob(job.jobId);
    expect(done?.status).toBe('completed');

    // Verify decoded audio is silent via FFmpeg volumedetect.
    const vol = spawnSync(
      'ffmpeg',
      ['-i', done!.outputPath!, '-af', 'volumedetect', '-f', 'null', '-'],
      { encoding: 'utf8' },
    );
    const maxVolMatch = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(vol.stderr);
    expect(maxVolMatch).toBeTruthy();
    expect(Number(maxVolMatch![1])).toBeLessThan(-60);

    // Verify decoded video frames on hidden track are black (YUV luma YAVG <= 17).
    const luma = spawnSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        `movie=${done!.outputPath!.replace(/\\/g, '/').replace(/:/g, '\\:')},signalstats`,
        '-show_entries',
        'frame_tags=lavfi.signalstats.YAVG',
        '-of',
        'csv=p=0',
      ],
      { encoding: 'utf8' },
    );
    expect(luma.status).toBe(0);
    const yavgs = luma.stdout
      .trim()
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .map(Number)
      .filter((n) => Number.isFinite(n));
    expect(yavgs.length).toBeGreaterThanOrEqual(20);
    expect(Math.max(...yavgs)).toBeLessThanOrEqual(17);

    // Verify hidden-only track (not muted) keeps audio audible while picture is black.
    const hiddenOnlyHtml = filmHtml.replace('<section ', '<section hidden ');
    const hiddenJob = manager.startExport({
      filmHtml: hiddenOnlyHtml,
      metadata,
      baseRevision: metadata.activeRevision,
      outputFilename: 'hidden-audible.mp4',
    });
    const hiddenDone = await manager.waitForJob(hiddenJob.jobId);
    expect(hiddenDone?.status).toBe('completed');
    const hiddenVol = spawnSync(
      'ffmpeg',
      ['-i', hiddenDone!.outputPath!, '-af', 'volumedetect', '-f', 'null', '-'],
      { encoding: 'utf8' },
    );
    const hiddenMaxVol = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(hiddenVol.stderr);
    expect(hiddenMaxVol).toBeTruthy();
    expect(Number(hiddenMaxVol![1])).toBeGreaterThan(-30);

    // Fail-closed on unsupported <iframe> element (never silently omitted).
    const iframeHtml = filmHtml.replace(
      '</section>',
      '<iframe id="t1" src="title.html#t=0,1" at="0"></iframe></section>',
    );
    const badJob = manager.startExport({
      filmHtml: iframeHtml,
      metadata,
      baseRevision: metadata.activeRevision,
      outputFilename: 'unsupported.mp4',
    });
    const badDone = await manager.waitForJob(badJob.jobId);
    expect(badDone?.status).toBe('failed');
    expect(badDone?.error).toContain('UNSUPPORTED_EXPORT_ELEMENT');

    // Cancellation cleanup leaves zero .tmp files.
    const cancelJob = manager.startExport({
      filmHtml,
      metadata,
      baseRevision: metadata.activeRevision,
      outputFilename: 'cancelled.mp4',
    });
    await manager.cancelAllAndWait();
    expect(manager.getJob(cancelJob.jobId)?.status).toBe('cancelled');
    expect(fs.readdirSync(exportDir).filter((n) => n.includes('.tmp.'))).toHaveLength(0);

    created.manager.close();
  }, 25_000);

  it('exports silent 29.97 fps video end-to-end via HTTP /export and polling', async () => {
    const dir = makeTempDir('kator-export-ntsc-http-');
    const mediaDir = path.join(dir, 'media');
    const projectDir = path.join(dir, 'project');
    const stateDir = path.join(dir, 'state');
    fs.mkdirSync(mediaDir, { recursive: true });
    const silentNtsc = path.join(mediaDir, 'silent-ntsc.mp4');
    const gen = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1:size=640x360:rate=30000/1001',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        silentNtsc,
      ],
      { stdio: 'pipe' },
    );
    expect(gen.status).toBe(0);

    const created = createProjectFromMedia({ projectDir, mediaDir, stateDir });
    const sessionManager = new SessionManager(created.manager, { adapters: [] });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, {
      projectManager: created.manager,
      sessionManager,
    });

    try {
      const projectId = created.metadata.projectId;
      const startRes = await fetch(`${server.url}/api/projects/${projectId}/export`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${config.capabilityToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ baseRevision: created.metadata.activeRevision }),
      });
      expect(startRes.status).toBe(202);
      const started = (await startRes.json()) as { jobId: string };

      let finalJob: { status: string; outputPath?: string } | null = null;
      for (let i = 0; i < 60; i += 1) {
        const pollRes = await fetch(
          `${server.url}/api/projects/${projectId}/export/${started.jobId}`,
          { headers: { authorization: `Bearer ${config.capabilityToken}` } },
        );
        finalJob = (await pollRes.json()) as { status: string; outputPath?: string };
        if (finalJob.status !== 'running') break;
        await new Promise((r) => setTimeout(r, 150));
      }
      expect(finalJob?.status).toBe('completed');
      expect(finalJob?.outputPath && fs.existsSync(finalJob.outputPath)).toBe(true);

      const rateProbe = spawnSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=r_frame_rate',
          '-of',
          'csv=p=0',
          finalJob!.outputPath!,
        ],
        { encoding: 'utf8' },
      );
      expect(rateProbe.status).toBe(0);
      expect(rateProbe.stdout.trim()).toBe('30000/1001');
    } finally {
      await server.close();
      created.manager.close();
    }
  }, 25_000);
});
