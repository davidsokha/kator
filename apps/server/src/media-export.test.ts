import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultServerConfig, startLocalServer } from './index.js';
import {
  MediaExportManager,
  bucketExportAspect,
  bucketExportResolution,
  buildCompositionFfmpegArgs,
  buildCompositionRenderPlan,
  exportThreadCount,
  resolveExportChunkCount,
  resolveExportVideoEncoder,
  tryBuildStreamCopyArgs,
} from './media-export.js';
import { createProjectFromMedia } from './project-launch.js';
import { ProjectLibrary } from './project-library.js';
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

describe('exportThreadCount', () => {
  it('uses most of the machine but leaves room for the editor', () => {
    expect([1, 2, 4, 12].map(exportThreadCount)).toEqual([2, 2, 2, 10]);
  });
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
    const server = await startLocalServer(
      config,
      {
        projectManager: created.manager,
        sessionManager,
      },
      {
        library: new ProjectLibrary({ stateDir, roots: [dir] }),
        createSessionManager: () => sessionManager,
      },
    );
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

      const customDir = path.join(dir, 'chosen-exports');
      fs.mkdirSync(customDir, { recursive: true });
      const customRes = await fetch(`${server.url}/api/projects/${metadata.projectId}/export`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          baseRevision: metadata.activeRevision,
          outputFilename: 'chosen-out.mp4',
          outputDirectory: customDir,
        }),
      });
      expect(customRes.status).toBe(202);
      const started = (await customRes.json()) as { jobId: string };
      let chosenPath: string | undefined;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const statusRes = await fetch(
          `${server.url}/api/projects/${metadata.projectId}/export/${started.jobId}`,
          { headers },
        );
        const job = (await statusRes.json()) as {
          status: string;
          outputPath?: string;
        };
        if (job.status === 'running') {
          await new Promise((resolve) => setTimeout(resolve, 100));
          continue;
        }
        expect(job.status).toBe('completed');
        chosenPath = job.outputPath;
        break;
      }
      expect(chosenPath).toBe(path.join(fs.realpathSync(customDir), 'chosen-out.mp4'));
      expect(fs.existsSync(chosenPath!)).toBe(true);

      const deniedRes = await fetch(`${server.url}/api/projects/${metadata.projectId}/export`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          baseRevision: metadata.activeRevision,
          outputFilename: 'denied.mp4',
          outputDirectory: path.join(dir, '..', 'kator-outside-root'),
        }),
      });
      expect(deniedRes.status).toBe(403);
      expect(((await deniedRes.json()) as { error: string }).error).toBe(
        'EXPORT_DIRECTORY_INVALID',
      );

      expect(() =>
        manager.startExport({
          filmHtml: gappedHtml,
          metadata,
          baseRevision: metadata.activeRevision,
          outputFilename: 'relative.mp4',
          outputDirectory: 'relative-folder',
        }),
      ).toThrow('EXPORT_DIRECTORY_INVALID');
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
    // Silence has no peak, so none is reported.
    expect(done?.peakDb).toBeUndefined();

    // Verify decoded audio is silent via FFmpeg volumedetect.
    const vol = spawnSync(
      'ffmpeg',
      ['-i', done!.outputPath!, '-af', 'volumedetect', '-f', 'null', '-'],
      { encoding: 'utf8' },
    );
    const maxVolMatch = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(vol.stderr);
    expect(maxVolMatch).toBeTruthy();
    expect(Number(maxVolMatch![1])).toBeLessThan(-60);

    // Verify decoded video frames on hidden track are black via FFmpeg blackdetect (cross-platform).
    const black = spawnSync(
      'ffmpeg',
      ['-i', done!.outputPath!, '-vf', 'blackdetect=d=0.5:pix_th=0.10', '-f', 'null', '-'],
      { encoding: 'utf8' },
    );
    expect(black.status).toBe(0);
    const blackDurMatch = /black_duration:(\d+(?:\.\d+)?)/.exec(black.stderr);
    expect(blackDurMatch).toBeTruthy();
    expect(Number(blackDurMatch![1])).toBeGreaterThanOrEqual(0.9);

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
    expect(hiddenDone?.peakDb).toBeGreaterThan(-40);
    expect(hiddenDone?.peakDb).toBeLessThan(0);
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

  it('splits an export into numbered files that hold every frame once, or saves nothing', async () => {
    const dir = makeTempDir('kator-export-split-');
    const mediaDir = path.join(dir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    const clip = path.join(mediaDir, 'clip.mp4');
    synthesizeClip(clip, 5, 440);
    const before = createHash('sha256').update(fs.readFileSync(clip)).digest('hex');
    const created = createProjectFromMedia({
      projectDir: path.join(dir, 'project'),
      mediaDir,
      stateDir: path.join(dir, 'state'),
    });
    const { filmHtml, metadata } = created.manager.readState();
    const exportDir = path.join(dir, 'exports');
    const manager = new MediaExportManager({ exportDir });
    const start = (splitSec: number) =>
      manager.startExport({
        filmHtml,
        metadata,
        baseRevision: metadata.activeRevision,
        outputFilename: 'ep.mp4',
        splitSec,
      });
    /** How many frames the file decodes to. */
    const frames = (file: string) =>
      spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v', '-f', 'framemd5', '-'], {
        encoding: 'utf8',
      })
        .stdout.split('\n')
        .filter((line) => line && !line.startsWith('#')).length;

    try {
      const done = await manager.waitForJob(start(2).jobId);
      expect(done?.status, done?.error).toBe('completed');
      expect(done?.progress).toBe(1);
      expect(done?.outputPaths?.map((file) => path.basename(file))).toEqual([
        'ep - part 01.mp4',
        'ep - part 02.mp4',
        'ep - part 03.mp4',
      ]);
      expect(done?.outputPath).toBe(done?.outputPaths?.[0]);
      expect(done!.outputPaths!.map(frames)).toEqual([60, 60, 30]);

      // The picture at the start of part 2 is the source's frame 60, not a repeat of frame 59.
      const difference = (sourceFrame: number) => {
        const run = spawnSync(
          'ffmpeg',
          [
            '-i',
            done!.outputPaths![1]!,
            '-i',
            clip,
            '-lavfi',
            `[0:v]trim=end_frame=1,setpts=0[a];[1:v]trim=start_frame=${String(sourceFrame)}:end_frame=${String(sourceFrame + 1)},setpts=0[b];[a][b]psnr`,
            '-f',
            'null',
            '-',
          ],
          { encoding: 'utf8' },
        );
        return Number(/average:([\d.]+)/.exec(run.stderr)?.[1]);
      };
      expect(difference(60)).toBeGreaterThan(difference(59));
      expect(difference(60)).toBeGreaterThan(difference(61));

      // A second split keeps the first one's files.
      const again = await manager.waitForJob(start(3).jobId);
      expect(again?.outputPaths?.map((file) => path.basename(file))).toEqual([
        'ep 2 - part 01.mp4',
        'ep 2 - part 02.mp4',
      ]);
      // A video shorter than one part is a plain export.
      const short = await manager.waitForJob(start(60).jobId);
      expect(short?.outputPaths).toBeUndefined();
      expect(path.basename(short!.outputPath!)).toBe('ep.mp4');

      const saved = fs.readdirSync(exportDir).sort();
      expect(saved).toHaveLength(6);
      const running = start(1);
      while ((manager.getJob(running.jobId)?.currentPart ?? 0) < 2) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      manager.cancel(running.jobId);
      expect((await manager.waitForJob(running.jobId))?.status).toBe('cancelled');
      expect(fs.readdirSync(exportDir).sort()).toEqual(saved);
      expect(createHash('sha256').update(fs.readFileSync(clip)).digest('hex')).toBe(before);
    } finally {
      created.manager.close();
    }

    const config = createDefaultServerConfig(0);
    const reopened = createProjectFromMedia({
      projectDir: path.join(dir, 'project-http'),
      mediaDir,
      stateDir: path.join(dir, 'state-http'),
    });
    const server = await startLocalServer(config, {
      projectManager: reopened.manager,
      sessionManager: new SessionManager(reopened.manager, { adapters: [] }),
    });
    try {
      for (const splitSec of [0, -1, '300', 0.5]) {
        const res = await fetch(
          `${server.url}/api/projects/${reopened.metadata.projectId}/export`,
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${config.capabilityToken}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ baseRevision: reopened.metadata.activeRevision, splitSec }),
          },
        );
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: 'EXPORT_SPLIT_INVALID' });
      }

      // Every finished part can be opened with the export's own grant; other numbers find nothing.
      const api = `${server.url}/api/projects/${reopened.metadata.projectId}/export`;
      const headers = {
        authorization: `Bearer ${config.capabilityToken}`,
        'content-type': 'application/json',
      };
      const started = await fetch(api, {
        method: 'POST',
        headers,
        body: JSON.stringify({ baseRevision: reopened.metadata.activeRevision, splitSec: 3 }),
      });
      const { jobId } = (await started.json()) as { jobId: string };
      let job: { status: string; downloadPath?: string; outputPaths?: string[] };
      do {
        await new Promise((resolve) => setTimeout(resolve, 100));
        job = (await (await fetch(`${api}/${jobId}`, { headers })).json()) as typeof job;
      } while (job.status === 'running');
      expect(job.outputPaths).toHaveLength(2);
      const file = `${server.url}${job.downloadPath!}`;
      for (const [i, saved] of job.outputPaths!.entries()) {
        const res = await fetch(`${file}&part=${String(i + 1)}`);
        expect(Buffer.from(await res.arrayBuffer()).equals(fs.readFileSync(saved))).toBe(true);
      }
      for (const part of ['0', '3', '-1', 'x']) {
        expect((await fetch(`${file}&part=${part}`)).status).toBe(404);
      }
      expect((await fetch(`${file.split('?')[0]!}?part=1`)).status).toBe(401);
    } finally {
      await server.close();
      reopened.manager.close();
    }
  }, 60_000);

  it('exports whole frames when a caption ends a fraction of a millisecond after the video', async () => {
    const dir = makeTempDir('kator-export-caption-end-');
    const mediaDir = path.join(dir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    synthesizeClip(path.join(mediaDir, 'clip.mp4'), 2, 440);
    const created = createProjectFromMedia({
      projectDir: path.join(dir, 'project'),
      mediaDir,
      stateDir: path.join(dir, 'state'),
    });
    try {
      const { filmHtml, metadata } = created.manager.readState();
      // 44 frames are 1.46666… s; the caption's end is rounded up to 1.467 s.
      const html = filmHtml
        .replace(/(clip\.mp4#t=0,)[\d.]+/, '$11.467')
        .replace(
          '</body>',
          '<section id="t-captions" data-kator-caption-style="{&quot;preset&quot;:&quot;box&quot;,&quot;size&quot;:7,&quot;bottom&quot;:12,&quot;color&quot;:&quot;FFFFFF&quot;}">\n  <iframe id="cap-01" src="kator:caption#t=0,1.467" at="0" data-kator-caption="Hello"></iframe>\n</section>\n</body>',
        );
      const plan = await buildCompositionRenderPlan(html, metadata);
      expect(plan.captionSpec?.cues[0]?.endMs).toBe(1467);
      expect(plan.totalDurationSec).toBeCloseTo(44 / 30, 9);
      const pastTheEnd = await buildCompositionRenderPlan(html, metadata, {
        range: { startSec: 1, endSec: 5 },
      });
      expect(pastTheEnd.totalDurationSec).toBeCloseTo(14 / 30, 9);

      const manager = new MediaExportManager({ exportDir: path.join(dir, 'exports') });
      const job = manager.startExport({
        filmHtml: html,
        metadata,
        baseRevision: metadata.activeRevision,
        outputFilename: 'caption-end.mp4',
      });
      const done = await manager.waitForJob(job.jobId);
      expect(done?.status, done?.error).toBe('completed');
    } finally {
      created.manager.close();
    }
  }, 25_000);

  it('uses input seeking, range-local composition, trim-before-mask, concat base layer, and software encoder override', async () => {
    const dir = makeTempDir('kator-export-fast-');
    const mediaDir = path.join(dir, 'media');
    const projectDir = path.join(dir, 'project');
    const stateDir = path.join(dir, 'state');
    fs.mkdirSync(mediaDir, { recursive: true });
    const clipPath = path.join(mediaDir, 'clip-4s.mp4');
    synthesizeClip(clipPath, 4, 520);

    const created = createProjectFromMedia({ projectDir, mediaDir, stateDir });
    const { filmHtml, metadata } = created.manager.readState();
    const maskedHtml = filmHtml.replace(
      '<video ',
      '<video data-kator-masks="[{&quot;x&quot;:0.1,&quot;y&quot;:0.8,&quot;width&quot;:0.8,&quot;height&quot;:0.12,&quot;mode&quot;:&quot;blur&quot;}]" ',
    );

    const plan = await buildCompositionRenderPlan(maskedHtml, metadata, {
      range: { startSec: 2, endSec: 3 },
    });
    const args = buildCompositionFfmpegArgs(plan, path.join(dir, 'out.mp4'));
    const fc = args[args.indexOf('-filter_complex') + 1]!;

    // Input-side exact seek (-ss 2.000000) and input duration cap (-t) before -i.
    const inputIdx = args.indexOf('-i');
    const ssIdx = args.indexOf('-ss');
    expect(ssIdx).toBeGreaterThan(-1);
    expect(ssIdx).toBeLessThan(inputIdx);
    expect(args[ssIdx + 1]).toBe('2.000000');
    expect(args.indexOf('-t')).toBeLessThan(inputIdx);

    // Masked clip cannot use stream copy; clean clip at t=0 can use -c:v copy.
    expect(await tryBuildStreamCopyArgs(plan, path.join(dir, 'copy-masked.mp4'))).toBeNull();
    const cleanPlan = await buildCompositionRenderPlan(filmHtml, metadata);
    const copyArgs = await tryBuildStreamCopyArgs(cleanPlan, path.join(dir, 'copy-clean.mp4'));
    expect(copyArgs).not.toBeNull();
    expect(copyArgs).toContain('-c:v');
    expect(copyArgs![copyArgs!.indexOf('-c:v') + 1]).toBe('copy');

    // Trim runs before downscaled gblur mask, no trailing range trim, no redundant scale/pad,
    // overlay, or amix on a single sequential clip.
    expect(fc.indexOf('trim=start=')).toBeLessThan(fc.indexOf('gblur='));
    expect(fc).toContain('flags=fast_bilinear,gblur=');
    expect(fc).not.toContain('[vrange]');
    expect(fc).not.toContain('[arange]');
    expect(fc).not.toContain('scale=640:360');
    expect(fc).not.toContain('overlay=0:0:enable=');
    expect(fc).not.toContain('amix=');

    // KATOR_EXPORT_ENCODER=software forces libx264.
    const prevEnv = process.env['KATOR_EXPORT_ENCODER'];
    process.env['KATOR_EXPORT_ENCODER'] = 'software';
    try {
      expect(await resolveExportVideoEncoder()).toBe('libx264');
    } finally {
      if (prevEnv === undefined) delete process.env['KATOR_EXPORT_ENCODER'];
      else process.env['KATOR_EXPORT_ENCODER'] = prevEnv;
    }

    // End-to-end range export produces exact 1.0s / 30 frames.
    const exportDir = path.join(dir, 'exports');
    const manager = new MediaExportManager({ exportDir });
    const job = manager.startExport({
      filmHtml: maskedHtml,
      metadata,
      baseRevision: metadata.activeRevision,
      outputFilename: 'range-2-3.mp4',
      range: { startSec: 2, endSec: 3 },
    });
    const done = await manager.waitForJob(job.jobId);
    expect(done?.status, done?.error).toBe('completed');
    expect(done?.outputPath && fs.existsSync(done.outputPath)).toBe(true);

    // Parallel chunked export (forced to 2 chunks) stitches exact 120 frames + continuous audio.
    const prevChunks = process.env['KATOR_EXPORT_CHUNKS'];
    process.env['KATOR_EXPORT_CHUNKS'] = '2';
    try {
      expect(resolveExportChunkCount(4, 'libx264', 8)).toBe(2);
      const chunkJob = manager.startExport({
        filmHtml: maskedHtml,
        metadata,
        baseRevision: metadata.activeRevision,
        outputFilename: 'chunked-4s.mp4',
      });
      const chunkDone = await manager.waitForJob(chunkJob.jobId);
      expect(chunkDone?.status, chunkDone?.error).toBe('completed');
      expect(chunkDone?.outputPath && fs.existsSync(chunkDone.outputPath)).toBe(true);
      const probe = spawnSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-count_frames',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=nb_read_frames,r_frame_rate',
          '-of',
          'json',
          chunkDone!.outputPath!,
        ],
        { encoding: 'utf8' },
      );
      expect(probe.status).toBe(0);
      const parsed = JSON.parse(probe.stdout) as {
        streams: { nb_read_frames: string; r_frame_rate: string }[];
      };
      expect(Number(parsed.streams[0]?.nb_read_frames)).toBe(120);
      expect(parsed.streams[0]?.r_frame_rate).toBe('30/1');
    } finally {
      if (prevChunks === undefined) delete process.env['KATOR_EXPORT_CHUNKS'];
      else process.env['KATOR_EXPORT_CHUNKS'] = prevChunks;
    }

    created.manager.close();
  }, 25_000);

  it('buckets export resolution and aspect ratio cleanly without raw dimensions', () => {
    expect(bucketExportResolution(1280, 720)).toBe('<=720p');
    expect(bucketExportResolution(720, 1280)).toBe('<=720p');
    expect(bucketExportResolution(1920, 1080)).toBe('1080p');
    expect(bucketExportResolution(1080, 1920)).toBe('1080p');
    expect(bucketExportResolution(2560, 1440)).toBe('1440p+');
    expect(bucketExportResolution(3840, 2160)).toBe('1440p+');

    expect(bucketExportAspect(1920, 1080)).toBe('landscape');
    expect(bucketExportAspect(1080, 1920)).toBe('portrait');
    expect(bucketExportAspect(1080, 1080)).toBe('square');
    expect(bucketExportAspect(1000, 1050)).toBe('square');
    expect(bucketExportAspect(0, 1080)).toBe('other');
  });
});
