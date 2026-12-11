import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { PHASE_0_PROJECT_SCHEMA_VERSION, type ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { MediaExportManager } from './media-export.js';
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

function decodeRgbFrames(filePath: string, width: number, height: number): Buffer {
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

function measureBandMeanDbFromStderr(
  filePath: string,
  startSec: number,
  endSec: number,
  centerHz: number,
): number {
  try {
    const out = execFileSync(
      'sh',
      [
        '-c',
        `ffmpeg -v info -i "$1" -af "atrim=start=$2:end=$3,bandpass=f=$4:w=40,volumedetect" -f null - 2>&1`,
        '--',
        filePath,
        String(startSec),
        String(endSec),
        String(centerHz),
      ],
      { encoding: 'utf8' },
    );
    const match = /mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(out);
    return match ? Number(match[1]) : -91;
  } catch {
    return -91;
  }
}

describe('Gate 6 G6-B & G6-C: export correctness and composition parity', () => {
  it('verifies exact decoded frame counts at fractional rates (24000/1001 and 30000/1001) and VFR->CFR export', async () => {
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

    // 2. VFR source (15fps 1s red + 30fps 1s blue concatenated with VFR timestamps) -> CFR 30/1 (60 frames)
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
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-i',
        `concat:${seg15}|${seg30}`,
        '-fps_mode',
        'vfr',
        '-c',
        'copy',
        vfrSrc,
      ],
      { stdio: 'pipe' },
    );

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
      const raw = decodeRgbFrames(outVfr, 640, 360);
      const [r1, g1, b1] = readPixelRgb(raw, 10, 640, 360, 320, 180);
      expect(r1).toBeGreaterThan(200);
      expect(g1).toBeLessThan(30);
      expect(b1).toBeLessThan(30);
      const [r2, g2, b2] = readPixelRgb(raw, 45, 640, 360, 320, 180);
      expect(b2).toBeGreaterThan(200);
      expect(r2).toBeLessThan(30);
      expect(g2).toBeLessThan(30);
    } finally {
      await exp2.cancelAllAndWait();
      pm2.close();
    }
  }, 30_000);

  it('verifies marker-based A/V synchronization within <= 40 ms across timeline placement', async () => {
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

    // Place clip at at=0.5s -> expected markers in exported MP4 at t=1.0s and t=2.0s.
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

      // Find video marker onset timestamps (first white frame near t=1.0s and t=2.0s).
      const rawFrames = decodeRgbFrames(outPath, 640, 360);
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

      // Find audio burst onset timestamps (10ms RMS windows at 48kHz mono s16le).
      const pcm = execFileSync(
        'ffmpeg',
        ['-v', 'error', '-i', outPath, '-f', 's16le', '-ac', '1', '-ar', '48000', 'pipe:1'],
        { maxBuffer: 16 * 1024 * 1024 },
      );
      const samplesPerWin = 480; // 10 ms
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

      expect(Math.abs(vMarker1 - 1.0)).toBeLessThanOrEqual(0.04);
      expect(Math.abs(aMarker1 - 1.0)).toBeLessThanOrEqual(0.04);
      expect(Math.abs(vMarker1 - aMarker1)).toBeLessThanOrEqual(0.04);

      expect(Math.abs(vMarker2 - 2.0)).toBeLessThanOrEqual(0.04);
      expect(Math.abs(aMarker2 - 2.0)).toBeLessThanOrEqual(0.04);
      expect(Math.abs(vMarker2 - aMarker2)).toBeLessThanOrEqual(0.04);
    } finally {
      await exp.cancelAllAndWait();
      pm.close();
    }
  }, 20_000);

  it('verifies overlapping video layers, transparent PNG composition, and independent audio mixing parity', async () => {
    const dir = makeTempDir('kator-g6c-parity-');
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
      name: 'CompositionParity',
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

      const raw = decodeRgbFrames(outPath, 640, 360);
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

      // Independent audio mixing: [0.05, 0.4) has 440Hz only; [0.6, 1.4) has both 440Hz and 880Hz.
      expect(measureBandMeanDbFromStderr(outPath, 0.05, 0.4, 440)).toBeGreaterThan(-30);
      expect(measureBandMeanDbFromStderr(outPath, 0.05, 0.4, 880)).toBeLessThan(-50);
      expect(measureBandMeanDbFromStderr(outPath, 0.6, 1.4, 440)).toBeGreaterThan(-30);
      expect(measureBandMeanDbFromStderr(outPath, 0.6, 1.4, 880)).toBeGreaterThan(-30);
    } finally {
      await exp.cancelAllAndWait();
      pm.close();
    }
  }, 20_000);
});
