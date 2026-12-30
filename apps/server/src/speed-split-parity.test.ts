import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import type { DiagnosticEventInput } from './diagnostics/diagnostics-store.js';
import {
  MediaExportManager,
  buildCompositionFfmpegArgs,
  type ExportRenderPlan,
} from './media-export.js';
import { sha256FileContents } from './media-import.js';

const observedSpawns: {
  readonly out: string;
  readonly hasFilterComplex: boolean;
  readonly isConcat: boolean;
}[] = [];

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: ((
      cmd: string,
      args: readonly string[] = [],
      opts?: import('node:child_process').SpawnOptions,
    ) => {
      const last = args.at(-1);
      if (typeof last === 'string') {
        observedSpawns.push({
          out: path.basename(last),
          hasFilterComplex: args.includes('-filter_complex') || args.includes('-/filter_complex'),
          isConcat: args.includes('concat'),
        });
      }
      return actual.spawn(cmd, args as string[], opts as import('node:child_process').SpawnOptions);
    }) as typeof actual.spawn,
  };
});

const W = 144;
const H = 64;
const BAR_BITS = 18;
const COL_W = Math.floor(W / BAR_BITS);
const BAR_H = Math.floor(H / 2);

let root: string;
let src23976: string;
let src2997: string;
let src23976Mkv: string;
const fixtureSha256 = new Map<string, string>();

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

function parseBarcodeFrames(raw: Buffer): { id: number; bottomAvg: number }[] {
  const frameBytes = W * H;
  const count = Math.floor(raw.length / frameBytes);
  const out: { id: number; bottomAvg: number }[] = [];
  const sampleY = Math.floor(BAR_H / 2);
  const botY = Math.floor((H * 3) / 4);
  for (let i = 0; i < count; i += 1) {
    const y = raw.subarray(i * frameBytes, (i + 1) * frameBytes);
    let id = 0;
    for (let b = 0; b < BAR_BITS; b += 1) {
      const x0 = b * COL_W + 2;
      const x1 = Math.max(x0 + 1, (b + 1) * COL_W - 2);
      let sum = 0;
      for (let x = x0; x < x1; x += 1) sum += y[sampleY * W + x]!;
      if (sum / (x1 - x0) > 125) id |= 1 << b;
    }
    let botSum = 0;
    for (let x = 0; x < W; x += 1) botSum += y[botY * W + x]!;
    out.push({ id, bottomAvg: botSum / W });
  }
  return out;
}

interface AudioBurst {
  readonly startMs: number;
  readonly endMs: number;
  readonly midMs: number;
}

function parseAudioBursts(raw: Buffer): AudioBurst[] {
  const win = 96; // 2 ms
  const hits: AudioBurst[] = [];
  let inBurst = false;
  let bStart = 0;
  for (let i = 0; i + win <= raw.length / 2; i += win) {
    let s = 0;
    for (let j = 0; j < win; j += 1) {
      const v = raw.readInt16LE((i + j) * 2) / 32_768;
      s += v * v;
    }
    const loud = Math.sqrt(s / win) > 0.1;
    if (loud && !inBurst) {
      bStart = i;
      inBurst = true;
    } else if (!loud && inBurst) {
      if (i - bStart >= 0.015 * 48_000) {
        const startMs = (bStart / 48_000) * 1000;
        const endMs = (i / 48_000) * 1000;
        hits.push({ startMs, endMs, midMs: (startMs + endMs) / 2 });
      }
      inBurst = false;
    }
  }
  return hits;
}

function decodeBarcode(filePath: string): { id: number; bottomAvg: number }[] {
  const raw = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      filePath,
      '-an',
      '-vf',
      `scale=${String(W)}:${String(H)}:flags=neighbor,format=gray`,
      '-f',
      'rawvideo',
      '-',
    ],
    { maxBuffer: 128 * 1024 * 1024 },
  );
  return parseBarcodeFrames(raw);
}

function decodeBarcodeAndAudio(filePath: string): {
  readonly frames: { id: number; bottomAvg: number }[];
  readonly bursts: AudioBurst[];
} {
  const pcmPath = `${filePath}.s16`;
  try {
    const rawVideo = execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-i',
        filePath,
        '-map',
        '0:v:0',
        '-vf',
        `scale=${String(W)}:${String(H)}:flags=neighbor,format=gray`,
        '-f',
        'rawvideo',
        '-',
        '-map',
        '0:a:0',
        '-ac',
        '1',
        '-ar',
        '48000',
        '-f',
        's16le',
        pcmPath,
      ],
      { maxBuffer: 128 * 1024 * 1024 },
    );
    const rawAudio = fs.readFileSync(pcmPath);
    return {
      frames: parseBarcodeFrames(rawVideo),
      bursts: parseAudioBursts(rawAudio),
    };
  } finally {
    fs.rmSync(pcmPath, { force: true });
  }
}

async function generateFixture(
  outPath: string,
  fpsNum: number,
  fpsDen: number,
  frames: number,
  flashEvery: number,
): Promise<void> {
  const sr = 48_000;
  const wavPath = `${outPath}.wav`;
  const totalSamples = Math.ceil(((frames * fpsDen) / fpsNum) * sr) + sr;
  const pcm = Buffer.alloc(totalSamples * 2);
  for (let f = flashEvery; f < frames; f += flashEvery) {
    const start = Math.round(((f * fpsDen) / fpsNum) * sr);
    const len = Math.round(0.04 * sr);
    for (let i = 0; i < len && start + i < totalSamples; i += 1) {
      pcm.writeInt16LE(
        Math.round(Math.sin((2 * Math.PI * 1000 * i) / sr) * 20_000),
        (start + i) * 2,
      );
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

  const child = spawn(
    'ffmpeg',
    [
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
      `${String(fpsNum)}/${String(fpsDen)}`,
      '-i',
      'pipe:0',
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
      '60',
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
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  );
  for (let f = 0; f < frames; f += 1) {
    const buf = makeBarcodeFrame(f, f > 0 && f % flashEvery === 0);
    if (!child.stdin.write(buf)) {
      await new Promise<void>((resolve) => child.stdin.once('drain', () => resolve()));
    }
  }
  child.stdin.end();
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  fs.rmSync(wavPath, { force: true });
  if (code !== 0) throw new Error(`fixture gen failed (${String(code)})`);
}

function flashOnsetsMs(
  frames: readonly { id: number; bottomAvg: number }[],
  fpsNum: number,
  fpsDen: number,
): number[] {
  const raw = frames.flatMap((d, i) => (d.bottomAvg > 180 ? [((i * fpsDen) / fpsNum) * 1000] : []));
  return raw.filter((t, i) => i === 0 || t - raw[i - 1]! > 200);
}

function assertChunk3PathUsed(label: string, diagnostics: readonly DiagnosticEventInput[]): void {
  const chunkOutputs = observedSpawns.map((entry) => entry.out);
  expect(chunkOutputs, `${label} must run chunk-0.mp4`).toContain('chunk-0.mp4');
  expect(chunkOutputs, `${label} must run chunk-1.mp4`).toContain('chunk-1.mp4');
  expect(chunkOutputs, `${label} must run chunk-2.mp4`).toContain('chunk-2.mp4');
  expect(chunkOutputs, `${label} must run continuous audio.m4a`).toContain('audio.m4a');
  expect(
    observedSpawns.some((entry) => entry.out.includes('.tmp.') && entry.isConcat),
    `${label} must stitch chunks via concat`,
  ).toBe(true);
  expect(
    observedSpawns.some((entry) => entry.out.includes('.tmp.') && entry.hasFilterComplex),
    `${label} must not fall back to single-pass filter_complex render`,
  ).toBe(false);
  const completed = diagnostics.at(-1);
  expect(completed?.type, `${label} diagnostic type`).toBe('export.completed');
  expect(completed?.exportEncoder, `${label} encoder`).toBe('libx264');
}

function makePlan(opts: {
  sourceInSec: number;
  durationSec: number;
  rangeStartSec: number;
  rangeDurSec: number;
  speed?: number;
  startShiftSec?: number;
}): ExportRenderPlan {
  const speed = opts.speed ?? 1;
  return {
    width: W,
    height: H,
    fpsNumerator: 24000,
    fpsDenominator: 1001,
    rangeStartSec: opts.rangeStartSec,
    totalDurationSec: opts.rangeDurSec,
    clips: [
      {
        clip: {
          id: 'c1',
          trackId: 'v1',
          assetId: 'a1',
          at: createRationalTime(0, 24000, 1001),
          sourceIn: createRationalTime(Math.round((opts.sourceInSec * 24000) / 1001), 24000, 1001),
          sourceOut: createRationalTime(
            Math.round(((opts.sourceInSec + opts.durationSec * speed) * 24000) / 1001),
            24000,
            1001,
          ),
        },
        kind: 'video',
        trackId: 'v1',
        sourcePath: '/tmp/fake.mp4',
        sha256: '0'.repeat(64),
        atSec: 0,
        sourceInSec: opts.sourceInSec,
        sourceOutSec: opts.sourceInSec + opts.durationSec * speed,
        durationSec: opts.durationSec,
        hasAudio: true,
        muted: false,
        hidden: false,
        ...(opts.speed !== undefined ? { speed: opts.speed } : {}),
        ...(opts.startShiftSec !== undefined ? { startShiftSec: opts.startShiftSec } : {}),
      },
    ],
  } as unknown as ExportRenderPlan;
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-speed-split-'));
  src23976 = path.join(root, 'src-23976.mp4');
  src2997 = path.join(root, 'src-2997.mp4');
  src23976Mkv = path.join(root, 'src-23976.mkv');
  await generateFixture(src23976, 24000, 1001, 360, 48);
  await generateFixture(src2997, 30000, 1001, 420, 60);
  await generateFixture(src23976Mkv, 24000, 1001, 360, 48);
  for (const file of [src23976, src2997, src23976Mkv]) {
    fixtureSha256.set(file, sha256FileContents(file));
  }
}, 30_000);

afterAll(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

describe('speed != 1 fractional phase parity across split, range, and chunked exports', () => {
  it('separates audio trimming from bounded video preroll, compensates startShiftSec, and preserves normal-speed seekSec precision', () => {
    const fps = 24000 / 1001;
    // Normal speed with fractional sourceInSec (not microsecond-exact): seekSec keeps full JS
    // precision before subtracting from effectiveSourceIn/effectiveSourceOut.
    const rawSourceIn = 1001 / 24000; // 0.04170833333333333...
    const normalArgs = buildCompositionFfmpegArgs(
      makePlan({ sourceInSec: rawSourceIn, durationSec: 120, rangeStartSec: 60, rangeDurSec: 5 }),
      '/tmp/out.mp4',
    );
    const normalFilter = normalArgs[normalArgs.indexOf('-filter_complex') + 1]!;
    const normalSs = normalArgs[normalArgs.indexOf('-ss') + 1];
    expect(normalSs).toBe((rawSourceIn + 60).toFixed(6));
    expect(normalFilter).toContain('setpts=PTS-STARTPTS');
    expect(normalFilter).not.toContain('start_time=0');
    expect(normalFilter).toContain('trim=start=0.000000:end=4.999999');
    expect(normalFilter).toContain('atrim=start=0.000000:end=5.000000');

    // Retimed without head trim: unchanged.
    const headZeroArgs = buildCompositionFfmpegArgs(
      makePlan({ sourceInSec: 3, durationSec: 20, rangeStartSec: 0, rangeDurSec: 5, speed: 0.75 }),
      '/tmp/out.mp4',
    );
    const headZeroFilter = headZeroArgs[headZeroArgs.indexOf('-filter_complex') + 1]!;
    expect(headZeroFilter).toContain('setpts=(PTS-STARTPTS)/0.75');
    expect(headZeroFilter).not.toContain('start_time=0');

    // Retimed with large head trim (60s): bounded preroll <= 0.1s, video starts at 0 with anchor,
    // audio trims strictly at effectiveSourceIn (anchor).
    const trimmedArgs = buildCompositionFfmpegArgs(
      makePlan({
        sourceInSec: 3,
        durationSec: 120,
        rangeStartSec: 60,
        rangeDurSec: 5,
        speed: 0.75,
      }),
      '/tmp/out.mp4',
    );
    const ss = Number(trimmedArgs[trimmedArgs.indexOf('-ss') + 1]);
    const effectiveSourceIn = 3 + 60 * 0.75;
    expect(ss).toBeCloseTo(effectiveSourceIn - Math.max(2 / fps, 0.1), 5);
    const trimmedFilter = trimmedArgs[trimmedArgs.indexOf('-filter_complex') + 1]!;
    const anchor = effectiveSourceIn - ss;
    expect(trimmedFilter).toContain('trim=start=0.000000:end=');
    expect(trimmedFilter).toContain(`setpts=(PTS-(${anchor.toFixed(6)})/TB)/0.75`);
    expect(trimmedFilter).toContain('fps=24000/1001:start_time=0');
    expect(trimmedFilter).toContain(`atrim=start=${anchor.toFixed(6)}:end=`);

    // Deterministic negative-start MKV compensation (startShiftSec = 0.021) combined with speed phase:
    // videoPhase.localIn, videoPhase.localOut, videoPhase.anchor, audio atrim, and readDur all shift by +0.021.
    const shift = 0.021;
    const shiftedArgs = buildCompositionFfmpegArgs(
      makePlan({
        sourceInSec: 3,
        durationSec: 120,
        rangeStartSec: 60,
        rangeDurSec: 5,
        speed: 0.75,
        startShiftSec: shift,
      }),
      '/tmp/out.mp4',
    );
    const shiftedSs = Number(shiftedArgs[shiftedArgs.indexOf('-ss') + 1]);
    const shiftedT = Number(shiftedArgs[shiftedArgs.indexOf('-t') + 1]);
    const shiftedFilter = shiftedArgs[shiftedArgs.indexOf('-filter_complex') + 1]!;
    const shiftedAnchor = effectiveSourceIn - shiftedSs + shift;
    const expectedTail = Math.min((120 - 65) * 0.75, Math.max(2 / fps, 0.1));
    const expectedVideoEnd = effectiveSourceIn + 5 * 0.75 - shiftedSs + expectedTail + shift;
    expect(shiftedT).toBeCloseTo(expectedVideoEnd + 0.1, 5);
    expect(shiftedFilter).toContain(`trim=start=${(shift - 1e-6).toFixed(6)}:end=`);
    expect(shiftedFilter).toContain(`setpts=(PTS-(${shiftedAnchor.toFixed(6)})/TB)/0.75`);
    expect(shiftedFilter).toContain(`atrim=start=${shiftedAnchor.toFixed(6)}:end=`);

    // Tiny head trim (headTrim * speed < preroll): clamped to item.sourceInSec (never leaks earlier source frames).
    const clampedArgs = buildCompositionFfmpegArgs(
      makePlan({
        sourceInSec: 3,
        durationSec: 20,
        rangeStartSec: 0.04,
        rangeDurSec: 5,
        speed: 0.75,
      }),
      '/tmp/out.mp4',
    );
    const clampedSs = Number(clampedArgs[clampedArgs.indexOf('-ss') + 1]);
    expect(clampedSs).toBeCloseTo(3, 6);
  });

  it('matches unsplit decoded source frame IDs and differential A/V offset at 0.75x and 1.5x across 24000/1001, 30000/1001, and MKV with nonzero sourceIn', async () => {
    const cases = [
      {
        label: '23976-0.75x-in0',
        file: src23976,
        fpsNum: 24000,
        fpsDen: 1001,
        total: 360,
        inFrame: 0,
        outFrame: 240,
        speed: 0.75,
        splitSec: 1.7,
        rangeStartFrame: 123,
        rangeFrames: 64,
      },
      {
        label: '23976-1.5x-in0',
        file: src23976,
        fpsNum: 24000,
        fpsDen: 1001,
        total: 360,
        inFrame: 0,
        outFrame: 240,
        speed: 1.5,
        splitSec: 1.7,
        rangeStartFrame: 41,
        rangeFrames: 48,
      },
      {
        label: '23976-0.75x-in72',
        file: src23976,
        fpsNum: 24000,
        fpsDen: 1001,
        total: 360,
        inFrame: 72,
        outFrame: 312,
        speed: 0.75,
        splitSec: 1.7,
        rangeStartFrame: 123,
        rangeFrames: 64,
      },
      {
        label: '2997-0.75x-in90',
        file: src2997,
        fpsNum: 30000,
        fpsDen: 1001,
        total: 420,
        inFrame: 90,
        outFrame: 390,
        speed: 0.75,
        splitSec: 1.7,
        rangeStartFrame: 153,
        rangeFrames: 80,
      },
      {
        label: '2997-1.5x-in90',
        file: src2997,
        fpsNum: 30000,
        fpsDen: 1001,
        total: 420,
        inFrame: 90,
        outFrame: 390,
        speed: 1.5,
        splitSec: 1.7,
        rangeStartFrame: 52,
        rangeFrames: 60,
      },
      {
        label: '23976-mkv-0.75x-in0',
        file: src23976Mkv,
        container: 'matroska',
        fpsNum: 24000,
        fpsDen: 1001,
        total: 360,
        inFrame: 0,
        outFrame: 240,
        speed: 0.75,
        splitSec: 1.7,
        rangeStartFrame: 123,
        rangeFrames: 64,
      },
    ];

    const diagnostics: DiagnosticEventInput[] = [];
    const mgr = new MediaExportManager({
      exportDir: path.join(root, 'exports'),
      onDiagnostic: (event) => diagnostics.push(event),
    });
    const prevEnc = process.env['KATOR_EXPORT_ENCODER'];
    const prevCopy = process.env['KATOR_EXPORT_STREAM_COPY'];
    const prevChunks = process.env['KATOR_EXPORT_CHUNKS'];
    process.env['KATOR_EXPORT_ENCODER'] = 'software';
    process.env['KATOR_EXPORT_STREAM_COPY'] = 'off';
    const failures: string[] = [];

    try {
      for (const c of cases) {
        const metadata = {
          schemaVersion: 1,
          projectId: `proj-${c.label}`,
          name: c.label,
          defaultTimebase: { rateNumerator: c.fpsNum, rateDenominator: c.fpsDen },
          activeRevision: 'rev-0001',
          locks: [],
          assets: [
            {
              assetId: 'a1',
              aliasPath: `assets/originals/${path.basename(c.file)}`,
              locator: c.file,
              sha256: fixtureSha256.get(c.file)!,
              duration: createRationalTime(c.total, c.fpsNum, c.fpsDen),
              codec: 'h264',
              ...(c.container ? { container: c.container } : {}),
              width: W,
              height: H,
              readOnly: true,
            },
          ],
        } as ProjectMetadata;
        const tIn = (c.inFrame * c.fpsDen) / c.fpsNum;
        const tOut = (c.outFrame * c.fpsDen) / c.fpsNum;
        const html = `<!doctype html><html><head><meta name="viewport" content="width=${String(W)}, height=${String(H)}"></head><body><section id="v1"><video id="v" src="assets/originals/${path.basename(c.file)}#t=${tIn.toFixed(6)},${tOut.toFixed(6)}" at="0" data-kator-speed="${String(c.speed)}"></video></section></body></html>`;

        process.env['KATOR_EXPORT_CHUNKS'] = '1';
        const unsplit = await mgr.waitForJob(
          mgr.startExport({
            filmHtml: html,
            metadata,
            baseRevision: 'rev-0001',
            outputFilename: `${c.label}-full.mp4`,
          }).jobId,
        );
        expect(unsplit?.status, `${c.label} unsplit: ${unsplit?.error}`).toBe('completed');

        const split = await mgr.waitForJob(
          mgr.startExport({
            filmHtml: html,
            metadata,
            baseRevision: 'rev-0001',
            outputFilename: `${c.label}-split.mp4`,
            splitSec: c.splitSec,
          }).jobId,
        );
        expect(split?.status, `${c.label} split: ${split?.error}`).toBe('completed');

        const { frames: dU, bursts: uBursts } = decodeBarcodeAndAudio(unsplit!.outputPath!);
        const idsU = dU.map((d) => d.id);
        const uFlashes = flashOnsetsMs(dU, c.fpsNum, c.fpsDen);

        const idsS: number[] = [];
        let cursor = 0;
        for (const [idx, p] of split!.outputPaths!.entries()) {
          const { frames: dP, bursts: pBursts } = decodeBarcodeAndAudio(p);
          idsS.push(...dP.map((d) => d.id));
          const pFlashes = flashOnsetsMs(dP, c.fpsNum, c.fpsDen);
          const offsetMs = ((cursor * c.fpsDen) / c.fpsNum) * 1000;
          if (pFlashes.length && pBursts.length) {
            const pAbsFlash = offsetMs + pFlashes[0]!;
            const uIdx = uFlashes.findIndex((t) => Math.abs(t - pAbsFlash) < 200);
            const uBurst =
              uIdx >= 0
                ? uBursts.find((b) => Math.abs(b.midMs - uFlashes[uIdx]!) < 200)
                : undefined;
            if (uIdx >= 0 && uBurst !== undefined) {
              // Use burst midpoint to stay resilient to FFmpeg atempo WSOLA leading-edge jitter
              // (atempo=0.75 stretches a 40ms burst's start by -16..-32ms depending on start phase).
              const splitAvMidMs = pBursts[0]!.midMs - pFlashes[0]!;
              const unsplitAvMidMs = uBurst.midMs - uFlashes[uIdx]!;
              const diffAvMidMs = splitAvMidMs - unsplitAvMidMs;
              const splitAvStartMs = pBursts[0]!.startMs - pFlashes[0]!;
              const unsplitAvStartMs = uBurst.startMs - uFlashes[uIdx]!;
              const diffAvStartMs = splitAvStartMs - unsplitAvStartMs;
              // Video-phase jump at 23.976fps is ~41.7ms; keep both start and midpoint well under half a frame.
              if (Math.abs(diffAvMidMs) > 12 || Math.abs(diffAvStartMs) > 18) {
                failures.push(
                  `${c.label} part ${String(idx + 1)}: diffStart=${diffAvStartMs.toFixed(1)}ms diffMid=${diffAvMidMs.toFixed(1)}ms`,
                );
              }
            }
          }
          cursor += dP.length;
        }
        const mismatches = idsU.flatMap((id, i) =>
          idsS[i] !== id ? [{ i, unsplit: id, split: idsS[i] }] : [],
        );
        if (idsS.length !== idsU.length || mismatches.length > 0) {
          failures.push(
            `${c.label}: len ${String(idsS.length)}/${String(idsU.length)} mismatches=${String(mismatches.length)} first3=${JSON.stringify(mismatches.slice(0, 3))}`,
          );
        }

        // Explicit range export parity against the exact slice of unsplit frames.
        const rangeStartSec = (c.rangeStartFrame * c.fpsDen) / c.fpsNum;
        const rangeEndSec = ((c.rangeStartFrame + c.rangeFrames) * c.fpsDen) / c.fpsNum;
        const ranged = await mgr.waitForJob(
          mgr.startExport({
            filmHtml: html,
            metadata,
            baseRevision: 'rev-0001',
            outputFilename: `${c.label}-range.mp4`,
            range: { startSec: rangeStartSec, endSec: rangeEndSec },
          }).jobId,
        );
        expect(ranged?.status, `${c.label} range: ${ranged?.error}`).toBe('completed');
        const idsR = decodeBarcode(ranged!.outputPath!).map((d) => d.id);
        const expectedR = idsU.slice(c.rangeStartFrame, c.rangeStartFrame + c.rangeFrames);
        const rMismatches = expectedR.flatMap((id, i) =>
          idsR[i] !== id ? [{ i, expected: id, range: idsR[i] }] : [],
        );
        if (idsR.length !== expectedR.length || rMismatches.length > 0) {
          failures.push(
            `${c.label} range: len ${String(idsR.length)}/${String(expectedR.length)} mismatches=${String(rMismatches.length)} first3=${JSON.stringify(rMismatches.slice(0, 3))}`,
          );
        }

        // Also check 3-chunk parity vs unsplit and prove chunk3 did not fall back to single-pass.
        observedSpawns.length = 0;
        process.env['KATOR_EXPORT_CHUNKS'] = '3';
        const chunked = await mgr.waitForJob(
          mgr.startExport({
            filmHtml: html,
            metadata,
            baseRevision: 'rev-0001',
            outputFilename: `${c.label}-chunk3.mp4`,
          }).jobId,
        );
        expect(chunked?.status, `${c.label} chunk3: ${chunked?.error}`).toBe('completed');
        assertChunk3PathUsed(c.label, diagnostics);
        const idsC = decodeBarcode(chunked!.outputPath!).map((d) => d.id);
        const cMismatches = idsU.flatMap((id, i) =>
          idsC[i] !== id ? [{ i, unsplit: id, chunk3: idsC[i] }] : [],
        );
        if (idsC.length !== idsU.length || cMismatches.length > 0) {
          failures.push(
            `${c.label} chunk3: len ${String(idsC.length)}/${String(idsU.length)} mismatches=${String(cMismatches.length)} first3=${JSON.stringify(cMismatches.slice(0, 3))}`,
          );
        }
      }

      // Overlay + mask branch parity at 0.75x across split (forces overlayClips, not baseClips).
      const overlayMetadata = {
        schemaVersion: 1,
        projectId: 'proj-overlay-075',
        name: 'overlay-075',
        defaultTimebase: { rateNumerator: 24000, rateDenominator: 1001 },
        activeRevision: 'rev-0001',
        locks: [],
        assets: [
          {
            assetId: 'a1',
            aliasPath: `assets/originals/${path.basename(src23976)}`,
            locator: src23976,
            sha256: fixtureSha256.get(src23976)!,
            duration: createRationalTime(360, 24000, 1001),
            codec: 'h264',
            width: W,
            height: H,
            readOnly: true,
          },
        ],
      } as ProjectMetadata;
      const overlayHtml = `<!doctype html><html><head><meta name="viewport" content="width=${String(W)}, height=${String(H)}"></head><body><section id="v1"><video id="v" src="assets/originals/${path.basename(src23976)}#t=0,10.010000" at="0" data-kator-speed="0.75" data-kator-mask="8,40,32,20:solid"></video></section><section id="v2"><video id="v2c" src="assets/originals/${path.basename(src23976)}#t=0,10.010000" at="0" data-kator-speed="0.75" data-kator-opacity="100"></video></section></body></html>`;
      process.env['KATOR_EXPORT_CHUNKS'] = '1';
      const ovUnsplit = await mgr.waitForJob(
        mgr.startExport({
          filmHtml: overlayHtml,
          metadata: overlayMetadata,
          baseRevision: 'rev-0001',
          outputFilename: 'overlay-full.mp4',
        }).jobId,
      );
      expect(ovUnsplit?.status, `overlay unsplit: ${ovUnsplit?.error}`).toBe('completed');
      const ovSplit = await mgr.waitForJob(
        mgr.startExport({
          filmHtml: overlayHtml,
          metadata: overlayMetadata,
          baseRevision: 'rev-0001',
          outputFilename: 'overlay-split.mp4',
          splitSec: 1.7,
        }).jobId,
      );
      expect(ovSplit?.status, `overlay split: ${ovSplit?.error}`).toBe('completed');
      const ovIdsU = decodeBarcode(ovUnsplit!.outputPath!).map((d) => d.id);
      const ovIdsS = ovSplit!.outputPaths!.flatMap((p) => decodeBarcode(p).map((d) => d.id));
      const ovMismatches = ovIdsU.flatMap((id, i) =>
        ovIdsS[i] !== id ? [{ i, unsplit: id, split: ovIdsS[i] }] : [],
      );
      if (ovIdsS.length !== ovIdsU.length || ovMismatches.length > 0) {
        failures.push(
          `overlay-0.75x: len ${String(ovIdsS.length)}/${String(ovIdsU.length)} mismatches=${String(ovMismatches.length)} first3=${JSON.stringify(ovMismatches.slice(0, 3))}`,
        );
      }
    } finally {
      if (prevEnc === undefined) delete process.env['KATOR_EXPORT_ENCODER'];
      else process.env['KATOR_EXPORT_ENCODER'] = prevEnc;
      if (prevCopy === undefined) delete process.env['KATOR_EXPORT_STREAM_COPY'];
      else process.env['KATOR_EXPORT_STREAM_COPY'] = prevCopy;
      if (prevChunks === undefined) delete process.env['KATOR_EXPORT_CHUNKS'];
      else process.env['KATOR_EXPORT_CHUNKS'] = prevChunks;
    }

    expect(failures, failures.join('\n')).toEqual([]);
  }, 180_000);
});
