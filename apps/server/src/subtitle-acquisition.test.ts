import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ProjectMetadata,
  SourceTranscript,
  StreamInventory,
  TranscriptStatus,
} from '@kator/contracts';
import { compareRationalTime, createRationalTime } from '@kator/core';
import { MockProviderAdapter } from './agent/mock-adapter.js';
import { SessionManager } from './agent/session-manager.js';
import {
  createDefaultServerConfig,
  sha256Hex,
  startLocalServer,
  type LocalServerHandle,
  type ProjectManager,
} from './index.js';
import { ProjectLibrary } from './project-library.js';
import { parseStreamInventory, probeStreamInventory } from './stream-inventory.js';
import {
  SubtitleAcquisitionError,
  TranscriptStore,
  acquireEmbeddedSubtitle,
  acquireExternalSubtitle,
  parseOffset,
  sourceKeyFor,
  transcriptStatus,
  type AcquisitionAsset,
} from './subtitle-acquisition.js';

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
  execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...args], { stdio: 'ignore' });
}

const ms = (value: number) => createRationalTime(String(value), 1000, 1);
const SHA = 'c'.repeat(64);
const asset = (locator = '/unused'): AcquisitionAsset => ({
  assetId: 'asset-01',
  sha256: SHA,
  locator,
});

async function refusal(run: Promise<unknown>): Promise<SubtitleAcquisitionError> {
  const error = await run.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(SubtitleAcquisitionError);
  return error as SubtitleAcquisitionError;
}

const SRT =
  '1\n00:00:01,234 --> 00:00:02,876\n别以为我什么都不知道\n\n2\n00:00:02,000 --> 00:00:04,000\noverlaps the first\n';
const VTT = 'WEBVTT\n\n00:01.500 --> 00:03.000\nHello <i>there</i>\n';
const ASS =
  '[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.50,0:00:03.00,Default,Alice,0,0,0,,សួស្តី\n';

describe('external subtitle files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-subs-'));
  const file = (name: string) => path.join(root, name);
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('acquires SRT, WebVTT and ASS with the file fingerprint and exact times', async () => {
    fs.writeFileSync(file('a.srt'), SRT);
    fs.writeFileSync(file('b.vtt'), VTT);
    fs.writeFileSync(file('c.ass'), ASS);
    const srt = await acquireExternalSubtitle({ asset: asset(), filePath: file('a.srt') });
    const vtt = await acquireExternalSubtitle({ asset: asset(), filePath: file('b.vtt') });
    const ass = await acquireExternalSubtitle({ asset: asset(), filePath: file('c.ass') });

    expect(srt.locator).toBe(file('a.srt'));
    expect(srt.transcript).toMatchObject({
      schemaVersion: 'kator.source-transcript.v1',
      supersedes: null,
      asset: { assetId: 'asset-01', sha256: SHA },
      language: { tag: null, basis: 'unknown' },
      timePrecision: { rateNumerator: 1000, rateDenominator: 1 },
    });
    expect(srt.transcript.origin).toMatchObject({
      kind: 'external-file',
      format: 'srt',
      offset: null,
      fileSha256: sha256Hex(fs.readFileSync(file('a.srt'))),
    });
    // Overlapping cues are kept, in source order, with stable ids.
    expect(srt.transcript.cues.map((c) => [c.cueId, c.ordinal, c.start, c.end, c.text])).toEqual([
      ['cue-00001', 1, ms(1234), ms(2876), '别以为我什么都不知道'],
      ['cue-00002', 2, ms(2000), ms(4000), 'overlaps the first'],
    ]);
    expect(vtt.transcript.cues[0]).toMatchObject({ text: 'Hello there', start: ms(1500) });
    expect(ass.transcript.timePrecision).toEqual({ rateNumerator: 100, rateDenominator: 1 });
    expect(ass.transcript.cues[0]).toMatchObject({ text: 'សួស្តី', speaker: 'Alice' });
    expect(new Set([srt, vtt, ass].map((r) => r.transcript.transcriptId)).size).toBe(3);
  });

  it('gives the same id and content hash for the same source, and new ones for any change', async () => {
    fs.writeFileSync(file('same.srt'), SRT);
    const first = await acquireExternalSubtitle({ asset: asset(), filePath: file('same.srt') });
    const again = await acquireExternalSubtitle({ asset: asset(), filePath: file('same.srt') });
    expect(again.transcript).toEqual(first.transcript);

    const shifted = await acquireExternalSubtitle({
      asset: asset(),
      filePath: file('same.srt'),
      offset: ms(500),
    });
    expect(shifted.transcript.transcriptId).not.toBe(first.transcript.transcriptId);
    expect(shifted.transcript.origin).toMatchObject({ offset: ms(500) });
    expect(shifted.transcript.cues[0]!.start).toEqual(ms(1734));
    // The original acquisition is not touched by the shifted one.
    expect(compareRationalTime(first.transcript.cues[0]!.start, ms(1234))).toBe(0);

    const otherAsset = await acquireExternalSubtitle({
      asset: { ...asset(), sha256: 'd'.repeat(64) },
      filePath: file('same.srt'),
    });
    expect(otherAsset.transcript.transcriptId).not.toBe(first.transcript.transcriptId);
    expect(otherAsset.transcript.contentHash).not.toBe(first.transcript.contentHash);
  });

  it('records a language only when the person gave one', async () => {
    fs.writeFileSync(file('lang.srt'), SRT);
    const given = await acquireExternalSubtitle({
      asset: asset(),
      filePath: file('lang.srt'),
      language: 'zh',
    });
    expect(given.transcript.language).toEqual({ tag: 'zh', basis: 'user' });
    const bad = await acquireExternalSubtitle({
      asset: asset(),
      filePath: file('lang.srt'),
      language: '<script>',
    });
    expect(bad.transcript.language).toEqual({ tag: null, basis: 'unknown' });
  });

  it('reads UTF-16 and refuses an encoding it would have to guess', async () => {
    fs.writeFileSync(
      file('u16.srt'),
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(SRT, 'utf16le')]),
    );
    const u16 = await acquireExternalSubtitle({ asset: asset(), filePath: file('u16.srt') });
    expect(u16.transcript.cues).toHaveLength(2);
    fs.writeFileSync(
      file('latin1.srt'),
      Buffer.from('1\n00:00:00,000 --> 00:00:01,000\ncaf\xe9\n', 'latin1'),
    );
    expect(
      (await refusal(acquireExternalSubtitle({ asset: asset(), filePath: file('latin1.srt') })))
        .code,
    ).toBe('SUBTITLE_ENCODING_UNSUPPORTED');
  });

  it('refuses unsupported, oversized, missing, empty and malformed files by code', async () => {
    const code = async (name: string) =>
      (await refusal(acquireExternalSubtitle({ asset: asset(), filePath: file(name) }))).code;
    fs.writeFileSync(file('x.sub'), SRT);
    fs.writeFileSync(file('x.sup'), SRT);
    expect(await code('x.sub')).toBe('SUBTITLE_FORMAT_UNSUPPORTED');
    expect(await code('x.sup')).toBe('SUBTITLE_FORMAT_UNSUPPORTED');
    expect(await code('missing.srt')).toBe('SUBTITLE_FILE_UNAVAILABLE');
    fs.mkdirSync(file('dir.srt'));
    expect(await code('dir.srt')).toBe('SUBTITLE_FILE_UNAVAILABLE');
    fs.writeFileSync(file('empty.srt'), '');
    expect(await code('empty.srt')).toBe('SUBTITLE_NO_CUES');
    fs.writeFileSync(file('plain.vtt'), '00:00.000 --> 00:01.000\nno header\n');
    expect(await code('plain.vtt')).toBe('SUBTITLE_FORMAT_INVALID');
    fs.writeFileSync(file('nostyles.ass'), '[Script Info]\nTitle: only\n');
    expect(await code('nostyles.ass')).toBe('SUBTITLE_FORMAT_INVALID');
    fs.writeFileSync(file('huge.srt'), Buffer.alloc(8 * 1024 * 1024 + 1, 0x41));
    expect(await code('huge.srt')).toBe('SUBTITLE_FILE_TOO_LARGE');
  });

  it('refuses a shift that would leave no cue, and rejects hostile offsets', async () => {
    fs.writeFileSync(file('shift.srt'), SRT);
    expect(
      (
        await refusal(
          acquireExternalSubtitle({
            asset: asset(),
            filePath: file('shift.srt'),
            offset: ms(-600_000),
          }),
        )
      ).code,
    ).toBe('SUBTITLE_NO_CUES');
    expect(parseOffset(undefined)).toBeNull();
    expect(parseOffset({ ticks: '-250', rateNumerator: 1000, rateDenominator: 1 })).toEqual(
      ms(-250),
    );
    for (const bad of [
      'x',
      5,
      [],
      { ticks: 5, rateNumerator: 1000, rateDenominator: 1 },
      { ticks: '1e9', rateNumerator: 1000, rateDenominator: 1 },
      { ticks: '1', rateNumerator: 0, rateDenominator: 1 },
      { ticks: '1', rateNumerator: 1000, rateDenominator: 0 },
      { ticks: '90000000', rateNumerator: 1000, rateDenominator: 1 }, // 25 hours
    ]) {
      expect(() => parseOffset(bad)).toThrow(SubtitleAcquisitionError);
    }
  });

  it('never changes the subtitle file', async () => {
    fs.writeFileSync(file('keep.ass'), ASS);
    const before = fs.statSync(file('keep.ass'));
    await acquireExternalSubtitle({ asset: asset(), filePath: file('keep.ass') });
    const after = fs.statSync(file('keep.ass'));
    expect(fs.readFileSync(file('keep.ass'), 'utf8')).toBe(ASS);
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });
});

describe('transcript store and staleness', () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

  function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-tstore-'));
    dirs.push(dir);
    return { dir, cacheDir: path.join(dir, 'cache') };
  }
  async function acquire(filePath: string, assetId = 'asset-01', sha256 = SHA) {
    const { transcript, locator } = await acquireExternalSubtitle({
      asset: { assetId, sha256, locator: '/unused' },
      filePath,
    });
    return { transcript, locator, sourceKey: sourceKeyFor(transcript.origin, locator) };
  }
  const assetsFor = (sha = SHA): ProjectMetadata['assets'] => [
    {
      assetId: 'asset-01',
      aliasPath: 'assets/x.mp4',
      locator: '/unused',
      sha256: sha,
      duration: createRationalTime('1', 1, 1),
      codec: 'h264',
      width: 1,
      height: 1,
      readOnly: true,
    },
  ];

  it('persists across a restart and ignores unreadable entries and bad ids', async () => {
    const { dir, cacheDir } = setup();
    fs.writeFileSync(path.join(dir, 'a.srt'), SRT);
    const stored = new TranscriptStore({ cacheDir }).put(await acquire(path.join(dir, 'a.srt')));
    const reopened = new TranscriptStore({ cacheDir });
    expect(reopened.get(stored.transcript.transcriptId)?.transcript).toEqual(stored.transcript);
    expect(reopened.list()).toHaveLength(1);
    fs.writeFileSync(path.join(cacheDir, 'tr-' + 'f'.repeat(32) + '.json'), '{broken');
    expect(new TranscriptStore({ cacheDir }).list()).toHaveLength(1);
    expect(reopened.get('../../etc/passwd')).toBeNull();
    expect(fs.readdirSync(cacheDir).some((n) => n.endsWith('.tmp'))).toBe(false);
  });

  it('keeps a pinned transcript through cache cleanup and a restart, with its source file gone', async () => {
    const { dir, cacheDir } = setup();
    const pinnedDir = path.join(dir, 'review', 'acquired');
    fs.writeFileSync(path.join(dir, 'a.srt'), SRT);
    fs.writeFileSync(path.join(dir, 'b.srt'), SRT.replace('overlaps', 'a different'));
    const store = new TranscriptStore({ cacheDir, pinnedDir });
    const kept = store.put(await acquire(path.join(dir, 'a.srt')));
    const unpinned = store.put(await acquire(path.join(dir, 'b.srt')));
    expect(store.pin(kept.transcript.transcriptId)).toBe(true);
    // Pinning twice is harmless, and an unknown id cannot be pinned.
    expect(store.pin(kept.transcript.transcriptId)).toBe(true);
    expect(store.pin('tr-' + '0'.repeat(32))).toBe(false);
    expect(fs.readdirSync(pinnedDir)).toEqual([`${kept.transcript.transcriptId}.json`]);

    // Cache cleanup empties everything derived; the subtitle file is gone as well.
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.rmSync(path.join(dir, 'a.srt'));

    // A restart: a new store, no memory.
    const restarted = new TranscriptStore({ cacheDir, pinnedDir });
    expect(restarted.get(kept.transcript.transcriptId)).toEqual(kept);
    expect(restarted.list().map((item) => item.transcript.transcriptId)).toEqual([
      kept.transcript.transcriptId,
    ]);
    // It stays readable but is honestly reported as no longer matching its source.
    expect(transcriptStatus(restarted.get(kept.transcript.transcriptId)!, assetsFor())).toBe(
      'source-file-missing',
    );
    // What nobody reviewed is rebuildable, so cleanup may remove it.
    expect(restarted.get(unpinned.transcript.transcriptId)).toBeNull();
    expect(fs.readdirSync(pinnedDir).some((name) => name.endsWith('.tmp'))).toBe(false);
  });

  it('cannot pin without a durable directory', async () => {
    const { dir, cacheDir } = setup();
    fs.writeFileSync(path.join(dir, 'a.srt'), SRT);
    const store = new TranscriptStore({ cacheDir });
    const stored = store.put(await acquire(path.join(dir, 'a.srt')));
    expect(store.pin(stored.transcript.transcriptId)).toBe(false);
  });

  it('keeps entries in memory only when no directory is allowed', async () => {
    const { dir } = setup();
    fs.writeFileSync(path.join(dir, 'a.srt'), SRT);
    const store = new TranscriptStore({ cacheDir: null });
    const stored = store.put(await acquire(path.join(dir, 'a.srt')));
    expect(store.get(stored.transcript.transcriptId)).not.toBeNull();
    expect(fs.readdirSync(dir)).toEqual(['a.srt']);
  });

  it('marks only the replaced file stale, and links the new transcript to the old one', async () => {
    const { dir, cacheDir } = setup();
    const store = new TranscriptStore({ cacheDir });
    fs.writeFileSync(path.join(dir, 'ep1.srt'), SRT);
    fs.writeFileSync(path.join(dir, 'ep2.srt'), VTT.replace('WEBVTT', 'WEBVTT'));
    const ep2Path = path.join(dir, 'ep2.vtt');
    fs.renameSync(path.join(dir, 'ep2.srt'), ep2Path);
    const first = store.put(await acquire(path.join(dir, 'ep1.srt')));
    const other = store.put(await acquire(ep2Path));
    expect(transcriptStatus(first, assetsFor())).toBe('current');

    // Replace the first file's bytes.
    fs.writeFileSync(
      path.join(dir, 'ep1.srt'),
      SRT.replace('overlaps the first', 'a corrected line'),
    );
    expect(transcriptStatus(first, assetsFor())).toBe('source-file-changed');
    expect(transcriptStatus(other, assetsFor())).toBe('current');
    // The acquired content itself is untouched.
    expect(store.get(first.transcript.transcriptId)?.transcript.cues[1]!.text).toBe(
      'overlaps the first',
    );

    const second = store.put(await acquire(path.join(dir, 'ep1.srt')));
    expect(second.transcript.transcriptId).not.toBe(first.transcript.transcriptId);
    expect(second.transcript.supersedes).toBe(first.transcript.transcriptId);
    expect(transcriptStatus(second, assetsFor())).toBe('current');
    // The unrelated transcript never became linked to anything.
    expect(store.get(other.transcript.transcriptId)?.transcript.supersedes).toBeNull();
    // Acquiring the same bytes again does not create a self-link.
    expect(store.put(await acquire(path.join(dir, 'ep1.srt'))).transcript.supersedes).toBe(
      first.transcript.transcriptId,
    );
  });

  it('reports a changed or removed asset and a missing file', async () => {
    const { dir } = setup();
    fs.writeFileSync(path.join(dir, 'a.srt'), SRT);
    const stored = new TranscriptStore({ cacheDir: null }).put(
      await acquire(path.join(dir, 'a.srt')),
    );
    const status = (assets: ProjectMetadata['assets']): TranscriptStatus =>
      transcriptStatus(stored, assets);
    expect(status(assetsFor('e'.repeat(64)))).toBe('asset-changed');
    expect(status([])).toBe('asset-missing');
    fs.rmSync(path.join(dir, 'a.srt'));
    expect(status(assetsFor())).toBe('source-file-missing');
  });
});

describe.skipIf(!hasFfmpeg())('embedded subtitle streams', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-embedded-'));
  const file = (name: string) => path.join(root, name);
  let mkvInventory: StreamInventory;
  let mp4Inventory: StreamInventory;
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  beforeAll(async () => {
    fs.writeFileSync(file('zh.srt'), SRT);
    fs.writeFileSync(file('c.ass'), ASS);
    const picture = ['-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=10:duration=5'];
    ffmpeg([
      ...picture,
      '-i',
      file('zh.srt'),
      '-i',
      file('c.ass'),
      '-map',
      '0:v',
      '-map',
      '1:s',
      '-map',
      '2:s',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:s:0',
      'srt',
      '-c:s:1',
      'ass',
      '-metadata:s:s:0',
      'language=zho',
      file('multi.mkv'),
    ]);
    ffmpeg([
      ...picture,
      '-i',
      file('zh.srt'),
      '-map',
      '0:v',
      '-map',
      '1:s',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:s',
      'mov_text',
      file('movtext.mp4'),
    ]);
    mkvInventory = await probeStreamInventory(file('multi.mkv'), SHA);
    mp4Inventory = await probeStreamInventory(file('movtext.mp4'), SHA);
  });

  it('extracts an SRT track exactly, with its language tag, and leaves no temp files', async () => {
    const tempRoot = fs.mkdtempSync(path.join(root, 'tmp-'));
    const { transcript } = await acquireEmbeddedSubtitle({
      asset: asset(file('multi.mkv')),
      inventory: mkvInventory,
      streamIndex: 1,
      tempRoot,
    });
    expect(transcript.origin).toMatchObject({
      kind: 'embedded',
      streamIndex: 1,
      codecName: 'subrip',
      extractor: 'ffmpeg',
    });
    expect((transcript.origin as { extractorVersion: string | null }).extractorVersion).toMatch(
      /^\S+$/,
    );
    expect(transcript.language).toEqual({ tag: 'zho', basis: 'container-tag' });
    expect(transcript.cues.map((c) => c.text)).toEqual([
      '别以为我什么都不知道',
      'overlaps the first',
    ]);
    expect(transcript.cues[0]!.start).toEqual(ms(1234));
    expect(transcript.cues[0]!.end).toEqual(ms(2876));
    expect(transcript.timePrecision).toEqual({ rateNumerator: 1000, rateDenominator: 1 });
    expect(fs.readdirSync(tempRoot)).toEqual([]);
  });

  it('extracts an ASS track and an MP4 text track, dropping styling', async () => {
    const ass = await acquireEmbeddedSubtitle({
      asset: asset(file('multi.mkv')),
      inventory: mkvInventory,
      streamIndex: 2,
    });
    expect(ass.transcript.cues[0]).toMatchObject({ text: 'សួស្តី', start: ms(1500), end: ms(3000) });
    expect(ass.transcript.origin).toMatchObject({ codecName: 'ass' });
    const mov = await acquireEmbeddedSubtitle({
      asset: asset(file('movtext.mp4')),
      inventory: mp4Inventory,
      streamIndex: 1,
    });
    expect(mov.transcript.origin).toMatchObject({ codecName: 'mov_text' });
    expect(mov.transcript.cues.length).toBeGreaterThanOrEqual(1);
    expect(mov.transcript.cues[0]!.text).toBe('别以为我什么都不知道');
  });

  it('is deterministic for the same stream', async () => {
    const run = () =>
      acquireEmbeddedSubtitle({
        asset: asset(file('multi.mkv')),
        inventory: mkvInventory,
        streamIndex: 1,
      });
    expect((await run()).transcript).toEqual((await run()).transcript);
  });

  it('refuses a stream that is missing, not a subtitle, or not text', async () => {
    const code = async (inventory: StreamInventory, streamIndex: number) =>
      refusal(acquireEmbeddedSubtitle({ asset: asset(file('multi.mkv')), inventory, streamIndex }));
    expect((await code(mkvInventory, 99)).code).toBe('SUBTITLE_STREAM_NOT_FOUND');
    expect((await code(mkvInventory, 0)).code).toBe('SUBTITLE_STREAM_NOT_FOUND'); // the picture
    for (const codec of ['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub', 'eia_608']) {
      const inventory = parseStreamInventory(
        { streams: [{ index: 3, codec_type: 'subtitle', codec_name: codec }] },
        { assetSha256: SHA, sourceSizeBytes: 1 },
      );
      const error = await code(inventory, 3);
      expect(error.code).toBe('SUBTITLE_STREAM_UNSUPPORTED');
      expect(error.codecName).toBe(codec);
      expect(error.message).toBe('SUBTITLE_STREAM_UNSUPPORTED');
    }
  });

  it('reports a vanished original, a cancelled job and a broken file by code, without temp files', async () => {
    const tempRoot = fs.mkdtempSync(path.join(root, 'tmp-'));
    expect(
      (
        await refusal(
          acquireEmbeddedSubtitle({
            asset: asset(file('gone.mkv')),
            inventory: mkvInventory,
            streamIndex: 1,
            tempRoot,
          }),
        )
      ).code,
    ).toBe('SUBTITLE_FILE_UNAVAILABLE');

    const controller = new AbortController();
    controller.abort();
    expect(
      (
        await refusal(
          acquireEmbeddedSubtitle({
            asset: asset(file('multi.mkv')),
            inventory: mkvInventory,
            streamIndex: 1,
            signal: controller.signal,
            tempRoot,
          }),
        )
      ).code,
    ).toBe('SUBTITLE_EXTRACTION_FAILED');

    fs.writeFileSync(file('broken.mkv'), Buffer.from('not a container\n'.repeat(100)));
    expect(
      (
        await refusal(
          acquireEmbeddedSubtitle({
            asset: asset(file('broken.mkv')),
            inventory: mkvInventory,
            streamIndex: 1,
            tempRoot,
          }),
        )
      ).code,
    ).toBe('SUBTITLE_EXTRACTION_FAILED');
    expect(fs.readdirSync(tempRoot)).toEqual([]);
  });

  it('does not change the original', async () => {
    const before = sha256Hex(fs.readFileSync(file('multi.mkv')));
    await acquireEmbeddedSubtitle({
      asset: asset(file('multi.mkv')),
      inventory: mkvInventory,
      streamIndex: 1,
    });
    expect(sha256Hex(fs.readFileSync(file('multi.mkv')))).toBe(before);
  });
});

describe.skipIf(!hasFfmpeg())('transcript routes', () => {
  const TOKEN = 'test-token-for-transcripts-0123456789abcdef0123';
  let root: string;
  let handle: LocalServerHandle;
  let base: string;

  async function api<T>(route: string, body?: unknown, auth = true) {
    const response = await fetch(`${handle.url}${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(auth ? { authorization: `Bearer ${TOKEN}` } : {}),
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as T };
  }

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kator-troutes-')));
    fs.mkdirSync(path.join(root, 'media'));
    fs.writeFileSync(path.join(root, 'media', 'cues.srt'), SRT);
    fs.writeFileSync(path.join(root, 'media', 'cues.vtt'), VTT);
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=64x36:rate=10:duration=5',
      '-i',
      path.join(root, 'media', 'cues.srt'),
      '-map',
      '0:v',
      '-map',
      '1:s',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:s',
      'mov_text',
      '-metadata:s:s:0',
      'language=zho',
      path.join(root, 'media', 'drama.mp4'),
    ]);
    const library = new ProjectLibrary({
      stateDir: path.join(root, 'state'),
      projectsDir: path.join(root, 'projects'),
      roots: [root],
    });
    handle = await startLocalServer(createDefaultServerConfig(0, TOKEN), undefined, {
      library,
      createSessionManager: (manager: ProjectManager) =>
        new SessionManager(manager, { adapters: [new MockProviderAdapter()] }),
    });
    const created = await api<{ projectId: string }>('/api/library/create', {
      name: 'Transcripts',
      width: 540,
      height: 960,
    });
    base = `/api/projects/${created.body.projectId}`;
    const imported = await api<{ importedIds: string[] }>(`${base}/media`, {
      requestId: 'import-1',
      baseRevision: 'rev-0001',
      paths: [path.join(root, 'media', 'drama.mp4')],
    });
    expect(imported.body.importedIds).toEqual(['asset-01']);
  });

  afterAll(async () => {
    await handle.close();
    handle.currentRuntime()?.projectManager.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('requires the capability token', async () => {
    expect((await api(`${base}/transcripts`, undefined, false)).status).toBe(401);
    expect(
      (
        await api(
          `${base}/transcripts`,
          { assetId: 'asset-01', source: { kind: 'embedded', streamIndex: 1 } },
          false,
        )
      ).status,
    ).toBe(401);
  });

  it('acquires an embedded track and an external file, then lists and reads them', async () => {
    const embedded = await api<{ transcript: SourceTranscript; status: string }>(
      `${base}/transcripts`,
      {
        assetId: 'asset-01',
        source: { kind: 'embedded', streamIndex: 1 },
      },
    );
    expect(embedded.status).toBe(200);
    expect(embedded.body.status).toBe('current');
    expect(embedded.body.transcript.language).toEqual({ tag: 'zho', basis: 'container-tag' });
    expect(embedded.body.transcript.cues[0]!.text).toBe('别以为我什么都不知道');

    const external = await api<{ transcript: SourceTranscript }>(`${base}/transcripts`, {
      assetId: 'asset-01',
      source: {
        kind: 'external-file',
        path: path.join(root, 'media', 'cues.vtt'),
        offset: { ticks: '250', rateNumerator: 1000, rateDenominator: 1 },
        language: 'en',
      },
    });
    expect(external.status).toBe(200);
    expect(external.body.transcript.cues[0]!.start).toEqual(ms(1750));
    expect(external.body.transcript.language).toEqual({ tag: 'en', basis: 'user' });

    const list = await api<{
      transcripts: {
        transcriptId: string;
        status: string;
        origin: { kind: string; sourceName?: string };
      }[];
    }>(`${base}/transcripts`);
    expect(list.body.transcripts).toHaveLength(2);
    expect(list.body.transcripts.every((t) => t.status === 'current')).toBe(true);
    const named = list.body.transcripts.find((t) => t.origin.kind === 'external-file');
    expect(named?.origin.sourceName).toBe('cues.vtt');
    expect(JSON.stringify(list.body)).not.toContain(root);

    const one = await api<{ transcript: SourceTranscript; status: string }>(
      `${base}/transcripts/${external.body.transcript.transcriptId}`,
    );
    expect(one.body.transcript).toEqual(external.body.transcript);
    expect((await api(`${base}/transcripts/tr-${'0'.repeat(32)}`)).status).toBe(404);
  });

  it('lists an asset’s subtitle tracks, by index and without free text', async () => {
    const sources = await api<{
      streams: { index: number; codecName: string; language: string; supported: boolean }[];
    }>(`${base}/transcripts/sources?assetId=asset-01`);
    expect(sources.status).toBe(200);
    expect(sources.body.streams).toEqual([
      {
        index: 1,
        codecName: 'mov_text',
        language: 'zho',
        supported: true,
        class: 'textual',
        default: true,
        forced: false,
      },
    ]);
    expect((await api(`${base}/transcripts/sources?assetId=nope`)).status).toBe(404);
    expect(
      (await api(`${base}/transcripts/sources?assetId=asset-01`, undefined, false)).status,
    ).toBe(401);
  });

  it('browses subtitle files in the same authorized folders, and only those', async () => {
    const media = await api<{ entries: { name: string; type: string; kind?: string }[] }>(
      `/api/library/files?dir=${encodeURIComponent(path.join(root, 'media'))}`,
    );
    expect(media.body.entries.map((entry) => entry.name)).toEqual(['drama.mp4']);
    const subtitles = await api<{ entries: { name: string; type: string; kind?: string }[] }>(
      `/api/library/files?files=subtitle&dir=${encodeURIComponent(path.join(root, 'media'))}`,
    );
    expect(subtitles.body.entries.map((entry) => [entry.name, entry.type, entry.kind])).toEqual([
      ['cues.srt', 'media', 'subtitle'],
      ['cues.vtt', 'media', 'subtitle'],
    ]);
    // The same containment rules apply as for media.
    expect(
      (await api(`/api/library/files?files=subtitle&dir=${encodeURIComponent(os.tmpdir())}`))
        .status,
    ).toBe(403);
  });

  it('reports a replaced file as stale in the list', async () => {
    const target = path.join(root, 'media', 'replace.srt');
    fs.writeFileSync(target, SRT);
    const first = await api<{ transcript: SourceTranscript }>(`${base}/transcripts`, {
      assetId: 'asset-01',
      source: { kind: 'external-file', path: target },
    });
    fs.writeFileSync(target, SRT.replace('overlaps the first', 'corrected'));
    const stale = await api<{ transcripts: { transcriptId: string; status: string }[] }>(
      `${base}/transcripts`,
    );
    expect(
      stale.body.transcripts.find((t) => t.transcriptId === first.body.transcript.transcriptId)
        ?.status,
    ).toBe('source-file-changed');
    expect(
      stale.body.transcripts.filter((t) => t.status === 'current').length,
    ).toBeGreaterThanOrEqual(2);
    const second = await api<{ transcript: SourceTranscript }>(`${base}/transcripts`, {
      assetId: 'asset-01',
      source: { kind: 'external-file', path: target },
    });
    expect(second.body.transcript.supersedes).toBe(first.body.transcript.transcriptId);
  });

  it('refuses by closed code', async () => {
    const post = (source: unknown, assetId = 'asset-01') =>
      api<{ error: string; codecName?: string }>(`${base}/transcripts`, { assetId, source });
    expect((await post({ kind: 'embedded', streamIndex: 1 }, 'nope')).body.error).toBe(
      'ASSET_NOT_FOUND',
    );
    expect((await post({ kind: 'embedded', streamIndex: 0 })).body.error).toBe(
      'SUBTITLE_STREAM_NOT_FOUND',
    );
    expect((await post({ kind: 'embedded', streamIndex: 99 })).status).toBe(404);
    expect((await post({ kind: 'mystery' })).status).toBe(400);
    expect(
      (await post({ kind: 'external-file', path: path.join(root, 'media', 'nope.srt') })).status,
    ).toBe(404);
    // Outside the folders Kator may browse.
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-outside-'));
    fs.writeFileSync(path.join(outside, 'x.srt'), SRT);
    try {
      const refused = await post({ kind: 'external-file', path: path.join(outside, 'x.srt') });
      expect(refused.status).toBe(403);
      expect(JSON.stringify(refused.body)).not.toContain(outside);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
    const badOffset = await post({
      kind: 'external-file',
      path: path.join(root, 'media', 'cues.srt'),
      offset: { ticks: 'soon', rateNumerator: 1000, rateDenominator: 1 },
    });
    expect(badOffset.status).toBe(400);
    expect(badOffset.body.error).toBe('SUBTITLE_OFFSET_INVALID');
    expect((await post({ kind: 'external-file', path: 'relative/cues.srt' })).status).toBe(403);
  });
});
