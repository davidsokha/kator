import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MotionSequenceSpec } from '@kator/core';
import { MANNEQUIN_PACK_ID, createRationalTime, rationalTimeToSeconds } from '@kator/core';
import { resolveRuntimeTool } from '../runtime-tools.js';
import { HUD_ACTIVE_COLOR, exportMotionReelFixture } from './motion-sequence-fixture.js';

const BROWSER = process.env['KATOR_CLIP_BROWSER'];
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0).reverse()) clean();
});

const timebase = { rateNumerator: 30, rateDenominator: 1 };
const stage = { width: 360, height: 640 };
const pause = 500;
const baseline: MotionSequenceSpec = {
  packId: MANNEQUIN_PACK_ID,
  background: 'studio_dark',
  moves: [
    { moveId: 'jab', speed: 1, pauseAfterMs: pause },
    { moveId: 'jab', speed: 1, pauseAfterMs: pause },
    { moveId: 'cross', speed: 1, pauseAfterMs: pause },
    { moveId: 'slip', speed: 1, pauseAfterMs: pause },
    { moveId: 'cross', speed: 1, pauseAfterMs: 0 },
  ],
};
const reordered: MotionSequenceSpec = {
  ...baseline,
  moves: [
    { moveId: 'jab', speed: 1, pauseAfterMs: pause },
    { moveId: 'jab', speed: 1, pauseAfterMs: pause },
    { moveId: 'slip', speed: 1, pauseAfterMs: pause },
    { moveId: 'cross', speed: 0.5, pauseAfterMs: pause },
    { moveId: 'cross', speed: 1, pauseAfterMs: 0 },
  ],
};

function tempDir() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-motion-fixture-'));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function decodeRgb(file: string): Buffer {
  return execFileSync(
    resolveRuntimeTool('ffmpeg'),
    ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
    { maxBuffer: 512 * 1024 * 1024 },
  );
}

function decodeAudio(file: string): Buffer {
  return execFileSync(
    resolveRuntimeTool('ffmpeg'),
    ['-v', 'error', '-i', file, '-f', 's16le', '-ac', '1', '-ar', '48000', 'pipe:1'],
    { maxBuffer: 32 * 1024 * 1024 },
  );
}

describe('motion reel fixture validation', () => {
  it('refuses more than 10 moves before resolving the browser or writing media', async () => {
    const root = tempDir();
    let calls = 0;
    await expect(
      exportMotionReelFixture(
        {
          sequence: {
            packId: MANNEQUIN_PACK_ID,
            moves: Array.from({ length: 11 }, () => ({ moveId: 'jab' })),
          },
          timebase,
          stage,
          mediaDir: path.join(root, 'media'),
          outputPath: path.join(root, 'out.mp4'),
        },
        async () => {
          calls += 1;
          return null;
        },
      ),
    ).rejects.toThrow(/1 to 10 moves/);
    expect(calls).toBe(0);
    expect(fs.existsSync(path.join(root, 'media'))).toBe(false);
  });

  it('refuses a stage too small for the HUD before resolving the browser', async () => {
    const root = tempDir();
    let calls = 0;
    await expect(
      exportMotionReelFixture(
        {
          sequence: { packId: MANNEQUIN_PACK_ID, moves: [{ moveId: 'jab' }] },
          timebase,
          stage: { width: 320, height: 120 },
          mediaDir: path.join(root, 'media'),
          outputPath: path.join(root, 'out.mp4'),
        },
        async () => {
          calls += 1;
          return null;
        },
      ),
    ).rejects.toThrow(/at least 144 px/);
    expect(calls).toBe(0);
    expect(fs.existsSync(path.join(root, 'media'))).toBe(false);
  });
});

describe.skipIf(!BROWSER)('exported 9:16 motion reel fixture', () => {
  it('keeps HUD and SFX frame-aligned across reorder and retime, with HUD clearance', async () => {
    const browser = BROWSER!;
    const root = tempDir();
    const frames = [];
    for (const [name, sequence] of [
      ['baseline', baseline],
      ['reordered', reordered],
    ] as const) {
      const outputPath = path.join(root, `${name}.mp4`);
      const result = await exportMotionReelFixture(
        {
          sequence,
          timebase,
          stage,
          mediaDir: path.join(root, name),
          outputPath,
        },
        async () => browser,
      );
      frames.push({ name, result });
      expect(result.renderer).toEqual(
        expect.objectContaining({ renderer: expect.any(String), software: expect.any(Boolean) }),
      );
      expect(result.plan.frameCount).toBeGreaterThan(60);

      const raw = decodeRgb(outputPath);
      const frameBytes = stage.width * stage.height * 3;
      expect(raw.length % frameBytes).toBe(0);
      const frameCount = raw.length / frameBytes;
      expect(frameCount).toBe(result.plan.frameCount);

      // Every exported frame shows the highlighted row for the plan's active step.
      const active = result.plan.hud;
      for (let frame = 0; frame < frameCount; frame += 1) {
        const expected = active.find(
          (span) => frame >= span.startFrame && frame < span.endFrame,
        )!.stepIndex;
        const x1 = Math.min(stage.width, result.hudBox.x + result.hudBox.w + 8);
        const y0 = Math.max(0, result.hudBox.y - 8);
        const y1 = Math.min(stage.height, result.hudBox.y + result.hudBox.h + 8);
        let count = 0;
        let sumY = 0;
        const base = frame * frameBytes;
        for (let y = y0; y < y1; y += 1) {
          for (let x = 0; x < x1; x += 1) {
            const i = base + (y * stage.width + x) * 3;
            const [r, g, b] = [raw[i]!, raw[i + 1]!, raw[i + 2]!];
            if (g > 110 && g - r > 45 && g - b > 20) {
              count += 1;
              sumY += y;
            }
          }
        }
        expect(count, `${name} frame ${String(frame)} active HUD pixels`).toBeGreaterThan(4);
        const meanY = sumY / count;
        const row = result.hudBaselines.reduce(
          (best, baselineY, index) =>
            Math.abs(meanY - baselineY) < Math.abs(meanY - result.hudBaselines[best]!)
              ? index
              : best,
          0,
        );
        expect(row, `${name} frame ${String(frame)} active HUD row`).toBe(expected);
      }

      // The mannequin never enters the HUD box in the baked picture.
      const motionRaw = decodeRgb(result.motionFile);
      const motionFrames = motionRaw.length / frameBytes;
      expect(motionFrames).toBe(result.plan.frameCount);
      let maxHudLight = 0;
      for (let frame = 0; frame < motionFrames; frame += 1) {
        const base = frame * frameBytes;
        for (
          let y = result.hudBox.y;
          y < Math.min(stage.height, result.hudBox.y + result.hudBox.h);
          y += 1
        ) {
          for (
            let x = result.hudBox.x;
            x < Math.min(stage.width, result.hudBox.x + result.hudBox.w);
            x += 1
          ) {
            const i = base + (y * stage.width + x) * 3;
            maxHudLight = Math.max(
              maxHudLight,
              motionRaw[i]!,
              motionRaw[i + 1]!,
              motionRaw[i + 2]!,
            );
          }
        }
      }
      expect(maxHudLight).toBeLessThan(110);

      // Each SFX onset follows its cue frame; pauses keep the effects from covering one another.
      const pcm = decodeAudio(outputPath);
      const samples = pcm.length / 2;
      for (const cue of result.plan.cues) {
        const expectedSec = cue.sample / result.plan.audioSampleRate;
        const expectedSample = Math.round(expectedSec * 48000);
        const searchStart = Math.max(0, expectedSample - 2400);
        const searchEnd = Math.min(samples, expectedSample + 9600);
        let onset = -1;
        for (let sample = searchStart; sample < searchEnd; sample += 1) {
          if (Math.abs(pcm.readInt16LE(sample * 2)) / 32768 > 0.01) {
            onset = sample;
            break;
          }
        }
        expect(onset, `${name} cue ${String(cue.stepIndex)} onset`).toBeGreaterThanOrEqual(0);
        const onsetSec = onset / 48000;
        expect(
          Math.abs(onsetSec - expectedSec),
          `${name} cue ${String(cue.stepIndex)} (${cue.moveId})`,
        ).toBeLessThanOrEqual(1 / 30 + 0.0001);
      }
    }

    const first = frames[0]!;
    const second = frames[1]!;
    expect(second.result.plan.cues.map((cue) => cue.moveId)).not.toEqual(
      first.result.plan.cues.map((cue) => cue.moveId),
    );
    expect(second.result.plan.frameCount).toBeGreaterThan(first.result.plan.frameCount);
    expect(HUD_ACTIVE_COLOR).toMatch(/^[0-9A-F]{6}$/);
    expect(rationalTimeToSeconds(createRationalTime(1, 30, 1))).toBeCloseTo(1 / 30);
  }, 180_000);
});
