import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import {
  buildCompositionFfmpegArgs,
  buildCompositionRenderPlan,
  tempoFilter,
  tryBuildStreamCopyArgs,
} from './media-export.js';
import { probeMedia, sha256FileContents } from './media-import.js';

const FPS = 30;
let dir: string;
let talk: string;
let silent: string;
let metadata: ProjectMetadata;

/** Two seconds: the first is black with a 440 Hz tone, the second is white with an 880 Hz tone. */
function synthesize(out: string, withSound: boolean): void {
  execFileSync('ffmpeg', [
    ...['-v', 'error', '-y'],
    ...['-f', 'lavfi', '-i', `color=black:s=128x72:r=${String(FPS)}:d=1`],
    ...['-f', 'lavfi', '-i', `color=white:s=128x72:r=${String(FPS)}:d=1`],
    ...['-f', 'lavfi', '-i', 'sine=440:r=48000:d=1'],
    ...['-f', 'lavfi', '-i', 'sine=880:r=48000:d=1'],
    '-filter_complex',
    `[0:v][1:v]concat=n=2:v=1:a=0[v]${withSound ? ';[2:a][3:a]concat=n=2:v=0:a=1[a]' : ''}`,
    ...['-map', '[v]', ...(withSound ? ['-map', '[a]', '-c:a', 'aac'] : [])],
    ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', out],
  ]);
}

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-speed-export-'));
  talk = path.join(dir, 'talk.mp4');
  silent = path.join(dir, 'silent.mp4');
  synthesize(talk, true);
  synthesize(silent, false);
  const asset = (assetId: string, file: string) => ({
    assetId,
    aliasPath: `assets/originals/${path.basename(file)}`,
    locator: file,
    sha256: sha256FileContents(file),
    duration: createRationalTime(60, FPS, 1),
    codec: 'h264',
    width: 128,
    height: 72,
    readOnly: true as const,
  });
  metadata = {
    schemaVersion: 1,
    projectId: 'p',
    name: 'Test',
    defaultTimebase: { rateNumerator: FPS, rateDenominator: 1 },
    activeRevision: 'rev',
    locks: [],
    assets: [asset('asset-01', talk), asset('asset-02', silent)],
  } as ProjectMetadata;
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const film = (video: string, audio = '', audioTrack = '') =>
  `<!doctype html><html><head><meta name="viewport" content="width=128, height=72"></head><body>
<section id="v1">${video}</section>
<section id="a1"${audioTrack}>${audio}</section>
</body></html>`;
const media = (tag: string, id: string, attrs: string, file = 'talk', at = 0, range = '0,2') =>
  `<${tag} id="${id}" src="assets/originals/${file}.mp4#t=${range}" at="${String(at)}" ${attrs}></${tag}>`;
const PAIR = 'data-kator-link="l1"';

async function render(html: string, range?: { startSec: number; endSec: number }) {
  const plan = await buildCompositionRenderPlan(html, metadata, range ? { range } : {});
  const out = path.join(dir, `out-${String(Math.random()).slice(2)}.mp4`);
  execFileSync('ffmpeg', buildCompositionFfmpegArgs(plan, out, { videoEncoder: 'libx264' }), {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return { plan, out };
}
const frameCount = (file: string) =>
  Number(
    execFileSync(
      'ffprobe',
      [
        ...['-v', 'error', '-count_frames', '-select_streams', 'v'],
        ...['-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file],
      ],
      { encoding: 'utf8' },
    ).trim(),
  );
/** Mean brightness of each exported frame. */
const brightness = (file: string) => {
  const raw = execFileSync('ffmpeg', [
    ...['-v', 'error', '-i', file, '-vf', 'scale=1:1:flags=area,format=gray'],
    ...['-f', 'rawvideo', '-'],
  ]);
  return [...raw];
};
/** Dominant frequency from zero crossings, and the peak level, in [from, to) seconds. */
const tone = (file: string, from: number, to: number) => {
  const raw = execFileSync('ffmpeg', [
    ...['-v', 'error', '-i', file, '-af', `atrim=${String(from)}:${String(to)}`],
    ...['-ac', '1', '-ar', '48000', '-f', 's16le', '-'],
  ]);
  let crossings = 0;
  let peak = 0;
  for (let i = 1; i < raw.length / 2; i += 1) {
    const before = raw.readInt16LE((i - 1) * 2);
    const now = raw.readInt16LE(i * 2);
    if (before < 0 !== now < 0) crossings += 1;
    peak = Math.max(peak, Math.abs(now));
  }
  return { hz: crossings / 2 / (to - from), peak };
};

describe('export of speed and separated sound', () => {
  it('chains tempo factors that keep every sample', () => {
    expect(tempoFilter(1)).toBe('');
    expect(tempoFilter(2)).toBe(',atempo=2');
    expect(tempoFilter(10)).toBe(',atempo=2,atempo=2,atempo=2,atempo=1.25');
    expect(tempoFilter(0.2)).toBe(',atempo=0.5,atempo=0.5,atempo=0.8');
  });

  it.each([
    [2, 30],
    [0.5, 120],
    [1.7, 35],
    [0.1, 600],
  ])('renders %s× speed in %s frames with the sound at its own pitch', async (speed, frames) => {
    const { out } = await render(film(media('video', 'v', `data-kator-speed="${String(speed)}"`)));
    expect(frameCount(out)).toBe(frames);
    const light = brightness(out);
    const half = frames / 2;
    expect(light[Math.floor(half * 0.8)]).toBeLessThan(40);
    expect(light[Math.ceil(half * 1.2)]).toBeGreaterThan(200);
    // The last frame is picture, not the black that follows a clip that ends early.
    expect(light.at(-1)).toBeGreaterThan(200);
    const seconds = frames / FPS;
    expect(tone(out, seconds * 0.2, seconds * 0.4).hz).toBeCloseTo(440, -2);
    expect(tone(out, seconds * 0.6, seconds * 0.8).hz).toBeCloseTo(880, -2);
  });

  it('cuts a range out of a sped-up clip at the right source time', async () => {
    const { out } = await render(film(media('video', 'v', 'data-kator-speed="0.5"')), {
      startSec: 1.5,
      endSec: 3,
    });
    const light = brightness(out);
    expect(light).toHaveLength(45);
    expect(light[13]).toBeLessThan(40);
    expect(light[17]).toBeGreaterThan(200);
  });

  it('holds the last picture of a sped-up clip on an upper track, then shows what is below', async () => {
    const framing = `data-kator-framing="{&quot;mode&quot;:&quot;fill&quot;,&quot;x&quot;:0,&quot;y&quot;:0,&quot;zoom&quot;:1}"`;
    const { out } = await render(
      film(media('video', 'v', `data-kator-speed="1.7" ${framing}`, 'talk', 0.5)),
    );
    const light = brightness(out);
    expect(light).toHaveLength(50);
    expect(light.at(-1)).toBeGreaterThan(200);
  });

  it('renders a matching linked pair as one clip that can still be copied losslessly', async () => {
    const html = film(
      media('video', 'v', `${PAIR} data-kator-audio="off"`),
      media('audio', 'a', PAIR),
    );
    const plan = await buildCompositionRenderPlan(html, metadata);
    expect(plan.clips.map((c) => [c.clip.id, c.kind, c.hasAudio])).toEqual([['v', 'video', true]]);
    expect(await tryBuildStreamCopyArgs(plan, path.join(dir, 'copy.mp4'))).not.toBeNull();
  });

  it('uses the level and mute of the audio clip and its track for a linked pair', async () => {
    const video = media('video', 'v', `${PAIR} data-kator-audio="off"`);
    const quiet = await buildCompositionRenderPlan(
      film(video, media('audio', 'a', `${PAIR} data-kator-volume="40"`)),
      metadata,
    );
    expect(quiet.clips[0]).toMatchObject({ volume: 0.4, muted: false });
    const muted = await buildCompositionRenderPlan(
      film(video, media('audio', 'a', PAIR), ' muted'),
      metadata,
    );
    expect(muted.clips[0]).toMatchObject({ muted: true });
  });

  it('plays unlinked sound where it was moved, and none from the picture', async () => {
    const { plan, out } = await render(
      film(
        media('video', 'v', 'data-kator-audio="off"'),
        media('audio', 'a', '', 'talk', 1, '0,1'),
      ),
    );
    expect(plan.clips.map((c) => [c.kind, c.hasAudio])).toEqual([
      ['video', false],
      ['audio', true],
    ]);
    expect(tone(out, 0.2, 0.8).peak).toBeLessThan(50);
    const second = tone(out, 1.2, 1.8);
    expect(second.peak).toBeGreaterThan(1000);
    expect(second.hz).toBeCloseTo(440, -2);
  });

  it('exports silence for an audio clip made from a video without sound', async () => {
    const { plan, out } = await render(
      film(
        media('video', 'v', 'data-kator-audio="off"', 'silent'),
        media('audio', 'a', '', 'silent'),
      ),
    );
    expect(plan.clips.every((c) => !c.hasAudio)).toBe(true);
    expect(frameCount(out)).toBe(60);
  });

  it('records at import whether a video has sound', () => {
    expect(probeMedia(talk, 'video')?.hasAudio).toBe(true);
    expect(probeMedia(silent, 'video')?.hasAudio).toBe(false);
  });
});
