import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DubbingCue, DubbingVoiceAssignment } from '@kator/contracts';
import {
  MAX_GENTLE_TEMPO,
  computeCueBudgetMs,
  computeCueCacheKey,
  evaluateDurationFit,
  formatDubbingSrt,
  synthesizeDubbingBatch,
} from './dubbing-tts.js';

function makeToneWav(durationMs: number, amplitude = 0.25, sampleRate = 24000): Buffer {
  const numSamples = Math.round((durationMs / 1000) * sampleRate);
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numSamples; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude * 32767);
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, val)), 44 + i * 2);
  }
  return buf;
}

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length > 0) {
    await fsp.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

const VOICE: DubbingVoiceAssignment = {
  speakerId: 'narrator',
  label: 'Narrator',
  role: 'narrator',
  referenceId: 'authorized-km-narrator',
  referenceAuthorized: true,
  pitchRatio: 1.0,
};

function makeCue(overrides: Partial<DubbingCue> = {}): DubbingCue {
  return {
    id: 'cue-1',
    index: 0,
    startMs: 7050,
    endMs: 8600,
    speakerId: 'narrator',
    sourceText: 'Are you crazy?',
    sourceOrigin: 'reconciled',
    captionText: 'បងឆ្កួតហើយមែនទេ?',
    spokenText: 'បងឆ្កួតហើយមែនទេ?',
    status: 'pending',
    locked: false,
    generationId: null,
    generatedDurationMs: null,
    appliedTempo: null,
    appliedPitch: null,
    warnings: [],
    cacheKey: null,
    ...overrides,
  };
}

describe('dubbing-tts', () => {
  it('applies gentle stretch up to 12% and flags larger mismatches without truncating', () => {
    const gentle = evaluateDurationFit({
      generatedDurationMs: 2180,
      budgetMs: 2000,
      spokenText: 'ថ្ងៃនេះយើងរៀបការណាបង!',
    });
    expect(gentle.status).toBe('ready');
    expect(gentle.appliedTempo).toBeLessThanOrEqual(MAX_GENTLE_TEMPO);
    expect(gentle.appliedTempo).toBeCloseTo(1.09, 2);

    const overflow = evaluateDurationFit({
      generatedDurationMs: 2800,
      budgetMs: 2000,
      spokenText: 'ថ្ងៃនេះយើងរៀបការណាបង!',
    });
    expect(overflow.status).toBe('flagged_duration');
    expect(overflow.warnings).toContain('duration_overflow');
  });

  it('catches 12.8s runaway TTS for a short line and retries instead of truncating', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-dub-tts-'));
    tempDirs.push(dir);
    let attempts = 0;
    const result = await synthesizeDubbingBatch({
      cues: [makeCue()],
      voices: [VOICE],
      synthesizer: async ({ attempt }) => {
        attempts = attempt;
        const filePath = path.join(dir, `attempt-${attempt}.wav`);
        // Attempt 1 reproduces the 12.8s runaway regression; Attempt 2 succeeds cleanly at 1.4s
        await fsp.writeFile(filePath, makeToneWav(attempt === 1 ? 12800 : 1400));
        return {
          generationId: `gen-${attempt}`,
          filePath,
          durationMs: attempt === 1 ? 12800 : 1400,
        };
      },
    });
    expect(attempts).toBe(2);
    expect(result.runawayPrevented).toBe(1);
    expect(result.cues[0]!.status).toBe('ready');
    expect(result.cues[0]!.warnings).toContain('worker_retry');
  });

  it('skips locked and cached cues, and refuses unauthorized voice references', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-dub-cache-'));
    tempDirs.push(dir);
    const cachedCue = makeCue({ id: 'cached', status: 'ready', generationId: 'gen-old' });
    const cachedWithKey: DubbingCue = {
      ...cachedCue,
      cacheKey: computeCueCacheKey(cachedCue, VOICE),
    };
    const lockedCue = makeCue({ id: 'locked', locked: true, status: 'locked' });
    let calls = 0;
    const res = await synthesizeDubbingBatch({
      cues: [cachedWithKey, lockedCue],
      voices: [VOICE],
      synthesizer: async () => {
        calls += 1;
        throw new Error('should not be called');
      },
    });
    expect(calls).toBe(0);
    expect(res.cues).toHaveLength(2);

    const unauth = await synthesizeDubbingBatch({
      cues: [makeCue()],
      voices: [{ ...VOICE, referenceAuthorized: false }],
      synthesizer: async () => {
        throw new Error('should not be called');
      },
    });
    expect(unauth.cues[0]!.status).toBe('failed');
  });

  it('computes non-overlapping cue budgets and formats SRT cleanly', () => {
    const budget = computeCueBudgetMs(
      [
        { startMs: 1000, endMs: 2500 },
        { startMs: 2600, endMs: 4000 },
      ],
      0,
    );
    expect(budget).toBe(1560); // 2600 - 40 - 1000
    const srt = formatDubbingSrt([makeCue({ captionText: 'Line 1|Line 2' })]);
    expect(srt).toContain('00:00:07,050 --> 00:00:08,600');
    expect(srt).toContain('Line 1\nLine 2');
  });
});
