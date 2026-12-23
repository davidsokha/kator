import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  STREAM_INVENTORY_SCHEMA_VERSION,
  type ProjectMetadata,
  type StreamInventory,
} from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { closeTrackedProjects, trackProject } from './test-support/tracked-projects.js';
import {
  MockProviderAdapter,
  ProjectManager,
  SessionManager,
  createDefaultServerConfig,
  sha256Hex,
  startLocalServer,
} from './index.js';
import {
  MAX_INVENTORY_STREAMS,
  StreamInventoryError,
  StreamInventoryStore,
  parseStreamInventory,
  probeStreamInventory,
  selectStream,
} from './stream-inventory.js';

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const SHA = 'a'.repeat(64);
const OTHER_SHA = 'b'.repeat(64);

function ffmpeg(args: readonly string[]): void {
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'ignore' });
}

function fakeStream(index: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { index, codec_type: 'audio', codec_name: 'aac', time_base: '1/1000', ...extra };
}

describe('parseStreamInventory (no ffprobe needed)', () => {
  const context = { assetSha256: SHA, sourceSizeBytes: 10 };

  it('records absent values as null, never zero', () => {
    const inventory = parseStreamInventory(
      { format: {}, streams: [{ index: 0, codec_type: 'video' }] },
      context,
    );
    const stream = inventory.streams[0]!;
    expect(inventory.container).toEqual({ formatName: null, start: null, duration: null });
    expect(stream.codecName).toBeNull();
    expect(stream.start).toBeNull();
    expect(stream.duration).toBeNull();
    expect(stream.timeBase).toBeNull();
    expect(stream.video).toMatchObject({
      codedWidth: null,
      displayWidth: null,
      averageFrameRate: null,
      rotation: 0,
    });
  });

  it('turns timestamps into exact rational times', () => {
    const inventory = parseStreamInventory(
      {
        format: { format_name: 'matroska,webm', start_time: '-0.023000', duration: '12.500000' },
        streams: [
          fakeStream(0, { start_pts: -23, duration_ts: 12500, time_base: '1/1000' }),
          fakeStream(1, { start_pts: 3003, duration_ts: 90090, time_base: '1001/30000' }),
        ],
      },
      context,
    );
    expect(inventory.container.start).toEqual(createRationalTime('-23000', 1_000_000, 1));
    expect(inventory.container.duration).toEqual(createRationalTime('12500000', 1_000_000, 1));
    expect(inventory.streams[0]!.start).toEqual(createRationalTime('-23', 1000, 1));
    // A 1001/30000 s tick is a 30000/1001 rate: no rounding to milliseconds.
    expect(inventory.streams[1]!.start).toEqual(createRationalTime('3003', 30000, 1001));
    expect(inventory.streams[1]!.duration).toEqual(createRationalTime('90090', 30000, 1001));
  });

  it('refuses unusable or hostile values instead of passing them on', () => {
    const inventory = parseStreamInventory(
      {
        format: { format_name: 'x'.repeat(500), start_time: 'N/A', duration: '1e9999' },
        streams: [
          fakeStream(0, {
            codec_name: '../etc/passwd',
            time_base: '1/0',
            start_pts: 'N/A',
            tags: { language: 'zh<script>alert(1)</script>' },
            sample_rate: '-5',
            channels: 0,
            channel_layout: 'a\nb',
          }),
        ],
      },
      context,
    );
    const stream = inventory.streams[0]!;
    expect(inventory.container).toEqual({ formatName: null, start: null, duration: null });
    expect(stream.codecName).toBeNull();
    expect(stream.timeBase).toBeNull();
    expect(stream.start).toBeNull();
    expect(stream.language).toBeNull();
    expect(stream.audio).toEqual({
      sampleRate: null,
      channels: null,
      channelLayout: null,
      sampleFormat: null,
      bitsPerSample: null,
    });
  });

  it('does not read titles or other free-text tags', () => {
    const inventory = parseStreamInventory(
      { streams: [fakeStream(0, { tags: { language: 'eng', title: 'SECRET-TITLE' } })] },
      context,
    );
    expect(inventory.streams[0]!.language).toBe('eng');
    expect(JSON.stringify(inventory)).not.toContain('SECRET-TITLE');
  });

  it('keeps only the known disposition flags that are set', () => {
    const inventory = parseStreamInventory(
      {
        streams: [
          fakeStream(0, {
            disposition: { default: 1, forced: 0, attached_pic: 1, made_up_flag: 1, comment: 0 },
          }),
        ],
      },
      context,
    );
    expect(inventory.streams[0]!.dispositions).toEqual(['default', 'attached_pic']);
  });

  it('swaps the displayed size for a quarter turn and reports the rotation', () => {
    const inventory = parseStreamInventory(
      {
        streams: [
          {
            index: 0,
            codec_type: 'video',
            width: 1920,
            height: 1080,
            side_data_list: [{ rotation: -90 }],
            avg_frame_rate: '30000/1001',
            r_frame_rate: '0/0',
          },
        ],
      },
      context,
    );
    expect(inventory.streams[0]!.video).toMatchObject({
      codedWidth: 1920,
      codedHeight: 1080,
      displayWidth: 1080,
      displayHeight: 1920,
      rotation: -90,
      averageFrameRate: { numerator: 30000, denominator: 1001 },
      realFrameRate: null,
    });
  });

  it('classifies subtitle codecs, and does not call bitmap formats supported', () => {
    const classify = (codec: string) =>
      parseStreamInventory(
        { streams: [{ index: 0, codec_type: 'subtitle', codec_name: codec }] },
        context,
      ).streams[0]!.subtitle;
    for (const codec of ['subrip', 'ass', 'webvtt', 'mov_text']) {
      expect(classify(codec)).toEqual({ class: 'textual', supported: true });
    }
    for (const codec of ['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub']) {
      expect(classify(codec)).toEqual({ class: 'bitmap', supported: false });
    }
    expect(classify('eia_608')).toEqual({ class: 'unknown', supported: false });
  });

  it('maps unknown stream types to other and carries no per-type details', () => {
    const stream = parseStreamInventory(
      { streams: [{ index: 3, codec_type: 'mystery', codec_name: 'x' }] },
      context,
    ).streams[0]!;
    expect(stream.codecType).toBe('other');
    expect([stream.video, stream.audio, stream.subtitle]).toEqual([null, null, null]);
  });

  it('reports truncation at the stream limit instead of hiding it', () => {
    const streams = Array.from({ length: MAX_INVENTORY_STREAMS + 22 }, (_, i) => fakeStream(i));
    const inventory = parseStreamInventory({ streams }, context);
    expect(inventory.streams).toHaveLength(MAX_INVENTORY_STREAMS);
    expect(inventory.totalStreams).toBe(MAX_INVENTORY_STREAMS + 22);
    expect(inventory.truncated).toBe(true);
    expect(parseStreamInventory({ streams: [fakeStream(0)] }, context).truncated).toBe(false);
  });

  it('survives a report that is not the expected shape', () => {
    for (const report of [null, 'text', 5, [], { streams: 'no' }, { streams: [null, 7] }]) {
      const inventory = parseStreamInventory(report, context);
      expect(inventory.streams).toEqual([]);
      expect(inventory.schemaVersion).toBe(STREAM_INVENTORY_SCHEMA_VERSION);
    }
  });
});

describe('selectStream', () => {
  const inventory = (streams: Record<string, unknown>[]): StreamInventory =>
    parseStreamInventory({ streams }, { assetSha256: SHA, sourceSizeBytes: 1 });
  const audio = (index: number, flags: Record<string, number> = {}) =>
    fakeStream(index, { codec_type: 'audio', disposition: flags });

  it('chooses a lone stream and reports none when there is none', () => {
    expect(selectStream(inventory([audio(1)]), 'audio')).toMatchObject({
      kind: 'selected',
      stream: { index: 1 },
    });
    expect(selectStream(inventory([audio(1)]), 'subtitle')).toEqual({ kind: 'none' });
  });

  it('chooses the only default stream, otherwise asks for a choice', () => {
    expect(selectStream(inventory([audio(1), audio(2, { default: 1 })]), 'audio')).toMatchObject({
      kind: 'selected',
      stream: { index: 2 },
    });
    expect(selectStream(inventory([audio(1), audio(2)]), 'audio').kind).toBe('choice-required');
    expect(
      selectStream(inventory([audio(1, { default: 1 }), audio(2, { default: 1 })]), 'audio').kind,
    ).toBe('choice-required');
  });

  it('never guesses from language', () => {
    const streams = [
      fakeStream(1, { codec_type: 'audio', tags: { language: 'zho' } }),
      fakeStream(2, { codec_type: 'audio', tags: { language: 'eng' } }),
    ];
    expect(selectStream(inventory(streams), 'audio').kind).toBe('choice-required');
  });

  it('honors an explicit index only for a stream of that type', () => {
    const streams = [audio(1), audio(2), { index: 0, codec_type: 'video', codec_name: 'h264' }];
    expect(selectStream(inventory(streams), 'audio', 2)).toMatchObject({
      kind: 'selected',
      stream: { index: 2 },
    });
    expect(selectStream(inventory(streams), 'audio', 0)).toEqual({ kind: 'not-found' });
    expect(selectStream(inventory(streams), 'audio', 99)).toEqual({ kind: 'not-found' });
  });
});

describe.skipIf(!hasFfmpeg())('probeStreamInventory with synthetic fixtures', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-streams-'));
  const file = (name: string) => path.join(root, name);

  beforeAll(() => {
    const video = ['-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=30000/1001:duration=1'];
    const tone = (freq: number) => [
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${String(freq)}:duration=1`,
    ];

    // Picture and sound, 29.97 fps.
    ffmpeg([
      ...video,
      ...tone(440),
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      file('base.mp4'),
    ]);
    // Picture only.
    ffmpeg([...video, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file('video-only.mp4')]);
    // Sound only.
    ffmpeg([...tone(440), '-c:a', 'pcm_s16le', file('audio-only.wav')]);
    // The same picture marked as turned a quarter turn, without re-encoding.
    ffmpeg(['-display_rotation', '90', '-i', file('base.mp4'), '-c', 'copy', file('rotated.mp4')]);

    fs.writeFileSync(file('cues.srt'), '1\n00:00:00,000 --> 00:00:00,900\nHello\n');
    fs.writeFileSync(
      file('cues.ass'),
      [
        '[Script Info]',
        'ScriptType: v4.00+',
        '[V4+ Styles]',
        'Format: Name, Fontname, Fontsize',
        'Style: Default,Arial,20',
        '[Events]',
        'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
        'Dialogue: 0,0:00:00.00,0:00:00.90,Default,,0,0,0,,Hello',
        '',
      ].join('\n'),
    );
    fs.writeFileSync(file('font.ttf'), Buffer.alloc(64, 7));

    // One of everything: picture, two sounds (the second flagged default), two subtitle tracks,
    // an attached font, and a free-text title that must never come back.
    ffmpeg([
      ...video,
      ...tone(440),
      ...tone(660),
      '-i',
      file('cues.srt'),
      '-i',
      file('cues.ass'),
      '-attach',
      file('font.ttf'),
      '-metadata:s:t:0',
      'mimetype=application/x-truetype-font',
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-map',
      '2:a',
      '-map',
      '3:s',
      '-map',
      '4:s',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'pcm_s16le',
      '-c:s:0',
      'srt',
      '-c:s:1',
      'ass',
      '-metadata:s:a:0',
      'language=eng',
      '-metadata:s:a:0',
      'title=SECRET-TITLE',
      '-metadata:s:a:1',
      'language=zho',
      '-disposition:a:0',
      '0',
      '-disposition:a:1',
      'default',
      '-metadata:s:s:0',
      'language=eng',
      '-metadata:s:s:1',
      'language=zho',
      file('multi.mkv'),
    ]);

    // Sound that starts 1.5 s after the picture.
    ffmpeg([
      ...video,
      '-itsoffset',
      '1.5',
      ...tone(440),
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'pcm_s16le',
      file('late-audio.mkv'),
    ]);
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('reads picture and sound with exact 29.97 fps timing', async () => {
    const inventory = await probeStreamInventory(file('base.mp4'), SHA);
    expect(inventory.schemaVersion).toBe(STREAM_INVENTORY_SCHEMA_VERSION);
    expect(inventory.assetSha256).toBe(SHA);
    expect(inventory.sourceSizeBytes).toBe(fs.statSync(file('base.mp4')).size);
    expect(inventory.truncated).toBe(false);
    expect(inventory.container.formatName).toContain('mp4');
    expect(inventory.streams.map((s) => s.codecType)).toEqual(['video', 'audio']);
    const [video, audio] = inventory.streams;
    expect(video!.codecName).toBe('h264');
    expect(video!.video).toMatchObject({
      codedWidth: 160,
      codedHeight: 90,
      displayWidth: 160,
      displayHeight: 90,
      rotation: 0,
      averageFrameRate: { numerator: 30000, denominator: 1001 },
    });
    expect(video!.timeBase?.denominator).toBeGreaterThan(0);
    expect(video!.start).not.toBeNull();
    expect(video!.duration).not.toBeNull();
    expect(audio!.codecName).toBe('aac');
    expect(audio!.audio).toMatchObject({ sampleRate: 44100, channels: 1, channelLayout: 'mono' });
    expect(audio!.video).toBeNull();
  });

  it('reports a file with no audio as having no audio stream', async () => {
    const inventory = await probeStreamInventory(file('video-only.mp4'), SHA);
    expect(inventory.streams.map((s) => s.codecType)).toEqual(['video']);
    expect(selectStream(inventory, 'audio')).toEqual({ kind: 'none' });
  });

  it('handles an audio-only file', async () => {
    const inventory = await probeStreamInventory(file('audio-only.wav'), SHA);
    expect(inventory.streams.map((s) => s.codecType)).toEqual(['audio']);
    expect(inventory.streams[0]!.audio).toMatchObject({ sampleRate: 44100, channels: 1 });
    expect(inventory.streams.some((s) => s.video)).toBe(false);
  });

  it('inventories every stream of a multi-audio, multi-subtitle file with an attachment', async () => {
    const inventory = await probeStreamInventory(file('multi.mkv'), SHA);
    const types = inventory.streams.map((s) => s.codecType);
    expect(types).toEqual(['video', 'audio', 'audio', 'subtitle', 'subtitle', 'attachment']);
    expect(inventory.streams.map((s) => s.index)).toEqual([0, 1, 2, 3, 4, 5]);

    const audios = inventory.streams.filter((s) => s.codecType === 'audio');
    expect(audios.map((s) => s.language)).toEqual(['eng', 'zho']);
    expect(audios[0]!.dispositions).not.toContain('default');
    expect(audios[1]!.dispositions).toContain('default');
    // Exactly one default, so it is chosen; no language is consulted.
    expect(selectStream(inventory, 'audio')).toMatchObject({
      kind: 'selected',
      stream: { index: 2 },
    });

    const subtitles = inventory.streams.filter((s) => s.codecType === 'subtitle');
    expect(subtitles.map((s) => s.codecName)).toEqual(['subrip', 'ass']);
    expect(subtitles.map((s) => s.subtitle)).toEqual([
      { class: 'textual', supported: true },
      { class: 'textual', supported: true },
    ]);
    // Two subtitle tracks and no default flag: the person chooses.
    expect(selectStream(inventory, 'subtitle').kind).toBe('choice-required');
    expect(selectStream(inventory, 'subtitle', 4)).toMatchObject({
      kind: 'selected',
      stream: { codecName: 'ass' },
    });

    expect(inventory.streams[5]!.codecType).toBe('attachment');
    expect(inventory.streams[5]!.video).toBeNull();
  });

  it('never returns stream titles', async () => {
    const inventory = await probeStreamInventory(file('multi.mkv'), SHA);
    expect(JSON.stringify(inventory)).not.toContain('SECRET-TITLE');
  });

  it('reports a rotated picture by its displayed size', async () => {
    const inventory = await probeStreamInventory(file('rotated.mp4'), SHA);
    const video = inventory.streams.find((s) => s.codecType === 'video')!.video!;
    expect(Math.abs(video.rotation)).toBe(90);
    expect([video.codedWidth, video.codedHeight]).toEqual([160, 90]);
    expect([video.displayWidth, video.displayHeight]).toEqual([90, 160]);
  });

  it('records a nonzero audio start exactly, without padding it away', async () => {
    const inventory = await probeStreamInventory(file('late-audio.mkv'), SHA);
    const [video, audio] = inventory.streams;
    expect(video!.start).toEqual(createRationalTime('0', 1000, 1));
    expect(audio!.start).toEqual(createRationalTime('1500', 1000, 1));
    expect(inventory.container.start).toEqual(createRationalTime('0', 1_000_000, 1));
  });

  it('records an AAC encoder delay as a negative stream start, not zero', async () => {
    // ffmpeg's own AAC priming makes the first audio sample start before the picture.
    ffmpeg(['-f', 'lavfi', '-i', 'sine=duration=1', '-c:a', 'aac', file('aac.mkv')]);
    const inventory = await probeStreamInventory(file('aac.mkv'), SHA);
    const start = inventory.streams[0]!.start!;
    expect(start.rateNumerator).toBe(1000);
    expect(Number(start.ticks)).toBeLessThanOrEqual(0);
  });

  it('does not change the original', async () => {
    const before = sha256Hex(fs.readFileSync(file('multi.mkv')));
    const mtime = fs.statSync(file('multi.mkv')).mtimeMs;
    await probeStreamInventory(file('multi.mkv'), SHA);
    expect(sha256Hex(fs.readFileSync(file('multi.mkv')))).toBe(before);
    expect(fs.statSync(file('multi.mkv')).mtimeMs).toBe(mtime);
  });

  it('reads a truncated streamable file without inventing durations', async () => {
    const bytes = fs.readFileSync(file('multi.mkv'));
    fs.writeFileSync(file('cut.mkv'), bytes.subarray(0, Math.floor(bytes.length / 3)));
    const inventory = await probeStreamInventory(file('cut.mkv'), SHA);
    expect(inventory.streams.length).toBeGreaterThan(0);
    for (const stream of inventory.streams) {
      if (stream.duration) expect(Number(stream.duration.ticks)).toBeGreaterThanOrEqual(0);
    }
    expect(
      inventory.container.duration === null || Number(inventory.container.duration.ticks) >= 0,
    ).toBe(true);
  });

  it('refuses a truncated file whose index is missing', async () => {
    // A plain MP4 keeps its index at the end; without it the streams cannot be described.
    const bytes = fs.readFileSync(file('base.mp4'));
    fs.writeFileSync(file('cut.mp4'), bytes.subarray(0, Math.floor(bytes.length / 2)));
    await expect(probeStreamInventory(file('cut.mp4'), SHA)).rejects.toMatchObject({
      code: 'PROBE_FAILED',
    });
  });

  it('refuses a file that is not media, without keeping ffprobe text', async () => {
    fs.writeFileSync(
      file('noise.mp4'),
      Buffer.from('definitely not a video, just text\n'.repeat(40)),
    );
    const error = await probeStreamInventory(file('noise.mp4'), SHA).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StreamInventoryError);
    expect((error as StreamInventoryError).code).toBe('PROBE_FAILED');
    expect((error as Error).message).toBe('PROBE_FAILED');
  });

  it('reports a missing file or a directory as unavailable', async () => {
    await expect(probeStreamInventory(file('nope.mp4'), SHA)).rejects.toMatchObject({
      code: 'FILE_UNAVAILABLE',
    });
    await expect(probeStreamInventory(root, SHA)).rejects.toMatchObject({
      code: 'FILE_UNAVAILABLE',
    });
  });

  it('refuses output over the limit instead of cutting it', async () => {
    await expect(
      probeStreamInventory(file('multi.mkv'), SHA, { maxOutputBytes: 64 }),
    ).rejects.toMatchObject({ code: 'PROBE_OUTPUT_TOO_LARGE' });
  });

  it('stops ffprobe at the timeout', async () => {
    await expect(
      probeStreamInventory(file('multi.mkv'), SHA, { timeoutMs: 1 }),
    ).rejects.toMatchObject({ code: 'PROBE_TIMEOUT' });
  });

  it('opens a file whose name starts with a dash or holds Khmer and spaces', async () => {
    const odd = file('-ជំរាបសួរ a b.mp4');
    fs.copyFileSync(file('base.mp4'), odd);
    const inventory = await probeStreamInventory(odd, SHA);
    expect(inventory.streams).toHaveLength(2);
  });
});

describe('StreamInventoryStore cache', () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
  });
  function workspace() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-inv-cache-'));
    dirs.push(dir);
    const original = path.join(dir, 'clip.mp4');
    fs.writeFileSync(original, 'original bytes');
    return { dir, cacheDir: path.join(dir, 'cache'), original };
  }
  function countingProbe() {
    const calls: string[] = [];
    const probe = async (filePath: string, sha: string): Promise<StreamInventory> => {
      calls.push(sha);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return parseStreamInventory(
        { streams: [fakeStream(0)] },
        { assetSha256: sha, sourceSizeBytes: fs.statSync(filePath).size },
      );
    };
    return { calls, probe };
  }

  it('probes once, then serves the cached inventory', async () => {
    const { cacheDir, original } = workspace();
    const { calls, probe } = countingProbe();
    const store = new StreamInventoryStore({ cacheDir, probe });
    const first = await store.get({ sha256: SHA, locator: original });
    const second = await store.get({ sha256: SHA, locator: original });
    expect(second).toEqual(first);
    expect(calls).toHaveLength(1);
    // A new store (a restart) still finds it on disk.
    await new StreamInventoryStore({ cacheDir, probe }).get({ sha256: SHA, locator: original });
    expect(calls).toHaveLength(1);
  });

  it('recomputes for a different fingerprint and keeps the other entry', async () => {
    const { cacheDir, original } = workspace();
    const { calls, probe } = countingProbe();
    const store = new StreamInventoryStore({ cacheDir, probe });
    await store.get({ sha256: SHA, locator: original });
    const other = await store.get({ sha256: OTHER_SHA, locator: original });
    expect(other.assetSha256).toBe(OTHER_SHA);
    expect(calls).toEqual([SHA, OTHER_SHA]);
    await store.get({ sha256: SHA, locator: original });
    expect(calls).toHaveLength(2);
    expect(fs.readdirSync(cacheDir).filter((n) => n.endsWith('.json'))).toHaveLength(2);
  });

  it('recomputes when the schema version of a cached entry differs', async () => {
    const { cacheDir, original } = workspace();
    const { calls, probe } = countingProbe();
    const store = new StreamInventoryStore({ cacheDir, probe });
    await store.get({ sha256: SHA, locator: original });
    const entryFile = path.join(cacheDir, `${StreamInventoryStore.cacheKey(SHA)}.json`);
    const entry = JSON.parse(fs.readFileSync(entryFile, 'utf8')) as {
      inventory: { schemaVersion: number };
    };
    entry.inventory.schemaVersion = 0;
    fs.writeFileSync(entryFile, JSON.stringify(entry));
    const fresh = await store.get({ sha256: SHA, locator: original });
    expect(fresh.schemaVersion).toBe(STREAM_INVENTORY_SCHEMA_VERSION);
    expect(calls).toHaveLength(2);
  });

  it('keys the cache by fingerprint and schema version', () => {
    expect(StreamInventoryStore.cacheKey(SHA)).not.toBe(StreamInventoryStore.cacheKey(OTHER_SHA));
    expect(StreamInventoryStore.cacheKey(SHA)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('recomputes when the file size or time differs from the cached probe', async () => {
    const { cacheDir, original } = workspace();
    const { calls, probe } = countingProbe();
    const store = new StreamInventoryStore({ cacheDir, probe });
    await store.get({ sha256: SHA, locator: original });
    fs.writeFileSync(original, 'original bytes, now longer');
    await store.get({ sha256: SHA, locator: original });
    expect(calls).toHaveLength(2);
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(original, later, later);
    await store.get({ sha256: SHA, locator: original });
    expect(calls).toHaveLength(3);
  });

  it('shares one probe between concurrent requests', async () => {
    const { cacheDir, original } = workspace();
    const { calls, probe } = countingProbe();
    const store = new StreamInventoryStore({ cacheDir, probe });
    await Promise.all([
      store.get({ sha256: SHA, locator: original }),
      store.get({ sha256: SHA, locator: original }),
      store.get({ sha256: SHA, locator: original }),
    ]);
    expect(calls).toHaveLength(1);
  });

  it('does not cache a failed probe and leaves no temporary files', async () => {
    const { cacheDir, original } = workspace();
    let fail = true;
    const store = new StreamInventoryStore({
      cacheDir,
      probe: async (filePath, sha) => {
        if (fail) throw new StreamInventoryError('PROBE_FAILED');
        return parseStreamInventory({ streams: [] }, { assetSha256: sha, sourceSizeBytes: 1 });
      },
    });
    await expect(store.get({ sha256: SHA, locator: original })).rejects.toMatchObject({
      code: 'PROBE_FAILED',
    });
    expect(fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir) : []).toEqual([]);
    fail = false;
    await expect(store.get({ sha256: SHA, locator: original })).resolves.toBeTruthy();
  });

  it('treats an unreadable cache file as a miss', async () => {
    const { cacheDir, original } = workspace();
    const { calls, probe } = countingProbe();
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(cacheDir, `${StreamInventoryStore.cacheKey(SHA)}.json`),
      '{not json',
    );
    await new StreamInventoryStore({ cacheDir, probe }).get({ sha256: SHA, locator: original });
    expect(calls).toHaveLength(1);
  });

  it('writes nothing when no cache directory is allowed', async () => {
    const { dir, original } = workspace();
    const { calls, probe } = countingProbe();
    const store = new StreamInventoryStore({ cacheDir: null, probe });
    await store.get({ sha256: SHA, locator: original });
    await store.get({ sha256: SHA, locator: original });
    expect(calls).toHaveLength(2);
    expect(fs.readdirSync(dir)).toEqual(['clip.mp4']);
  });

  it('refuses a malformed fingerprint and a missing original without probing', async () => {
    const { cacheDir, dir, original } = workspace();
    const { calls, probe } = countingProbe();
    const store = new StreamInventoryStore({ cacheDir, probe });
    await expect(store.get({ sha256: '../../etc', locator: original })).rejects.toMatchObject({
      code: 'FILE_UNAVAILABLE',
    });
    await expect(
      store.get({ sha256: SHA, locator: path.join(dir, 'gone.mp4') }),
    ).rejects.toMatchObject({ code: 'FILE_UNAVAILABLE' });
    expect(calls).toHaveLength(0);
  });
});

describe.skipIf(!hasFfmpeg())('stream inventory route', () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    closeTrackedProjects();
    while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  });

  function get(url: string, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      http
        .get(url, { headers }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
          );
        })
        .on('error', reject);
    });
  }

  it('serves an inventory only behind the asset grant, and reports errors by code', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-streams-route-'));
    tempDirs.push(root);
    const goodPath = path.join(root, 'clip.mp4');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=64x36:rate=10:duration=1',
      '-f',
      'lavfi',
      '-i',
      'sine=duration=1',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      goodPath,
    ]);
    const badPath = path.join(root, 'broken.mp4');
    fs.writeFileSync(badPath, Buffer.from('not a video\n'.repeat(50)));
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
      projectId: 'proj-streams',
      name: 'Streams',
      defaultTimebase: { rateNumerator: 10, rateDenominator: 1 },
      activeRevision: 'rev-0001',
      locks: [],
      assets: [asset('a-good', goodPath), asset('a-bad', badPath)],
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
    const base = `${server.url}/api/projects/proj-streams`;
    try {
      expect((await get(`${base}/media/a-good/streams`)).status).toBe(401);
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
      const urlFor = (id: string) =>
        `${server.url}${grants.find((g) => g.assetId === id)!.path.replace('?', '/streams?')}`;

      // A grant for one asset does not open another's inventory.
      expect((await get(urlFor('a-bad').replace('a-bad', 'a-good'))).status).toBe(401);
      expect((await get(urlFor('a-good'), { 'sec-fetch-site': 'cross-site' })).status).toBe(403);

      const good = await get(urlFor('a-good'));
      expect(good.status).toBe(200);
      const inventory = JSON.parse(good.body) as StreamInventory;
      expect(inventory.assetSha256).toBe(metadata.assets[0]!.sha256);
      expect(inventory.streams.map((s) => s.codecType)).toEqual(['video', 'audio']);
      expect(good.body).not.toContain(root);

      const bad = await get(urlFor('a-bad'));
      expect(bad.status).toBe(422);
      expect(JSON.parse(bad.body)).toEqual({ error: 'PROBE_FAILED' });
      expect(bad.body).not.toContain(root);

      fs.rmSync(badPath);
      const gone = await get(urlFor('a-bad'));
      expect(gone.status).toBe(404);
      expect(JSON.parse(gone.body)).toEqual({ error: 'FILE_UNAVAILABLE' });
    } finally {
      await server.close();
    }
  });
});
