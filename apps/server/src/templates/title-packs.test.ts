import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EditCommand } from '@kator/contracts';
import {
  TITLE_PACK_DEFAULTS,
  TITLE_PACK_IDS,
  createRationalTime,
  parseFilmComposition,
  planTitlePackLayout,
  type TitlePackId,
} from '@kator/core';
import { afterEach, describe, expect, it } from 'vitest';
import { MediaExportManager } from '../media-export.js';
import { MediaProxyManager } from '../media-proxy.js';
import { createProjectFromMedia } from '../project-launch.js';
import { closeTrackedProjects, trackProject } from '../test-support/tracked-projects.js';

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const tempDirs: string[] = [];
afterEach(() => {
  closeTrackedProjects();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const FPS = 25;

function packCommands(
  packId: TitlePackId,
  stage: { width: number; height: number },
  overrides: Partial<Parameters<typeof planTitlePackLayout>[0]> = {},
) {
  const d = TITLE_PACK_DEFAULTS[packId];
  const layout = planTitlePackLayout(
    {
      packId,
      primaryText: d.primaryText,
      secondaryText: d.secondaryText,
      eyebrow: d.eyebrow,
      badge: d.badge,
      footer: d.footer,
      durationSeconds: 2.5,
      ...overrides,
    },
    stage,
  );
  const at = createRationalTime('0', FPS, 1);
  const duration = createRationalTime('62', FPS, 1);
  const commands: EditCommand[] = [];
  const clipIds: string[] = [];
  layout.pieces.forEach((piece, index) => {
    const trackId = `t${String(index + 1)}`;
    const clipId = `tp-${packId.slice(0, 4)}-${String(index + 1)}`;
    clipIds.push(clipId);
    commands.push(
      { kind: 'addTrack', trackId, trackKind: 'overlay' },
      {
        kind: 'applyTemplate',
        clipId,
        trackId,
        at,
        duration,
        templateId: piece.templateId,
        version: 1,
        props: piece.props,
      },
    );
    if (piece.framing) commands.push({ kind: 'setFraming', clipId, framing: piece.framing });
    if (piece.opacity !== undefined) {
      commands.push({
        kind: 'setClipLook',
        clipId,
        look: {
          rotate: 0,
          flipX: false,
          flipY: false,
          opacity: piece.opacity,
          brightness: 0,
          contrast: 0,
          saturation: 0,
        },
      });
    }
  });
  commands.push({
    kind: 'makeGroup',
    groupId: `grp-${packId}`,
    clipIds,
    name: layout.groupName,
  });
  return { layout, commands };
}

async function setup(width: number, height: number, color = '#1c231c') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-title-pack-'));
  tempDirs.push(dir);
  const mediaDir = path.join(dir, 'media');
  fs.mkdirSync(mediaDir);
  const clip = path.join(mediaDir, 'bg.mp4');
  const gen = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=${color}:s=${String(width)}x${String(height)}:r=${String(FPS)}:d=2.5`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    clip,
  ]);
  if (gen.status !== 0) throw new Error(gen.stderr.toString());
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
  return { dir, manager, media, exporter };
}

describe.skipIf(!hasFfmpeg())('title packs server atomicity and export', () => {
  it('rejects stale revisions and poisoned batches with zero partial film.html or shot writes', async () => {
    const { manager, media } = await setup(640, 360);
    const before = manager.readState();
    const shotsDir = path.join(manager.projectDir, 'shots');
    const shotsBefore = fs.existsSync(shotsDir) ? fs.readdirSync(shotsDir) : [];

    const { commands } = packCommands('sela_opener', { width: 640, height: 360 });
    await expect(
      manager.applyHumanEdit({
        projectId: before.metadata.projectId,
        baseRevision: 'rev-9999',
        requestId: 'tp-stale',
        actor: 'human',
        commands,
      }),
    ).rejects.toThrow(/stale/i);

    const poisoned: EditCommand[] = [
      ...commands.slice(0, -1),
      {
        kind: 'applyTemplate',
        clipId: 'tp-bad',
        trackId: 't1',
        at: createRationalTime('0', FPS, 1),
        duration: createRationalTime('30', FPS, 1),
        templateId: 'free_text',
        version: 1,
        props: { text: 'Invalid {script}' },
      },
      commands.at(-1)!,
    ];
    await expect(
      manager.applyHumanEdit({
        projectId: before.metadata.projectId,
        baseRevision: before.metadata.activeRevision,
        requestId: 'tp-poison',
        actor: 'human',
        commands: poisoned,
      }),
    ).rejects.toThrow();

    const after = manager.readState();
    const shotsAfter = fs.existsSync(shotsDir) ? fs.readdirSync(shotsDir) : [];
    expect(after.metadata.activeRevision).toBe(before.metadata.activeRevision);
    expect(after.filmHtml).toBe(before.filmHtml);
    expect(shotsAfter).toEqual(shotsBefore);
    media.cancelAll();
  });

  it('inserts each approved pack in one atomic revision and exports a valid MP4 on 16:9', async () => {
    for (const packId of TITLE_PACK_IDS) {
      const { manager, exporter, media } = await setup(640, 360);
      const before = manager.readState();
      const { commands } = packCommands(packId, { width: 640, height: 360 });
      const applied = await manager.applyHumanEdit({
        projectId: before.metadata.projectId,
        baseRevision: before.metadata.activeRevision,
        requestId: `tp-ok-${packId}`,
        actor: 'human',
        commands,
      });
      const state = manager.readState();
      const parsed = parseFilmComposition(state.filmHtml, state.metadata.defaultTimebase);
      const groupTrack = parsed.tracks.find((t) => t.clips.some((c) => c.id === `grp-${packId}`));
      expect(groupTrack).toBeDefined();

      const job = exporter.startExport({
        filmHtml: state.filmHtml,
        metadata: state.metadata,
        baseRevision: applied.revisionId,
      });
      const done = await exporter.waitForJob(job.jobId);
      expect(done?.error).toBeUndefined();
      expect(done?.status).toBe('completed');
      expect(fs.statSync(done!.outputPath!).size).toBeGreaterThan(1000);
      media.cancelAll();
    }
  }, 180_000);
});
