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
