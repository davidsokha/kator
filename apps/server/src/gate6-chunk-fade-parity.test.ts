import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { MediaExportManager } from './media-export.js';
import { sha256FileContents } from './media-import.js';

let dir: string;
let vidWhite: string;
let pngRed: string;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-g6-fade-parity-'));
  vidWhite = path.join(dir, 'white.mp4');
  pngRed = path.join(dir, 'red.png');
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=white:s=320x180:r=24000/1001:d=5',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:r=48000:d=5',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    vidWhite,
  ]);
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=320x180',
    '-frames:v',
    '1',
    pngRed,
  ]);
}, 30_000);

afterAll(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

function frameLuma(file: string): number[] {
  return [
    ...execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      file,
      '-vf',
      'scale=1:1:flags=area,format=gray',
      '-f',
      'rawvideo',
      '-',
    ]),
  ];
}

function maxDiff(a: readonly number[], b: readonly number[]): number {
  expect(b.length).toBe(a.length);
  let worst = 0;
  for (let i = 0; i < a.length; i += 1) {
    worst = Math.max(worst, Math.abs(b[i]! - a[i]!));
  }
  return worst;
}

describe('Gate 6 export parity — headTrim /TB rounding in fades across chunk and range boundaries', () => {
  it('matches single-pass fade luma frame-for-frame across 3-chunk and range exports at 24000/1001 fps', async () => {
    const metadata = {
      schemaVersion: 1,
      projectId: 'proj-g6-fade-parity',
      name: 'FadeParity',
      defaultTimebase: { rateNumerator: 24000, rateDenominator: 1001 },
      activeRevision: 'rev-0001',
      locks: [],
      assets: [
        {
          assetId: 'a1',
          aliasPath: 'assets/originals/white.mp4',
          locator: vidWhite,
          sha256: sha256FileContents(vidWhite),
          duration: createRationalTime(120, 24000, 1001),
          codec: 'h264',
          width: 320,
          height: 180,
          readOnly: true,
        },
        {
          assetId: 'p1',
          aliasPath: 'assets/originals/red.png',
          locator: pngRed,
          sha256: sha256FileContents(pngRed),
          duration: createRationalTime(0, 24000, 1001),
          codec: 'png',
          width: 320,
          height: 180,
          readOnly: true,
        },
      ],
    } as ProjectMetadata;

    const framing = JSON.stringify({ mode: 'fill', x: 0, y: 0, zoom: 1.1 }).replaceAll(
      '"',
      '&quot;',
    );
    const fades = JSON.stringify({ inMs: 800, outMs: 800 }).replaceAll('"', '&quot;');
    const cases = [
      {
        name: 'video-fade',
        html: `<!doctype html><html><head><meta name="viewport" content="width=320, height=180"></head><body><section id="v1"><video id="va" src="assets/originals/white.mp4#t=0.5,4.5" at="0" data-kator-framing="${framing}" data-kator-fades="${fades}"></video></section></body></html>`,
      },
      {
        name: 'png-fade',
        html: `<!doctype html><html><head><meta name="viewport" content="width=320, height=180"></head><body><section id="v1"><video id="va" src="assets/originals/white.mp4#t=0,4" at="0"></video></section><section id="v2"><img id="im" src="assets/originals/red.png#t=0,3" at="0.5" data-kator-fades="${fades}"></img></section></body></html>`,
      },
      {
        name: 'group-fade',
        html: `<!doctype html><html><head><meta name="viewport" content="width=320, height=180"></head><body><section id="v1"><iframe id="g1" src="kator:group#t=0,4" at="0" data-kator-fades="${fades}"></iframe></section><section id="g1-v1" data-kator-group="g1" data-kator-track="g1-v1"><img id="im" src="assets/originals/red.png#t=0,4" at="0"></img></section></body></html>`,
      },
    ];

    const mgr = new MediaExportManager({ exportDir: path.join(dir, 'exports') });
    const prevEnc = process.env['KATOR_EXPORT_ENCODER'];
    const prevChunks = process.env['KATOR_EXPORT_CHUNKS'];
    const prevCopy = process.env['KATOR_EXPORT_STREAM_COPY'];
    process.env['KATOR_EXPORT_ENCODER'] = 'software';
    process.env['KATOR_EXPORT_STREAM_COPY'] = 'off';
    try {
      for (const c of cases) {
        process.env['KATOR_EXPORT_CHUNKS'] = '1';
        const single = await mgr.waitForJob(
          mgr.startExport({
            filmHtml: c.html,
            metadata,
            baseRevision: 'rev-0001',
            outputFilename: `${c.name}-single.mp4`,
          }).jobId,
        );
        expect(single?.status, `${c.name} single: ${single?.error}`).toBe('completed');

        process.env['KATOR_EXPORT_CHUNKS'] = '3';
        const chunked = await mgr.waitForJob(
          mgr.startExport({
            filmHtml: c.html,
            metadata,
            baseRevision: 'rev-0001',
            outputFilename: `${c.name}-chunk3.mp4`,
          }).jobId,
        );
        expect(chunked?.status, `${c.name} chunk3: ${chunked?.error}`).toBe('completed');

        const ySingle = frameLuma(single!.outputPath!);
        const yChunked = frameLuma(chunked!.outputPath!);
        // Before rounding headTrim/TB in alphaFilter and groupPicture, truncation shifted chunk 2
        // fades by one full frame (13-18 luma levels at 24000/1001 fps).
        expect(maxDiff(ySingle, yChunked), `${c.name} single vs 3-chunk`).toBeLessThanOrEqual(2);

        // Also check a range export starting at exact frame 64 (2.669333s).
        process.env['KATOR_EXPORT_CHUNKS'] = '1';
        const startFrame = 64;
        const range = await mgr.waitForJob(
          mgr.startExport({
            filmHtml: c.html,
            metadata,
            baseRevision: 'rev-0001',
            outputFilename: `${c.name}-range.mp4`,
            range: {
              startSec: (startFrame * 1001) / 24000,
              endSec: (96 * 1001) / 24000,
            },
          }).jobId,
        );
        expect(range?.status, `${c.name} range: ${range?.error}`).toBe('completed');
        const yRange = frameLuma(range!.outputPath!);
        expect(
          maxDiff(ySingle.slice(startFrame, 96), yRange),
          `${c.name} single slice vs range`,
        ).toBeLessThanOrEqual(2);
      }
    } finally {
      if (prevEnc === undefined) delete process.env['KATOR_EXPORT_ENCODER'];
      else process.env['KATOR_EXPORT_ENCODER'] = prevEnc;
      if (prevChunks === undefined) delete process.env['KATOR_EXPORT_CHUNKS'];
      else process.env['KATOR_EXPORT_CHUNKS'] = prevChunks;
      if (prevCopy === undefined) delete process.env['KATOR_EXPORT_STREAM_COPY'];
      else process.env['KATOR_EXPORT_STREAM_COPY'] = prevCopy;
    }
  }, 60_000);
});
