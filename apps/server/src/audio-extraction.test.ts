import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AudioArtifact, type ProjectMetadata } from '@kator/contracts';
import { compareRationalTime, createRationalTime, rationalTimeToSeconds } from '@kator/core';
import {
  AudioExtractionError,
  AudioExtractionStore,
  audioOutputFormat,
  buildAudioFfmpegArgs,
  checkExtractedDuration,
  estimateAudioBytes,
} from './audio-extraction.js';
import { closeTrackedProjects, trackProject } from './test-support/tracked-projects.js';
import {
  MockProviderAdapter,
  ProjectManager,
  SessionManager,
  createDefaultServerConfig,
  sha256Hex,
  startLocalServer,
} from './index.js';
import { withSharedMediaJobSlot } from './media-job-slot.js';
import { enforceCacheBudget } from './media-proxy.js';
import { runtimeDirFor } from './project-launch.js';
import { StreamInventoryStore, parseStreamInventory } from './stream-inventory.js';

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function ffmpeg(args: readonly string[]): void {
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'ignore' });
}

vi.mock('node:child_process', async (original) => {
  const { withScriptSpawn } = await import('./test-support/script-spawn.js');
  return withScriptSpawn(await original());
});

const tempDirs: string[] = [];
const activeStores: AudioExtractionStore[] = [];
const cleanupHooks: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  const cleanupErrors: unknown[] = [];
  while (cleanupHooks.length) {
    try {
      await cleanupHooks.pop()!();
    } catch (err) {
      cleanupErrors.push(err);
    }
  }
  const stores = activeStores.splice(0);
  await Promise.all(
    stores.map((s) =>
      s.cancelAll().catch((err) => {
        cleanupErrors.push(err);
      }),
    ),
  );
  closeTrackedProjects();
  vi.unstubAllEnvs();
  while (tempDirs.length) {
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    } catch (err) {
      cleanupErrors.push(err);
    }
  }
  if (cleanupErrors.length > 0) {
    throw new AggregateError(
      cleanupErrors,
      `audio-extraction test cleanup failed (${cleanupErrors.length} error(s))`,
    );
  }
});

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-audio-'));
  tempDirs.push(dir);
  return { dir, cacheDir: path.join(dir, 'cache') };
}

function sha(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function assetFor(file: string) {
  return { sha256: sha(file), locator: file };
}

function newStore(
  cacheDir: string,
  options: Partial<ConstructorParameters<typeof AudioExtractionStore>[0]> = {},
) {
  const store = new AudioExtractionStore({
    cacheDir,
    inventory: new StreamInventoryStore({ cacheDir: null }),
    ...options,
  });
  activeStores.push(store);
  return store;
}

interface Wav {
  readonly sampleRate: number;
  readonly channels: number;
  readonly bits: number;
  readonly format: number;
  readonly data: Buffer;
}

/** Minimal RIFF reader; the artifact's own bytes, not ffprobe, decide what a test sees. */
function readWav(file: string): Wav {
  const buffer = fs.readFileSync(file);
  expect(buffer.toString('latin1', 0, 4)).toMatch(/^RI(?:FF|F64)$/);
  let offset = 12;
  let fmt: Omit<Wav, 'data'> | null = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('latin1', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      fmt = {
        format: buffer.readUInt16LE(offset + 8),
        channels: buffer.readUInt16LE(offset + 10),
        sampleRate: buffer.readUInt32LE(offset + 12),
        bits: buffer.readUInt16LE(offset + 22),
      };
    }
    if (id === 'data' && fmt) {
      return { ...fmt, data: buffer.subarray(offset + 8, offset + 8 + size) };
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error('no data chunk');
}

function int16(data: Buffer): Int16Array {
  const out = new Int16Array(data.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = data.readInt16LE(i * 2);
  return out;
}

function ready(result: Awaited<ReturnType<AudioExtractionStore['prepare']>>): AudioArtifact {
  if (result.status !== 'ready') throw new Error(`expected ready, got ${result.status}`);
  return result.artifact;
}

function wavFileOf(store: AudioExtractionStore, artifact: AudioArtifact): string {
  const file = store.fileFor(artifact);
  if (!file) throw new Error('artifact file missing');
  return file;
}

function cacheFiles(cacheDir: string): string[] {
  return fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir).sort() : [];
}

/**
 * A stand-in `ffmpeg`. `onExtract` runs for extraction calls, with `args`, `output`, `fs` and
 * `real(args)` in scope; every other call, and any `onExtract` that returns, runs the real binary.
 */
function ffmpegStub(dir: string, name: string, onExtract: string): string {
  const bin = path.join(dir, name);
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
const args = process.argv.slice(2);
const output = args.at(-1);
const real = (list) => process.exit(spawnSync('ffmpeg', list, { stdio: 'inherit' }).status ?? 1);
const hang = () => new Promise((resolve) => setTimeout(resolve, 30_000));
if (args.includes('-map')) {
${onExtract}
}
real(args);
`,
    { mode: 0o755 },
  );
  return bin;
}

/** A stand-in `ffmpeg` that logs its extraction calls and then runs the real binary. */
function loggingFfmpeg(dir: string): { bin: string; calls: () => number } {
  const log = path.join(dir, 'calls.log');
  const bin = ffmpegStub(
    dir,
    'ffmpeg-logging.mjs',
    `fs.appendFileSync(${JSON.stringify(log)}, 'x\\n');`,
  );
  return {
    bin,
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').length - 1 : 0),
  };
}

describe('audio profile decisions (no ffmpeg needed)', () => {
  const stream = (audio: Record<string, unknown>) =>
    parseStreamInventory(
      { streams: [{ index: 1, codec_type: 'audio', codec_name: 'aac', ...audio }] },
      { assetSha256: 'a'.repeat(64), sourceSizeBytes: 1 },
    ).streams[0]!;

  it('analysis-v1 is mono 16 kHz signed 16-bit whatever the source', () => {
    const format = audioOutputFormat(
      'analysis-v1',
      stream({ sample_rate: '48000', channels: 6, sample_fmt: 'fltp' }),
    );
    expect(format).toMatchObject({
      codec: 'pcm_s16le',
      sampleRate: 16_000,
      channels: 1,
      resampled: true,
    });
    expect(
      audioOutputFormat('analysis-v1', stream({ sample_rate: '16000', channels: 1 })).resampled,
    ).toBe(false);
  });

  it('editing-v1 keeps rate and channels and never narrows the sample format', () => {
    const cases: [string, string][] = [
      ['u8', 'pcm_u8'],
      ['s16', 'pcm_s16le'],
      ['s16p', 'pcm_s16le'],
      ['s32', 'pcm_s32le'],
      ['flt', 'pcm_f32le'],
      ['fltp', 'pcm_f32le'],
      ['dblp', 'pcm_f64le'],
    ];
    for (const [sampleFormat, codec] of cases) {
      expect(
        audioOutputFormat(
          'editing-v1',
          stream({ sample_rate: '44100', channels: 2, sample_fmt: sampleFormat }),
        ),
      ).toMatchObject({ codec, sampleRate: 44_100, channels: 2, resampled: false });
    }
  });

  it('refuses streams it cannot describe instead of guessing', () => {
    const refused = (profile: 'analysis-v1' | 'editing-v1', audio: Record<string, unknown>) =>
      expect(() => audioOutputFormat(profile, stream(audio))).toThrow(AudioExtractionError);
    refused('analysis-v1', { channels: 2 });
    refused('analysis-v1', { sample_rate: '48000' });
    refused('analysis-v1', { sample_rate: '48000', channels: 9 });
    refused('analysis-v1', { sample_rate: '1000', channels: 2 });
    refused('editing-v1', { sample_rate: '48000', channels: 2 });
    refused('editing-v1', { sample_rate: '48000', channels: 2, sample_fmt: 's64' });
  });

  it('estimates the arithmetic sizes the contract documents', () => {
    const analysis = audioOutputFormat(
      'analysis-v1',
      stream({ sample_rate: '48000', channels: 2, sample_fmt: 'fltp' }),
    );
    expect(estimateAudioBytes(3600, analysis)).toBeGreaterThanOrEqual(115_200_000);
    expect(estimateAudioBytes(3600, analysis)).toBeLessThan(115_300_000);
    const editing = audioOutputFormat(
      'editing-v1',
      stream({ sample_rate: '48000', channels: 2, sample_fmt: 's16' }),
    );
    expect(estimateAudioBytes(3600, editing)).toBeGreaterThanOrEqual(691_200_000);
    expect(estimateAudioBytes(3600, editing)).toBeLessThan(691_300_000);
  });

  it('builds one argument array that maps a single stream and never repairs timing', () => {
    const args = buildAudioFfmpegArgs({
      sourcePath: '/media/a b;c.mkv',
      streamIndex: 3,
      profile: 'analysis-v1',
      format: audioOutputFormat('analysis-v1', stream({ sample_rate: '48000', channels: 2 })),
      maxBytes: 1000,
      outputPath: '/cache/out.wav',
    });
    expect(args).toContain('/media/a b;c.mkv');
    expect(args.slice(args.indexOf('-map'), args.indexOf('-map') + 2)).toEqual(['-map', '0:3']);
    for (const flag of ['-vn', '-sn', '-dn', '-protocol_whitelist']) expect(args).toContain(flag);
    expect(args.join(' ')).not.toMatch(/async|apad|aresample|atempo|-itsoffset|-ss\b/);
    expect(args.join(' ')).toContain('-ac 1 -ar 16000');
    const editing = buildAudioFfmpegArgs({
      sourcePath: '/m.mkv',
      streamIndex: 1,
      profile: 'editing-v1',
      format: audioOutputFormat(
        'editing-v1',
        stream({ sample_rate: '44100', channels: 2, sample_fmt: 's16' }),
      ),
      maxBytes: 1000,
      outputPath: '/o.wav',
    });
    expect(editing).not.toContain('-ac');
    expect(editing).not.toContain('-ar');
  });

  it('checks the extracted length against the declared one', () => {
    const format = audioOutputFormat(
      'editing-v1',
      stream({ sample_rate: '48000', channels: 2, sample_fmt: 's16' }),
    );
    const declared = createRationalTime('96000', 48_000, 1);
    const check = (sampleCount: number, sourceCodec: string | null) =>
      checkExtractedDuration({
        sampleCount,
        streamDuration: declared,
        containerDuration: null,
        format,
        sourceCodec,
      });
    expect(check(96_000, 'pcm_s16le').ok).toBe(true);
    expect(check(96_001, 'pcm_s16le').ok).toBe(true);
    expect(check(96_002, 'pcm_s16le').ok).toBe(false); // padded
    expect(check(95_998, 'pcm_s16le').ok).toBe(false); // truncated
    expect(check(96_000 + 1_024, 'aac').ok).toBe(true); // one codec frame of padding
    expect(check(96_000 + 48_000, 'aac').ok).toBe(false); // a second of padding
    expect(check(96_000, 'pcm_s16le').basis).toBe('stream');
    // Only the container's length: audio longer than the file is refused; shorter cannot be told.
    const upperBound = (sampleCount: number) =>
      checkExtractedDuration({
        sampleCount,
        streamDuration: null,
        containerDuration: declared,
        format,
        sourceCodec: 'pcm_s16le',
      });
    expect(upperBound(96_000)).toMatchObject({ basis: 'container-upper-bound', ok: true });
    expect(upperBound(50_000).ok).toBe(true);
    expect(upperBound(96_010).ok).toBe(false);
    // Nothing declared: nothing compared, and the result says so rather than reporting zero.
    expect(
      checkExtractedDuration({
        sampleCount: 5,
        streamDuration: null,
        containerDuration: null,
        format,
        sourceCodec: 'aac',
      }),
    ).toEqual({
      basis: 'unavailable',
      declared: null,
      deltaSamples: null,
      toleranceSamples: null,
      ok: true,
    });
  });
});

describe.skipIf(!hasFfmpeg())('audio extraction with real FFmpeg', () => {
  it('writes analysis-v1 as mono 16 kHz 16-bit PCM with the source mapping', async () => {
    const { dir, cacheDir } = workspace();
    const source = path.join(dir, 'stereo.mkv');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=2',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      source,
    ]);
    const store = newStore(cacheDir);
    const artifact = ready(await store.prepare(assetFor(source), { profile: 'analysis-v1' }));
    const wav = readWav(wavFileOf(store, artifact));
    expect(wav).toMatchObject({ sampleRate: 16_000, channels: 1, bits: 16, format: 1 });
    expect(artifact.format).toMatchObject({ codec: 'pcm_s16le', sampleRate: 16_000, channels: 1 });
    expect(artifact.sampleCount).toBe(32_000);
    expect(wav.data.length).toBe(32_000 * 2);
    expect(compareRationalTime(artifact.duration, createRationalTime('2', 1, 1))).toBe(0);
    expect(artifact.stream.index).toBe(0);
    // Matroska audio reports no duration of its own, so only the container bounds it.
    expect(artifact.durationCheck.basis).toBe('container-upper-bound');
    expect(artifact.durationCheck.deltaSamples).toBeLessThanOrEqual(2);
    expect(Math.max(...int16(wav.data).map(Math.abs))).toBeGreaterThan(1000);
  });

  it('writes editing-v1 sample-for-sample identical to the decoded source', async () => {
    const { dir, cacheDir } = workspace();
    const source = path.join(dir, 'cd.mkv');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=330:sample_rate=44100:duration=2',
      '-af',
      'pan=stereo|c0=c0|c1=0.5*c0',
      '-c:a',
      'pcm_s16le',
      source,
    ]);
    const reference = path.join(dir, 'reference.raw');
    ffmpeg(['-i', source, '-map', '0:a:0', '-f', 's16le', reference]);
    const store = newStore(cacheDir);
    const artifact = ready(await store.prepare(assetFor(source), { profile: 'editing-v1' }));
    const wav = readWav(wavFileOf(store, artifact));
    expect(wav).toMatchObject({ sampleRate: 44_100, channels: 2, bits: 16 });
    expect(artifact.sampleCount).toBe(88_200);
    expect(wav.data.equals(fs.readFileSync(reference))).toBe(true);
    expect(artifact.durationCheck.deltaSamples).toBe(0);
  });

  it('keeps float decoders at 32-bit float, never quantizing to 16-bit', async () => {
    const { dir, cacheDir } = workspace();
    const source = path.join(dir, 'aac.mp4');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=2',
      '-c:a',
      'aac',
      source,
    ]);
    const store = newStore(cacheDir);
    const artifact = ready(await store.prepare(assetFor(source), { profile: 'editing-v1' }));
    const wav = readWav(wavFileOf(store, artifact));
    expect(artifact.format.codec).toBe('pcm_f32le');
    expect(wav).toMatchObject({ format: 3, bits: 32, sampleRate: 48_000, channels: 1 });
    // A lossy source ends on a whole codec frame; the artifact reports the difference, not zero.
    expect(artifact.durationCheck.deltaSamples).toBeGreaterThanOrEqual(-1);
    expect(artifact.durationCheck.deltaSamples!).toBeLessThanOrEqual(
      artifact.durationCheck.toleranceSamples!,
    );
  });

  it('records a nonzero audio start and does not pad or shift to hide it', async () => {
    const { dir, cacheDir } = workspace();
    const source = path.join(dir, 'late-audio.mkv');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x90:rate=30:duration=3',
      '-itsoffset',
      '0.5',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=2',
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-c:v',
      'libx264',
      '-c:a',
      'pcm_s16le',
      source,
    ]);
    const store = newStore(cacheDir);
    const artifact = ready(await store.prepare(assetFor(source), { profile: 'editing-v1' }));
    expect(artifact.stream.index).toBe(1);
    expect(artifact.mapping.streamStart).not.toBeNull();
    expect(compareRationalTime(artifact.mapping.streamStart!, createRationalTime('1', 2, 1))).toBe(
      0,
    );
    // Exactly the two seconds of audio the stream holds: no half second of leading silence.
    expect(artifact.sampleCount).toBe(96_000);
    const samples = int16(readWav(wavFileOf(store, artifact)).data);
    expect(samples.slice(0, 64).some((value) => Math.abs(value) > 500)).toBe(true);
  });

  it('keeps a primed AAC sound at its source time, however FFmpeg reports the priming', async () => {
    const { dir, cacheDir } = workspace();
    const source = path.join(dir, 'primed.mkv');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'aevalsrc=if(gte(t\\,1)\\,0.9*sin(2*PI*1000*t)\\,0):s=48000:d=2',
      '-c:a',
      'aac',
      source,
    ]);
    const store = newStore(cacheDir);
    const artifact = ready(await store.prepare(assetFor(source), { profile: 'analysis-v1' }));
    // FFmpeg before 8 keeps the priming frame and states a negative start. Later versions drop the
    // frame and state zero. Either way the recorded start must place the samples correctly.
    const start = rationalTimeToSeconds(artifact.mapping.streamStart!);
    expect(start).toBeLessThanOrEqual(0);
    const samples = int16(readWav(wavFileOf(store, artifact)).data);
    const onset = samples.findIndex((value) => Math.abs(value) > 3000);
    expect(Math.abs(start + onset / 16_000 - 1)).toBeLessThan(0.002);
  });

  it('keeps an impulse at its source time through resampling and downmix', async () => {
    const { dir, cacheDir } = workspace();
    const source = path.join(dir, 'impulse.mkv');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'aevalsrc=if(eq(n\\,48000)\\,0.9\\,0)|if(eq(n\\,48000)\\,0.9\\,0):s=48000:d=2',
      '-c:a',
      'pcm_s16le',
      source,
    ]);
    const store = newStore(cacheDir);
    const artifact = ready(await store.prepare(assetFor(source), { profile: 'analysis-v1' }));
    const samples = int16(readWav(wavFileOf(store, artifact)).data);
    let peak = 0;
    for (let i = 0; i < samples.length; i += 1) {
      if (Math.abs(samples[i]!) > Math.abs(samples[peak]!)) peak = i;
    }
    // One second into the source is sample 16000 at 16 kHz.
    expect(Math.abs(peak - 16_000)).toBeLessThanOrEqual(2);
  });

  it('is deterministic: the same source and profile give identical bytes', async () => {
    const { dir } = workspace();
    const source = path.join(dir, 'tone.mkv');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=500:sample_rate=48000:duration=1',
      '-c:a',
      'pcm_s16le',
      source,
    ]);
    const first = newStore(path.join(dir, 'c1'));
    const second = newStore(path.join(dir, 'c2'));
    const a = ready(await first.prepare(assetFor(source), { profile: 'analysis-v1' }));
    const b = ready(await second.prepare(assetFor(source), { profile: 'analysis-v1' }));
    expect(a.artifactId).toBe(b.artifactId);
    expect(fs.readFileSync(wavFileOf(first, a)).equals(fs.readFileSync(wavFileOf(second, b)))).toBe(
      true,
    );
  });

  it('returns a structured no-audio result without creating a file', async () => {
    const { dir, cacheDir } = workspace();
    const source = path.join(dir, 'silent.mp4');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=64x36:rate=10:duration=1',
      '-pix_fmt',
      'yuv420p',
      source,
    ]);
    const result = await newStore(cacheDir).prepare(assetFor(source), { profile: 'analysis-v1' });
    expect(result).toEqual({ status: 'no-audio' });
    expect(cacheFiles(cacheDir)).toEqual([]);
  });

  describe('several audio streams', () => {
    function multiAudio(dir: string, dispositions: readonly string[] = []): string {
      const source = path.join(dir, 'multi.mkv');
      ffmpeg([
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=64x36:rate=10:duration=1',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=300:sample_rate=48000:duration=1',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=900:sample_rate=48000:duration=1',
        '-map',
        '0:v',
        '-map',
        '1:a',
        '-map',
        '2:a',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'pcm_s16le',
        ...dispositions,
        source,
      ]);
      return source;
    }

    it('asks for a choice rather than guessing, and extracts the chosen one', async () => {
      const { dir, cacheDir } = workspace();
      const source = multiAudio(dir, ['-disposition:a:0', '0', '-disposition:a:1', '0']);
      const store = newStore(cacheDir);
      const asked = await store.prepare(assetFor(source), { profile: 'analysis-v1' });
      expect(asked).toEqual({ status: 'choice-required', candidates: [1, 2] });
      expect(cacheFiles(cacheDir)).toEqual([]);

      const low = ready(
        await store.prepare(assetFor(source), { profile: 'editing-v1', streamIndex: 1 }),
      );
      const high = ready(
        await store.prepare(assetFor(source), { profile: 'editing-v1', streamIndex: 2 }),
      );
      expect(low.artifactId).not.toBe(high.artifactId);
      // The two tones differ: the artifact holds the stream that was asked for.
      const zeroCrossings = (artifact: AudioArtifact) => {
        const samples = int16(readWav(wavFileOf(store, artifact)).data);
        let crossings = 0;
        for (let i = 1; i < samples.length; i += 1) {
          if (samples[i - 1]! < 0 !== samples[i]! < 0) crossings += 1;
        }
        return crossings;
      };
      expect(zeroCrossings(high)).toBeGreaterThan(zeroCrossings(low) * 2);
    });

    it('uses the single default-flagged stream and refuses other indexes', async () => {
      const { dir, cacheDir } = workspace();
      const source = multiAudio(dir, ['-disposition:a:0', '0', '-disposition:a:1', 'default']);
      const store = newStore(cacheDir);
      expect(
        ready(await store.prepare(assetFor(source), { profile: 'analysis-v1' })).stream.index,
      ).toBe(2);
      await expect(
        store.prepare(assetFor(source), { profile: 'analysis-v1', streamIndex: 0 }),
      ).rejects.toMatchObject({ code: 'AUDIO_STREAM_NOT_FOUND' });
      await expect(
        store.prepare(assetFor(source), { profile: 'analysis-v1', streamIndex: 99 }),
      ).rejects.toMatchObject({ code: 'AUDIO_STREAM_NOT_FOUND' });
    });
  });

  describe('cache', () => {
    it('reuses an artifact without running FFmpeg again, per profile and stream', async () => {
      const { dir, cacheDir } = workspace();
      const source = path.join(dir, 'tone.mkv');
      ffmpeg(['-f', 'lavfi', '-i', 'sine=duration=1', '-c:a', 'pcm_s16le', source]);
      const logger = loggingFfmpeg(dir);
      const store = newStore(cacheDir, { ffmpegBin: logger.bin });
      const first = ready(await store.prepare(assetFor(source), { profile: 'analysis-v1' }));
      const again = ready(await store.prepare(assetFor(source), { profile: 'analysis-v1' }));
      expect(again).toEqual(first);
      expect(logger.calls()).toBe(1);
      // A new process reads the cache too.
      const restarted = newStore(cacheDir, { ffmpegBin: logger.bin });
      expect(ready(await restarted.prepare(assetFor(source), { profile: 'analysis-v1' }))).toEqual(
        first,
      );
      expect(logger.calls()).toBe(1);
      // Another profile is its own artifact.
      const editing = ready(await store.prepare(assetFor(source), { profile: 'editing-v1' }));
      expect(editing.artifactId).not.toBe(first.artifactId);
      expect(logger.calls()).toBe(2);
    });

    it('shares one extraction between concurrent requests', async () => {
      const { dir, cacheDir } = workspace();
      const source = path.join(dir, 'tone.mkv');
      ffmpeg(['-f', 'lavfi', '-i', 'sine=duration=1', '-c:a', 'pcm_s16le', source]);
      const logger = loggingFfmpeg(dir);
      const store = newStore(cacheDir, { ffmpegBin: logger.bin });
      const results = await Promise.all([
        store.prepare(assetFor(source), { profile: 'analysis-v1' }),
        store.prepare(assetFor(source), { profile: 'analysis-v1' }),
        store.prepare(assetFor(source), { profile: 'analysis-v1' }),
      ]);
      expect(new Set(results.map((r) => ready(r).artifactId)).size).toBe(1);
      expect(logger.calls()).toBe(1);
    });

    it('re-extracts when the cached WAV is gone or its size no longer matches', async () => {
      const { dir, cacheDir } = workspace();
      const source = path.join(dir, 'tone.mkv');
      ffmpeg(['-f', 'lavfi', '-i', 'sine=duration=1', '-c:a', 'pcm_s16le', source]);
      const logger = loggingFfmpeg(dir);
      const store = newStore(cacheDir, { ffmpegBin: logger.bin });
      const first = ready(await store.prepare(assetFor(source), { profile: 'analysis-v1' }));
      fs.appendFileSync(wavFileOf(store, first), 'x');
      expect(store.fileFor(first)).toBeNull();
      ready(await store.prepare(assetFor(source), { profile: 'analysis-v1' }));
      expect(logger.calls()).toBe(2);
      fs.rmSync(wavFileOf(store, first));
      ready(await store.prepare(assetFor(source), { profile: 'analysis-v1' }));
      expect(logger.calls()).toBe(3);
    });

    it('treats a corrupt sidecar as a miss', async () => {
      const { dir, cacheDir } = workspace();
      const source = path.join(dir, 'tone.mkv');
      ffmpeg(['-f', 'lavfi', '-i', 'sine=duration=1', '-c:a', 'pcm_s16le', source]);
      const store = newStore(cacheDir);
      const first = ready(await store.prepare(assetFor(source), { profile: 'analysis-v1' }));
      fs.writeFileSync(path.join(cacheDir, `kator-audio-${first.artifactId}.json`), '{nope');
      expect(
        ready(await store.prepare(assetFor(source), { profile: 'analysis-v1' })).artifactId,
      ).toBe(first.artifactId);
    });

    it('evicts the oldest unleased artifact and never a leased or in-use one', async () => {
      const { dir, cacheDir } = workspace();
      const sources = ['a', 'b', 'c', 'd'].map((name, i) => {
        const file = path.join(dir, `${name}.mkv`);
        ffmpeg([
          '-f',
          'lavfi',
          '-i',
          `sine=frequency=${String(300 + i * 100)}:sample_rate=48000:duration=2`,
          '-c:a',
          'pcm_s16le',
          file,
        ]);
        return file;
      });
      // Each analysis artifact is about 64 KB; room for two.
      const store = newStore(cacheDir, { budgetBytes: 150_000, minHeadroomBytes: 0 });
      const first = ready(await store.prepare(assetFor(sources[0]!), { profile: 'analysis-v1' }));
      const second = ready(await store.prepare(assetFor(sources[1]!), { profile: 'analysis-v1' }));
      const firstFile = wavFileOf(store, first);
      const old = new Date(Date.now() - 60_000);
      fs.utimesSync(firstFile, old, old);
      const release = store.lease(firstFile);
      expect(store.leaseCount(firstFile)).toBe(1);

      const third = ready(await store.prepare(assetFor(sources[2]!), { profile: 'analysis-v1' }));
      expect(store.fileFor(first)).toBe(firstFile); // leased, so kept although oldest
      expect(store.fileFor(second)).toBeNull(); // oldest unleased went instead
      expect(store.fileFor(third)).not.toBeNull();

      release();
      expect(store.leaseCount(firstFile)).toBe(0);
      expect(store.fileFor(first)).toBe(firstFile); // within budget, so nothing needs to go yet
      ready(await store.prepare(assetFor(sources[3]!), { profile: 'analysis-v1' }));
      expect(store.fileFor(first)).toBeNull(); // oldest, and no longer held by anyone
      expect(store.fileFor(third)).not.toBeNull();
    });

    it('refuses a source whose content no longer matches the registered fingerprint', async () => {
      const { dir, cacheDir } = workspace();
      const source = path.join(dir, 'tone.mkv');
      ffmpeg(['-f', 'lavfi', '-i', 'sine=duration=1', '-c:a', 'pcm_s16le', source]);
      const asset = assetFor(source);
      const store = newStore(cacheDir);
      ready(await store.prepare(asset, { profile: 'analysis-v1' }));
      // Same bytes, later time: still the registered content, so the cache is reused.
      const later = new Date(Date.now() + 60_000);
      fs.utimesSync(source, later, later);
      await expect(store.prepare(asset, { profile: 'analysis-v1' })).resolves.toMatchObject({
        status: 'ready',
      });
      // Different bytes: refused, never extracted from or served as the registered file.
      fs.appendFileSync(source, Buffer.alloc(64));
      await expect(store.prepare(asset, { profile: 'analysis-v1' })).rejects.toMatchObject({
        code: 'AUDIO_SOURCE_CHANGED',
      });
    });
  });

  describe('refusals leave nothing behind', () => {
    function tone(dir: string, extension = 'mkv', seconds = 2): string {
      const source = path.join(dir, `tone.${extension}`);
      ffmpeg([
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=440:sample_rate=48000:duration=${String(seconds)}`,
        '-c:a',
        'pcm_s16le',
        source,
      ]);
      return source;
    }

    it('refuses an artifact that cannot fit the cache budget before running FFmpeg', async () => {
      const { dir, cacheDir } = workspace();
      const logger = loggingFfmpeg(dir);
      const store = newStore(cacheDir, { budgetBytes: 10_000, ffmpegBin: logger.bin });
      await expect(
        store.prepare(assetFor(tone(dir)), { profile: 'editing-v1' }),
      ).rejects.toMatchObject({ code: 'AUDIO_TOO_LARGE' });
      expect(logger.calls()).toBe(0);
      expect(cacheFiles(cacheDir)).toEqual([]);
    });

    it('refuses when the disk headroom is not there', async () => {
      const { dir, cacheDir } = workspace();
      const store = newStore(cacheDir, { minHeadroomBytes: Number.MAX_SAFE_INTEGER });
      await expect(
        store.prepare(assetFor(tone(dir)), { profile: 'analysis-v1' }),
      ).rejects.toMatchObject({ code: 'AUDIO_INSUFFICIENT_DISK' });
      expect(cacheFiles(cacheDir)).toEqual([]);
    });

    it('maps FFmpeg failure to a closed code and removes the temporary file', async () => {
      const { dir, cacheDir } = workspace();
      const failing = ffmpegStub(
        dir,
        'ffmpeg-fail.mjs',
        "fs.writeFileSync(output, 'partial'); console.error('secret-path'); process.exit(1);",
      );
      const store = newStore(cacheDir, { ffmpegBin: failing });
      const error = await store
        .prepare(assetFor(tone(dir)), { profile: 'analysis-v1' })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AudioExtractionError);
      expect((error as AudioExtractionError).code).toBe('AUDIO_EXTRACTION_FAILED');
      expect((error as Error).message).toBe('AUDIO_EXTRACTION_FAILED');
      expect(cacheFiles(cacheDir)).toEqual([]);
    });

    it('rejects output that is not what was asked for', async () => {
      const { dir, cacheDir } = workspace();
      // Succeeds but writes a stereo 8 kHz file, ignoring the profile.
      const lying = ffmpegStub(
        dir,
        'ffmpeg-lying.mjs',
        "real([...'-v error -y -f lavfi -i sine=duration=1 -ac 2 -ar 8000 -c:a pcm_s16le -f wav'.split(' '), output]);",
      );
      const store = newStore(cacheDir, { ffmpegBin: lying });
      await expect(
        store.prepare(assetFor(tone(dir)), { profile: 'analysis-v1' }),
      ).rejects.toMatchObject({ code: 'AUDIO_VERIFICATION_FAILED' });
      expect(cacheFiles(cacheDir)).toEqual([]);
    });

    it('rejects extracted audio that is shorter than the stream declares', async () => {
      const { dir, cacheDir } = workspace();
      // Right format, but one second where the source holds two.
      const short = ffmpegStub(
        dir,
        'ffmpeg-short.mjs',
        "real([...'-v error -y -f lavfi -i sine=duration=1:sample_rate=48000 -ac 1 -ar 16000 -c:a pcm_s16le -f wav'.split(' '), output]);",
      );
      const store = newStore(cacheDir, { ffmpegBin: short });
      await expect(
        store.prepare(assetFor(tone(dir, 'wav')), { profile: 'analysis-v1' }),
      ).rejects.toMatchObject({ code: 'AUDIO_VERIFICATION_FAILED' });
      expect(cacheFiles(cacheDir)).toEqual([]);
    });

    it('stops a runaway job at its time limit', async () => {
      const { dir, cacheDir } = workspace();
      const slow = ffmpegStub(dir, 'ffmpeg-slow.mjs', 'await hang();');
      const store = newStore(cacheDir, { ffmpegBin: slow, timeoutMs: 300 });
      await expect(
        store.prepare(assetFor(tone(dir)), { profile: 'analysis-v1' }),
      ).rejects.toMatchObject({ code: 'AUDIO_EXTRACTION_TIMEOUT' });
      expect(cacheFiles(cacheDir)).toEqual([]);
    });

    it('cancels a running job and a later request starts fresh', async () => {
      const { dir, cacheDir } = workspace();
      const source = tone(dir);
      const gate = path.join(dir, 'slow-on');
      const started = path.join(dir, 'slow-started');
      fs.writeFileSync(gate, '');
      const slow = ffmpegStub(
        dir,
        'ffmpeg-slow.mjs',
        `if (fs.existsSync(${JSON.stringify(gate)})) { fs.writeFileSync(${JSON.stringify(started)}, ''); await hang(); }`,
      );
      const store = newStore(cacheDir, { ffmpegBin: slow });
      const running = store.prepare(assetFor(source), { profile: 'analysis-v1' });
      const outcome = running.catch((e: unknown) => e);
      const deadline = Date.now() + 2000;
      while (!fs.existsSync(started) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(fs.existsSync(started)).toBe(true);
      await store.cancelAll();
      expect(((await outcome) as AudioExtractionError).code).toBe('AUDIO_CANCELLED');
      expect(cacheFiles(cacheDir)).toEqual([]);
      fs.rmSync(gate);
      expect((await store.prepare(assetFor(source), { profile: 'analysis-v1' })).status).toBe(
        'ready',
      );
    });

    it("lets one caller stop waiting without cancelling another caller's job", async () => {
      const { dir, cacheDir } = workspace();
      const source = tone(dir);
      const store = newStore(cacheDir);
      const controller = new AbortController();
      const impatient = store.prepare(
        assetFor(source),
        { profile: 'analysis-v1' },
        controller.signal,
      );
      const patient = store.prepare(assetFor(source), { profile: 'analysis-v1' });
      controller.abort();
      await expect(impatient).rejects.toMatchObject({ code: 'AUDIO_CANCELLED' });
      expect((await patient).status).toBe('ready');
    });

    it('reports a full shared media queue by code', async () => {
      const { dir, cacheDir } = workspace();
      const source = tone(dir);
      let release: () => void = () => undefined;
      const hold = new Promise<void>((resolve) => (release = resolve));
      const holders = Array.from({ length: 17 }, () =>
        withSharedMediaJobSlot(() => hold).catch(() => undefined),
      );
      cleanupHooks.push(async () => {
        release();
        await Promise.all(holders);
      });
      try {
        await expect(
          newStore(cacheDir).prepare(assetFor(source), { profile: 'analysis-v1' }),
        ).rejects.toMatchObject({ code: 'AUDIO_QUEUE_FULL' });
        expect(cacheFiles(cacheDir)).toEqual([]);
      } finally {
        release();
        await Promise.all(holders);
      }
    });

    it('refuses a broken file, a missing file and an unknown profile by code', async () => {
      const { dir, cacheDir } = workspace();
      const broken = path.join(dir, 'broken.mkv');
      fs.writeFileSync(broken, Buffer.from('not media\n'.repeat(40)));
      const store = newStore(cacheDir);
      await expect(
        store.prepare(assetFor(broken), { profile: 'analysis-v1' }),
      ).rejects.toMatchObject({
        code: 'PROBE_FAILED',
      });
      await expect(
        store.prepare(
          { sha256: 'a'.repeat(64), locator: path.join(dir, 'gone.mkv') },
          { profile: 'analysis-v1' },
        ),
      ).rejects.toMatchObject({ code: 'FILE_UNAVAILABLE' });
      await expect(
        store.prepare(assetFor(tone(dir)), { profile: 'lossy-v9' as 'analysis-v1' }),
      ).rejects.toMatchObject({ code: 'AUDIO_PROFILE_INVALID' });
      expect(cacheFiles(cacheDir)).toEqual([]);
    });

    it('removes stale temporary files left by a crashed run, but not fresh ones', async () => {
      const { dir, cacheDir } = workspace();
      fs.mkdirSync(cacheDir, { recursive: true });
      const stale = path.join(cacheDir, 'kator-audio-tmp-dead.wav');
      const fresh = path.join(cacheDir, 'kator-audio-tmp-live.wav');
      fs.writeFileSync(stale, 'x');
      fs.writeFileSync(fresh, 'x');
      const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
      fs.utimesSync(stale, old, old);
      ready(await newStore(cacheDir).prepare(assetFor(tone(dir)), { profile: 'analysis-v1' }));
      expect(fs.existsSync(stale)).toBe(false);
      expect(fs.existsSync(fresh)).toBe(true);
    });
  });

  it('never modifies the original', async () => {
    const { dir, cacheDir } = workspace();
    const source = path.join(dir, 'tone.mkv');
    ffmpeg(['-f', 'lavfi', '-i', 'sine=duration=1', '-c:a', 'pcm_s16le', source]);
    const before = { hash: sha(source), stat: fs.statSync(source) };
    const store = newStore(cacheDir);
    ready(await store.prepare(assetFor(source), { profile: 'analysis-v1' }));
    ready(await store.prepare(assetFor(source), { profile: 'editing-v1' }));
    const after = fs.statSync(source);
    expect(sha(source)).toBe(before.hash);
    expect(after.size).toBe(before.stat.size);
    expect(after.mtimeMs).toBe(before.stat.mtimeMs);
    expect(fs.readdirSync(dir).sort()).toEqual(['cache', 'tone.mkv']);
  });
});

describe.skipIf(!hasFfmpeg())('audio routes', () => {
  function request(url: string, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>(
      (resolve, reject) => {
        http
          .get(url, { headers }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                headers: res.headers,
                body: Buffer.concat(chunks),
              }),
            );
          })
          .on('error', reject);
      },
    );
  }

  it('prepares and serves audio only behind the asset grant, with errors by code', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-audio-route-'));
    tempDirs.push(root);
    const withAudio = path.join(root, 'clip.mp4');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=64x36:rate=10:duration=1',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100:duration=1',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      withAudio,
    ]);
    const silent = path.join(root, 'silent.mp4');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=64x36:rate=10:duration=1',
      '-pix_fmt',
      'yuv420p',
      silent,
    ]);
    const asset = (assetId: string, locator: string) => ({
      assetId,
      aliasPath: `assets/originals/${path.basename(locator)}`,
      locator,
      sha256: sha256Hex(fs.readFileSync(locator)),
      duration: createRationalTime('10', 10, 1),
      codec: 'h264',
      width: 64,
      height: 36,
      readOnly: true as const,
    });
    const metadata: ProjectMetadata = {
      schemaVersion: 1,
      projectId: 'proj-audio',
      name: 'Audio',
      defaultTimebase: { rateNumerator: 10, rateDenominator: 1 },
      activeRevision: 'rev-0001',
      locks: [],
      assets: [asset('a-audio', withAudio), asset('a-silent', silent)],
    };
    const pm = trackProject(
      ProjectManager.initialize({
        projectDir: path.join(root, 'Proj.kator'),
        runtimeDir: path.join(root, 'runtime'),
        metadata,
        initialFilmHtml:
          '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n</head>\n<body>\n<section id="a1">\n</section>\n</body>\n</html>\n',
      }),
    );
    const sm = new SessionManager(pm, { adapters: [new MockProviderAdapter()] });
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, { projectManager: pm, sessionManager: sm });
    const base = `${server.url}/api/projects/proj-audio`;
    try {
      expect((await request(`${base}/media/a-audio/audio?profile=analysis-v1`)).status).toBe(401);
      const issued = await new Promise<string>((resolve, reject) => {
        const req = http.request(`${base}/media-grants`, {
          method: 'POST',
          headers: { authorization: `Bearer ${config.capabilityToken}` },
        });
        req.on('response', (res) => {
          let body = '';
          res.on('data', (c: Buffer) => (body += c.toString()));
          res.on('end', () => resolve(body));
        });
        req.on('error', reject);
        req.end();
      });
      const grants = (JSON.parse(issued) as { grants: { assetId: string; path: string }[] }).grants;
      const grantFor = (id: string) =>
        new URL(`${server.url}${grants.find((g) => g.assetId === id)!.path}`).searchParams.get(
          'grant',
        )!;
      const url = (id: string, route: string, query: string) =>
        `${base}/media/${id}/${route}?grant=${encodeURIComponent(grantFor(id))}&${query}`;
      // A grant for another asset is refused.
      expect(
        (
          await request(
            `${base}/media/a-audio/audio?profile=analysis-v1&grant=${encodeURIComponent(grantFor('a-silent'))}`,
          )
        ).status,
      ).toBe(401);
      expect((await request(url('a-audio', 'audio', 'profile=bogus'))).status).toBe(400);
      expect(
        (await request(url('a-audio', 'audio', 'profile=analysis-v1&stream=../x'))).status,
      ).toBe(400);
      expect((await request(url('a-audio', 'audio', 'profile=analysis-v1&stream=0'))).status).toBe(
        404,
      );
      expect(
        (
          await request(url('a-audio', 'audio', 'profile=analysis-v1'), {
            'sec-fetch-site': 'cross-site',
          })
        ).status,
      ).toBe(403);

      // The file route never starts an extraction.
      const notYet = await request(url('a-audio', 'audio/file', 'profile=analysis-v1'));
      expect(notYet.status).toBe(404);
      expect(JSON.parse(notYet.body.toString())).toEqual({ error: 'AUDIO_NOT_PREPARED' });

      const prepared = await request(url('a-audio', 'audio', 'profile=analysis-v1'));
      expect(prepared.status).toBe(200);
      const result = JSON.parse(prepared.body.toString()) as {
        status: string;
        artifact: AudioArtifact;
      };
      expect(result.status).toBe('ready');
      expect(result.artifact).toMatchObject({
        profile: 'analysis-v1',
        format: { sampleRate: 16_000, channels: 1 },
      });
      expect(JSON.stringify(result)).not.toContain(root);

      const file = await request(url('a-audio', 'audio/file', 'profile=analysis-v1'));
      expect(file.status).toBe(200);
      expect(file.headers['content-type']).toBe('audio/wav');
      expect(file.body.length).toBe(result.artifact.byteSize);
      const ranged = await request(url('a-audio', 'audio/file', 'profile=analysis-v1'), {
        range: 'bytes=0-43',
      });
      expect(ranged.status).toBe(206);
      expect(ranged.body.toString('latin1', 0, 4)).toMatch(/^RI/);

      const silentResult = await request(url('a-silent', 'audio', 'profile=analysis-v1'));
      expect(JSON.parse(silentResult.body.toString())).toEqual({ status: 'no-audio' });
    } finally {
      await server.close();
    }
  });

  it('isolates fallback audio caches across copied projects with the same projectId while keeping external runtime behavior', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-audio-iso-'));
    tempDirs.push(root);
    const cacheTmp = path.join(root, 'tmp');
    const legacyDir = path.join(cacheTmp, 'kator-derived-cache', 'audio');
    fs.mkdirSync(legacyDir, { recursive: true });
    const legacySentinel = path.join(legacyDir, 'kator-audio-historical.wav');
    fs.writeFileSync(legacySentinel, 'HISTORICAL');
    vi.stubEnv('TMPDIR', cacheTmp);
    vi.stubEnv('TMP', cacheTmp);
    vi.stubEnv('TEMP', cacheTmp);

    const mediaFile = path.join(root, 'clip.mp4');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=64x36:rate=10:duration=1',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100:duration=1',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      mediaFile,
    ]);
    const mediaSha = sha256Hex(fs.readFileSync(mediaFile));
    const initHtml =
      '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n</head>\n<body>\n<section id="a1">\n</section>\n</body>\n</html>\n';

    const openAndPrepare = async (
      projectDir: string,
      runtimeDir: string,
      projectId: string,
    ): Promise<AudioArtifact> => {
      const pm = trackProject(
        ProjectManager.initialize({
          projectDir,
          runtimeDir,
          metadata: {
            schemaVersion: 1,
            projectId,
            name: path.basename(projectDir),
            defaultTimebase: { rateNumerator: 10, rateDenominator: 1 },
            activeRevision: 'rev-0001',
            locks: [],
            assets: [
              {
                assetId: 'a-audio',
                aliasPath: 'assets/originals/clip.mp4',
                locator: mediaFile,
                sha256: mediaSha,
                duration: createRationalTime('10', 10, 1),
                codec: 'h264',
                width: 64,
                height: 36,
                readOnly: true as const,
              },
            ],
          },
          initialFilmHtml: initHtml,
        }),
      );
      const sm = new SessionManager(pm, { adapters: [new MockProviderAdapter()] });
      const config = createDefaultServerConfig(0);
      const server = await startLocalServer(config, { projectManager: pm, sessionManager: sm });
      try {
        const base = `${server.url}/api/projects/${projectId}`;
        const issued = await new Promise<string>((resolve, reject) => {
          const req = http.request(`${base}/media-grants`, {
            method: 'POST',
            headers: { authorization: `Bearer ${config.capabilityToken}` },
          });
          req.on('response', (res) => {
            let body = '';
            res.on('data', (c: Buffer) => (body += c.toString()));
            res.on('end', () => resolve(body));
          });
          req.on('error', reject);
          req.end();
        });
        const grantPath = (JSON.parse(issued) as { grants: { assetId: string; path: string }[] })
          .grants[0]!.path;
        const grant = new URL(`${server.url}${grantPath}`).searchParams.get('grant')!;
        const prepared = await request(
          `${base}/media/a-audio/audio?profile=analysis-v1&grant=${encodeURIComponent(grant)}`,
        );
        expect(prepared.status).toBe(200);
        const body = JSON.parse(prepared.body.toString()) as {
          status: string;
          artifact: AudioArtifact;
        };
        expect(body.status).toBe('ready');
        return body.artifact;
      } finally {
        await server.close();
      }
    };

    const dirA = path.join(root, 'CopyA.kator');
    const dirB = path.join(root, 'CopyB.kator');
    const dirExt = path.join(root, 'External.kator');
    const extRuntime = path.join(root, 'external-runtime');

    const artA = await openAndPrepare(dirA, path.join(dirA, 'runtime'), 'proj-same-id');
    const artB = await openAndPrepare(dirB, path.join(dirB, 'runtime'), 'proj-same-id');
    const artExt = await openAndPrepare(dirExt, extRuntime, 'proj-ext');

    const baseFallback = path.join(cacheTmp, 'kator-derived-cache');
    const cacheA = path.join(runtimeDirFor(baseFallback, 'proj-same-id', dirA), 'audio');
    const cacheB = path.join(runtimeDirFor(baseFallback, 'proj-same-id', dirB), 'audio');
    const cacheExt = path.join(extRuntime, 'derived', 'audio');

    expect(cacheA).not.toBe(cacheB);
    expect(fs.existsSync(path.join(cacheA, `kator-audio-${artA.artifactId}.wav`))).toBe(true);
    expect(fs.existsSync(path.join(cacheB, `kator-audio-${artB.artifactId}.wav`))).toBe(true);
    expect(fs.existsSync(path.join(cacheExt, `kator-audio-${artExt.artifactId}.wav`))).toBe(true);
    // Historical unscoped audio cache directory is untouched and receives no new files.
    expect(fs.readdirSync(legacyDir)).toEqual(['kator-audio-historical.wav']);
    expect(fs.readFileSync(legacySentinel, 'utf8')).toBe('HISTORICAL');

    // Evicting Project B's cache cannot remove Project A's derived audio even with matching bytes.
    enforceCacheBudget(cacheB, 0);
    expect(fs.existsSync(path.join(cacheB, `kator-audio-${artB.artifactId}.wav`))).toBe(false);
    expect(fs.existsSync(path.join(cacheA, `kator-audio-${artA.artifactId}.wav`))).toBe(true);
  });
});
