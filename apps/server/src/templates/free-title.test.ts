import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EditCommand, SafeScalar } from '@kator/contracts';
import {
  createRationalTime,
  layoutTemplate,
  normalizeTemplateProps,
  templateEntrance,
  type TitleEntranceSheet,
} from '@kator/core';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionManager } from '../agent/session-manager.js';
import { createDefaultServerConfig, startLocalServer } from '../index.js';
import { MediaExportManager } from '../media-export.js';
import { MediaProxyManager } from '../media-proxy.js';
import { createProjectFromMedia } from '../project-launch.js';
import { closeTrackedProjects, trackProject } from '../test-support/tracked-projects.js';
import { freeTitleAss } from './free-title-render.js';

const FPS = 25;
const STAGE = { width: 640, height: 360 };
const KHMER = 'ខ្ញុំស្រឡាញ់កម្ពុជា';
const tempDirs: string[] = [];
afterEach(() => {
  closeTrackedProjects();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-free-title-'));
  tempDirs.push(dir);
  return dir;
}

/** Grey picture of one frame, `filter` applied first. */
function grey(file: string, filter: string): Buffer {
  return execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-vf', `${filter},format=gray`].concat([
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-',
    ]),
    { maxBuffer: 64 * 1024 * 1024 },
  );
}

const OVER_BLACK = 'format=gbrap,premultiply=inplace=1,format=gbrp';

/** Mean and largest difference between two pictures of the same size. */
function difference(a: Buffer, b: Buffer): { mean: number; max: number } {
  expect(a.length).toBe(b.length);
  let sum = 0;
  let max = 0;
  for (let i = 0; i < a.length; i += 1) {
    const off = Math.abs(a[i]! - b[i]!);
    sum += off;
    if (off > max) max = off;
  }
  return { mean: sum / a.length, max };
}

const title = (props: Record<string, SafeScalar>) => ({
  templateId: 'free_text' as const,
  version: 1,
  props: normalizeTemplateProps('free_text', 1, props),
  ...STAGE,
});

describe('free-text drawing', () => {
  it('draws Khmer and Latin inside the box core works out', async () => {
    const media = new MediaProxyManager({ cacheDir: tempDir() });
    for (const props of [
      { text: `${KHMER}\nKator`, font: 'serif', x: 5, y: 10, align: 'left' },
      { text: 'WIDE', letterSpacing: 60, weight: 'heavy', x: 97, y: 95, align: 'right' },
      { text: KHMER, weight: 'regular', letterSpacing: 60 },
      { text: 'GO', font: 'display', size: 30, x: 50, y: 50 },
      { text: `Qui?\n${KHMER}`, font: 'editorial', size: 14, x: 5, y: 50, align: 'left' },
    ]) {
      const input = title(props);
      const { imagePath } = await media.ensureTemplateRaster(input);
      const { box } = layoutTemplate('free_text', input.props, STAGE).free!;
      const picture = grey(imagePath, 'alphaextract');
      let inside = 0;
      let outside = 0;
      picture.forEach((value, i) => {
        if (value < 32) return;
        const x = i % STAGE.width;
        const y = Math.floor(i / STAGE.width);
        const within =
          x >= box.x - 4 && x < box.x + box.w + 4 && y >= box.y - 3 && y < box.y + box.h + 3;
        if (within) inside += 1;
        else outside += 1;
      });
      expect(inside).toBeGreaterThan(200);
      expect(outside).toBe(0);
    }
  });

  it('keeps colours true where the text is half transparent', async () => {
    const media = new MediaProxyManager({ cacheDir: tempDir() });
    const drawn = title({ text: 'Kator', color: 'FFE14D' });
    const still = await media.ensureTemplateRaster(drawn);
    // Large enough that the preview's picture of the entrance is scaled down.
    const large = {
      ...title({ text: 'Made in Kator', color: 'FFE14D', size: 20, motion: 'words_fade' }),
      width: 1920,
      height: 1080,
      durationSeconds: 4,
      fps: 60,
    };
    const { cell, box } = templateEntrance(large)!.sheet;
    expect(cell.w).toBeLessThan(box.w);
    const sheet = await media.ensureTitleEntranceSheet(large);
    for (const imagePath of [still.imagePath, sheet!.imagePath]) {
      const rgba = execFileSync(
        'ffmpeg',
        ['-v', 'error', '-i', imagePath, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
        { maxBuffer: 64 * 1024 * 1024 },
      );
      let partial = 0;
      let wrong = 0;
      let sample = '';
      for (let i = 0; i < rgba.length; i += 4) {
        if (rgba[i + 3]! < 64 || rgba[i + 3]! > 192) continue;
        partial += 1;
        if (rgba[i]! < 245 || Math.abs(rgba[i + 2]! - 0x4d) > 10) {
          wrong += 1;
          sample = rgba.subarray(i, i + 4).join(',');
        }
      }
      expect(partial).toBeGreaterThan(20);
      expect(wrong, `${String(wrong)} of ${String(partial)}, such as ${sample}`).toBe(0);
    }
  }, 30_000);

  it('fades a word to exactly the opacity core asks for', async () => {
    const media = new MediaProxyManager({ cacheDir: tempDir() });
    const input = {
      ...title({ text: 'III', size: 40, weight: 'heavy', motion: 'words_fade' }),
      durationSeconds: 4,
      fps: FPS,
    };
    const { entrance, layout } = templateEntrance(input)!;
    const movie = (await media.ensureTitleEntrance(input))!;
    expect(entrance.frames).toBeGreaterThan(5);
    for (let frame = 0; frame <= entrance.frames; frame += 1) {
      const x = layout.box.x;
      const picture = grey(
        movie.moviePath,
        `select=eq(n\\,${String(frame)}),alphaextract,crop=${String(layout.box.w)}:4:${String(x)}:178`,
      );
      const opacity = entrance.at(frame)[0]![0]!.opacity;
      expect(Math.abs(Math.max(...picture) - opacity * 255), `frame ${String(frame)}`).toBeLessThan(
        3,
      );
    }
  }, 30_000);

  it('writes text only where the renderer cannot read it as styling', () => {
    const { props } = title({ text: "a, b: 100% 'x' ;[c]=d" });
    const ass = freeTitleAss(layoutTemplate('free_text', props, STAGE).free!, STAGE);
    expect(ass.split('\n').filter((line) => line.startsWith('Dialogue:'))).toHaveLength(1);
    expect(ass).toContain("}a, b: 100% 'x' ;[c]=d");
  });
});

describe('free-text titles in the preview and the export', () => {
  it('shows the same frames in both while the words come in', async () => {
    const dir = tempDir();
    const mediaDir = path.join(dir, 'media');
    fs.mkdirSync(mediaDir);
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-f', 'lavfi', '-i', `color=c=black:s=640x360:r=${String(FPS)}:d=4`],
      ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(mediaDir, 'black.mp4')],
    ]);
    const { manager } = createProjectFromMedia({
      projectDir: path.join(dir, 'project'),
      mediaDir,
      stateDir: path.join(dir, 'state'),
    });
    trackProject(manager);
    const { metadata } = manager.readState();
    const at = (frame: number) => createRationalTime(String(frame), FPS, 1);
    const commands: EditCommand[] = [
      { kind: 'addTrack', trackId: 't1', trackKind: 'overlay' },
      {
        kind: 'applyTemplate',
        clipId: 'words',
        trackId: 't1',
        at: at(10),
        duration: at(75),
        templateId: 'free_text',
        version: 1,
        props: { text: `Edit like you think\n${KHMER}`, size: 14, motion: 'words_rise' },
      },
      // Both halves of a split title belong to one entrance.
      { kind: 'split', clipId: 'words', newClipId: 'words-2', at: at(20) },
    ];
    const applied = await manager.applyHumanEdit({
      projectId: metadata.projectId,
      baseRevision: metadata.activeRevision,
      requestId: 'free-title-1',
      actor: 'human',
      commands,
    });

    const exporter = new MediaExportManager({
      projectDir: manager.projectDir,
      exportDir: path.join(dir, 'exports'),
      media: new MediaProxyManager({ cacheDir: path.join(dir, 'cache') }),
    });
    const state = manager.readState();
    const job = exporter.startExport({
      filmHtml: state.filmHtml,
      metadata: state.metadata,
      baseRevision: applied.revisionId,
    });
    const done = await exporter.waitForJob(job.jobId);
    expect(done?.error).toBeUndefined();

    const sessionManager = new SessionManager(manager, { adapters: [] });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, { projectManager: manager, sessionManager });
    try {
      const route = `${server.url}/api/projects/${metadata.projectId}/templates/words?revision=${applied.revisionId}`;
      const headers = { authorization: `Bearer ${config.capabilityToken}` };
      const main = await fetch(route, { headers });
      expect(main.status).toBe(200);
      const sheet = JSON.parse(main.headers.get('x-kator-title-entrance')!) as TitleEntranceSheet;
      const frames = await fetch(`${route}&part=entrance`, { headers });
      expect(frames.status).toBe(200);
      const still = path.join(dir, 'still.png');
      const strip = path.join(dir, 'strip.png');
      fs.writeFileSync(still, Buffer.from(await main.arrayBuffer()));
      fs.writeFileSync(strip, Buffer.from(await frames.arrayBuffer()));

      const { box, cell, columns } = sheet;
      expect(cell).toEqual({ w: box.w, h: box.h });
      const exported = (frame: number, crop: string) =>
        grey(done!.outputPath!, `select=eq(n\\,${String(10 + frame)}),scale=out_range=pc,${crop}`);
      const area = `crop=${String(box.w)}:${String(box.h)}:${String(box.x)}:${String(box.y)}`;
      const previews: Buffer[] = [];
      for (const frame of [1, 4, 9, 10, 14, sheet.frames - 1]) {
        const cut = `${OVER_BLACK},crop=${String(cell.w)}:${String(cell.h)}:${String((frame % columns) * cell.w)}:${String(Math.floor(frame / columns) * cell.h)}`;
        const preview = grey(strip, cut);
        previews.push(preview);
        const same = difference(preview, exported(frame, area));
        expect(same.mean, `frame ${String(frame)}`).toBeLessThan(1.5);
      }
      // An export that starts in the middle of the entrance picks it up at the same frame.
      const part = await exporter.waitForJob(
        exporter.startExport({
          filmHtml: state.filmHtml,
          metadata: state.metadata,
          baseRevision: applied.revisionId,
          range: { startSec: 14 / FPS, endSec: 30 / FPS },
        }).jobId,
      );
      expect(part?.error).toBeUndefined();
      for (const [index, frame] of [
        [1, 4],
        [4, 14],
      ] as const) {
        const cut = grey(
          part!.outputPath!,
          `select=eq(n\\,${String(frame - 4)}),scale=out_range=pc,${area}`,
        );
        expect(difference(previews[index]!, cut).mean).toBeLessThan(1.5);
      }

      // The pictures really are different moments, so the comparison means something.
      expect(difference(previews[0]!, previews[1]!).mean).toBeGreaterThan(1.5);
      expect(difference(previews[1]!, previews[4]!).mean).toBeGreaterThan(3);
      // Once every word is in place, both show the finished title until it fades out.
      const finished = grey(still, `${OVER_BLACK},${area}`);
      for (const frame of [sheet.frames, 60]) {
        expect(difference(finished, exported(frame, area)).mean).toBeLessThan(1.5);
      }
      expect(Math.max(...exported(76, area))).toBeLessThan(24);
    } finally {
      await server.close();
    }
  }, 60_000);
});
