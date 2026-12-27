import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditCommand } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { MediaExportManager } from '../media-export.js';
import { projectMediaManager } from '../media-proxy.js';
import { createProjectFromMedia } from '../project-launch.js';
import { MAX_EDIT_FRAMES, editFrameGrid } from './edit-frames.js';
import { MAX_SHEET_BYTES, type ContactSheetResult } from './media-context.js';
import { ScopedProjectToolRouter } from './tool-router.js';

const time = (frames: number) => createRationalTime(frames, 30, 1);

describe('editFrameGrid', () => {
  it('shows fewer frames larger and keeps their shape', () => {
    const wide = { width: 1920, height: 1080 };
    expect(editFrameGrid(1, wide)).toMatchObject({ cols: 1, rows: 1, tileWidth: 1280 });
    expect(editFrameGrid(4, wide)).toMatchObject({ cols: 2, rows: 2, tileWidth: 640 });
    expect(editFrameGrid(3, { width: 1080, height: 1920 })).toMatchObject({ cols: 3, rows: 1 });
    // Never larger than the stage itself.
    expect(editFrameGrid(1, { width: 320, height: 180 })).toMatchObject({ tileWidth: 320 });
    for (let count = 1; count <= MAX_EDIT_FRAMES; count += 1) {
      const grid = editFrameGrid(count, wide);
      expect(grid.cols * grid.rows).toBeGreaterThanOrEqual(count);
      expect(grid.cols * grid.tileWidth).toBeLessThanOrEqual(1280);
      expect(grid.rows * grid.tileHeight).toBeLessThanOrEqual(960);
    }
  });
});

describe('get_edit_frames', () => {
  let dir: string;
  let project: ReturnType<typeof createProjectFromMedia>;
  let router: ScopedProjectToolRouter;
  const cache: string[] = [];

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-edit-frames-test-'));
    const media = path.join(dir, 'media');
    fs.mkdirSync(media);
    for (const [name, color] of [
      ['a_red', 'red'],
      ['b_blue', 'blue'],
    ] as const) {
      execFileSync('ffmpeg', [
        ...['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=${color}:s=320x180:r=30:d=2`],
        ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(media, `${name}.mp4`)],
      ]);
    }
    project = createProjectFromMedia({
      projectDir: path.join(dir, 'p.kator'),
      mediaDir: media,
      stateDir: path.join(dir, 'state'),
    });
    cache.push(path.join(os.tmpdir(), 'kator-derived-cache', project.metadata.projectId));
    router = new ScopedProjectToolRouter(project.manager);
  });
  afterAll(() => {
    project.manager.close();
    for (const item of [dir, ...cache]) fs.rmSync(item, { recursive: true, force: true });
  });

  const frames = async (args: Record<string, unknown>, sessionId = 's') =>
    (await router.execute({ sessionId, toolName: 'get_edit_frames', args }))
      .result as ContactSheetResult;
  /** The picture as rows of RGB pixels. */
  const pixels = (file: string | Buffer, extra: readonly string[] = []) =>
    execFileSync(
      'ffmpeg',
      [
        ...['-v', 'error', ...extra, '-i', typeof file === 'string' ? file : '-'],
        ...['-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
      ],
      { maxBuffer: 1e8, ...(typeof file === 'string' ? {} : { input: file }) },
    );
  const decode = (result: ContactSheetResult) => Buffer.from(result.image.base64, 'base64');
  const stage = (commands: EditCommand[], sessionId: string) =>
    router.execute({
      sessionId,
      toolName: 'propose_revision',
      permissionApproved: true,
      args: { summary: 'test', commands },
    });

  it('shows the project at the asked times and clamps a time past the end', async () => {
    const result = await frames({ atSeconds: [0.5, 2.5, 99] });
    expect(result.legend).toMatchObject({ showing: 'project', durationSeconds: 4 });
    const tiles = result.legend['tiles'] as { seconds: number; clipIds: string[] }[];
    expect(tiles.map((tile) => tile.seconds)).toEqual([0.5, 2.5, 3.967]);
    expect(tiles[0]!.clipIds).not.toEqual(tiles[1]!.clipIds);
    expect(decode(result).length).toBeLessThanOrEqual(MAX_SHEET_BYTES);
    const { cols, tileWidth, tileHeight } = result.legend['grid'] as Record<string, number>;
    const shown = pixels(decode(result));
    const middle = (cell: number) => {
      const x = (cell % cols!) * tileWidth! + tileWidth! / 2;
      const y = Math.floor(cell / cols!) * tileHeight! + tileHeight! / 2;
      const at = (y * cols! * tileWidth! + x) * 3;
      return [...shown.subarray(at, at + 3)];
    };
    expect(middle(0)[0]).toBeGreaterThan(200);
    expect(middle(1)[2]).toBeGreaterThan(200);
    expect(middle(2)[2]).toBeGreaterThan(200);
    // Without times, frames are spread over the timeline.
    expect((await frames({})).legend['tiles']).toHaveLength(6);
  }, 60_000);

  it('shows a waiting edit with its new title, exactly as it exports once approved', async () => {
    const [clip] = project.manager.readState().document.tracks.flatMap((track) => track.clips);
    await stage(
      [
        {
          kind: 'setFraming',
          clipId: clip!.id,
          framing: { mode: 'fit', zoom: 0.5, x: 0, y: 0 },
        },
        { kind: 'addTrack', trackId: 'v2', trackKind: 'video' },
        {
          kind: 'applyTemplate',
          trackId: 'v2',
          clipId: 'title-1',
          templateId: 'editorial_title',
          version: 1,
          props: { text: 'Hello' },
          at: time(0),
          duration: time(60),
        },
      ],
      'mine',
    );
    const waiting = await frames({ atSeconds: [1] }, 'mine');
    expect(waiting.legend).toMatchObject({ showing: 'waiting edit' });
    expect((waiting.legend['tiles'] as { clipIds: string[] }[])[0]!.clipIds).toContain('title-1');
    // Nothing was applied, and another agent sees the project, not this edit.
    expect((await frames({ atSeconds: [1] }, 'other')).legend).toMatchObject({
      showing: 'project',
    });
    await expect(frames({ edit: 'waiting' }, 'other')).rejects.toMatchObject({
      code: 'MISSING_ASSET',
    });
    expect((await frames({ edit: 'project', atSeconds: [1] }, 'mine')).legend).toMatchObject({
      showing: 'project',
    });

    const { manager } = project;
    const { metadata } = manager.readState();
    const [proposal] = manager.store.listProposals(metadata.projectId);
    await manager.approveProposal(proposal!.proposalId, metadata.activeRevision);
    const applied = manager.readState();
    const exporter = new MediaExportManager({
      projectDir: manager.projectDir,
      exportDir: path.join(dir, 'out'),
      media: projectMediaManager(manager, metadata.projectId),
    });
    const job = exporter.startExport({
      filmHtml: applied.filmHtml,
      metadata: applied.metadata,
      baseRevision: applied.metadata.activeRevision,
    });
    const done = await exporter.waitForJob(job.jobId);
    expect(done).toMatchObject({ status: 'completed' });
    const exported = pixels(done!.outputPath!, ['-ss', '1']);
    const shown = pixels(decode(waiting));
    expect(shown.length).toBe(exported.length);
    let difference = 0;
    for (let i = 0; i < shown.length; i += 1) difference += Math.abs(shown[i]! - exported[i]!);
    expect(difference / shown.length).toBeLessThan(6);
  }, 60_000);

  it('shows a group that is placed as one picture', async () => {
    const box = {
      kind: 'applyTemplate',
      ...{ clipId: 'box', trackId: 't9', at: time(0), duration: time(60) },
      templateId: 'shape',
      version: 1,
      props: { shape: 'rectangle', color: '00FF00', x: 50, y: 50, width: 40, height: 40 },
    } as const;
    await stage(
      [
        { kind: 'addTrack', trackId: 't9', trackKind: 'overlay' },
        box,
        { kind: 'makeGroup', groupId: 'card', clipIds: ['box'], name: 'Card' },
        {
          kind: 'setFraming',
          clipId: 'card',
          framing: { mode: 'fit', zoom: 1, x: 0.3, y: 0 },
        },
      ],
      'grouped',
    );
    const result = await frames({ atSeconds: [1], edit: 'waiting' }, 'grouped');
    const shown = pixels(decode(result));
    const green = (x: number) => shown[(90 * 320 + x) * 3 + 1]!;
    expect(green(160 + 96)).toBeGreaterThan(200);
    expect(green(160)).toBeLessThan(60);
  }, 60_000);

  it('refuses bad times and missing footage, and leaves no files behind', async () => {
    const left = () =>
      fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('kator-edit-frames-'));
    const before = left();
    for (const atSeconds of [[], [-1], ['1'], Array(MAX_EDIT_FRAMES + 1).fill(0), 3]) {
      await expect(frames({ atSeconds })).rejects.toMatchObject({ code: 'INVALID_TIME_BASE' });
    }
    await expect(frames({ edit: 'prop-1' })).rejects.toMatchObject({
      code: 'UNSUPPORTED_MUTATION',
    });
    const blue = project.manager
      .readState()
      .metadata.assets.find((asset) => asset.aliasPath.includes('b_blue'))!;
    fs.renameSync(blue.locator, `${blue.locator}.away`);
    try {
      await expect(frames({ atSeconds: [2.5] })).rejects.toMatchObject({ code: 'MISSING_ASSET' });
      // Footage missing elsewhere on the timeline does not matter.
      expect((await frames({ atSeconds: [0.5] })).legend['tiles']).toHaveLength(1);
    } finally {
      fs.renameSync(`${blue.locator}.away`, blue.locator);
    }
    expect(left()).toEqual(before);
  }, 60_000);
});
