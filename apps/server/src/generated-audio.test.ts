import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { parseOverallPeakDb } from './media-export.js';
import { createProjectFromMedia } from './project-launch.js';
import { generatedAudioName } from './project/project-manager.js';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-generated-'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function synthesize(...args: string[]) {
  const made = spawnSync('ffmpeg', ['-v', 'error', ...args], { encoding: 'utf8' });
  expect(made.stderr).toBe('');
}

it('names a recording by the words it speaks, on one short line', () => {
  expect(generatedAudioName('  Hello\n\tthere\u0000 friend ')).toBe('Hello there friend');
  expect([...generatedAudioName('ក'.repeat(200))]).toHaveLength(60);
  expect(generatedAudioName('\n')).toBe('');
});

it('keeps that name on the asset once the proposal is approved', async () => {
  const mediaDir = path.join(root, 'media');
  fs.mkdirSync(mediaDir);
  synthesize(...['-f', 'lavfi', '-i', 'color=s=64x64:r=30:d=1', path.join(mediaDir, 'clip.mp4')]);
  const take = path.join(root, 'take.wav');
  synthesize(...['-f', 'lavfi', '-i', 'sine=d=0.5', take]);
  const { manager, metadata } = createProjectFromMedia({
    projectDir: path.join(root, 'project'),
    mediaDir,
    stateDir: path.join(root, 'state'),
  });
  const audio = await manager.prepareGeneratedAudio(take, 'Welcome to Kator');
  const { rateNumerator, rateDenominator } = audio.duration;
  const zero = createRationalTime('0', rateNumerator, rateDenominator);
  const proposal = await manager.stageProposal({
    sessionId: null,
    generatedAudio: true,
    summary: 'Speech',
    request: {
      requestId: 'speech-test',
      projectId: metadata.projectId,
      baseRevision: metadata.activeRevision,
      actor: 'agent',
      commands: [
        { kind: 'addTrack', trackId: 'audio-speech', trackKind: 'audio' },
        {
          kind: 'insertClip',
          trackId: 'audio-speech',
          clipId: 'speech-1',
          mediaId: audio.assetId,
          at: zero,
          sourceIn: zero,
          sourceOut: audio.duration,
        },
      ],
    },
  });
  await manager.approveProposal(proposal.proposalId, metadata.activeRevision);
  const saved = manager.readState().metadata.assets.find((a) => a.assetId === audio.assetId);
  expect(saved?.displayName).toBe('Welcome to Kator');
  manager.close();
}, 30_000);

it('reads the overall peak and treats silence as unknown', () => {
  expect(parseOverallPeakDb('[x] Overall\n[x] Peak level dB: 1.402311\n')).toBeCloseTo(1.4);
  expect(parseOverallPeakDb('[x] Peak level dB: -inf')).toBeUndefined();
  expect(parseOverallPeakDb('')).toBeUndefined();
});
