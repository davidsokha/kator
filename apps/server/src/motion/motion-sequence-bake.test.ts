import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MANNEQUIN_PACK_ID, planMotionSequence, type MotionSequenceSpec } from '@kator/core';
import { withClipPage } from '../clips/clip-page.js';
import { resolveRuntimeTool } from '../runtime-tools.js';
import { renderMannequinPage } from './mannequin-page.js';
import {
  MOTION_SEQUENCES_DIR,
  MotionSequenceBaker,
  motionOutputSize,
  motionPackFingerprint,
  motionSequenceBakeKey,
} from './motion-sequence-bake.js';

const BROWSER = process.env['KATOR_CLIP_BROWSER'];
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0).reverse()) clean();
});

const timebase = { rateNumerator: 30, rateDenominator: 1 };
const spec: MotionSequenceSpec = {
  packId: MANNEQUIN_PACK_ID,
  moves: [
    { moveId: 'jab', speed: 1, pauseAfterMs: 0 },
    { moveId: 'cross', speed: 1, pauseAfterMs: 0 },
  ],
};

function tempDir() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-motion-'));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function probe(file: string) {
  const json = execFileSync(
    resolveRuntimeTool('ffprobe'),
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_name,width,height,pix_fmt,nb_frames',
      '-of',
      'json',
      file,
    ],
    { encoding: 'utf8' },
  );
  return JSON.parse(json) as { streams: Record<string, string | number>[] };
}

describe('motion output and cache key', () => {
  it('caps large stages at 1920x1080 and keeps both sides even', () => {
    expect(motionOutputSize(320, 180)).toEqual({ width: 320, height: 180 });
    expect(motionOutputSize(1920, 1080)).toEqual({ width: 1920, height: 1080 });
    expect(motionOutputSize(3840, 2160)).toEqual({ width: 1920, height: 1080 });
    expect(motionOutputSize(2000, 2000)).toEqual({ width: 1440, height: 1440 });
    expect(() => motionOutputSize(15, 20)).toThrow();
    expect(() => motionOutputSize(320.5, 180)).toThrow();
  });

  it('changes when normalized inputs, pack fingerprint, renderer or output settings change', () => {
    const key = motionSequenceBakeKey({ spec, timebase, width: 320, height: 180 });
    expect(motionSequenceBakeKey({ spec, timebase, width: 320, height: 180 })).toBe(key);
    const variants = [
      { spec: { ...spec, moves: [...spec.moves].reverse() }, timebase, width: 320, height: 180 },
      {
        spec: {
          ...spec,
          moves: [{ ...spec.moves[0]!, speed: 0.5 }, spec.moves[1]!],
        },
        timebase,
        width: 320,
        height: 180,
      },
      {
        spec: { ...spec, moves: [{ ...spec.moves[0]!, pauseAfterMs: 500 }, spec.moves[1]!] },
        timebase,
        width: 320,
        height: 180,
      },
      { spec, timebase: { rateNumerator: 30000, rateDenominator: 1001 }, width: 320, height: 180 },
      { spec, timebase, width: 640, height: 360 },
      { spec, timebase, width: 320, height: 180, rendererVersion: 'test-v2' },
      { spec, timebase, width: 320, height: 180, packFingerprint: 'f'.repeat(64) },
    ];
    for (const variant of variants) {
      expect(motionSequenceBakeKey(variant)).not.toBe(key);
    }
    expect(motionPackFingerprint()).toMatch(/^[a-f0-9]{64}$/);
  });

  it('treats default step values as the same sequence', () => {
    const explicit = motionSequenceBakeKey({
      spec: {
        packId: MANNEQUIN_PACK_ID,
        moves: [
          { moveId: 'jab', speed: 1, pauseAfterMs: 0 },
          { moveId: 'cross', speed: 1, pauseAfterMs: 0 },
        ],
      },
      timebase,
      width: 320,
      height: 180,
    });
    expect(explicit).toBe(motionSequenceBakeKey({ spec, timebase, width: 320, height: 180 }));
  });
});

describe('motion sequence baker', () => {
  it('returns derived output on a cache hit without needing the browser', async () => {
    const root = tempDir();
    const cacheKey = motionSequenceBakeKey({ spec, timebase, width: 320, height: 180 });
    const dir = path.join(root, MOTION_SEQUENCES_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${cacheKey}.mp4`);
    fs.writeFileSync(file, 'existing');
    let calls = 0;
    const baker = new MotionSequenceBaker(async () => {
      calls += 1;
      return null;
    });
    const result = await baker.bake({
      sequence: spec,
      timebase,
      stage: { width: 320, height: 180 },
      mediaDir: root,
    });
    expect(result).toMatchObject({ cacheKey, cacheHit: true, frameCount: 29 });
    expect(fs.readFileSync(result.file, 'utf8')).toBe('existing');
    expect(calls).toBe(0);
  });

  it('fails closed when no sandboxed browser is available and leaves no output', async () => {
    const root = tempDir();
    const baker = new MotionSequenceBaker(async () => null);
    await expect(
      baker.bake({
        sequence: spec,
        timebase,
        stage: { width: 320, height: 180 },
        mediaDir: root,
      }),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    const dir = path.join(root, MOTION_SEQUENCES_DIR);
    expect(fs.existsSync(dir) ? fs.readdirSync(dir) : []).toEqual([]);
  });

  it('publishes nothing when the bake is cancelled', async () => {
    const root = tempDir();
    const controller = new AbortController();
    controller.abort();
    const baker = new MotionSequenceBaker(async () => path.join(root, 'unused-browser'));
    await expect(
      baker.bake({
        sequence: spec,
        timebase,
        stage: { width: 160, height: 90 },
        mediaDir: root,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE', statusCode: 409 });
    const dir = path.join(root, MOTION_SEQUENCES_DIR);
    expect(fs.existsSync(dir) ? fs.readdirSync(dir) : []).toEqual([]);
  });

  it('does not publish a partial MP4 when the browser cannot start', async () => {
    const root = tempDir();
    const baker = new MotionSequenceBaker(async () =>
      path.join(root, 'missing-chrome-headless-shell'),
    );
    await expect(
      baker.bake({
        sequence: { ...spec, moves: [{ moveId: 'jab', speed: 2, pauseAfterMs: 0 }] },
        timebase,
        stage: { width: 160, height: 90 },
        mediaDir: root,
      }),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    const dir = path.join(root, MOTION_SEQUENCES_DIR);
    expect(fs.existsSync(dir) ? fs.readdirSync(dir) : []).toEqual([]);
  });
});

describe.skipIf(!BROWSER)('motion sequence browser evidence', () => {
  const browser = BROWSER!;

  it('bakes an opaque H.264 clip once and reuses its derived output', async () => {
    const root = tempDir();
    let calls = 0;
    const baker = new MotionSequenceBaker(async () => {
      calls += 1;
      return browser;
    });
    const input = {
      sequence: {
        packId: MANNEQUIN_PACK_ID,
        moves: [
          { moveId: 'jab', speed: 2, pauseAfterMs: 0 },
          { moveId: 'slip', speed: 2, pauseAfterMs: 0 },
        ],
      },
      timebase,
      stage: { width: 160, height: 90 },
      mediaDir: root,
    };
    const first = await baker.bake(input);
    expect(first.cacheHit).toBe(false);
    expect(first.frameCount).toBe(14);
    expect(first.file).toBe(path.join(root, MOTION_SEQUENCES_DIR, `${first.cacheKey}.mp4`));
    expect(fs.statSync(first.file).size).toBeGreaterThan(0);
    expect(first.renderer).toMatchObject({
      vendor: expect.any(String),
      renderer: expect.any(String),
      software: expect.any(Boolean),
    });
    expect(first.renderer!.renderer.length).toBeGreaterThan(0);
    const info = probe(first.file).streams[0]!;
    expect(info).toMatchObject({
      codec_name: 'h264',
      width: 160,
      height: 90,
      pix_fmt: 'yuv420p',
    });
    const second = await baker.bake(input);
    expect(second).toMatchObject({ cacheKey: first.cacheKey, cacheHit: true });
    expect(calls).toBe(1);
  }, 120_000);

  it('renders the same frame after random seeks as during sequential playback', async () => {
    const plan = planMotionSequence(
      {
        packId: MANNEQUIN_PACK_ID,
        moves: [
          { moveId: 'jab', speed: 1, pauseAfterMs: 0 },
          { moveId: 'cross', speed: 1, pauseAfterMs: 0 },
        ],
      },
      timebase,
    );
    const html = renderMannequinPage({ plan, width: 160, height: 90 });
    const ms = (frame: number) => (frame * 1000) / 30;
    await withClipPage(
      { executable: browser, html, width: 160, height: 90, scale: 1 },
      async (page) => {
        const sequential = new Map<number, string>();
        for (const frame of [0, 1, 2, 5, 13, 14, 20]) {
          const png = await page.frame(ms(frame));
          sequential.set(frame, createHash('sha256').update(png).digest('hex'));
        }
        for (const frame of [20, 5, 0, 14, 2, 13, 1]) {
          const png = await page.frame(ms(frame));
          expect(createHash('sha256').update(png).digest('hex')).toBe(sequential.get(frame));
        }
        expect(new Set(sequential.values()).size).toBeGreaterThan(2);
      },
    );
  }, 120_000);
});
