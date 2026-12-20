import { it, expect } from 'vitest';
import { VoiceSession } from './voice-session.js';
import type { ChildProcess } from 'node:child_process';

it('keeps one worker across requests and refuses a decode limit exit', async () => {
  const session = new VoiceSession();
  const owner: { child: ChildProcess | null } = { child: null };
  const job = {
    bin: process.execPath,
    args: [
      '-e',
      `let n=0;require('readline').createInterface({input:process.stdin}).on('line',()=>{if(++n===8)process.exit(12);if(n===4)console.log('KATOR_DONE')})`,
    ],
    fields: ['សួស្តី', 'prompt', 'audio', 'out'],
    env: {},
    timeout: 5000,
    owner,
    cancelled: () => false,
  };
  try {
    expect(await session.run(job)).toBe(0);
    expect(await session.run(job)).toBe(12);
    expect(await session.run(job)).toBe(0);
  } finally {
    session.release();
  }
});
it('kills a stalled generation', async () => {
  const session = new VoiceSession();
  expect(
    await session.run({
      bin: process.execPath,
      args: ['-e', 'process.stdin.resume()'],
      env: {},
      fields: ['x'],
      owner: { child: null },
      timeout: 80,
      cancelled: () => false,
    }),
  ).toBe(-1);
});

it('restarts a warm persistent worker once after a mid-batch crash instead of failing immediately', async () => {
  const session = new VoiceSession();
  const owner: { child: ChildProcess | null } = { child: null };
  // Succeeds on first line (4 fields), then crashes with exit 1 on second line (8 fields).
  // A fresh restart succeeds on its first line (4 fields).
  const job = {
    bin: process.execPath,
    args: [
      '-e',
      `let n=0;require('readline').createInterface({input:process.stdin}).on('line',()=>{if(++n===4)console.log('KATOR_DONE');else if(n===8)process.exit(1)})`,
    ],
    fields: ['សួស្តី', 'prompt', 'audio', 'out'],
    env: {},
    timeout: 5000,
    owner,
    cancelled: () => false,
  };
  try {
    expect(await session.run(job)).toBe(0);
    // Warm crash on line 2 should auto-restart once and succeed on the fresh worker
    expect(await session.run(job)).toBe(0);
  } finally {
    session.release();
  }
});

it('runs up to 2 persistent workers concurrently when maxConcurrency is 2', async () => {
  const session = new VoiceSession();
  const makeJob = () => ({
    bin: process.execPath,
    args: [
      '-e',
      `let n=0;require('readline').createInterface({input:process.stdin}).on('line',()=>{if(++n%4===0)setTimeout(()=>console.log('KATOR_DONE'),120)})`,
    ],
    fields: ['សួស្តី', 'prompt', 'audio', 'out'],
    env: {},
    timeout: 5000,
    maxConcurrency: 2,
    owner: { child: null as ChildProcess | null },
    cancelled: () => false,
  });
  try {
    const t0 = performance.now();
    const results = await Promise.all([session.run(makeJob()), session.run(makeJob())]);
    const elapsed = performance.now() - t0;
    expect(results).toEqual([0, 0]);
    // Running sequentially with 120ms delay each would take >= 240ms + 2 spawns; parallel finishes faster
    expect(elapsed).toBeLessThan(1500);
  } finally {
    session.release();
  }
});
