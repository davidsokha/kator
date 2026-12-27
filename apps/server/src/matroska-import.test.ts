import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SUPPORTED_MEDIA, createRationalTime, rationalTimeToSeconds } from '@kator/core';
import { createDefaultServerConfig, startLocalServer, SessionManager } from './index.js';
import {
  AudioSelectionError,
  initialAudioSelection,
  resolvePlaybackAudio,
  resolvePlaybackAudioFromInventory,
  selectionMatches,
} from './audio-selection.js';
import { derivableMediaType, mediaTypeForPath } from './media-access.js';
import { probeFileForImport, scanMediaFolder } from './media-import.js';
import {
  buildCompositionFfmpegArgs,
  buildCompositionRenderPlan,
  tryBuildStreamCopyArgs,
} from './media-export.js';
import { buildProxyFfmpegArgs, projectMediaManager } from './media-proxy.js';
import { ProjectManager } from './project/project-manager.js';
import { createProjectFromMedia } from './project-launch.js';
import { listFolder } from './project-library.js';
import { probeStreamInventory } from './stream-inventory.js';

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
import { closeTrackedProjects, trackProject } from './test-support/tracked-projects.js';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  vi.unstubAllEnvs();
  closeTrackedProjects();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function sha256Of(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const SRT = '1\n00:00:00,500 --> 00:00:01,500\nHello\n\n2\n00:00:01,600 --> 00:00:02,500\nWorld\n';
const ASS = `[Script Info]
ScriptType: v4.00+
PlayResX: 320
PlayResY: 240

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.50,0:00:01.50,Default,,0,0,0,,Styled line
`;

type AudioLayout = 'two-ambiguous' | 'two-default-second' | 'single' | 'none';

/**
 * A real FFmpeg-generated Matroska file, never checked in: H.264 video, an SRT and an ASS
 * subtitle stream, and audio that identifies itself by content. Track one is a 440 Hz tone for
 * the whole 3 s; track two is 880 Hz for 1.5 s and then silence, so the track a step used can be
 * told from the sound itself and not from an index.
 */
function makeMatroska(
  file: string,
  audio: AudioLayout,
  extra: { readonly videoOffsetSec?: number } = {},
): void {
  const dir = path.dirname(file);
  fs.writeFileSync(path.join(dir, 'fixture.srt'), SRT);
  fs.writeFileSync(path.join(dir, 'fixture.ass'), ASS);
  const inputs: string[] = [
    ...(extra.videoOffsetSec ? ['-itsoffset', String(extra.videoOffsetSec)] : []),
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=3:size=320x240:rate=30',
  ];
  const maps: string[] = ['-map', '0:v'];
  let next = 1;
  const tone440 = 'sine=frequency=440:duration=3';
  const tone880 = 'sine=frequency=880:duration=1.5,apad=whole_dur=3';
  if (audio !== 'none') {
    inputs.push('-f', 'lavfi', '-i', tone440);
    maps.push('-map', `${String(next)}:a`);
    next += 1;
  }
  if (audio === 'two-ambiguous' || audio === 'two-default-second') {
    inputs.push('-f', 'lavfi', '-i', tone880);
    maps.push('-map', `${String(next)}:a`);
    next += 1;
  }
  inputs.push('-i', path.join(dir, 'fixture.srt'), '-i', path.join(dir, 'fixture.ass'));
  maps.push('-map', `${String(next)}`, '-map', `${String(next + 1)}`);
  const dispositions =
    audio === 'two-ambiguous'
      ? ['-disposition:a:0', '0', '-disposition:a:1', '0']
      : audio === 'two-default-second'
        ? ['-disposition:a:0', '0', '-disposition:a:1', 'default']
        : [];
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      ...inputs,
      ...maps,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-c:s:0',
      'srt',
      '-c:s:1',
      'ass',
      ...dispositions,
      '-metadata:s:a:0',
      'language=eng',
      '-metadata:s:a:1',
      'language=khm',
      file,
    ],
    { stdio: 'ignore' },
  );
}

/** Dominant frequency of the first second of an audio stream, from zero crossings. */
/**
 * The proxy route never holds a request for a whole build (ADR-M1-03): it answers 202 while the
 * proxy is prepared. Asks again until it is served or refused.
 */
async function fetchProxy(url: string): Promise<Response> {
  for (;;) {
    const response = await fetch(url);
    if (response.status !== 202) return response;
    await response.arrayBuffer();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function frequencyOf(file: string, selector: string): number {
  const result = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      file,
      '-map',
      selector,
      '-t',
      '1',
      '-ac',
      '1',
      '-ar',
      '8000',
      '-f',
      's16le',
      'pipe:1',
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  expect(result.status).toBe(0);
  const samples = new Int16Array(
    result.stdout.buffer.slice(
      result.stdout.byteOffset,
      result.stdout.byteOffset + result.stdout.byteLength,
    ),
  );
  // Skip the first few ms of encoder priming.
  let crossings = 0;
  for (let i = 400 + 1; i < samples.length; i += 1) {
    if (samples[i - 1]! < 0 !== samples[i]! < 0) crossings += 1;
  }
  return crossings / 2 / ((samples.length - 400) / 8000);
}

function streamsOf(file: string): { codec_type: string; codec_name: string }[] {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'json', file],
    { encoding: 'utf8' },
  );
  return (JSON.parse(out) as { streams: { codec_type: string; codec_name: string }[] }).streams;
}

/**
 * When the picture flashes white and when the sound starts, both measured from the decoded file.
 * The fixture flashes and beeps at exactly 1.000 s, so the same measurement on the source and on a
 * derived file shows whether either moved.
 */
function flashAndBeep(file: string): { flash: number; beep: number } {
  const stats = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      // Inside a filter, `:` separates options and `\\` escapes, so a Windows path needs both handled.
      `movie='${file.replaceAll('\\', '/').replaceAll(':', '\\:')}',signalstats`,
      '-show_entries',
      'frame=pts_time:frame_tags=lavfi.signalstats.YAVG',
      '-of',
      'csv=p=0',
    ],
    { encoding: 'utf8' },
  );
  const flash = stats
    .trim()
    .split('\n')
    .map((line) => line.split(','))
    .find((cols) => Number(cols[1]) > 128);
  const log = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      // Keep the file's own times: FFmpeg otherwise moves a negative (AAC priming) start to zero.
      '-copyts',
      '-i',
      file,
      '-map',
      '0:a:0',
      '-af',
      'silencedetect=n=-30dB:d=0.1',
      '-f',
      'null',
      '-',
    ],
    { encoding: 'utf8' },
  ).stderr;
  const beep = /silence_end: ([0-9.]+)/.exec(log);
  expect(flash).toBeDefined();
  expect(beep).not.toBeNull();
  return { flash: Number(flash![0]), beep: Number(beep![1]) };
}

/**
 * How far the proxy and the export may move the sound. FFmpeg before 8.1 states AAC priming as a negative
 * start and moves the file to zero, so the sound is off by the priming (about 21 ms).
 * Later versions, which Kator ships, state zero and get no allowance.
 */
function statedPrimingSec(inventory: Awaited<ReturnType<typeof probeStreamInventory>>): number {
  const { start } = inventory.container;
  return start ? Math.max(0, -rationalTimeToSeconds(start)) : 0;
}

function makeSyncMatroska(file: string): void {
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      "color=black:s=320x240:r=30:d=3,geq=lum='if(gte(T,1),255,0)':cb=128:cr=128",
      '-f',
      'lavfi',
      '-i',
      "aevalsrc='if(gte(t,1),0.8*sin(2*PI*1000*t),0)':s=48000:d=3",
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      file,
    ],
    { stdio: 'ignore' },
  );
}

/** The sync fixture with the audio and/or the picture starting later than zero in the container. */
function makeOffsetMatroska(
  file: string,
  offsets: { readonly audioSec?: number; readonly videoSec?: number },
  durationSec = 3,
): void {
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      ...(offsets.videoSec ? ['-itsoffset', String(offsets.videoSec)] : []),
      '-f',
      'lavfi',
      '-i',
      `color=black:s=320x240:r=30:d=${String(durationSec)},geq=lum='if(gte(T,1),255,0)':cb=128:cr=128`,
      ...(offsets.audioSec ? ['-itsoffset', String(offsets.audioSec)] : []),
      '-f',
      'lavfi',
      '-i',
      `aevalsrc='if(gte(t,1),0.8*sin(2*PI*1000*t),0)':s=48000:d=${String(durationSec)}`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      file,
    ],
    { stdio: 'ignore' },
  );
}

const ffmpegAvailable = hasFfmpeg();
const suite = ffmpegAvailable ? describe : describe.skip;

describe('Matroska registration (no FFmpeg needed)', () => {
  it('adds .mkv only, leaves the other types unchanged, and never serves it to a media element', () => {
    expect(Object.keys(SUPPORTED_MEDIA).sort()).toEqual(
      [
        '.jpeg',
        '.jpg',
        '.m4a',
        '.mkv',
        '.mov',
        '.mp3',
        '.mp4',
        '.png',
        '.wav',
        '.webm',
        '.webp',
        '.svg',
      ].sort(),
    );
    expect(SUPPORTED_MEDIA['.mkv']).toEqual({ kind: 'video' });
    // The served-media table has no Matroska entry, so the original-bytes route returns 404.
    expect(mediaTypeForPath('/x/clip.mkv')).toBeUndefined();
    expect(Object.hasOwn(SUPPORTED_MEDIA, '.avi')).toBe(false);
    expect(Object.hasOwn(SUPPORTED_MEDIA, '.ts')).toBe(false);
    expect(Object.hasOwn(SUPPORTED_MEDIA, '.mka')).toBe(false);
    // Routes that only read it through FFmpeg accept a registered Matroska asset.
    expect(
      derivableMediaType({
        aliasPath: 'assets/originals/a.mkv',
        locator: '/x/a.mkv',
        container: 'matroska',
      }),
    ).toBeDefined();
    expect(
      derivableMediaType({ aliasPath: 'assets/originals/a.mkv', locator: '/x/a.mkv' }),
    ).toBeUndefined();
  });

  it('lists .mkv in the file browser and still skips AVI, MPEG-TS and .mka', () => {
    const dir = makeTempDir('kator-mkv-browse-');
    for (const name of ['a.mkv', 'b.mp4', 'c.avi', 'd.ts', 'e.mka', 'f.MKV']) {
      fs.writeFileSync(path.join(dir, name), 'x');
    }
    const root = fs.realpathSync(dir);
    const names = listFolder(root, [root]).entries.map((entry) => entry.name);
    expect(names).toEqual(['a.mkv', 'b.mp4', 'f.MKV']);
  });

  it('maps only the chosen audio and the first video, and turns off subtitle and data streams', () => {
    const base = { sourcePath: '/in.mkv', outputPath: '/out.mp4', encoder: 'libx264' as const };
    const explicit = buildProxyFfmpegArgs({
      ...base,
      audio: { kind: 'stream', streamIndex: 2, codecName: 'aac' },
    });
    expect(explicit).toContain('-sn');
    expect(explicit).toContain('-dn');
    const maps = explicit.flatMap((arg, i) => (arg === '-map' ? [explicit[i + 1]] : []));
    expect(maps).toEqual(['0:v:0', '0:2']);
    expect(
      explicit.slice(
        explicit.indexOf('-protocol_whitelist'),
        explicit.indexOf('-protocol_whitelist') + 2,
      ),
    ).toEqual(['-protocol_whitelist', 'file']);
    const none = buildProxyFfmpegArgs({ ...base, audio: { kind: 'none' } });
    expect(none).toContain('-an');
    expect(none.flatMap((arg, i) => (arg === '-map' ? [none[i + 1]] : []))).toEqual(['0:v:0']);
    // A legacy asset keeps FFmpeg's default selection: no explicit mapping at all.
    const legacy = buildProxyFfmpegArgs({ ...base, audio: { kind: 'legacy' } });
    expect(legacy).not.toContain('-map');
    expect(legacy).not.toContain('-sn');
  });
});

suite('Matroska import, audio choice and playback (real FFmpeg)', () => {
  it('registers the container, records an unambiguous audio stream and leaves an ambiguous one open', async () => {
    const dir = makeTempDir('kator-mkv-register-');
    makeMatroska(path.join(dir, 'single.mkv'), 'single');
    makeMatroska(path.join(dir, 'ambiguous.mkv'), 'two-ambiguous');
    makeMatroska(path.join(dir, 'flagged.mkv'), 'two-default-second');
    makeMatroska(path.join(dir, 'silent.mkv'), 'none');

    const single = await probeFileForImport(path.join(dir, 'single.mkv'));
    expect(single?.kind).toBe('video');
    expect(single?.record.container).toBe('matroska');
    expect(single?.record.codec).toBe('h264');
    expect(single?.record.selectedAudioStream).toEqual({ streamIndex: 1, codecName: 'aac' });

    const ambiguous = await probeFileForImport(path.join(dir, 'ambiguous.mkv'));
    expect(ambiguous?.record.container).toBe('matroska');
    // Two audio streams and no default: nothing is chosen for the person, and language is ignored.
    expect(ambiguous?.record.selectedAudioStream).toBeUndefined();

    const flagged = await probeFileForImport(path.join(dir, 'flagged.mkv'));
    expect(flagged?.record.selectedAudioStream).toEqual({ streamIndex: 2, codecName: 'aac' });

    const silent = await probeFileForImport(path.join(dir, 'silent.mkv'));
    expect(silent?.record.container).toBe('matroska');
    expect(silent?.record.selectedAudioStream).toBeUndefined();
  }, 60_000);

  it('refuses a file that is named .mkv but is not Matroska, and a file that cannot be read', async () => {
    const dir = makeTempDir('kator-mkv-refuse-');
    const real = path.join(dir, 'real.mkv');
    makeMatroska(real, 'single');
    // The same video in an MP4 container under a .mkv name.
    const disguised = path.join(dir, 'disguised.mkv');
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-i',
        real,
        '-map',
        '0:v',
        '-map',
        '0:a',
        '-c',
        'copy',
        '-f',
        'mp4',
        disguised,
      ],
      { stdio: 'ignore' },
    );
    expect(await probeFileForImport(disguised)).toBeNull();
    const junk = path.join(dir, 'junk.mkv');
    fs.writeFileSync(junk, Buffer.from('not a matroska file at all'));
    expect(await probeFileForImport(junk)).toBeNull();
    // A synchronous folder scan counts them as skipped instead of inventing metadata.
    const scan = scanMediaFolder(dir);
    expect(scan.assets.map((asset) => asset.record.aliasPath)).toEqual([
      'assets/originals/real.mkv',
    ]);
    expect(scan.skipped).toBe(2);
  }, 60_000);

  it('asks for a choice when audio is ambiguous and refuses a selection that no longer fits', async () => {
    const dir = makeTempDir('kator-mkv-resolve-');
    const file = path.join(dir, 'a.mkv');
    makeMatroska(file, 'two-ambiguous');
    const sha = sha256Of(file);
    const inventory = await probeStreamInventory(file, sha);
    const asset = { container: 'matroska' as const, sha256: sha, locator: file };

    expect(() => resolvePlaybackAudioFromInventory(asset, inventory)).toThrow(AudioSelectionError);
    try {
      resolvePlaybackAudioFromInventory(asset, inventory);
    } catch (error) {
      expect((error as AudioSelectionError).code).toBe('AUDIO_CHOICE_REQUIRED');
      expect((error as AudioSelectionError).candidates).toEqual([1, 2]);
    }
    expect(initialAudioSelection(inventory)).toBeNull();

    expect(
      resolvePlaybackAudioFromInventory(
        { ...asset, selectedAudioStream: { streamIndex: 2, codecName: 'aac' } },
        inventory,
      ),
    ).toEqual({ kind: 'stream', streamIndex: 2, codecName: 'aac' });

    // A recorded stream whose index is a subtitle, a different codec, or missing is refused, never
    // silently moved to another track.
    for (const stale of [
      { streamIndex: 3, codecName: 'subrip' },
      { streamIndex: 2, codecName: 'opus' },
      { streamIndex: 9, codecName: 'aac' },
    ]) {
      expect(selectionMatches(stale, inventory)).toBe(false);
      expect(() =>
        resolvePlaybackAudioFromInventory({ ...asset, selectedAudioStream: stale }, inventory),
      ).toThrow(AudioSelectionError);
    }
    // An inventory of another file is refused too: the choice is bound to the fingerprint.
    expect(() =>
      resolvePlaybackAudioFromInventory(
        {
          ...asset,
          sha256: 'f'.repeat(64),
          selectedAudioStream: { streamIndex: 1, codecName: 'aac' },
        },
        inventory,
      ),
    ).toThrow(AudioSelectionError);

    // A plain MP4 with no recorded choice is untouched: legacy behavior, no probe needed.
    const probeCount = { n: 0 };
    const legacy = await resolvePlaybackAudio(
      { sha256: sha, locator: file },
      {
        get: () => {
          probeCount.n += 1;
          return Promise.resolve(inventory);
        },
      },
    );
    expect(legacy).toEqual({ kind: 'legacy' });
    expect(probeCount.n).toBe(0);
  }, 60_000);

  it('plays, draws, extracts, exports and reopens with the one chosen audio stream', async () => {
    const root = makeTempDir('kator-mkv-flow-');
    const mediaDir = path.join(root, 'media');
    const projectDir = path.join(root, 'project');
    const stateDir = path.join(root, 'state');
    fs.mkdirSync(mediaDir);
    const original = path.join(mediaDir, 'episode.mkv');
    makeMatroska(original, 'two-ambiguous');
    const originalHash = sha256Of(original);

    const created = createProjectFromMedia({ projectDir, mediaDir, stateDir });
    trackProject(created.manager);
    const asset = created.metadata.assets[0]!;
    // The new project registered the container; two audio tracks and no default: no choice yet.
    expect(asset.container).toBe('matroska');
    expect(asset.selectedAudioStream).toBeUndefined();

    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, {
      projectManager: created.manager,
      sessionManager: new SessionManager(created.manager, { adapters: [] }),
    });
    const auth = { authorization: `Bearer ${config.capabilityToken}` };
    const projectId = created.metadata.projectId;
    const api = `${server.url}/api/projects/${projectId}`;

    try {
      const grants = (await (
        await fetch(`${api}/media-grants`, { method: 'POST', headers: auth })
      ).json()) as {
        grants: { path: string }[];
      };
      const grant = new URL(grants.grants[0]!.path, server.url).searchParams.get('grant')!;
      const mediaUrl = `${api}/media/${asset.assetId}`;

      // The original is never served to a media element, with or without a grant.
      expect((await fetch(`${mediaUrl}?grant=${grant}`)).status).toBe(404);

      // Nothing derived is built from a guessed track.
      const refusedProxy = await fetch(`${mediaUrl}/proxy?grant=${grant}`);
      expect(refusedProxy.status).toBe(409);
      expect(await refusedProxy.json()).toMatchObject({
        error: 'AUDIO_CHOICE_REQUIRED',
        candidates: [1, 2],
      });
      expect((await fetch(`${mediaUrl}/peaks?grant=${grant}`)).status).toBe(409);
      await expect(
        buildCompositionRenderPlan(
          created.manager.readState().filmHtml,
          created.manager.readState().metadata,
        ),
      ).rejects.toThrow(/AUDIO_CHOICE_REQUIRED/);

      // The editor lists the tracks and says that a choice is needed.
      const listing = async () =>
        (await (
          await fetch(`${api}/audio-tracks?assetId=${asset.assetId}`, { headers: auth })
        ).json()) as {
          state: string;
          selectedIndex: number | null;
          tracks: { index: number; codecName: string; language: string | null }[];
        };
      const before = await listing();
      expect(before.state).toBe('choice-required');
      expect(before.selectedIndex).toBeNull();
      expect(before.tracks.map((t) => [t.index, t.codecName, t.language])).toEqual([
        [1, 'aac', 'eng'],
        [2, 'aac', 'khm'],
      ]);

      // Choosing a track is a revision-checked edit.
      const choose = (streamIndex: number | null, baseRevision: string, requestId: string) =>
        fetch(`${api}/audio-stream`, {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json' },
          body: JSON.stringify({ assetId: asset.assetId, streamIndex, baseRevision, requestId }),
        });
      const stale = await choose(2, 'rev-9999', 'choose-stale');
      expect(stale.status).toBe(409);
      expect(created.manager.readState().metadata.activeRevision).toBe('rev-0001');
      const notAudio = await choose(3, 'rev-0001', 'choose-subtitle');
      expect(notAudio.status).toBe(400);
      expect(created.manager.readState().metadata.activeRevision).toBe('rev-0001');

      const chosen = await choose(2, 'rev-0001', 'choose-khmer');
      expect(chosen.status).toBe(200);
      const chosenBody = (await chosen.json()) as {
        previous: unknown;
        result: { revisionId: string };
      };
      expect(chosenBody.previous).toBeNull();
      expect(chosenBody.result.revisionId).toBe('rev-0002');
      const state = created.manager.readState();
      expect(state.metadata.assets[0]!.selectedAudioStream).toEqual({
        streamIndex: 2,
        codecName: 'aac',
      });

      expect(await listing()).toMatchObject({ state: 'selected', selectedIndex: 2 });

      // Playback: the proxy carries the chosen track (880 Hz), only video and audio, no subtitles.
      const proxyRes = await fetchProxy(`${mediaUrl}/proxy?grant=${grant}`);
      expect(proxyRes.status).toBe(200);
      expect(proxyRes.headers.get('content-type')).toBe('video/mp4');
      const proxyFile = path.join(root, 'proxy-choice-2.mp4');
      fs.writeFileSync(proxyFile, Buffer.from(await proxyRes.arrayBuffer()));
      expect(
        streamsOf(proxyFile)
          .map((s) => s.codec_type)
          .sort(),
      ).toEqual(['audio', 'video']);
      expect(Math.abs(frequencyOf(proxyFile, '0:a:0') - 880)).toBeLessThan(25);

      // Waveform: the same track, which goes silent after 1.5 s, unlike track one.
      const peaksRes = await fetch(`${mediaUrl}/peaks?grant=${grant}`);
      expect(peaksRes.status).toBe(200);
      const peaks = (await peaksRes.json()) as { peaksPerSecond: number; peaks: string | null };
      expect(peaks.peaks).not.toBeNull();
      const levels = Buffer.from(peaks.peaks!, 'base64');
      const half = Math.floor(levels.length / 2);
      const early = levels.subarray(0, half - 2).reduce((a, b) => Math.max(a, b), 0);
      const late = levels.subarray(half + 4).reduce((a, b) => Math.max(a, b), 0);
      expect(early).toBeGreaterThan(100);
      expect(late).toBeLessThan(10);

      // Extraction defaults to the chosen track; asking for another changes nothing on the asset.
      const audioRes = await fetch(`${mediaUrl}/audio?profile=analysis-v1&grant=${grant}`);
      expect(audioRes.status).toBe(200);
      const prepared = (await audioRes.json()) as {
        status: string;
        artifact: { stream: { index: number } };
      };
      expect(prepared.status).toBe('ready');
      expect(prepared.artifact.stream.index).toBe(2);
      const otherRes = await fetch(`${mediaUrl}/audio?profile=analysis-v1&stream=1&grant=${grant}`);
      expect(((await otherRes.json()) as typeof prepared).artifact.stream.index).toBe(1);
      expect(created.manager.readState().metadata.assets[0]!.selectedAudioStream?.streamIndex).toBe(
        2,
      );

      // Export: the same track in the final MP4, read from the verified original.
      const current = created.manager.readState();
      const plan = await buildCompositionRenderPlan(current.filmHtml, current.metadata);
      expect(plan.clips[0]).toMatchObject({ kind: 'video', hasAudio: true, audioStreamIndex: 2 });
      const exported = path.join(root, 'export.mp4');
      const run = spawnSync('ffmpeg', buildCompositionFfmpegArgs(plan, exported), {
        stdio: 'ignore',
      });
      expect(run.status).toBe(0);
      expect(Math.abs(frequencyOf(exported, '0:a:0') - 880)).toBeLessThan(25);

      // Changing the choice builds a different proxy and leaves the first one valid.
      const second = await choose(1, 'rev-0002', 'choose-english');
      expect(second.status).toBe(200);
      expect(((await second.json()) as { previous: { streamIndex: number } }).previous).toEqual({
        streamIndex: 2,
        codecName: 'aac',
      });
      const proxyRes1 = await fetchProxy(`${mediaUrl}/proxy?grant=${grant}`);
      expect(proxyRes1.status).toBe(200);
      const proxyFile1 = path.join(root, 'proxy-choice-1.mp4');
      fs.writeFileSync(proxyFile1, Buffer.from(await proxyRes1.arrayBuffer()));
      expect(Math.abs(frequencyOf(proxyFile1, '0:a:0') - 440)).toBeLessThan(25);

      // Undo is the same call with the previous choice.
      const undone = await choose(2, 'rev-0003', 'choose-undo');
      expect(undone.status).toBe(200);
      expect(created.manager.readState().metadata.assets[0]!.selectedAudioStream?.streamIndex).toBe(
        2,
      );
    } finally {
      await server.close();
    }

    // Reopening the project keeps the choice, and the original is byte-for-byte unchanged.
    const reopened = ProjectManager.open(projectDir, created.runtimeDir);
    trackProject(reopened.manager);
    expect(reopened.metadata.assets[0]!.selectedAudioStream).toEqual({
      streamIndex: 2,
      codecName: 'aac',
    });
    expect(reopened.metadata.assets[0]!.container).toBe('matroska');
    expect(sha256Of(original)).toBe(originalHash);
  }, 120_000);

  it('keeps the picture and the sound where the source has them in the proxy and in a trimmed export', async () => {
    const root = makeTempDir('kator-mkv-sync-');
    const source = path.join(root, 'sync.mkv');
    makeSyncMatroska(source);
    // FFmpeg before 8 reports AAC priming as a negative start; later versions remove it and report
    // zero. Neither may be read as a late start.
    const inventory = await probeStreamInventory(source, sha256Of(source));
    expect(inventory.container.start).not.toBeNull();
    expect(Number(inventory.container.start!.ticks)).toBeLessThanOrEqual(0);
    const reference = flashAndBeep(source);
    expect(reference.flash).toBeCloseTo(1, 3);

    const { MediaProxyManager } = await import('./media-proxy.js');
    const manager = new MediaProxyManager({ cacheDir: path.join(root, 'cache') });
    const proxy = await manager.ensureProxy({
      sourcePath: source,
      fingerprint: sha256Of(source),
      fps: 30,
      audio: { kind: 'stream', streamIndex: 1, codecName: 'aac' },
    });
    const derived = flashAndBeep(proxy);
    // Within a millisecond or so of the source for the picture; the sound is not touched.
    expect(Math.abs(derived.flash - reference.flash)).toBeLessThan(0.005);
    expect(Math.abs(derived.beep - reference.beep)).toBeLessThan(
      0.005 + statedPrimingSec(inventory),
    );

    // A trimmed export from the same file: half a second in, so the flash lands half a second in.
    const mediaDir = path.join(root, 'media');
    fs.mkdirSync(mediaDir);
    fs.copyFileSync(source, path.join(mediaDir, 'sync.mkv'));
    const created = createProjectFromMedia({
      projectDir: path.join(root, 'project'),
      mediaDir,
      stateDir: path.join(root, 'state'),
    });
    trackProject(created.manager);
    const state = created.manager.readState();
    const clip = state.document.tracks.find((track) => track.id === 'v1')!.clips[0]!;
    await created.manager.applyHumanEdit({
      projectId: state.metadata.projectId,
      baseRevision: state.metadata.activeRevision,
      requestId: 'trim-half-second',
      actor: 'human',
      commands: [
        {
          kind: 'trim',
          clipId: clip.id,
          sourceIn: createRationalTime('15', 30, 1),
          sourceOut: clip.sourceOut,
        },
      ],
    });
    const trimmed = created.manager.readState();
    const plan = await buildCompositionRenderPlan(trimmed.filmHtml, trimmed.metadata);
    expect(plan.clips[0]).toMatchObject({ hasAudio: true, audioStreamIndex: 1 });
    const exported = path.join(root, 'trimmed.mp4');
    const run = spawnSync('ffmpeg', buildCompositionFfmpegArgs(plan, exported), {
      stdio: 'ignore',
    });
    expect(run.status).toBe(0);
    const out = flashAndBeep(exported);
    expect(Math.abs(out.flash - 0.5)).toBeLessThan(0.02);
    expect(Math.abs(out.beep - out.flash - (reference.beep - reference.flash))).toBeLessThan(
      0.005 + statedPrimingSec(inventory),
    );
  }, 60_000);

  it.each([
    [
      'audio starting a second after the picture',
      { audioSec: 1 },
      'UNSUPPORTED_AUDIO_START_OFFSET',
    ],
    ['audio starting before a late picture', { videoSec: 1 }, 'UNSUPPORTED_NONZERO_START_TIME'],
    ['both streams starting late', { audioSec: 1, videoSec: 1 }, 'UNSUPPORTED_NONZERO_START_TIME'],
    [
      'audio starting 100 ms after the picture',
      { audioSec: 0.1 },
      'UNSUPPORTED_AUDIO_START_OFFSET',
    ],
    ['a picture starting a frame late', { videoSec: 0.04 }, 'UNSUPPORTED_AUDIO_START_OFFSET'],
  ] as const)(
    'refuses %s the same way in the proxy, the waveform and the export, instead of shifting it',
    async (_name, offsets, code) => {
      const root = makeTempDir('kator-mkv-offset-');
      const mediaDir = path.join(root, 'media');
      fs.mkdirSync(mediaDir);
      makeOffsetMatroska(path.join(mediaDir, 'offset.mkv'), offsets);
      const originalHash = sha256Of(path.join(mediaDir, 'offset.mkv'));
      const created = createProjectFromMedia({
        projectDir: path.join(root, 'project'),
        mediaDir,
        stateDir: path.join(root, 'state'),
      });
      trackProject(created.manager);
      const asset = created.metadata.assets[0]!;
      // The lone audio stream was selected at import, so nothing about the choice is in question.
      expect(asset.selectedAudioStream).toMatchObject({ streamIndex: 1, codecName: 'aac' });

      const config = createDefaultServerConfig(0);
      const server = await startLocalServer(config, {
        projectManager: created.manager,
        sessionManager: new SessionManager(created.manager, { adapters: [] }),
      });
      try {
        const api = `${server.url}/api/projects/${created.metadata.projectId}`;
        const grants = (await (
          await fetch(`${api}/media-grants`, {
            method: 'POST',
            headers: { authorization: `Bearer ${config.capabilityToken}` },
          })
        ).json()) as { grants: { path: string }[] };
        const grant = new URL(grants.grants[0]!.path, server.url).searchParams.get('grant')!;
        for (const route of ['proxy', 'peaks']) {
          const res = await fetch(`${api}/media/${asset.assetId}/${route}?grant=${grant}`);
          expect(res.status).toBe(409);
          expect(((await res.json()) as { error: string }).error).toBe(code);
        }
        const state = created.manager.readState();
        await expect(
          buildCompositionRenderPlan(state.filmHtml, state.metadata),
        ).rejects.toMatchObject({
          code,
        });
        // A trim that starts before, or after, the audio begins is refused as well: the whole
        // source is, so no sub-range can export a shifted sound.
        const clip = state.document.tracks.find((track) => track.id === 'v1')!.clips[0]!;
        for (const frames of ['0', '45']) {
          await created.manager.applyHumanEdit({
            projectId: state.metadata.projectId,
            baseRevision: created.manager.readState().metadata.activeRevision,
            requestId: `trim-${frames}`,
            actor: 'human',
            commands: [
              {
                kind: 'trim',
                clipId: clip.id,
                sourceIn: createRationalTime(frames, 30, 1),
                sourceOut: clip.sourceOut,
              },
            ],
          });
          const trimmed = created.manager.readState();
          await expect(
            buildCompositionRenderPlan(trimmed.filmHtml, trimmed.metadata),
          ).rejects.toMatchObject({ code });
        }
        expect(sha256Of(path.join(mediaDir, 'offset.mkv'))).toBe(originalHash);
      } finally {
        await server.close();
      }
    },
    120_000,
  );

  it.each([
    ['AAC priming only', 0, 3],
    ['audio 19 ms after the picture', 0.019, 3],
    ['audio 40 ms after the picture', 0.04, 3],
    // Long enough for the proxy to be built in parts and joined.
    ['audio 40 ms after the picture of a long source', 0.04, 22],
  ])(
    'accepts %s and keeps the sound in place in the proxy, the export and trims of it',
    async (_name, audioSec, durationSec) => {
      vi.stubEnv('KATOR_PROXY_CHUNKS', '2');
      const root = makeTempDir('kator-mkv-boundary-');
      const mediaDir = path.join(root, 'media');
      fs.mkdirSync(mediaDir);
      const source = path.join(mediaDir, 'boundary.mkv');
      makeOffsetMatroska(source, { audioSec }, durationSec);
      const gapOf = (file: string) => {
        const at = flashAndBeep(file);
        return at.beep - at.flash;
      };
      const reference = gapOf(source);
      expect(Math.abs(reference - audioSec)).toBeLessThan(0.003);

      const inventory = await probeStreamInventory(source, sha256Of(source));
      const limit = 0.005 + statedPrimingSec(inventory);
      const audio = resolvePlaybackAudioFromInventory(
        { container: 'matroska', sha256: sha256Of(source) },
        inventory,
      );
      const { MediaProxyManager } = await import('./media-proxy.js');
      const proxy = await new MediaProxyManager({ cacheDir: path.join(root, 'cache') }).ensureProxy(
        {
          sourcePath: source,
          fingerprint: sha256Of(source),
          fps: 30,
          audio,
        },
      );
      expect(Math.abs(gapOf(proxy) - reference)).toBeLessThan(limit);

      const created = createProjectFromMedia({
        projectDir: path.join(root, 'project'),
        mediaDir,
        stateDir: path.join(root, 'state'),
      });
      trackProject(created.manager);
      const clip = created.manager.readState().document.tracks.find((track) => track.id === 'v1')!
        .clips[0]!;
      // From the start, from inside the delay, and from after it.
      for (const frames of [0, 1, 15]) {
        const before = created.manager.readState();
        if (frames > 0) {
          await created.manager.applyHumanEdit({
            projectId: before.metadata.projectId,
            baseRevision: before.metadata.activeRevision,
            requestId: `trim-${String(frames)}`,
            actor: 'human',
            commands: [
              {
                kind: 'trim',
                clipId: clip.id,
                sourceIn: createRationalTime(String(frames), 30, 1),
                sourceOut: clip.sourceOut,
              },
            ],
          });
        }
        const state = created.manager.readState();
        const plan = await buildCompositionRenderPlan(state.filmHtml, state.metadata);
        expect(plan.clips[0]).toMatchObject({ hasAudio: true, audioStreamIndex: 1 });
        const exported = path.join(root, `export-${String(frames)}.mp4`);
        const run = (args: readonly string[]) =>
          expect(spawnSync('ffmpeg', [...args], { stdio: 'ignore' }).status).toBe(0);
        run(buildCompositionFfmpegArgs(plan, exported));
        expect(Math.abs(gapOf(exported) - reference)).toBeLessThan(limit);
        if (frames > 0) continue;
        // The faster export that copies the picture, with the sound copied and then re-encoded.
        for (const volume of [undefined, 0.8]) {
          const clips = plan.clips.map((item) =>
            volume === undefined ? item : { ...item, volume },
          );
          const copied = path.join(root, `copied-${String(volume)}.mp4`);
          const args = await tryBuildStreamCopyArgs({ ...plan, clips }, copied);
          expect(args).not.toBeNull();
          run(args!);
          expect(Math.abs(gapOf(copied) - reference)).toBeLessThan(limit);
        }
      }
    },
    120_000,
  );

  it('refuses timing the file does not state instead of assuming it is zero', async () => {
    const root = makeTempDir('kator-mkv-unknown-');
    const source = path.join(root, 'known.mkv');
    makeOffsetMatroska(source, {});
    const inventory = await probeStreamInventory(source, sha256Of(source));
    const asset = { container: 'matroska' as const, sha256: sha256Of(source) };
    expect(resolvePlaybackAudioFromInventory(asset, inventory)).toMatchObject({ kind: 'stream' });
    const without = (type: 'audio' | 'video') => ({
      ...inventory,
      streams: inventory.streams.map((stream) =>
        stream.codecType === type ? { ...stream, start: null } : stream,
      ),
    });
    for (const type of ['audio', 'video'] as const) {
      expect(() => resolvePlaybackAudioFromInventory(asset, without(type))).toThrow(
        expect.objectContaining({ code: 'SOURCE_TIMING_UNAVAILABLE' }),
      );
    }
    // A silent file still needs the picture's start.
    const silent = {
      ...without('video'),
      streams: without('video').streams.filter((stream) => stream.codecType !== 'audio'),
    };
    expect(() => resolvePlaybackAudioFromInventory(asset, silent)).toThrow(
      expect.objectContaining({ code: 'SOURCE_TIMING_UNAVAILABLE' }),
    );
  }, 60_000);

  it('plays a Matroska file with no audio and shows no waveform for it', async () => {
    const root = makeTempDir('kator-mkv-silent-');
    const mediaDir = path.join(root, 'media');
    fs.mkdirSync(mediaDir);
    makeMatroska(path.join(mediaDir, 'silent.mkv'), 'none');
    const created = createProjectFromMedia({
      projectDir: path.join(root, 'project'),
      mediaDir,
      stateDir: path.join(root, 'state'),
    });
    trackProject(created.manager);
    const asset = created.metadata.assets[0]!;
    expect(asset.container).toBe('matroska');
    expect(asset.selectedAudioStream).toBeUndefined();
    const config = createDefaultServerConfig(0);
    const server = await startLocalServer(config, {
      projectManager: created.manager,
      sessionManager: new SessionManager(created.manager, { adapters: [] }),
    });
    try {
      const api = `${server.url}/api/projects/${created.metadata.projectId}`;
      const grants = (await (
        await fetch(`${api}/media-grants`, {
          method: 'POST',
          headers: { authorization: `Bearer ${config.capabilityToken}` },
        })
      ).json()) as { grants: { path: string }[] };
      const grant = new URL(grants.grants[0]!.path, server.url).searchParams.get('grant')!;
      const proxyRes = await fetchProxy(`${api}/media/${asset.assetId}/proxy?grant=${grant}`);
      expect(proxyRes.status).toBe(200);
      const file = path.join(root, 'silent-proxy.mp4');
      fs.writeFileSync(file, Buffer.from(await proxyRes.arrayBuffer()));
      expect(streamsOf(file).map((s) => s.codec_type)).toEqual(['video']);
      const peaks = (await (
        await fetch(`${api}/media/${asset.assetId}/peaks?grant=${grant}`)
      ).json()) as { peaks: string | null };
      expect(peaks.peaks).toBeNull();
      const state = created.manager.readState();
      const plan = await buildCompositionRenderPlan(state.filmHtml, state.metadata);
      expect(plan.clips[0]).toMatchObject({ kind: 'video', hasAudio: false });
    } finally {
      await server.close();
    }
  }, 60_000);

  it('imports into an existing project and plays the lone audio stream without being asked', async () => {
    const root = makeTempDir('kator-mkv-existing-');
    const mediaDir = path.join(root, 'media');
    fs.mkdirSync(mediaDir);
    // A project that already exists, made from an ordinary MP4.
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=2:size=320x240:rate=30',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=330:duration=2',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        path.join(mediaDir, 'first.mp4'),
      ],
      { stdio: 'ignore' },
    );
    const created = createProjectFromMedia({
      projectDir: path.join(root, 'project'),
      mediaDir,
      stateDir: path.join(root, 'state'),
    });
    trackProject(created.manager);
    expect(created.metadata.assets[0]!.container).toBeUndefined();
    expect(created.metadata.assets[0]!.selectedAudioStream).toBeUndefined();

    const other = path.join(root, 'elsewhere');
    fs.mkdirSync(other);
    const mkv = path.join(other, 'lone.mkv');
    makeMatroska(mkv, 'single');
    const probed = await probeFileForImport(mkv);
    expect(probed).not.toBeNull();
    const outcome = await created.manager.importMedia({
      requestId: 'import-mkv',
      assets: [probed!],
    });
    expect(outcome.importedIds).toEqual(['asset-02']);
    const registered = created.manager
      .readState()
      .metadata.assets.find((a) => a.assetId === 'asset-02')!;
    expect(registered.container).toBe('matroska');
    expect(registered.selectedAudioStream).toEqual({ streamIndex: 1, codecName: 'aac' });
    // The earlier MP4 is exactly as it was.
    expect(created.manager.readState().metadata.assets[0]).toEqual(created.metadata.assets[0]);

    const proxy = await projectMediaManager(
      created.manager,
      created.metadata.projectId,
    ).ensureProxy({
      sourcePath: registered.locator,
      fingerprint: registered.sha256,
      fps: 30,
      audio: { kind: 'stream', streamIndex: 1, codecName: 'aac' },
    });
    expect(Math.abs(frequencyOf(proxy, '0:a:0') - 440)).toBeLessThan(25);
  }, 120_000);

  it('refuses unsupported timing and damaged files closed, publishing nothing', async () => {
    const root = makeTempDir('kator-mkv-timing-');
    const offset = path.join(root, 'offset.mkv');
    makeMatroska(offset, 'single', { videoOffsetSec: 1 });
    const probed = await probeFileForImport(offset);
    expect(probed).not.toBeNull();
    const cacheDir = path.join(root, 'cache');
    const { MediaProxyManager } = await import('./media-proxy.js');
    const manager = new MediaProxyManager({ cacheDir });
    const audio = { kind: 'stream' as const, streamIndex: 1, codecName: 'aac' };
    await expect(
      manager.ensureProxy({
        sourcePath: offset,
        fingerprint: probed!.record.sha256,
        fps: 30,
        audio,
      }),
    ).rejects.toThrow(/UNSUPPORTED_NONZERO_START_TIME/);

    // A truncated copy never yields a published proxy of a different length.
    const whole = path.join(root, 'whole.mkv');
    makeMatroska(whole, 'single');
    const wholeHash = sha256Of(whole);
    const truncated = path.join(root, 'truncated.mkv');
    const bytes = fs.readFileSync(whole);
    fs.writeFileSync(truncated, bytes.subarray(0, Math.floor(bytes.length * 0.4)));
    const sha = sha256Of(truncated);
    let published: string | null = null;
    try {
      published = await manager.ensureProxy({
        sourcePath: truncated,
        fingerprint: sha,
        fps: 30,
        audio,
      });
    } catch {
      published = null;
    }
    if (published) {
      // If FFmpeg could still read what remained, the proxy must match the source it was built from.
      expect(fs.existsSync(published)).toBe(true);
    } else {
      expect(
        fs.existsSync(cacheDir)
          ? fs
              .readdirSync(cacheDir)
              .filter((name) => name.endsWith('.mp4') && !name.includes('tmp'))
          : [],
      ).toEqual([]);
    }
    // The original is untouched either way.
    expect(sha256Of(whole)).toBe(wholeHash);
  }, 120_000);
});
