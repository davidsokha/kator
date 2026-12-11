import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { PHASE_0_PROJECT_SCHEMA_VERSION, type ProjectMetadata } from '@kator/contracts';
import {
  createRationalTime,
  layoutTemplate,
  normalizeTemplateProps,
  rationalTimeToSeconds,
} from '@kator/core';
import { MediaExportManager } from './media-export.js';
import { MediaProxyManager } from './media-proxy.js';
import { createProjectFromMedia } from './project-launch.js';
import { ProjectManager } from './project/project-manager.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256File(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/** Creates an RGBA PNG with transparent background and an opaque red center box. */
function writeTransparentCenterBoxPng(filePath: string, width: number, height: number): void {
  const rowSize = 1 + width * 4;
  const raw = Buffer.alloc(rowSize * height);
  const xMin = Math.floor(width / 2 - 80);
  const xMax = Math.floor(width / 2 + 80);
  const yMin = Math.floor(height / 2 - 60);
  const yMax = Math.floor(height / 2 + 60);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * rowSize;
    raw[rowOff] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowOff + 1 + x * 4;
      if (x >= xMin && x < xMax && y >= yMin && y < yMax) {
        raw[px] = 255;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 255;
      } else {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(filePath, png);
}

function probeVideoStream(filePath: string): {
  nbReadFrames: number;
  rFrameRate: string;
  avgFrameRate: string;
} {
  const out = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-count_frames',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=nb_read_frames,r_frame_rate,avg_frame_rate',
      '-of',
      'json',
      filePath,
    ],
    { encoding: 'utf8' },
  );
  const parsed = JSON.parse(out) as {
    streams: Array<{ nb_read_frames: string; r_frame_rate: string; avg_frame_rate: string }>;
  };
  const v = parsed.streams[0]!;
  return {
    nbReadFrames: Number(v.nb_read_frames),
    rFrameRate: v.r_frame_rate,
    avgFrameRate: v.avg_frame_rate,
  };
}

function probeFramePtsTimes(filePath: string): number[] {
  const out = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'frame=pts_time',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      filePath,
    ],
    { encoding: 'utf8' },
  );
  return out
    .trim()
    .split(/\r?\n/)
    .map((line) => Number(line.trim()));
}

function decodeRgbFrames(filePath: string): Buffer {
  return execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', filePath, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
    { maxBuffer: 64 * 1024 * 1024 },
  );
}

function readPixelRgb(
  rawFrames: Buffer,
  frameIndex: number,
  width: number,
  height: number,
  x: number,
  y: number,
): [number, number, number] {
  const offset = frameIndex * width * height * 3 + (y * width + x) * 3;
  return [rawFrames[offset]!, rawFrames[offset + 1]!, rawFrames[offset + 2]!];
}

function measureBandMeanDb(
  filePath: string,
  startSec: number,
  endSec: number,
  centerHz: number,
): number {
  const res = spawnSync(
    'ffmpeg',
    [
      '-v',
      'info',
      '-i',
      filePath,
      '-af',
      `atrim=start=${String(startSec)}:end=${String(endSec)},bandpass=f=${String(centerHz)}:w=40,volumedetect`,
      '-f',
      'null',
      '-',
    ],
    { encoding: 'utf8' },
  );
  if (res.status !== 0) {
    throw new Error(`ffmpeg volumedetect failed (status=${String(res.status)}): ${res.stderr}`);
  }
  const match = /mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(res.stderr ?? '');
  if (!match) {
    throw new Error(`mean_volume not found in ffmpeg stderr for ${String(centerHz)} Hz`);
  }
  return Number(match[1]);
}

describe('Gate 6 G6-B: export correctness (frame counts, fractional boundaries, VFR, marker A/V sync)', () => {
  it('verifies exact decoded frame counts at 24000/1001 and 30000/1001 and VFR->CFR transition boundaries', async () => {
    const dir = makeTempDir('kator-g6b-rates-vfr-');

    // 1. Fractional 24000/1001 (23.976 fps), 48 frames = 2.002s
    const clip23976 = path.join(dir, 'src-23976.mp4');
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:s=640x360:r=24000/1001:d=2.002',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        clip23976,
      ],
      { stdio: 'pipe' },
    );
    const proj1 = path.join(dir, 'p23976');
    const pm1 = ProjectManager.initialize({
      projectDir: path.join(proj1, 'project'),
      runtimeDir: path.join(proj1, 'runtime'),
      metadata: {
        schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
        projectId: 'proj-23976',
        name: 'Fractional23976',
        activeRevision: 'rev-0001',
        defaultTimebase: { rateNumerator: 24000, rateDenominator: 1001 },
        assets: [
          {
            assetId: 'a1',
            aliasPath: 'assets/originals/src-23976.mp4',
            locator: clip23976,
            sha256: sha256File(clip23976),
            duration: createRationalTime('48', 24000, 1001),
            codec: 'h264',
            width: 640,
            height: 360,
            readOnly: true,
          },
        ],
        locks: [],
      },
      initialFilmHtml:
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=640, height=360"></head><body>' +
        '<section id="v1"><video id="c1" src="assets/originals/src-23976.mp4#t=0,2.002" at="0"></video></section>' +
        '</body></html>',
    });
    const exp1 = new MediaExportManager({ exportDir: path.join(proj1, 'exports') });
    try {
      const state1 = pm1.readState();
      const job1 = exp1.startExport({
        filmHtml: state1.filmHtml,
        metadata: state1.metadata,
        baseRevision: state1.metadata.activeRevision,
        outputFilename: 'out-23976.mp4',
      });
      const done1 = await exp1.waitForJob(job1.jobId);
      expect(done1?.status, done1?.error).toBe('completed');
      const probe1 = probeVideoStream(done1!.outputPath!);
      expect(probe1.nbReadFrames).toBe(48);
      expect(probe1.rFrameRate).toBe('24000/1001');
      expect(probe1.avgFrameRate).toBe('24000/1001');
    } finally {
      await exp1.cancelAllAndWait();
      pm1.close();
    }

    // 2. Fractional 30000/1001 (29.97 fps), 90 frames = 3.003s
    const clip2997 = path.join(dir, 'src-2997.mp4');
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=green:s=640x360:r=30000/1001:d=3.003',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        clip2997,
      ],
      { stdio: 'pipe' },
    );
    const proj2997 = path.join(dir, 'p2997');
    const pm2997 = ProjectManager.initialize({
      projectDir: path.join(proj2997, 'project'),
      runtimeDir: path.join(proj2997, 'runtime'),
      metadata: {
        schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
        projectId: 'proj-2997',
        name: 'Fractional2997',
        activeRevision: 'rev-0001',
        defaultTimebase: { rateNumerator: 30000, rateDenominator: 1001 },
        assets: [
          {
            assetId: 'a2997',
            aliasPath: 'assets/originals/src-2997.mp4',
            locator: clip2997,
            sha256: sha256File(clip2997),
            duration: createRationalTime('90', 30000, 1001),
            codec: 'h264',
            width: 640,
            height: 360,
            readOnly: true,
          },
        ],
        locks: [],
      },
      initialFilmHtml:
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=640, height=360"></head><body>' +
        '<section id="v1"><video id="c1" src="assets/originals/src-2997.mp4#t=0,3.003" at="0"></video></section>' +
        '</body></html>',
    });
    const exp2997 = new MediaExportManager({ exportDir: path.join(proj2997, 'exports') });
    try {
      const state2997 = pm2997.readState();
      const job2997 = exp2997.startExport({
        filmHtml: state2997.filmHtml,
        metadata: state2997.metadata,
        baseRevision: state2997.metadata.activeRevision,
        outputFilename: 'out-2997-90f.mp4',
      });
      const done2997 = await exp2997.waitForJob(job2997.jobId);
      expect(done2997?.status, done2997?.error).toBe('completed');
      const probe2997 = probeVideoStream(done2997!.outputPath!);
      expect(probe2997.nbReadFrames).toBe(90);
      expect(probe2997.rFrameRate).toBe('30000/1001');
      expect(probe2997.avgFrameRate).toBe('30000/1001');
    } finally {
      await exp2997.cancelAllAndWait();
      pm2997.close();
    }

    // 3. VFR source (15fps 1s red + 30fps 1s blue) -> verify actual VFR PTS intervals before export,
    //    then export to CFR 30/1 (60 frames) and verify pixels across the t=1.0s transition boundary.
    const seg15 = path.join(dir, 'seg15.ts');
    const seg30 = path.join(dir, 'seg30.ts');
    const vfrSrc = path.join(dir, 'vfr-src.mp4');
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=red:s=640x360:r=15:d=1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        seg15,
      ],
      { stdio: 'pipe' },
    );
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:s=640x360:r=30:d=1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        seg30,
      ],
      { stdio: 'pipe' },
    );
    const concatList = path.join(dir, 'vfr-concat.txt');
    fs.writeFileSync(concatList, `file '${seg15}'\nfile '${seg30}'\n`, 'utf8');
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatList,
        '-fps_mode',
        'vfr',
        '-c',
        'copy',
        vfrSrc,
      ],
      { stdio: 'pipe' },
    );

    const vfrPts = probeFramePtsTimes(vfrSrc);
    expect(vfrPts.length).toBe(45); // 15 frames + 30 frames
    const vfrDeltas = vfrPts.slice(1).map((t, i) => t - vfrPts[i]!);
    expect(Math.max(...vfrDeltas)).toBeGreaterThan(0.06);
    expect(Math.min(...vfrDeltas)).toBeLessThan(0.04);

    const proj2 = path.join(dir, 'pvfr');
    const pm2 = ProjectManager.initialize({
      projectDir: path.join(proj2, 'project'),
      runtimeDir: path.join(proj2, 'runtime'),
      metadata: {
        schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
        projectId: 'proj-vfr',
        name: 'VfrExport',
        activeRevision: 'rev-0001',
        defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
        assets: [
          {
            assetId: 'vfr-1',
            aliasPath: 'assets/originals/vfr-src.mp4',
            locator: vfrSrc,
            sha256: sha256File(vfrSrc),
            duration: createRationalTime('60', 30, 1),
            codec: 'h264',
            width: 640,
            height: 360,
            readOnly: true,
          },
        ],
        locks: [],
      },
      initialFilmHtml:
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=640, height=360"></head><body>' +
        '<section id="v1"><video id="c1" src="assets/originals/vfr-src.mp4#t=0,2" at="0"></video></section>' +
        '</body></html>',
    });
    const exp2 = new MediaExportManager({ exportDir: path.join(proj2, 'exports') });
    try {
      const state2 = pm2.readState();
      const job2 = exp2.startExport({
        filmHtml: state2.filmHtml,
        metadata: state2.metadata,
        baseRevision: state2.metadata.activeRevision,
        outputFilename: 'out-vfr.mp4',
      });
      const done2 = await exp2.waitForJob(job2.jobId);
      expect(done2?.status, done2?.error).toBe('completed');
      const outVfr = done2!.outputPath!;
      const probe2 = probeVideoStream(outVfr);
      expect(probe2.nbReadFrames).toBe(60);
      expect(probe2.rFrameRate).toBe('30/1');
      expect(probe2.avgFrameRate).toBe('30/1');

      const raw = decodeRgbFrames(outVfr);
      // Verify frames immediately before (27, 28; frame 29 is the 0.9667s midpoint between 14/15s and 1.0s) and after (30, 31) the t=1.0s VFR transition.
      for (const fRed of [10, 27, 28]) {
        const [r, g, b] = readPixelRgb(raw, fRed, 640, 360, 320, 180);
        expect(r).toBeGreaterThan(200);
        expect(g).toBeLessThan(30);
        expect(b).toBeLessThan(30);
      }
      for (const fBlue of [30, 31, 45]) {
        const [r, g, b] = readPixelRgb(raw, fBlue, 640, 360, 320, 180);
        expect(b).toBeGreaterThan(200);
        expect(r).toBeLessThan(30);
        expect(g).toBeLessThan(30);
      }
    } finally {
      await exp2.cancelAllAndWait();
      pm2.close();
    }
  }, 45_000);

  it('honors exact non-integer-second clip boundaries [2, 5) frames at 30, 23.976, and 29.97 fps', async () => {
    const dir = makeTempDir('kator-g6b-frac-bounds-');
    const timebases = [
      { label: '30fps', num: 30, den: 1, rateExpr: '30', dur: '0.5' },
      { label: '23976fps', num: 24000, den: 1001, rateExpr: '24000/1001', dur: '0.5005' },
      { label: '2997fps', num: 30000, den: 1001, rateExpr: '30000/1001', dur: '0.5005' },
    ];

    for (const tb of timebases) {
      const sub = path.join(dir, tb.label);
      fs.mkdirSync(sub, { recursive: true });
      const greenVid = path.join(sub, 'green.mp4');
      const redVid = path.join(sub, 'red.mp4');
      execFileSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          `color=c=0x00FF00:s=320x180:r=${tb.rateExpr}:d=${tb.dur}`,
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          greenVid,
        ],
        { stdio: 'pipe' },
      );
      execFileSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          `color=c=0xFF0000:s=320x180:r=${tb.rateExpr}:d=${tb.dur}`,
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          redVid,
        ],
        { stdio: 'pipe' },
      );

      const baseDurSec = rationalTimeToSeconds(createRationalTime('10', tb.num, tb.den));
      const at2Sec = rationalTimeToSeconds(createRationalTime('2', tb.num, tb.den));
      const end5Sec = rationalTimeToSeconds(createRationalTime('5', tb.num, tb.den));

      const pm = ProjectManager.initialize({
        projectDir: path.join(sub, 'project'),
        runtimeDir: path.join(sub, 'runtime'),
        metadata: {
          schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
          projectId: `proj-${tb.label}`,
          name: tb.label,
          activeRevision: 'rev-0001',
          defaultTimebase: { rateNumerator: tb.num, rateDenominator: tb.den },
          assets: [
            {
              assetId: 'g',
              aliasPath: 'assets/originals/green.mp4',
              locator: greenVid,
              sha256: sha256File(greenVid),
              duration: createRationalTime('10', tb.num, tb.den),
              codec: 'h264',
              width: 320,
              height: 180,
              readOnly: true,
            },
            {
              assetId: 'r',
              aliasPath: 'assets/originals/red.mp4',
              locator: redVid,
              sha256: sha256File(redVid),
              duration: createRationalTime('10', tb.num, tb.den),
              codec: 'h264',
              width: 320,
              height: 180,
              readOnly: true,
            },
          ],
          locks: [],
        },
        initialFilmHtml:
          '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=320, height=180"></head><body>' +
          `<section id="v1"><video id="cg" src="assets/originals/green.mp4#t=0,${String(baseDurSec)}" at="0"></video></section>` +
          `<section id="v2"><video id="cr" src="assets/originals/red.mp4#t=${String(at2Sec)},${String(end5Sec)}" at="${String(at2Sec)}"></video></section>` +
          '</body></html>',
      });

      const exp = new MediaExportManager({ exportDir: path.join(sub, 'exports') });
      try {
        const state = pm.readState();
        const job = exp.startExport({
          filmHtml: state.filmHtml,
          metadata: state.metadata,
          baseRevision: state.metadata.activeRevision,
          outputFilename: `bounds-${tb.label}.mp4`,
        });
        const done = await exp.waitForJob(job.jobId);
        expect(done?.status, done?.error).toBe('completed');
        const outPath = done!.outputPath!;
        expect(probeVideoStream(outPath).nbReadFrames).toBe(10);

        const raw = decodeRgbFrames(outPath);
        // Frame 1 (immediately before at=2): green
        const [r1, g1] = readPixelRgb(raw, 1, 320, 180, 160, 90);
        expect(g1).toBeGreaterThan(200);
        expect(r1).toBeLessThan(30);
        // Frame 2 (exact start at=2): red
        const [r2, g2] = readPixelRgb(raw, 2, 320, 180, 160, 90);
        expect(r2).toBeGreaterThan(200);
        expect(g2).toBeLessThan(30);
        // Frame 4 (last active frame of [2, 5)): red
        const [r4, g4] = readPixelRgb(raw, 4, 320, 180, 160, 90);
        expect(r4).toBeGreaterThan(200);
        expect(g4).toBeLessThan(30);
        // Frame 5 (exact end=5): green restored
        const [r5, g5] = readPixelRgb(raw, 5, 320, 180, 160, 90);
        expect(g5).toBeGreaterThan(200);
        expect(r5).toBeLessThan(30);
      } finally {
        await exp.cancelAllAndWait();
        pm.close();
      }
    }
  }, 45_000);

  it('verifies marker-based A/V synchronization within one output frame (<= 33.4 ms at 30 fps)', async () => {
    const dir = makeTempDir('kator-g6b-av-sync-');
    const markerClip = path.join(dir, 'av-markers.mp4');
    // Video: black with white box at [0.5, 0.6) and [1.5, 1.6); Audio: 1kHz bursts at [0.5, 0.6) and [1.5, 1.6)
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        "color=c=black:s=640x360:r=30:d=2.5,drawbox=x=220:y=100:w=200:h=160:color=white:t=fill:enable='between(t,0.5,0.59)+between(t,1.5,1.59)'",
        '-f',
        'lavfi',
        '-i',
        "aevalsrc='0.8*sin(2*PI*1000*t)*(between(t,0.5,0.6)+between(t,1.5,1.6))':s=48000:d=2.5",
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        markerClip,
      ],
      { stdio: 'pipe' },
    );

    const pm = ProjectManager.initialize({
      projectDir: path.join(dir, 'project'),
      runtimeDir: path.join(dir, 'runtime'),
      metadata: {
        schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
        projectId: 'proj-avsync',
        name: 'AvSync',
        activeRevision: 'rev-0001',
        defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
        assets: [
          {
            assetId: 'av-1',
            aliasPath: 'assets/originals/av-markers.mp4',
            locator: markerClip,
            sha256: sha256File(markerClip),
            duration: createRationalTime('75', 30, 1),
            codec: 'h264',
            width: 640,
            height: 360,
            readOnly: true,
          },
        ],
        locks: [],
      },
      initialFilmHtml:
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=640, height=360"></head><body>' +
        '<section id="v1"><video id="c1" src="assets/originals/av-markers.mp4#t=0,2.5" at="0.5"></video></section>' +
        '</body></html>',
    });
    const exp = new MediaExportManager({ exportDir: path.join(dir, 'exports') });
    try {
      const state = pm.readState();
      const job = exp.startExport({
        filmHtml: state.filmHtml,
        metadata: state.metadata,
        baseRevision: state.metadata.activeRevision,
        outputFilename: 'av-sync-out.mp4',
      });
      const done = await exp.waitForJob(job.jobId);
      expect(done?.status, done?.error).toBe('completed');
      const outPath = done!.outputPath!;

      const probe = probeVideoStream(outPath);
      expect(probe.nbReadFrames).toBe(90);

      const rawFrames = decodeRgbFrames(outPath);
      const whiteTimes: number[] = [];
      for (let f = 0; f < 90; f += 1) {
        const [r, g, b] = readPixelRgb(rawFrames, f, 640, 360, 320, 180);
        if (r > 200 && g > 200 && b > 200) {
          whiteTimes.push(f / 30);
        }
      }
      const vMarker1 = whiteTimes.find((t) => t >= 0.8 && t <= 1.2)!;
      const vMarker2 = whiteTimes.find((t) => t >= 1.8 && t <= 2.2)!;
      expect(vMarker1).toBeDefined();
      expect(vMarker2).toBeDefined();

      // 2 ms RMS windows at 48 kHz mono s16le for sub-frame audio onset precision.
      const pcm = execFileSync(
        'ffmpeg',
        ['-v', 'error', '-i', outPath, '-f', 's16le', '-ac', '1', '-ar', '48000', 'pipe:1'],
        { maxBuffer: 16 * 1024 * 1024 },
      );
      const samplesPerWin = 96; // 2 ms
      const burstTimes: number[] = [];
      for (let w = 0; w + samplesPerWin <= pcm.length / 2; w += samplesPerWin) {
        let sumSq = 0;
        for (let s = 0; s < samplesPerWin; s += 1) {
          const sample = pcm.readInt16LE((w + s) * 2) / 32768;
          sumSq += sample * sample;
        }
        const rms = Math.sqrt(sumSq / samplesPerWin);
        if (rms > 0.1) {
          burstTimes.push(w / 48000);
        }
      }
      const aMarker1 = burstTimes.find((t) => t >= 0.8 && t <= 1.2)!;
      const aMarker2 = burstTimes.find((t) => t >= 1.8 && t <= 2.2)!;
      expect(aMarker1).toBeDefined();
      expect(aMarker2).toBeDefined();

      const oneFrameTol = 1 / 30 + 0.0001; // 33.4 ms (one output frame at 30 fps)
      expect(Math.abs(vMarker1 - 1.0)).toBeLessThanOrEqual(oneFrameTol);
      expect(Math.abs(aMarker1 - 1.0)).toBeLessThanOrEqual(oneFrameTol);
      expect(Math.abs(vMarker1 - aMarker1)).toBeLessThanOrEqual(oneFrameTol);

      expect(Math.abs(vMarker2 - 2.0)).toBeLessThanOrEqual(oneFrameTol);
      expect(Math.abs(aMarker2 - 2.0)).toBeLessThanOrEqual(oneFrameTol);
      expect(Math.abs(vMarker2 - aMarker2)).toBeLessThanOrEqual(oneFrameTol);
    } finally {
      await exp.cancelAllAndWait();
      pm.close();
    }
  }, 20_000);

  it('verifies overlapping video layers, transparent PNG composition, and independent audio mixing in export', async () => {
    const dir = makeTempDir('kator-g6b-export-layers-');
    const greenVid = path.join(dir, 'green.mp4');
    const blueVid = path.join(dir, 'blue.mp4');
    const overlayPng = path.join(dir, 'transparent-box.png');
    const audio440 = path.join(dir, 'tone440.wav');
    const audio880 = path.join(dir, 'tone880.wav');

    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=0x00FF00:s=640x360:r=30:d=2',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        greenVid,
      ],
      { stdio: 'pipe' },
    );
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=0x0000FF:s=640x360:r=30:d=1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        blueVid,
      ],
      { stdio: 'pipe' },
    );
    writeTransparentCenterBoxPng(overlayPng, 640, 360);
    execFileSync(
      'ffmpeg',
      ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', audio440],
      { stdio: 'pipe' },
    );
    execFileSync(
      'ffmpeg',
      ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1', audio880],
      { stdio: 'pipe' },
    );

    const metadata: ProjectMetadata = {
      schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
      projectId: 'proj-parity',
      name: 'ExportLayers',
      activeRevision: 'rev-0001',
      defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
      assets: [
        {
          assetId: 'v-green',
          aliasPath: 'assets/originals/green.mp4',
          locator: greenVid,
          sha256: sha256File(greenVid),
          duration: createRationalTime('60', 30, 1),
          codec: 'h264',
          width: 640,
          height: 360,
          readOnly: true,
        },
        {
          assetId: 'v-blue',
          aliasPath: 'assets/originals/blue.mp4',
          locator: blueVid,
          sha256: sha256File(blueVid),
          duration: createRationalTime('30', 30, 1),
          codec: 'h264',
          width: 640,
          height: 360,
          readOnly: true,
        },
        {
          assetId: 'img-overlay',
          aliasPath: 'assets/originals/transparent-box.png',
          locator: overlayPng,
          sha256: sha256File(overlayPng),
          duration: createRationalTime('60', 30, 1),
          codec: 'png',
          width: 640,
          height: 360,
          readOnly: true,
        },
        {
          assetId: 'a-440',
          aliasPath: 'assets/originals/tone440.wav',
          locator: audio440,
          sha256: sha256File(audio440),
          duration: createRationalTime('60', 30, 1),
          codec: 'pcm_s16le',
          width: 0,
          height: 0,
          readOnly: true,
        },
        {
          assetId: 'a-880',
          aliasPath: 'assets/originals/tone880.wav',
          locator: audio880,
          sha256: sha256File(audio880),
          duration: createRationalTime('30', 30, 1),
          codec: 'pcm_s16le',
          width: 0,
          height: 0,
          readOnly: true,
        },
      ],
      locks: [],
    };

    const pm = ProjectManager.initialize({
      projectDir: path.join(dir, 'project'),
      runtimeDir: path.join(dir, 'runtime'),
      metadata,
      initialFilmHtml:
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=640, height=360"></head><body>' +
        '<section id="v1"><video id="vg" src="assets/originals/green.mp4#t=0,2" at="0"></video></section>' +
        '<section id="v2"><video id="vb" src="assets/originals/blue.mp4#t=0,1" at="0.5"></video></section>' +
        '<section id="v3"><img id="ov" src="assets/originals/transparent-box.png#t=0,2" at="0"></section>' +
        '<section id="a1"><audio id="a1c" src="assets/originals/tone440.wav#t=0,2" at="0"></audio></section>' +
        '<section id="a2"><audio id="a2c" src="assets/originals/tone880.wav#t=0,1" at="0.5"></audio></section>' +
        '</body></html>',
    });

    const exp = new MediaExportManager({ exportDir: path.join(dir, 'exports') });
    try {
      const state = pm.readState();
      const job = exp.startExport({
        filmHtml: state.filmHtml,
        metadata: state.metadata,
        baseRevision: state.metadata.activeRevision,
        outputFilename: 'parity-out.mp4',
      });
      const done = await exp.waitForJob(job.jobId);
      expect(done?.status, done?.error).toBe('completed');
      const outPath = done!.outputPath!;

      const probe = probeVideoStream(outPath);
      expect(probe.nbReadFrames).toBe(60);

      const raw = decodeRgbFrames(outPath);
      // t=0.25s (frame 7): corner is green (v1 visible through transparent v3), center is red (v3).
      const [cr1, cg1, cb1] = readPixelRgb(raw, 7, 640, 360, 20, 20);
      expect(cg1).toBeGreaterThan(200);
      expect(cr1).toBeLessThan(30);
      expect(cb1).toBeLessThan(30);
      const [mr1, mg1, mb1] = readPixelRgb(raw, 7, 640, 360, 320, 180);
      expect(mr1).toBeGreaterThan(200);
      expect(mg1).toBeLessThan(30);
      expect(mb1).toBeLessThan(30);

      // t=1.00s (frame 30): corner is blue (v2 overlays v1, visible through transparent v3), center is red.
      const [cr2, cg2, cb2] = readPixelRgb(raw, 30, 640, 360, 20, 20);
      expect(cb2).toBeGreaterThan(200);
      expect(cr2).toBeLessThan(30);
      expect(cg2).toBeLessThan(30);
      const [mr2, mg2, mb2] = readPixelRgb(raw, 30, 640, 360, 320, 180);
      expect(mr2).toBeGreaterThan(200);
      expect(mg2).toBeLessThan(30);
      expect(mb2).toBeLessThan(30);

      // t=1.75s (frame 52): corner is green again after v2 ends, center is red.
      const [cr3, cg3, cb3] = readPixelRgb(raw, 52, 640, 360, 20, 20);
      expect(cg3).toBeGreaterThan(200);
      expect(cr3).toBeLessThan(30);
      expect(cb3).toBeLessThan(30);

      // Independent audio mixing (direct FFmpeg subprocess, explicit failure on probe error).
      expect(measureBandMeanDb(outPath, 0.05, 0.4, 440)).toBeGreaterThan(-30);
      expect(measureBandMeanDb(outPath, 0.05, 0.4, 880)).toBeLessThan(-50);
      expect(measureBandMeanDb(outPath, 0.6, 1.4, 440)).toBeGreaterThan(-30);
      expect(measureBandMeanDb(outPath, 0.6, 1.4, 880)).toBeGreaterThan(-30);
    } finally {
      await exp.cancelAllAndWait();
      pm.close();
    }
  }, 20_000);

  it('preserves exact source-frame identity and template fade alignment at fractional placement at=1/30s', async () => {
    const dir = makeTempDir('kator-g6b-setpts-identity-');

    // 1. Time-varying video fixture (30 fps, 6 frames where frame n has distinct R = n * 40).
    //    Placing source slice [2, 5) at at=1/30s (0.033333s) must map timeline frames 1, 2, 3
    //    to source frames 2, 3, 4 (NOT shifted to frame 0 or source frame 3).
    const rampVid = path.join(dir, 'ramp.mp4');
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=320x180:r=30:d=0.2',
        '-vf',
        "geq=r='N*40':g='255-N*40':b=0",
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        rampVid,
      ],
      { stdio: 'pipe' },
    );

    const srcIn = rationalTimeToSeconds(createRationalTime('2', 30, 1)).toFixed(6);
    const srcOut = rationalTimeToSeconds(createRationalTime('5', 30, 1)).toFixed(6);
    const at1 = rationalTimeToSeconds(createRationalTime('1', 30, 1)).toFixed(6);
    const baseDur = rationalTimeToSeconds(createRationalTime('10', 30, 1)).toFixed(6);

    const pm = ProjectManager.initialize({
      projectDir: path.join(dir, 'proj-ramp'),
      runtimeDir: path.join(dir, 'rt-ramp'),
      metadata: {
        schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
        projectId: 'proj-setpts-identity',
        name: 'SetptsIdentity',
        activeRevision: 'rev-0001',
        defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
        assets: [
          {
            assetId: 'ramp',
            aliasPath: 'assets/originals/ramp.mp4',
            locator: rampVid,
            sha256: sha256File(rampVid),
            duration: createRationalTime('10', 30, 1),
            codec: 'h264',
            width: 320,
            height: 180,
            readOnly: true,
          },
        ],
        locks: [],
      },
      initialFilmHtml:
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=320, height=180"></head><body>' +
        `<section id="v1" hidden><video id="bg" src="assets/originals/ramp.mp4#t=0,${baseDur}" at="0"></video></section>` +
        `<section id="v2"><video id="c1" src="assets/originals/ramp.mp4#t=${srcIn},${srcOut}" at="${at1}"></video></section>` +
        '</body></html>',
    });

    const exp = new MediaExportManager({ exportDir: path.join(dir, 'exports-ramp') });
    try {
      const state = pm.readState();
      const job = exp.startExport({
        filmHtml: state.filmHtml,
        metadata: state.metadata,
        baseRevision: state.metadata.activeRevision,
        outputFilename: 'ramp-out.mp4',
      });
      const done = await exp.waitForJob(job.jobId);
      expect(done?.status, done?.error).toBe('completed');
      const outPath = done!.outputPath!;
      expect(probeVideoStream(outPath).nbReadFrames).toBe(10);

      const raw = decodeRgbFrames(outPath);
      // Frame 0: black; Frames 1, 2, 3: source frames 2 (R~80), 3 (R~120), 4 (R~160); Frame 4: black.
      const measuredR = [0, 1, 2, 3, 4, 5].map((f) => readPixelRgb(raw, f, 320, 180, 160, 90)[0]);
      const expectedR = [0, 80, 120, 160, 0, 0];
      measuredR.forEach((r, f) => {
        expect(
          Math.abs(r - expectedR[f]!),
          `frame ${String(f)} measuredR=${JSON.stringify(measuredR)}`,
        ).toBeLessThan(15);
      });
    } finally {
      await exp.cancelAllAndWait();
      pm.close();
    }

    // 2. Fractional template placement at at=1/30s (0.033333s) on a 30 fps project:
    //    verify fade progression matches templateOpacity((n - 1) / 30, 0.6).
    const tplMediaDir = path.join(dir, 'tpl-media');
    fs.mkdirSync(tplMediaDir);
    const blackClip = path.join(tplMediaDir, 'black.mp4');
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=640x360:r=30:d=1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        blackClip,
      ],
      { stdio: 'pipe' },
    );
    const created = createProjectFromMedia({
      projectDir: path.join(dir, 'tpl-project'),
      mediaDir: tplMediaDir,
      stateDir: path.join(dir, 'tpl-state'),
    });
    const tplPm = created.manager;
    const media = new MediaProxyManager({ cacheDir: path.join(dir, 'tpl-cache') });
    const tplExp = new MediaExportManager({
      projectDir: tplPm.projectDir,
      exportDir: path.join(dir, 'tpl-exports'),
      media,
    });
    try {
      const props = { text: 'Sokha Chan', subtitle: 'Fisher, Kampong Chhnang' };
      const { metadata } = tplPm.readState();
      const applied = await tplPm.applyHumanEdit({
        projectId: metadata.projectId,
        baseRevision: metadata.activeRevision,
        requestId: 'tpl-frac-at-1',
        actor: 'human',
        commands: [
          {
            kind: 'applyTemplate',
            clipId: 'lower-frac',
            trackId: 'v1',
            at: createRationalTime('1', 30, 1),
            duration: createRationalTime('18', 30, 1),
            templateId: 'lower_third',
            version: 1,
            props,
          },
        ],
      });
      const state = tplPm.readState();
      const job = tplExp.startExport({
        filmHtml: state.filmHtml,
        metadata: state.metadata,
        baseRevision: applied.revisionId,
        outputFilename: 'tpl-frac.mp4',
      });
      const done = await tplExp.waitForJob(job.jobId);
      expect(done?.status, done?.error).toBe('completed');
      const tplOut = done!.outputPath!;

      const plate = layoutTemplate('lower_third', normalizeTemplateProps('lower_third', 1, props), {
        width: 640,
        height: 360,
      }).boxes[1]!;
      const px = plate.x + Math.round(plate.w / 2);
      const py = plate.y + 2;
      const rawTpl = decodeRgbFrames(tplOut);
      const rgbAt = (frame: number): number => {
        const [r, g, b] = readPixelRgb(rawTpl, frame, 640, 360, px, py);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const blackLum = rgbAt(0);
      const fullLum = rgbAt(9);
      expect(fullLum).toBeGreaterThan(150);
      const lumAt = (n: number) => (rgbAt(n) - blackLum) / (fullLum - blackLum);
      // Frame 0 (before at) and frame 1 (t_tpl=0, fade-in opacity 0) are both dark;
      // a 1-frame shift back would make frame 1 bright (>0.08), and a 1-frame shift
      // forward would keep frame 2 dark and frame 19 visible.
      expect(lumAt(0)).toBeLessThan(0.05);
      expect(lumAt(1)).toBeLessThan(0.05);
      expect(lumAt(2)).toBeGreaterThan(0.08);
      expect(lumAt(4)).toBeGreaterThan(0.3);
      expect(lumAt(9)).toBeGreaterThan(0.9);
      expect(lumAt(17)).toBeGreaterThan(0.15);
      expect(lumAt(17)).toBeLessThan(0.5);
      expect(lumAt(19)).toBeLessThan(0.05);
    } finally {
      await tplExp.cancelAllAndWait();
      media.cancelAll();
      tplPm.close();
    }
  }, 60_000);

  it('places still images and mixed-rate 25fps videos on the 30fps project frame grid (at=3/30s)', async () => {
    const dir = makeTempDir('kator-g6b-grid-25to30-');
    const redPng = path.join(dir, 'red-box.png');
    writeTransparentCenterBoxPng(redPng, 320, 180);

    const vid25 = path.join(dir, 'green-25fps.mp4');
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=0x00FF00:s=320x180:r=25:d=0.4',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        vid25,
      ],
      { stdio: 'pipe' },
    );

    const at3 = rationalTimeToSeconds(createRationalTime('3', 30, 1)).toFixed(6); // 0.100000s
    const dur3 = rationalTimeToSeconds(createRationalTime('3', 30, 1)).toFixed(6);
    const dur10 = rationalTimeToSeconds(createRationalTime('10', 30, 1)).toFixed(6);

    const pm = ProjectManager.initialize({
      projectDir: path.join(dir, 'proj'),
      runtimeDir: path.join(dir, 'rt'),
      metadata: {
        schemaVersion: PHASE_0_PROJECT_SCHEMA_VERSION,
        projectId: 'proj-grid-25to30',
        name: 'Grid25To30',
        activeRevision: 'rev-0001',
        defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
        assets: [
          {
            assetId: 'png-red',
            aliasPath: 'assets/originals/red-box.png',
            locator: redPng,
            sha256: sha256File(redPng),
            duration: createRationalTime('10', 30, 1),
            codec: 'png',
            width: 320,
            height: 180,
            readOnly: true,
          },
          {
            assetId: 'vid-25',
            aliasPath: 'assets/originals/green-25fps.mp4',
            locator: vid25,
            sha256: sha256File(vid25),
            duration: createRationalTime('10', 30, 1),
            codec: 'h264',
            width: 320,
            height: 180,
            readOnly: true,
          },
        ],
        locks: [],
      },
      initialFilmHtml:
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=320, height=180"></head><body>' +
        `<section id="v1" hidden><img id="bg" src="assets/originals/red-box.png#t=0,${dur10}" at="0"></section>` +
        // 25 fps video at frame 3..5 (corner & center green)
        `<section id="v2"><video id="gv" src="assets/originals/green-25fps.mp4#t=0,${dur3}" at="${at3}"></video></section>` +
        // PNG image at frame 3..5 (center red over green video, corner transparent)
        `<section id="v3"><img id="ri" src="assets/originals/red-box.png#t=0,${dur3}" at="${at3}"></section>` +
        '</body></html>',
    });

    const exp = new MediaExportManager({ exportDir: path.join(dir, 'exports') });
    try {
      const state = pm.readState();
      const job = exp.startExport({
        filmHtml: state.filmHtml,
        metadata: state.metadata,
        baseRevision: state.metadata.activeRevision,
        outputFilename: 'grid-25to30.mp4',
      });
      const done = await exp.waitForJob(job.jobId);
      expect(done?.status, done?.error).toBe('completed');
      const outPath = done!.outputPath!;
      expect(probeVideoStream(outPath).nbReadFrames).toBe(10);

      const raw = decodeRgbFrames(outPath);
      // Frames 0, 1, 2: black everywhere (neither 25fps video nor PNG has started).
      for (const f of [0, 1, 2, 6, 7]) {
        const [cr, cg, cb] = readPixelRgb(raw, f, 320, 180, 10, 10);
        const [mr, mg, mb] = readPixelRgb(raw, f, 320, 180, 160, 90);
        expect(Math.max(cr, cg, cb), `corner frame ${String(f)}`).toBeLessThan(20);
        expect(Math.max(mr, mg, mb), `center frame ${String(f)}`).toBeLessThan(20);
      }
      // Frames 3, 4, 5: corner is green (25fps video placed at frame 3), center is red (PNG placed at frame 3).
      for (const f of [3, 4, 5]) {
        const [cr, cg, cb] = readPixelRgb(raw, f, 320, 180, 10, 10);
        expect(cg, `corner G frame ${String(f)}`).toBeGreaterThan(200);
        expect(cr).toBeLessThan(30);
        expect(cb).toBeLessThan(30);
        const [mr, mg, mb] = readPixelRgb(raw, f, 320, 180, 160, 90);
        expect(mr, `center R frame ${String(f)}`).toBeGreaterThan(200);
        expect(mg).toBeLessThan(30);
        expect(mb).toBeLessThan(30);
      }
    } finally {
      await exp.cancelAllAndWait();
      pm.close();
    }
  }, 30_000);
});
