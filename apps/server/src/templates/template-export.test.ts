import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createRationalTime,
  layoutTemplate,
  normalizeTemplateProps,
  templateOffset,
  templateOpacity,
  templateSlide,
} from '@kator/core';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionManager } from '../agent/session-manager.js';
import { createDefaultServerConfig, startLocalServer } from '../index.js';
import { MediaExportManager } from '../media-export.js';
import { MediaProxyManager } from '../media-proxy.js';
import { createProjectFromMedia } from '../project-launch.js';

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
import { closeTrackedProjects, trackProject } from '../test-support/tracked-projects.js';

const tempDirs: string[] = [];
afterEach(() => {
  closeTrackedProjects();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const FPS = 25;
const PROPS = { text: 'Sokha Chan', subtitle: 'Fisher, Kampong Chhnang' };

/** Luma (Y, limited range) of one pixel of exported frame `n`. */
function luma(file: string, n: number, x: number, y: number): number {
  const out = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    file,
    '-vf',
    `select=eq(n\\,${String(n)}),crop=2:2:${String(x - (x % 2))}:${String(y - (y % 2))},format=yuv420p`,
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-',
  ]);
  return out[0]!;
}

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-template-export-'));
  tempDirs.push(dir);
  const mediaDir = path.join(dir, 'media');
  fs.mkdirSync(mediaDir);
  const clip = path.join(mediaDir, 'black.mp4');
  const gen = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=black:s=640x360:r=${String(FPS)}:d=2`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    clip,
  ]);
  if (gen.status !== 0) throw new Error(gen.stderr.toString());
  const hashBefore = createHash('sha256').update(fs.readFileSync(clip)).digest('hex');
  const created = createProjectFromMedia({
    projectDir: path.join(dir, 'project'),
    mediaDir,
    stateDir: path.join(dir, 'state'),
  });
  trackProject(created.manager);
  const manager = created.manager;
  const media = new MediaProxyManager({ cacheDir: path.join(dir, 'cache') });
  const exporter = new MediaExportManager({
    projectDir: manager.projectDir,
    exportDir: path.join(dir, 'exports'),
    media,
  });
  return { dir, clip, hashBefore, manager, media, exporter };
}

describe.skipIf(!hasFfmpeg())('template export', () => {
  it('composites the template on [at, end) with the shared fade, and keeps originals intact', async () => {
    const { clip, hashBefore, manager, exporter, media } = await setup();
    const { metadata } = manager.readState();
    // Template from frame 10 (0.4 s) for 25 frames (1 s), on top of the black clip on v1.
    const applied = await manager.applyHumanEdit({
      projectId: metadata.projectId,
      baseRevision: metadata.activeRevision,
      requestId: 'tpl-export-1',
      actor: 'human',
      commands: [
        {
          kind: 'applyTemplate',
          clipId: 'lower-01',
          trackId: 'v1',
          at: createRationalTime('10', FPS, 1),
          duration: createRationalTime('25', FPS, 1),
          templateId: 'lower_third',
          version: 1,
          props: PROPS,
        },
      ],
    });
    const state = manager.readState();
    const job = exporter.startExport({
      filmHtml: state.filmHtml,
      metadata: state.metadata,
      baseRevision: applied.revisionId,
    });
    const done = await exporter.waitForJob(job.jobId);
    expect(done?.error).toBeUndefined();
    expect(done?.status).toBe('completed');
    const out = done!.outputPath!;

    // Centre of the lime role plate, opaque in the PNG.
    const plate = layoutTemplate('lower_third', normalizeTemplateProps('lower_third', 1, PROPS), {
      width: 640,
      height: 360,
    }).boxes[1]!;
    const x = plate.x + Math.round(plate.w / 2);
    const y = plate.y + 2;
    const full = luma(out, 20, x, y);
    expect(full).toBeGreaterThan(180);
    const black = luma(out, 0, x, y);
    for (const n of [9, 10, 11, 13, 20, 32, 34, 35, 36]) {
      const expected = templateOpacity((n - 10) / FPS, 1);
      const measured = (luma(out, n, x, y) - black) / (full - black);
      expect(Math.abs(measured - expected), `frame ${String(n)}`).toBeLessThan(0.06);
    }

    expect(createHash('sha256').update(fs.readFileSync(clip)).digest('hex')).toBe(hashBefore);
    media.cancelAll();
  }, 120_000);

  it('slides a template by the shared offset, also when split or exported from its middle', async () => {
    const { manager, exporter, media } = await setup();
    const { metadata } = manager.readState();
    const props = { ...PROPS, motion: 'slide_up' };
    const applied = await manager.applyHumanEdit({
      projectId: metadata.projectId,
      baseRevision: metadata.activeRevision,
      requestId: 'tpl-slide-1',
      actor: 'human',
      commands: [
        {
          kind: 'applyTemplate',
          clipId: 'lower-01',
          trackId: 'v1',
          at: createRationalTime('10', FPS, 1),
          duration: createRationalTime('25', FPS, 1),
          templateId: 'lower_third',
          version: 1,
          props,
        },
        // Four frames in, while it is still moving.
        {
          kind: 'split',
          clipId: 'lower-01',
          at: createRationalTime('14', FPS, 1),
          newClipId: 'lower-01-b',
        },
      ],
    });
    const state = manager.readState();
    const stage = { width: 640, height: 360 };
    const normalized = normalizeTemplateProps('lower_third', 1, props);
    const plate = layoutTemplate('lower_third', normalized, stage).boxes[1]!;
    const slide = templateSlide(normalized.motion, 1, stage);
    // First row of the lime role plate, in a column left of its text.
    const plateTop = (file: string, n: number) => {
      const rows = execFileSync('ffmpeg', [
        ...['-v', 'error', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-vf'],
        `select=eq(n\\,${String(n)}),format=gray,crop=2:360:${String(plate.x + 4 - (plate.x % 2))}:0`,
        '-',
      ]);
      const luma = Array.from({ length: 360 }, (_, y) => rows[y * 2]!);
      const bright = Math.max(...luma);
      return luma.findIndex((value) => value > bright / 2 + 8);
    };
    const run = async (range: object) => {
      const job = exporter.startExport({
        filmHtml: state.filmHtml,
        metadata: state.metadata,
        baseRevision: applied.revisionId,
        ...range,
      });
      const done = await exporter.waitForJob(job.jobId);
      expect(done?.error).toBeUndefined();
      return done!.outputPath!;
    };

    const whole = await run({});
    const rest = plateTop(whole, 25);
    expect(Math.abs(rest - plate.y)).toBeLessThanOrEqual(1);
    // Frame 10 is transparent; from frame 12 the plate is bright enough to find.
    for (let n = 12; n <= 22; n += 1) {
      const expected = templateOffset(slide, (n - 10) / FPS).y;
      expect(Math.abs(plateTop(whole, n) - rest - expected), `frame ${String(n)}`).toBeLessThan(2);
    }
    // Exported from frame 13: the first part starts mid-slide, the second follows it.
    const part = await run({ range: { startSec: 13 / FPS, endSec: 35 / FPS } });
    for (let n = 13; n <= 20; n += 1) {
      const expected = templateOffset(slide, (n - 10) / FPS).y;
      const moved = plateTop(part, n - 13) - rest;
      expect(Math.abs(moved - expected), `part frame ${String(n)}`).toBeLessThan(2);
    }
    media.cancelAll();
  }, 120_000);

  it.each(['slide_down', 'slide_left', 'slide_right'] as const)(
    'moves a template by the shared offset: %s',
    async (motion) => {
      const { manager, exporter, media } = await setup();
      const { metadata } = manager.readState();
      const props = { ...PROPS, motion };
      const applied = await manager.applyHumanEdit({
        projectId: metadata.projectId,
        baseRevision: metadata.activeRevision,
        requestId: `tpl-${motion}`,
        actor: 'human',
        commands: [
          {
            kind: 'applyTemplate',
            clipId: 'lower-01',
            trackId: 'v1',
            at: createRationalTime('10', FPS, 1),
            duration: createRationalTime('25', FPS, 1),
            templateId: 'lower_third',
            version: 1,
            props,
          },
        ],
      });
      const state = manager.readState();
      const job = exporter.startExport({
        filmHtml: state.filmHtml,
        metadata: state.metadata,
        baseRevision: applied.revisionId,
      });
      const done = await exporter.waitForJob(job.jobId);
      expect(done?.error).toBeUndefined();

      const stage = { width: 640, height: 360 };
      const normalized = normalizeTemplateProps('lower_third', 1, props);
      const plate = layoutTemplate('lower_third', normalized, stage).boxes[1]!;
      const slide = templateSlide(motion, 1, stage);
      const vertical = motion === 'slide_down';
      const side = vertical ? 360 : 640;
      // A thin strip through the plate clear of its text: its left part, or its bottom rows.
      const crop = vertical
        ? `crop=2:360:${String(2 * Math.round(plate.x / 2) + 2)}:0`
        : `crop=640:2:0:${String(2 * Math.floor((plate.y + plate.h) / 2) - 4)}`;
      // The strip's last bright pixel is the plate's bottom or right edge.
      const edge = (n: number) => {
        const out = execFileSync('ffmpeg', [
          ...['-v', 'error', '-i', done!.outputPath!, '-frames:v', '1', '-f', 'rawvideo', '-vf'],
          `select=eq(n\\,${String(n)}),format=gray,${crop}`,
          '-',
        ]);
        const strip = Array.from({ length: side }, (_, i) => out[vertical ? i * 2 : i]!);
        const bright = Math.max(...strip);
        return strip.findLastIndex((value) => value > bright / 2 + 8);
      };
      const rest = edge(25);
      for (const n of [12, 13, 14, 16, 18, 20]) {
        const offset = templateOffset(slide, (n - 10) / FPS);
        const expected = vertical ? offset.y : offset.x;
        expect(Math.abs(edge(n) - rest - expected), `frame ${String(n)}`).toBeLessThan(2);
      }
      media.cancelAll();
    },
    120_000,
  );

  it('fades split parts as one template and skips templates on hidden tracks', async () => {
    const { manager, exporter, media } = await setup();
    const { metadata } = manager.readState();
    const first = await manager.applyHumanEdit({
      projectId: metadata.projectId,
      baseRevision: metadata.activeRevision,
      requestId: 'tpl-export-2',
      actor: 'human',
      commands: [
        {
          kind: 'applyTemplate',
          clipId: 'lower-01',
          trackId: 'v1',
          at: createRationalTime('10', FPS, 1),
          duration: createRationalTime('25', FPS, 1),
          templateId: 'lower_third',
          version: 1,
          props: PROPS,
        },
        // Split at frame 21: the second part starts 11 frames into the template.
        {
          kind: 'split',
          clipId: 'lower-01',
          at: createRationalTime('21', FPS, 1),
          newClipId: 'lower-01-b',
        },
      ],
    });
    let state = manager.readState();
    const plate = layoutTemplate('lower_third', normalizeTemplateProps('lower_third', 1, PROPS), {
      width: 640,
      height: 360,
    }).boxes[1]!;
    const x = plate.x + Math.round(plate.w / 2);
    const y = plate.y + 2;
    let job = exporter.startExport({
      filmHtml: state.filmHtml,
      metadata: state.metadata,
      baseRevision: first.revisionId,
    });
    let done = await exporter.waitForJob(job.jobId);
    expect(done?.status).toBe('completed');
    const black = luma(done!.outputPath!, 0, x, y);
    const full = luma(done!.outputPath!, 20, x, y);
    // No dip at the split; the second part still fades out at the template's end.
    expect(Math.abs(luma(done!.outputPath!, 21, x, y) - full)).toBeLessThan(8);
    const fadeOut = (luma(done!.outputPath!, 32, x, y) - black) / (full - black);
    expect(Math.abs(fadeOut - templateOpacity(22 / FPS, 1))).toBeLessThan(0.06);

    const hidden = await manager.applyHumanEdit({
      projectId: metadata.projectId,
      baseRevision: first.revisionId,
      requestId: 'tpl-export-3',
      actor: 'human',
      commands: [{ kind: 'setTrack', trackId: 'v1', hidden: true }],
    });
    state = manager.readState();
    job = exporter.startExport({
      filmHtml: state.filmHtml,
      metadata: state.metadata,
      baseRevision: hidden.revisionId,
    });
    done = await exporter.waitForJob(job.jobId);
    expect(done?.status).toBe('completed');
    expect(Math.abs(luma(done!.outputPath!, 20, x, y) - black)).toBeLessThan(4);
    media.cancelAll();
  }, 120_000);

  it('fades a split first-version template by the duration in its shot file', async () => {
    const { manager, exporter, media } = await setup();
    const { metadata } = manager.readState();
    const applied = await manager.applyHumanEdit({
      projectId: metadata.projectId,
      baseRevision: metadata.activeRevision,
      requestId: 'tpl-legacy-1',
      actor: 'human',
      commands: [
        {
          kind: 'applyTemplate',
          clipId: 'lower-01',
          trackId: 'v1',
          at: createRationalTime('10', FPS, 1),
          duration: createRationalTime('25', FPS, 1),
          templateId: 'lower_third',
          version: 1,
          props: PROPS,
        },
        {
          kind: 'split',
          clipId: 'lower-01',
          at: createRationalTime('21', FPS, 1),
          newClipId: 'lower-01-b',
        },
      ],
    });
    // Recreate what the first template version left behind: no duration on the clips, and
    // a shot file whose script states the 1 s duration.
    const state = manager.readState();
    const legacyHtml = state.filmHtml.replaceAll(/ data-kator-template-duration="[^"]*"/g, '');
    expect(legacyHtml).not.toContain('data-kator-template-duration');
    const shotPath = path.join(manager.projectDir, 'shots', 'lower-01.html');
    const legacyShot = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  .kator-card { position: absolute; }
</style>
</head>
<body data-template-id="lower_third" data-template-version="1">
  <div id="primary" data-frame-id="primary" class="kator-card">
    <div id="headline" data-frame-id="headline" style="font-size:48px;font-weight:600">${PROPS.text}</div>
    <div id="subtitle" data-frame-id="subtitle" class="kator-sub">${PROPS.subtitle}</div>
  </div>
  <script>
    window.film = {
      width: 1920,
      height: 1080,
      duration: 1,
      frame(t) {},
    };
  </script>
</body>
</html>
`;
    fs.writeFileSync(shotPath, legacyShot);
    const job = exporter.startExport({
      filmHtml: legacyHtml,
      metadata: state.metadata,
      baseRevision: applied.revisionId,
    });
    const done = await exporter.waitForJob(job.jobId);
    expect(done?.error).toBeUndefined();
    const out = done!.outputPath!;
    const plate = layoutTemplate('lower_third', normalizeTemplateProps('lower_third', 1, PROPS), {
      width: 640,
      height: 360,
    }).boxes[1]!;
    const x = plate.x + Math.round(plate.w / 2);
    const y = plate.y + 2;
    const black = luma(out, 0, x, y);
    const full = luma(out, 16, x, y);
    // Frame 20 is 0.4 s into the template. Taking the first part's own 0.44 s range as the
    // duration would put it in a fade-out (0.16); the shot file's 1 s keeps it at full.
    expect(Math.abs((luma(out, 20, x, y) - black) / (full - black) - 1)).toBeLessThan(0.06);
    const fadeOut = (luma(out, 32, x, y) - black) / (full - black);
    expect(Math.abs(fadeOut - templateOpacity(22 / FPS, 1))).toBeLessThan(0.06);

    // With neither a recorded nor a stated duration, the template is refused, not guessed.
    fs.writeFileSync(shotPath, legacyShot.replace('duration: 1,', ''));
    const refused = exporter.startExport({
      filmHtml: legacyHtml,
      metadata: state.metadata,
      baseRevision: applied.revisionId,
    });
    const failed = await exporter.waitForJob(refused.jobId);
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toMatch(/no recorded duration/);
    media.cancelAll();
  }, 120_000);

  it('refuses export when a template shot file is missing', async () => {
    const { manager, exporter } = await setup();
    const { metadata } = manager.readState();
    const applied = await manager.applyHumanEdit({
      projectId: metadata.projectId,
      baseRevision: metadata.activeRevision,
      requestId: 'tpl-export-4',
      actor: 'human',
      commands: [
        {
          kind: 'applyTemplate',
          clipId: 'callout-01',
          trackId: 'v1',
          at: createRationalTime('0', FPS, 1),
          duration: createRationalTime('25', FPS, 1),
          templateId: 'callout',
          version: 1,
          props: { text: 'Look here' },
        },
      ],
    });
    fs.rmSync(path.join(manager.projectDir, 'shots', 'callout-01.html'));
    const state = manager.readState();
    expect(() =>
      exporter.startExport({
        filmHtml: state.filmHtml,
        metadata: state.metadata,
        baseRevision: applied.revisionId,
      }),
    ).toThrow('TEMPLATE_SHOT_MISSING');
  }, 120_000);

  it('serves the preview PNG per revision and reports refusals explicitly', async () => {
    const { manager } = await setup();
    const { metadata } = manager.readState();
    const applied = await manager.applyHumanEdit({
      projectId: metadata.projectId,
      baseRevision: metadata.activeRevision,
      requestId: 'tpl-route-1',
      actor: 'human',
      commands: [
        {
          kind: 'applyTemplate',
          clipId: 'title-01',
          trackId: 'v1',
          at: createRationalTime('0', FPS, 1),
          duration: createRationalTime('25', FPS, 1),
          templateId: 'editorial_title',
          version: 1,
          props: { text: 'The River Remembers' },
        },
      ],
    });
    const sessionManager = new SessionManager(manager, { adapters: [] });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, { projectManager: manager, sessionManager });
    const auth = { authorization: `Bearer ${config.capabilityToken}` };
    const route = (clipId: string, revision: string) =>
      `${server.url}/api/projects/${metadata.projectId}/templates/${clipId}?revision=${revision}`;
    try {
      const ok = await fetch(route('title-01', applied.revisionId), { headers: auth });
      expect(ok.status).toBe(200);
      expect(ok.headers.get('content-type')).toBe('image/png');
      expect(ok.headers.get('x-kator-template-duration')).toBe('1');
      const png = Buffer.from(await ok.arrayBuffer());
      expect(png.readUInt32BE(16)).toBe(640);
      expect(png.readUInt32BE(20)).toBe(360);
      expect(png[25]).toBe(6); // RGBA

      expect((await fetch(route('title-01', applied.revisionId))).status).toBe(401);
      const stale = await fetch(route('title-01', metadata.activeRevision), { headers: auth });
      expect(stale.status).toBe(409);
      expect(((await stale.json()) as { error: string }).error).toBe('STALE_REVISION');
      expect((await fetch(route('nope', applied.revisionId), { headers: auth })).status).toBe(404);

      // A stage too small for templates: the edit is accepted, the template is refused.
      const small = await manager.applyHumanEdit({
        projectId: metadata.projectId,
        baseRevision: applied.revisionId,
        requestId: 'tpl-route-2',
        actor: 'human',
        commands: [{ kind: 'setStage', width: 128, height: 128 }],
      });
      const refused = await fetch(route('title-01', small.revisionId), { headers: auth });
      expect(refused.status).toBe(422);
      expect(await refused.json()).toMatchObject({
        error: 'TEMPLATE_PROPS_INVALID',
        message: expect.stringMatching(/at least 144 px/),
      });

      // Export through the server fails closed for the same reason; nothing is omitted.
      const started = await fetch(`${server.url}/api/projects/${metadata.projectId}/export`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ baseRevision: small.revisionId }),
      });
      expect(started.status).toBe(202);
      const { jobId } = (await started.json()) as { jobId: string };
      let job: { status: string; error?: string } = { status: 'running' };
      for (let i = 0; i < 200 && job.status === 'running'; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        const polled = await fetch(
          `${server.url}/api/projects/${metadata.projectId}/export/${jobId}`,
          { headers: auth },
        );
        job = (await polled.json()) as typeof job;
      }
      expect(job.status).toBe('failed');
      expect(job.error).toMatch(/at least 144 px/);
    } finally {
      await server.close();
    }
  }, 120_000);
});
