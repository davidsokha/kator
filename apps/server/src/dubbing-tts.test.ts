import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DubbingCue, DubbingVoiceAssignment } from '@kator/contracts';
import {
  MAX_GENTLE_TEMPO,
  analyzePcmWav,
  computeCueBudgetMs,
  computeCueCacheKey,
  evaluateDurationFit,
  formatDubbingSrt,
  synthesizeDubbingBatch,
  trimPcmWavSilence,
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

  it('computes non-overlapping cue budgets, borrows unused silence, and formats SRT cleanly', () => {
    const tightBudget = computeCueBudgetMs(
      [
        { startMs: 1000, endMs: 2500 },
        { startMs: 2600, endMs: 4000 },
      ],
      0,
    );
    expect(tightBudget).toBe(1560); // 2600 - 40 - 1000

    // With 2000ms of silence before the next cue, borrows up to 1200ms without overlapping
    const silenceBorrowBudget = computeCueBudgetMs(
      [
        { startMs: 1000, endMs: 2500 },
        { startMs: 4500, endMs: 6000 },
      ],
      0,
    );
    expect(silenceBorrowBudget).toBe(2700); // (2500 + 1200) - 1000

    const srt = formatDubbingSrt([makeCue({ captionText: 'Line 1|Line 2' })]);
    expect(srt).toContain('00:00:07,050 --> 00:00:08,600');
    expect(srt).toContain('Line 1\nLine 2');
  });

  it('upgrades cached flagged_duration cues to ready when borrowed silence fits without regenerating', async () => {
    const flaggedCue = makeCue({
      id: 'cue-refit',
      startMs: 1000,
      endMs: 2500,
      status: 'flagged_duration',
      generationId: 'gen-cached',
      generatedDurationMs: 2400,
      appliedTempo: MAX_GENTLE_TEMPO,
      warnings: ['duration_overflow'],
    });
    const cachedFlagged: DubbingCue = {
      ...flaggedCue,
      cacheKey: computeCueCacheKey(flaggedCue, VOICE),
    };
    const nextCue = makeCue({
      id: 'cue-next',
      index: 1,
      startMs: 4500,
      endMs: 6000,
      status: 'ready',
      generationId: 'gen-next',
      generatedDurationMs: 1200,
    });
    const cachedNext: DubbingCue = {
      ...nextCue,
      cacheKey: computeCueCacheKey(nextCue, VOICE),
    };

    let synthCalls = 0;
    const res = await synthesizeDubbingBatch({
      cues: [cachedFlagged, cachedNext],
      voices: [VOICE],
      synthesizer: async () => {
        synthCalls += 1;
        throw new Error('should not regenerate cached clips that fit borrowed silence');
      },
    });
    expect(synthCalls).toBe(0);
    expect(res.cues[0]!.status).toBe('ready');
    expect(res.cues[0]!.warnings).not.toContain('duration_overflow');
    expect(res.cues[0]!.generationId).toBe('gen-cached');
  });

  it('trims leading and trailing silence padding from PCM WAVs without clipping speech', () => {
    // 400ms leading silence + 1100ms speech + 400ms trailing silence = 1900ms total
    const sampleRate = 24000;
    const totalSamples = Math.round(1.9 * sampleRate);
    const dataBytes = totalSamples * 2;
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
    const speechStart = Math.round(0.4 * sampleRate);
    const speechEnd = Math.round(1.5 * sampleRate);
    for (let i = speechStart; i < speechEnd; i++) {
      const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.25 * 32767);
      buf.writeInt16LE(val, 44 + i * 2);
    }

    const { buffer: trimmed, trimmed: didTrim } = trimPcmWavSilence(buf);
    expect(didTrim).toBe(true);
    const info = analyzePcmWav(trimmed);
    // 1100ms speech + 25ms head pad + 35ms tail pad ≈ 1160ms
    expect(info.durationMs).toBeGreaterThanOrEqual(1120);
    expect(info.durationMs).toBeLessThanOrEqual(1220);
    expect(info.silent).toBe(false);
  });

  it('synthesizes cues in parallel when concurrency is 2 while preserving cue order', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-dub-par-'));
    tempDirs.push(dir);
    let inFlight = 0;
    let maxInFlight = 0;
    const cues = [
      makeCue({ id: 'c1', index: 0, startMs: 0, endMs: 2000, spokenText: 'បន្ទាត់ទី១' }),
      makeCue({ id: 'c2', index: 1, startMs: 2500, endMs: 4500, spokenText: 'បន្ទាត់ទី២' }),
      makeCue({ id: 'c3', index: 2, startMs: 5000, endMs: 7000, spokenText: 'បន្ទាត់ទី៣' }),
      makeCue({ id: 'c4', index: 3, startMs: 7500, endMs: 9500, spokenText: 'បន្ទាត់ទី៤' }),
    ];
    const res = await synthesizeDubbingBatch({
      cues,
      voices: [VOICE],
      concurrency: 2,
      synthesizer: async ({ cue }) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, cue.index % 2 === 0 ? 40 : 15));
        inFlight -= 1;
        const filePath = path.join(dir, `${cue.id}.wav`);
        await fsp.writeFile(filePath, makeToneWav(1200));
        return { generationId: `gen-${cue.id}`, filePath, durationMs: 1200 };
      },
    });
    expect(maxInFlight).toBe(2);
    expect(res.cues.map((c) => c.id)).toEqual(['c1', 'c2', 'c3', 'c4']);
    expect(res.cues.every((c) => c.status === 'ready')).toBe(true);
  });
});

it('separates cached takes by quality and preserves legacy standard keys', () => {
  const cue = makeCue();
  expect(computeCueCacheKey(cue, VOICE)).toBe(computeCueCacheKey(cue, VOICE, false, 'standard'));
  expect(
    new Set(
      (['standard', 'fast', 'balanced', 'studio'] as const).map((q) =>
        computeCueCacheKey(cue, VOICE, false, q),
      ),
    ).size,
  ).toBe(4);
});
