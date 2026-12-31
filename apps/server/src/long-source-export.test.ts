import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime, rationalTimeToSeconds } from '@kator/core';
import {
  MediaExportManager,
  buildCompositionFfmpegArgs,
  buildCompositionRenderPlan,
  renderComposition,
  tryBuildStreamCopyArgs,
} from './media-export.js';
import { probeStreamInventory } from './stream-inventory.js';
import { sha256FileContents } from './media-import.js';

const W = 144;
const H = 64;
const BAR_BITS = 18;
const COL_W = Math.floor(W / BAR_BITS);
const BAR_H = Math.floor(H / 2);

let root: string;
let mp4Source: string;
let mkvSource: string;
let mkv2997Source: string;
let mkvDelaySource: string;
let hashes: Record<string, string>;

function makeBarcodeFrame(frameIdx: number, flash = false): Buffer {
  const ySize = W * H;
  const uvSize = ySize >> 2;
  const buf = Buffer.alloc(ySize + uvSize * 2);
  buf.fill(flash ? 235 : 16, 0, ySize);
  buf.fill(128, ySize, ySize + uvSize * 2);
  for (let b = 0; b < BAR_BITS; b += 1) {
    const val = (frameIdx >> b) & 1 ? 235 : 16;
    const x0 = b * COL_W;
    for (let y = 0; y < BAR_H; y += 1) {
      buf.fill(val, y * W + x0, y * W + x0 + COL_W);
    }
  }
  return buf;
}

function readBarcode(yPlane: Uint8Array): { id: number; bottomAvg: number } {
  const sampleY = Math.floor(BAR_H / 2);
  let id = 0;
  for (let b = 0; b < BAR_BITS; b += 1) {
    const x0 = b * COL_W + 2;
    const x1 = Math.max(x0 + 1, (b + 1) * COL_W - 2);
    let sum = 0;
    for (let x = x0; x < x1; x += 1) sum += yPlane[sampleY * W + x]!;
    if (sum / (x1 - x0) > 125) id |= 1 << b;
  }
  const botY = Math.floor((H * 3) / 4);
  let botSum = 0;
  for (let x = 0; x < W; x += 1) botSum += yPlane[botY * W + x]!;
  return { id, bottomAvg: botSum / W };
}

async function generateFixture(
  outPath: string,
  opts: {
    fpsNum: number;
    fpsDen: number;
    frames: number;
    gop: number;
    flashEvery: number;
    audioDelayMs?: number;
    toneHz?: number;
  },
): Promise<void> {
  const sr = 48_000;
  const totalSec = (opts.frames * opts.fpsDen) / opts.fpsNum;
  const wavPath = `${outPath}.wav`;
  const totalSamples = Math.ceil(totalSec * sr) + sr;
  const pcm = Buffer.alloc(totalSamples * 2);
  const hz = opts.toneHz ?? 1000;
  if (opts.flashEvery > 0) {
    for (let f = opts.flashEvery; f < opts.frames; f += opts.flashEvery) {
      const start = Math.round(((f * opts.fpsDen) / opts.fpsNum) * sr);
      const len = Math.round(0.04 * sr);
      for (let i = 0; i < len && start + i < totalSamples; i += 1) {
        pcm.writeInt16LE(
          Math.round(Math.sin((2 * Math.PI * hz * i) / sr) * 20_000),
          (start + i) * 2,
        );
      }
    }
  } else {
    // Continuous tone for speed/pitch tests
    for (let i = 0; i < totalSamples; i += 1) {
      pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / sr) * 16_000), i * 2);
    }
  }
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0);
  hdr.writeUInt32LE(36 + pcm.length, 4);
  hdr.write('WAVEfmt ', 8);
  hdr.writeUInt32LE(16, 16);
  hdr.writeUInt16LE(1, 20);
  hdr.writeUInt16LE(1, 22);
  hdr.writeUInt32LE(sr, 24);
  hdr.writeUInt32LE(sr * 2, 28);
  hdr.writeUInt16LE(2, 32);
  hdr.writeUInt16LE(16, 34);
  hdr.write('data', 36);
  hdr.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(wavPath, Buffer.concat([hdr, pcm]));

  const args = [
    '-v',
    'error',
    '-y',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'yuv420p',
    '-s',
    `${String(W)}x${String(H)}`,
    '-r',
    `${String(opts.fpsNum)}/${String(opts.fpsDen)}`,
    '-i',
    'pipe:0',
    ...(opts.audioDelayMs ? ['-itsoffset', (opts.audioDelayMs / 1000).toFixed(3)] : []),
    '-i',
    wavPath,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '10',
    '-g',
    String(opts.gop),
    '-keyint_min',
    String(opts.gop),
    '-sc_threshold',
    '0',
    '-bf',
    '3',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-shortest',
    outPath,
  ];
  const child = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (c: Buffer) => {
    stderr += c.toString('utf8');
  });
  for (let f = 0; f < opts.frames; f += 1) {
    const flash = opts.flashEvery > 0 && f > 0 && f % opts.flashEvery === 0;
    const frameBuf = makeBarcodeFrame(f, flash);
    if (!child.stdin.write(frameBuf)) {
      await new Promise<void>((resolve) => child.stdin.once('drain', () => resolve()));
    }
  }
  child.stdin.end();
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  fs.rmSync(wavPath, { force: true });
  if (code !== 0) throw new Error(`fixture gen failed (${String(code)}): ${stderr}`);
}

function decodeFrames(filePath: string): { id: number; bottomAvg: number }[] {
  const raw = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      filePath,
      '-vf',
      `scale=${String(W)}:${String(H)}:flags=neighbor,format=gray`,
      '-f',
      'rawvideo',
      '-',
    ],
    { maxBuffer: 128 * 1024 * 1024 },
  );
  const frameBytes = W * H;
  const count = Math.floor(raw.length / frameBytes);
  return Array.from({ length: count }, (_, i) =>
    readBarcode(raw.subarray(i * frameBytes, (i + 1) * frameBytes)),
  );
}

function firstAudioBurstMs(filePath: string): number {
  const raw = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', filePath, '-ac', '1', '-ar', '48000', '-f', 's16le', '-'],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  const samples = raw.length / 2;
  const win = 96; // 2 ms window
  for (let i = 0; i + win <= samples; i += win) {
    let sumSq = 0;
    for (let j = 0; j < win; j += 1) {
      const s = raw.readInt16LE((i + j) * 2) / 32_768;
      sumSq += s * s;
    }
    if (Math.sqrt(sumSq / win) > 0.1) return (i / 48_000) * 1000;
  }
  return Number.NaN;
}

function metadataFor(
  filePath: string,
  opts: {
    fpsNum: number;
    fpsDen: number;
    frames: number;
    container?: 'matroska';
    audioStreamIndex?: number;
  },
): ProjectMetadata {
  const sha256 = sha256FileContents(filePath);
  return {
    schemaVersion: 1,
    projectId: 'proj-seek-113',
    name: 'Seek Test',
    defaultTimebase: { rateNumerator: opts.fpsNum, rateDenominator: opts.fpsDen },
    activeRevision: 'rev-0001',
    locks: [],
    assets: [
      {
        assetId: 'asset-01',
        aliasPath: `assets/originals/${path.basename(filePath)}`,
        locator: filePath,
        sha256,
        duration: createRationalTime(opts.frames, opts.fpsNum, opts.fpsDen),
        codec: 'h264',
        width: W,
        height: H,
        readOnly: true,
        ...(opts.container ? { container: opts.container } : {}),
        ...(opts.audioStreamIndex !== undefined
          ? { selectedAudioStream: { streamIndex: opts.audioStreamIndex, codecName: 'aac' } }
          : {}),
      },
    ],
  } as ProjectMetadata;
}

function filmHtmlFor(
  filename: string,
  body: string,
  opts?: { width?: number; height?: number; extraTrack?: string },
): string {
  const w = opts?.width ?? W;
  const h = opts?.height ?? H;
  return `<!doctype html><html><head><meta name="viewport" content="width=${String(w)}, height=${String(h)}"></head><body>
<section id="v1">${body.replaceAll('__FILE__', `assets/originals/${filename}`)}</section>
${opts?.extraTrack ?? ''}
</body></html>`;
}

function fileHash(p: string): string {
  return createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-seek-113-'));
  mp4Source = path.join(root, 'source-23976.mp4');
  mkvSource = path.join(root, 'source-23976.mkv');
  mkv2997Source = path.join(root, 'source-2997.mkv');
  mkvDelaySource = path.join(root, 'source-23976-delay40ms.mkv');

  await generateFixture(mp4Source, {
    fpsNum: 24000,
    fpsDen: 1001,
    frames: 1500, // ~62.6s, 6 long GOPs
    gop: 250,
    flashEvery: 120,
  });
  await generateFixture(mkvSource, {
    fpsNum: 24000,
    fpsDen: 1001,
    frames: 1500,
    gop: 250,
    flashEvery: 120,
  });
  await generateFixture(mkv2997Source, {
    fpsNum: 30000,
    fpsDen: 1001,
    frames: 1200,
    gop: 250,
    flashEvery: 150,
  });
  await generateFixture(mkvDelaySource, {
    fpsNum: 24000,
    fpsDen: 1001,
    frames: 900,
    gop: 250,
    flashEvery: 120,
    audioDelayMs: 40,
  });

  hashes = {
    [mp4Source]: fileHash(mp4Source),
    [mkvSource]: fileHash(mkvSource),
    [mkv2997Source]: fileHash(mkv2997Source),
    [mkvDelaySource]: fileHash(mkvDelaySource),
  };
}, 120_000);

afterAll(() => {
  for (const [p, expected] of Object.entries(hashes ?? {})) {
    expect(fileHash(p)).toBe(expected);
  }
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

describe('issue #113 — long-GOP input seeking accuracy, A/V sync, masks, captions, transitions, speed', () => {
  it('seeks exact decoded frames and keeps tight A/V sync across early/middle/late cuts in MP4 and MKV', async () => {
    const cases = [
      {
        label: 'MP4 23.976 early',
        file: mp4Source,
        fpsNum: 24000,
        fpsDen: 1001,
        frames: 1500,
        startFrame: 90,
        flashFrame: 120,
      },
      {
        label: 'MP4 23.976 middle',
        file: mp4Source,
        fpsNum: 24000,
        fpsDen: 1001,
        frames: 1500,
        startFrame: 690,
        flashFrame: 720,
      },
      {
        label: 'MP4 23.976 late',
        file: mp4Source,
        fpsNum: 24000,
        fpsDen: 1001,
        frames: 1500,
        startFrame: 1290,
        flashFrame: 1320,
      },
      {
        label: 'MKV 23.976 early',
        file: mkvSource,
        fpsNum: 24000,
        fpsDen: 1001,
        frames: 1500,
        startFrame: 90,
        flashFrame: 120,
        mkv: true,
      },
      {
        label: 'MKV 23.976 middle',
        file: mkvSource,
        fpsNum: 24000,
        fpsDen: 1001,
        frames: 1500,
        startFrame: 690,
        flashFrame: 720,
        mkv: true,
      },
      {
        label: 'MKV 23.976 late',
        file: mkvSource,
        fpsNum: 24000,
        fpsDen: 1001,
        frames: 1500,
        startFrame: 1290,
        flashFrame: 1320,
        mkv: true,
      },
      {
        label: 'MKV 29.97 late',
        file: mkv2997Source,
        fpsNum: 30000,
        fpsDen: 1001,
        frames: 1200,
        startFrame: 1020,
        flashFrame: 1050,
        mkv: true,
      },
    ];

    const durFrames = 60;
    const failures: string[] = [];

    for (const c of cases) {
      const metadata = metadataFor(c.file, {
        fpsNum: c.fpsNum,
        fpsDen: c.fpsDen,
        frames: c.frames,
        ...(c.mkv ? { container: 'matroska', audioStreamIndex: 1 } : {}),
      });
      const tIn = (c.startFrame * c.fpsDen) / c.fpsNum;
      const tOut = ((c.startFrame + durFrames) * c.fpsDen) / c.fpsNum;
      const html = filmHtmlFor(
        path.basename(c.file),
        `<video id="v" src="__FILE__#t=${tIn.toFixed(6)},${tOut.toFixed(6)}" at="0"></video>`,
      );
      const plan = await buildCompositionRenderPlan(html, metadata);
      const out = path.join(root, `out-${c.label.replaceAll(/[^a-z0-9]/gi, '_')}.mp4`);
      const args = buildCompositionFfmpegArgs(plan, out, { videoEncoder: 'libx264' });
      const ssIdx = args.indexOf('-ss');
      expect(ssIdx).toBeGreaterThan(-1);
      expect(ssIdx).toBeLessThan(args.indexOf('-i'));
      execFileSync('ffmpeg', args, { stdio: 'pipe' });

      const decoded = decodeFrames(out);
      expect(decoded.length, `${c.label} frame count`).toBe(durFrames);
      const firstBad = decoded.findIndex((d, i) => d.id !== c.startFrame + i);
      const flashIdx = decoded.findIndex((d) => d.bottomAvg > 180);
      const videoFlashMs = ((flashIdx * c.fpsDen) / c.fpsNum) * 1000;
      const audioMs = firstAudioBurstMs(out);
      const avDiffMs = audioMs - videoFlashMs;
      if (firstBad !== -1 || Math.abs(avDiffMs) > 10) {
        failures.push(
          `${c.label}: firstBad=${String(firstBad)} (got ${String(decoded[firstBad]?.id)} exp ${String(c.startFrame + firstBad)}), flash=${String(flashIdx)}(${videoFlashMs.toFixed(1)}ms), audio=${audioMs.toFixed(1)}ms, A-V=${avDiffMs.toFixed(1)}ms`,
        );
      }
      fs.rmSync(out, { force: true });
    }

    expect(failures, failures.join('\n')).toEqual([]);
  }, 60_000);

  it('preserves exact A/V offset for MKV with +40ms audio delay on late cut', async () => {
    const startFrame = 690;
    const durFrames = 60;
    const fpsNum = 24000;
    const fpsDen = 1001;
    const metadata = metadataFor(mkvDelaySource, {
      fpsNum,
      fpsDen,
      frames: 900,
      container: 'matroska',
      audioStreamIndex: 1,
    });
    const tIn = (startFrame * fpsDen) / fpsNum;
    const tOut = ((startFrame + durFrames) * fpsDen) / fpsNum;
    const html = filmHtmlFor(
      path.basename(mkvDelaySource),
      `<video id="v" src="__FILE__#t=${tIn.toFixed(6)},${tOut.toFixed(6)}" at="0"></video>`,
    );
    const plan = await buildCompositionRenderPlan(html, metadata);
    const out = path.join(root, 'out-mkv-delay40.mp4');
    await renderComposition(
      plan,
      out,
      { videoEncoder: 'libx264' },
      { signal: new AbortController().signal, onProgress: () => {} },
    );
    const decoded = decodeFrames(out);
    expect(decoded).toHaveLength(durFrames);
    expect(decoded[0]?.id).toBe(startFrame);
    const flashIdx = decoded.findIndex((d) => d.bottomAvg > 180);
    const videoFlashMs = ((flashIdx * fpsDen) / fpsNum) * 1000;
    const audioMs = firstAudioBurstMs(out);
    const actualOffsetMs = audioMs - videoFlashMs;
    // Expected offset is +40ms (audio starts 40ms after picture).
    expect(Math.abs(actualOffsetMs - 40), `actual=${actualOffsetMs.toFixed(1)}ms`).toBeLessThan(10);
  }, 30_000);

  it('preserves frame identity, masks, and ASS captions on a late non-keyframe cut', async () => {
    const startFrame = 1290;
    const durFrames = 60;
    const fpsNum = 24000;
    const fpsDen = 1001;
    const metadata = metadataFor(mkvSource, {
      fpsNum,
      fpsDen,
      frames: 1500,
      container: 'matroska',
      audioStreamIndex: 1,
    });
    const tIn = (startFrame * fpsDen) / fpsNum;
    const tOut = ((startFrame + durFrames) * fpsDen) / fpsNum;
    const html = filmHtmlFor(
      path.basename(mkvSource),
      `<video id="v" src="__FILE__#t=${tIn.toFixed(6)},${tOut.toFixed(6)}" at="0" data-kator-masks="[{&quot;x&quot;:0.05,&quot;y&quot;:0.65,&quot;width&quot;:0.9,&quot;height&quot;:0.25,&quot;mode&quot;:&quot;solid&quot;}]"></video>`,
      {
        extraTrack: `<section id="t-captions" data-kator-caption-style="{&quot;preset&quot;:&quot;box&quot;,&quot;size&quot;:7,&quot;bottom&quot;:12,&quot;color&quot;:&quot;FFFFFF&quot;}"><iframe id="cap-01" src="kator:caption#t=0.5,2.0" at="0.5" data-kator-caption="Test"></iframe></section>`,
      },
    );
    const plan = await buildCompositionRenderPlan(html, metadata);
    const args = buildCompositionFfmpegArgs(plan, path.join(root, 'dummy.mp4'));
    const fc = args[args.indexOf('-filter_complex') + 1]!;
    expect(fc.indexOf('trim=start=')).toBeLessThan(fc.indexOf('drawbox='));
    expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'));

    const exportDir = path.join(root, 'exports-mask-cap');
    const manager = new MediaExportManager({ exportDir });
    const prevEnc = process.env['KATOR_EXPORT_ENCODER'];
    process.env['KATOR_EXPORT_ENCODER'] = 'software';
    try {
      const job = manager.startExport({
        filmHtml: html,
        metadata,
        baseRevision: metadata.activeRevision,
        outputFilename: 'late-mask-cap.mp4',
      });
      const done = await manager.waitForJob(job.jobId);
      expect(done?.status, done?.error).toBe('completed');
      const decoded = decodeFrames(done!.outputPath!);
      expect(decoded).toHaveLength(durFrames);
      // Barcode (top half) still matches exact source frames 1290..1349!
      expect(decoded[0]?.id).toBe(startFrame);
      expect(decoded.at(-1)?.id).toBe(startFrame + durFrames - 1);
      // Solid mask covers the flash region (bottom half) even on flash frame 30.
      expect(decoded[30]?.bottomAvg).toBeLessThan(40);
    } finally {
      if (prevEnc === undefined) delete process.env['KATOR_EXPORT_ENCODER'];
      else process.env['KATOR_EXPORT_ENCODER'] = prevEnc;
    }
  }, 30_000);

  it('preserves exact timing and frame counts for speed changes and fade transitions on late cuts', async () => {
    const startFrame = 1290;
    const fpsNum = 24000;
    const fpsDen = 1001;
    const metadata = metadataFor(mkvSource, {
      fpsNum,
      fpsDen,
      frames: 1500,
      container: 'matroska',
      audioStreamIndex: 1,
    });
    const tIn = (startFrame * fpsDen) / fpsNum;
    const tOut = ((startFrame + 60) * fpsDen) / fpsNum;

    // Speed 2x -> 30 frames, source frames advance by ~2 each output frame
    const speedHtml = filmHtmlFor(
      path.basename(mkvSource),
      `<video id="v" src="__FILE__#t=${tIn.toFixed(6)},${tOut.toFixed(6)}" at="0" data-kator-speed="2"></video>`,
    );
    const speedPlan = await buildCompositionRenderPlan(speedHtml, metadata);
    const speedOut = path.join(root, 'out-speed2x.mp4');
    await renderComposition(
      speedPlan,
      speedOut,
      { videoEncoder: 'libx264' },
      { signal: new AbortController().signal, onProgress: () => {} },
    );
    const speedFrames = decodeFrames(speedOut);
    expect(speedFrames).toHaveLength(30);
    // fps=24000/1001 with round=near places 2x frame 0 (0ms) and 1 (20.85ms) in slot 0.
    expect([startFrame, startFrame + 1]).toContain(speedFrames[0]?.id);

    // Speed 0.5x -> 120 frames, starts strictly on frame 1290 with zero skipped frames
    const slowHtml = filmHtmlFor(
      path.basename(mkvSource),
      `<video id="v" src="__FILE__#t=${tIn.toFixed(6)},${tOut.toFixed(6)}" at="0" data-kator-speed="0.5"></video>`,
    );
    const slowPlan = await buildCompositionRenderPlan(slowHtml, metadata);
    const slowOut = path.join(root, 'out-speed05x.mp4');
    await renderComposition(
      slowPlan,
      slowOut,
      { videoEncoder: 'libx264' },
      { signal: new AbortController().signal, onProgress: () => {} },
    );
    const slowFrames = decodeFrames(slowOut);
    expect(slowFrames).toHaveLength(120);
    expect(slowFrames[0]?.id).toBe(startFrame);
    expect(slowFrames.at(-1)?.id).toBe(startFrame + 59);
    expect(speedFrames.at(-1)?.id).toBeGreaterThanOrEqual(startFrame + 56);

    // Overlap dissolve transition on two late non-keyframe cuts (frames 1000..1040 and 1290..1330, 10-frame overlap -> 70 frames)
    const aIn = (1000 * fpsDen) / fpsNum;
    const aOut = (1040 * fpsDen) / fpsNum;
    const bAt = (30 * fpsDen) / fpsNum;
    const bIn = (1290 * fpsDen) / fpsNum;
    const bOut = (1330 * fpsDen) / fpsNum;
    const fadeDur = (10 * fpsDen) / fpsNum;
    const fadesAttr = JSON.stringify({ inMs: Math.round(fadeDur * 1000), outMs: 0 }).replaceAll(
      '"',
      '&quot;',
    );
    const transHtml = filmHtmlFor(
      path.basename(mkvSource),
      `<video id="a" src="__FILE__#t=${aIn.toFixed(6)},${aOut.toFixed(6)}" at="0"></video>` +
        `<video id="b" src="__FILE__#t=${bIn.toFixed(6)},${bOut.toFixed(6)}" at="${bAt.toFixed(6)}" data-kator-fades="${fadesAttr}"></video>`,
    );
    const transPlan = await buildCompositionRenderPlan(transHtml, metadata);
    const transOut = path.join(root, 'out-transition.mp4');
    await renderComposition(
      transPlan,
      transOut,
      { videoEncoder: 'libx264' },
      { signal: new AbortController().signal, onProgress: () => {} },
    );
    const transFrames = decodeFrames(transOut);
    expect(transFrames).toHaveLength(70);
    expect(transFrames[0]?.id).toBe(1000);
    expect(transFrames.at(-1)?.id).toBe(1329);
  }, 45_000);

  it('keeps exact frames and tight A/V sync for parallel chunked export on a late MKV cut', async () => {
    const startFrame = 1290;
    const durFrames = 96; // 4.004s @ 24000/1001, flash at frame 1320 (offset 30)
    const fpsNum = 24000;
    const fpsDen = 1001;
    const metadata = metadataFor(mkvSource, {
      fpsNum,
      fpsDen,
      frames: 1500,
      container: 'matroska',
      audioStreamIndex: 1,
    });
    const tIn = (startFrame * fpsDen) / fpsNum;
    const tOut = ((startFrame + durFrames) * fpsDen) / fpsNum;
    const html = filmHtmlFor(
      path.basename(mkvSource),
      `<video id="v" src="__FILE__#t=${tIn.toFixed(6)},${tOut.toFixed(6)}" at="0"></video>`,
    );
    const manager = new MediaExportManager({ exportDir: path.join(root, 'exports-chunked-mkv') });
    const prevEnc = process.env['KATOR_EXPORT_ENCODER'];
    const prevChunks = process.env['KATOR_EXPORT_CHUNKS'];
    process.env['KATOR_EXPORT_ENCODER'] = 'software';
    process.env['KATOR_EXPORT_CHUNKS'] = '2';
    try {
      const job = manager.startExport({
        filmHtml: html,
        metadata,
        baseRevision: metadata.activeRevision,
        outputFilename: 'chunked-late-mkv.mp4',
      });
      const done = await manager.waitForJob(job.jobId);
      expect(done?.status, done?.error).toBe('completed');
      const decoded = decodeFrames(done!.outputPath!);
      expect(decoded).toHaveLength(durFrames);
      const firstBad = decoded.findIndex((d, i) => d.id !== startFrame + i);
      expect(firstBad).toBe(-1);
      const flashIdx = decoded.findIndex((d) => d.bottomAvg > 180);
      const videoFlashMs = ((flashIdx * fpsDen) / fpsNum) * 1000;
      const audioMs = firstAudioBurstMs(done!.outputPath!);
      expect(Math.abs(audioMs - videoFlashMs)).toBeLessThan(10);
    } finally {
      if (prevEnc === undefined) delete process.env['KATOR_EXPORT_ENCODER'];
      else process.env['KATOR_EXPORT_ENCODER'] = prevEnc;
      if (prevChunks === undefined) delete process.env['KATOR_EXPORT_CHUNKS'];
      else process.env['KATOR_EXPORT_CHUNKS'] = prevChunks;
    }
  }, 45_000);

  it('probes stream inventory only once per Matroska asset across multiple clips', async () => {
    const metadata = metadataFor(mkvSource, {
      fpsNum: 24000,
      fpsDen: 1001,
      frames: 1500,
      container: 'matroska',
      audioStreamIndex: 1,
    });
    const html = filmHtmlFor(
      path.basename(mkvSource),
      `<video id="a" src="__FILE__#t=1,3" at="0"></video>` +
        `<video id="b" src="__FILE__#t=10,12" at="2"></video>`,
    );
    let calls = 0;
    const realInv = await probeStreamInventory(mkvSource, metadata.assets[0]!.sha256);
    const plan = await buildCompositionRenderPlan(html, metadata, {
      inventories: {
        get: async () => {
          calls += 1;
          return realInv;
        },
      },
    });
    const probedContainer = realInv.container.start
      ? rationalTimeToSeconds(realInv.container.start)
      : 0;
    const probedVideo = realInv.streams.find((st) => st.codecType === 'video')?.start;
    const probedVideoSec = probedVideo ? rationalTimeToSeconds(probedVideo) : 0;
    const expectedShift = probedContainer < 0 ? Math.max(0, probedVideoSec - probedContainer) : 0;
    expect(calls).toBe(1);
    expect(plan.clips).toHaveLength(2);
    expect(plan.clips[0]?.startShiftSec ?? 0).toBeCloseTo(expectedShift, 6);
    expect(plan.clips[1]?.startShiftSec).toBe(plan.clips[0]?.startShiftSec);

    // Deterministic injected negative-start inventory (independent of FFmpeg priming version).
    const injectedInv = {
      ...realInv,
      container: { ...realInv.container, start: createRationalTime('-21000', 1_000_000, 1) },
      streams: realInv.streams.map((st) =>
        st.codecType === 'video'
          ? { ...st, start: createRationalTime('0', 1_000_000, 1) }
          : st.index === 1
            ? { ...st, start: createRationalTime('-21000', 1_000_000, 1) }
            : st,
      ),
    };
    let injectedCalls = 0;
    const injectedPlan = await buildCompositionRenderPlan(html, metadata, {
      inventories: {
        get: async () => {
          injectedCalls += 1;
          return injectedInv;
        },
      },
    });
    expect(injectedCalls).toBe(1);
    expect(injectedPlan.clips[0]?.startShiftSec).toBeCloseTo(0.021, 6);
    expect(injectedPlan.clips[1]?.startShiftSec).toBeCloseTo(0.021, 6);
    const injectedArgs = buildCompositionFfmpegArgs(injectedPlan, path.join(root, 'inj.mp4'));
    const injectedFc = injectedArgs[injectedArgs.indexOf('-filter_complex') + 1]!;
    expect(injectedFc).toContain('trim=start=0.020999');
    expect(injectedFc).toContain('atrim=start=0.021000');

    // Zero-start inventory produces no shift (FFmpeg 8.1+ behavior).
    const zeroInv = {
      ...injectedInv,
      container: { ...injectedInv.container, start: createRationalTime('0', 1_000_000, 1) },
      streams: injectedInv.streams.map((st) => ({
        ...st,
        start: createRationalTime('0', 1_000_000, 1),
      })),
    };
    const zeroPlan = await buildCompositionRenderPlan(html, metadata, {
      inventories: { get: async () => zeroInv },
    });
    expect(zeroPlan.clips[0]?.startShiftSec).toBeUndefined();

    // Non-Matroska legacy asset should not call inventories.get at all.
    const mp4Meta = metadataFor(mp4Source, { fpsNum: 24000, fpsDen: 1001, frames: 1500 });
    let mp4Calls = 0;
    await buildCompositionRenderPlan(
      filmHtmlFor(path.basename(mp4Source), `<video id="v" src="__FILE__#t=1,3" at="0"></video>`),
      mp4Meta,
      {
        inventories: {
          get: async () => {
            mp4Calls += 1;
            return realInv;
          },
        },
      },
    );
    expect(mp4Calls).toBe(0);
  });

  it('preserves final-frame identity at 60 fps on negative-start MKV for pictureOnly and audio-off video', async () => {
    const mkv60 = path.join(root, 'source-60fps.mkv');
    await generateFixture(mkv60, {
      fpsNum: 60,
      fpsDen: 1,
      frames: 120,
      gop: 60,
      flashEvery: 0,
    });
    const startFrame = 30;
    const durFrames = 12; // 0.2s — smaller shift mismatch than 21ms would drop the final 16.67ms frame!
    const tIn = startFrame / 60;
    const tOut = (startFrame + durFrames) / 60;
    const metadata = metadataFor(mkv60, {
      fpsNum: 60,
      fpsDen: 1,
      frames: 120,
      container: 'matroska',
      // Omit selectedAudioStream to verify pictureOnly does not fail on audio selection.
    });
    const html = filmHtmlFor(
      path.basename(mkv60),
      `<video id="v" src="__FILE__#t=${tIn.toFixed(6)},${tOut.toFixed(6)}" at="0" data-kator-audio="off"></video>`,
    );

    const inv60 = await probeStreamInventory(mkv60, metadata.assets[0]!.sha256);
    const cStart60 = inv60.container.start ? rationalTimeToSeconds(inv60.container.start) : 0;
    const vStart60 = inv60.streams.find((st) => st.codecType === 'video')?.start;
    const expectedShift60 =
      cStart60 < 0 ? Math.max(0, (vStart60 ? rationalTimeToSeconds(vStart60) : 0) - cStart60) : 0;
    for (const pictureOnly of [true, false]) {
      const plan = await buildCompositionRenderPlan(html, metadata, { pictureOnly });
      expect(plan.clips[0]?.startShiftSec ?? 0).toBeCloseTo(expectedShift60, 6);
      const out = path.join(root, `out-60fps-${String(pictureOnly)}.mp4`);
      await renderComposition(
        plan,
        out,
        { videoEncoder: 'libx264' },
        { signal: new AbortController().signal, onProgress: () => {} },
      );
      const decoded = decodeFrames(out);
      expect(decoded).toHaveLength(durFrames);
      expect(decoded[0]?.id, `pictureOnly=${String(pictureOnly)} first`).toBe(startFrame);
      expect(decoded.at(-1)?.id, `pictureOnly=${String(pictureOnly)} last`).toBe(
        startFrame + durFrames - 1,
      );
    }

    // Deterministically verify pictureOnly applies startShiftSec for injected negative-start inventory.
    const inj60 = {
      ...inv60,
      container: { ...inv60.container, start: createRationalTime('-21000', 1_000_000, 1) },
      streams: inv60.streams.map((st) =>
        st.codecType === 'video' ? { ...st, start: createRationalTime('0', 1_000_000, 1) } : st,
      ),
    };
    const inj60Plan = await buildCompositionRenderPlan(html, metadata, {
      pictureOnly: true,
      inventories: { get: async () => inj60 },
    });
    expect(inj60Plan.clips[0]?.startShiftSec).toBeCloseTo(0.021, 6);
  }, 30_000);

  it('keeps zero-start stream-copy video aligned with re-encoded audio on negative-start MKV', async () => {
    const metadata = metadataFor(mkvSource, {
      fpsNum: 24000,
      fpsDen: 1001,
      frames: 1500,
      container: 'matroska',
      audioStreamIndex: 1,
    });
    const durSec = (180 * 1001) / 24000; // flash at frame 120 (~5.005s)
    const html = filmHtmlFor(
      path.basename(mkvSource),
      `<video id="v" src="__FILE__#t=0,${durSec.toFixed(6)}" at="0" data-kator-volume="80"></video>`,
    );
    const invCopy = await probeStreamInventory(mkvSource, metadata.assets[0]!.sha256);
    const cStartCopy = invCopy.container.start ? rationalTimeToSeconds(invCopy.container.start) : 0;
    const vStartCopy = invCopy.streams.find((st) => st.codecType === 'video')?.start;
    const expectedShiftCopy =
      cStartCopy < 0
        ? Math.max(0, (vStartCopy ? rationalTimeToSeconds(vStartCopy) : 0) - cStartCopy)
        : 0;
    const plan = await buildCompositionRenderPlan(html, metadata);
    expect(plan.clips[0]?.startShiftSec ?? 0).toBeCloseTo(expectedShiftCopy, 6);
    const out = path.join(root, 'out-stream-copy-reencode-audio.mp4');
    const copyArgs = await tryBuildStreamCopyArgs(plan, out);
    expect(copyArgs).not.toBeNull();
    expect(copyArgs).toContain('-c:v');
    expect(copyArgs![copyArgs!.indexOf('-c:v') + 1]).toBe('copy');
    const copyFc = copyArgs![copyArgs!.indexOf('-filter_complex') + 1]!;
    expect(copyFc).toContain('atrim=start=0:');

    // Deterministically verify tryBuildStreamCopyArgs keeps unshifted audio trim even when startShiftSec=0.021.
    const forcedCopyArgs = await tryBuildStreamCopyArgs(
      { ...plan, clips: plan.clips.map((c) => ({ ...c, startShiftSec: 0.021 })) },
      path.join(root, 'forced-copy.mp4'),
    );
    expect(forcedCopyArgs).not.toBeNull();
    expect(forcedCopyArgs![forcedCopyArgs!.indexOf('-filter_complex') + 1]).toContain(
      'atrim=start=0:',
    );
    execFileSync('ffmpeg', copyArgs!, { stdio: 'pipe' });

    const vLog = execFileSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-v',
        'error',
        '-copyts',
        '-i',
        out,
        '-vf',
        'signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-',
        '-f',
        'null',
        '-',
      ],
      { encoding: 'utf8' },
    );
    const lines = vLog.split('\n');
    let flashMs = Number.NaN;
    for (let i = 0; i < lines.length - 1; i += 1) {
      const m = /pts_time:([0-9.]+)/.exec(lines[i]!);
      const y = /YAVG=([0-9.]+)/.exec(lines[i + 1]!);
      if (m && y && Number(y[1]) > 100) {
        flashMs = Number(m[1]) * 1000;
        break;
      }
    }
    const audioMs = firstAudioBurstMs(out);
    expect(Number.isFinite(flashMs)).toBe(true);
    expect(Number.isFinite(audioMs)).toBe(true);
    expect(
      Math.abs(audioMs - flashMs),
      `flash=${flashMs.toFixed(1)}ms audio=${audioMs.toFixed(1)}ms`,
    ).toBeLessThan(10);
  }, 30_000);
});
