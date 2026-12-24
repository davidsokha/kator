import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  BEAT_SAMPLE_RATE as RATE,
  MIN_BEAT_CONFIDENCE,
  detectBeats,
  detectBeatsInSlices,
} from './beat-detect.js';

function track(seconds: number) {
  const samples = new Float32Array(seconds * RATE);
  const hit = (at: number, hz: number, level: number, decay: number) => {
    const start = Math.round(at * RATE);
    for (let i = 0; i < 0.15 * RATE && start + i < samples.length; i += 1) {
      const wave = hz ? Math.sin((2 * Math.PI * hz * i) / RATE) : Math.sin(i * i * 1.7);
      samples[start + i]! += level * wave * Math.exp((-i / RATE) * decay);
    }
  };
  return { samples, hit };
}

const near = (beats: readonly number[], at: number) =>
  Math.min(...beats.map((beat) => Math.abs(beat - at)));

test('finds a steady 120 BPM kick within one frame at 30 fps', () => {
  const { samples, hit } = track(20);
  for (let at = 0.25; at < 20; at += 0.5) hit(at, 60, 0.8, 25);
  const { beats, bpm, confidence } = detectBeats(samples);
  assert.ok(Math.abs(bpm! - 120) < 1);
  assert.ok(confidence > MIN_BEAT_CONFIDENCE);
  for (let at = 1.25; at < 19; at += 0.5) assert.ok(near(beats, at) < 1 / 30);
});

function withOffBeatHat(level: number) {
  const { samples, hit } = track(20);
  for (let at = 0.25; at < 20; at += 0.5) {
    hit(at, 60, 0.8, 25);
    hit(at + 0.25, 0, level, 60);
  }
  const { beats } = detectBeats(samples);
  assert.ok(near(beats, 10.25) < 1 / 30);
  assert.ok(near(beats, 10.75) < 1 / 30);
}

test('stays on the kick when an off-beat hat is present', () => withOffBeatHat(0.1));
// Known limit: a loud, very bright hat between the kicks still wins.
test.fails('stays on the kick under a loud off-beat hat', () => withOffBeatHat(0.2));

test('follows a change of tempo', () => {
  const { samples, hit } = track(60);
  for (let at = 0; at < 30; at += 0.6) hit(at, 60, 0.8, 25);
  for (let at = 30; at < 60; at += 0.48) hit(at, 60, 0.8, 25);
  const { beats } = detectBeats(samples);
  for (let at = 1.2; at < 24; at += 0.6) assert.ok(near(beats, at) < 1 / 30);
  for (let at = 36.24; at < 58; at += 0.48) assert.ok(near(beats, at) < 1 / 30);
});

test('reports nothing for silence, a lone hit or an empty file', () => {
  const lone = track(10);
  lone.hit(5, 60, 0.8, 25);
  assert.deepEqual(detectBeats(new Float32Array(0)).beats, []);
  assert.deepEqual(detectBeats(track(10).samples).beats, []);
  assert.ok(detectBeats(lone.samples).confidence < MIN_BEAT_CONFIDENCE);
});

test('gives the same beats in slices, and lets other work run', async () => {
  const { samples, hit } = track(60);
  for (let at = 0.25; at < 60; at += 0.5) hit(at, 60, 0.8, 25);
  let turns = 0;
  const timer = setInterval(() => (turns += 1), 1);
  const sliced = await detectBeatsInSlices(samples);
  clearInterval(timer);
  assert.deepEqual(sliced, detectBeats(samples));
  assert.ok(turns > 3);
});
