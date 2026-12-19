import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type {
  DubbingCue,
  DubbingCueStatus,
  DubbingCueWarning,
  DubbingVoiceAssignment,
} from '@kator/contracts';
import { validateWavBuffer } from './tts-generation.js';

export const MAX_GENTLE_TEMPO = 1.12;
export const RUNAWAY_TTS_RATIO = 2.2;
export const RUNAWAY_TTS_MIN_MS = 6_000;
export const MIN_AUDIO_DURATION_MS = 200;
export const CLIPPING_PEAK_THRESHOLD = 0.998;
export const SILENCE_RMS_THRESHOLD = 0.002;
export const MAX_TTS_RETRIES = 2;

export interface CueAudioAnalysis {
  readonly durationMs: number;
  readonly sampleRate: number;
  readonly channels: number;
  readonly peak: number;
  readonly rms: number;
  readonly clipping: boolean;
  readonly silent: boolean;
}

export interface DurationFitDecision {
  readonly budgetMs: number;
  readonly appliedTempo: number;
  readonly status: DubbingCueStatus;
  readonly warnings: readonly DubbingCueWarning[];
  readonly needsRegeneration: boolean;
}

export interface CueSynthesizerInput {
  readonly cue: DubbingCue;
  readonly voice: DubbingVoiceAssignment;
  readonly attempt: number;
}

export interface CueSynthesizerOutput {
  readonly generationId: string;
  readonly filePath: string;
  readonly durationMs: number;
}

export type CueSynthesizer = (input: CueSynthesizerInput) => Promise<CueSynthesizerOutput>;

/**
 * Deterministic cache key for a cue's synthesized audio so unaffected cues are reused
 * without re-running VoxPocket when another line is edited.
 */
export function computeCueCacheKey(
  cue: Pick<DubbingCue, 'spokenText' | 'speakerId' | 'startMs' | 'endMs'>,
  voice: Pick<DubbingVoiceAssignment, 'referenceId' | 'pitchRatio'>,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        spokenText: cue.spokenText.trim(),
        speakerId: cue.speakerId,
        referenceId: voice.referenceId,
        pitchRatio: Number(voice.pitchRatio.toFixed(3)),
        budgetWindow: cue.endMs - cue.startMs,
      }),
    )
    .digest('hex')
    .slice(0, 24);
}

/**
 * Computes the non-overlapping time budget for cue `index` in milliseconds.
 * Allows up to 280 ms gentle tail spill if the next cue is far enough away,
 * while always preserving at least a 40 ms gap before the next cue.
 */
export function computeCueBudgetMs(
  cues: readonly Pick<DubbingCue, 'startMs' | 'endMs'>[],
  index: number,
  totalDurationMs?: number,
): number {
  const cue = cues[index]!;
  const next = cues[index + 1];
  const tailLimit =
    next !== undefined
      ? Math.min(cue.endMs + 280, next.startMs - 40)
      : totalDurationMs !== undefined
        ? Math.min(cue.endMs + 280, totalDurationMs - 30)
        : cue.endMs + 280;
  return Math.max(100, tailLimit - cue.startMs);
}

/**
 * Inspects a 16-bit PCM WAV buffer for peak clipping and RMS silence.
 */
export function analyzePcmWav(buf: Buffer): CueAudioAnalysis {
  const info = validateWavBuffer(buf);
  let dataOffset = 12;
  while (dataOffset + 8 <= buf.length) {
    const id = buf.toString('ascii', dataOffset, dataOffset + 4);
    const size = buf.readUInt32LE(dataOffset + 4);
    if (id === 'data') {
      dataOffset += 8;
      break;
    }
    dataOffset += 8 + size + (size % 2);
  }

  let peak = 0;
  let sumSq = 0;
  let sampleCount = 0;
  if (info.bitsPerSample === 16) {
    const end = Math.min(buf.length, dataOffset + info.dataBytes);
    for (let i = dataOffset; i + 1 < end; i += 2) {
      const sample = buf.readInt16LE(i) / 32768;
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
      sumSq += sample * sample;
      sampleCount += 1;
    }
  }
  const rms = sampleCount > 0 ? Math.sqrt(sumSq / sampleCount) : 0;
  return {
    durationMs: info.durationMs,
    sampleRate: info.sampleRate,
    channels: info.channels,
    peak,
    rms,
    clipping: peak >= CLIPPING_PEAK_THRESHOLD,
    silent: rms < SILENCE_RMS_THRESHOLD,
  };
}

/**
 * Deterministic duration-fitting and quality gate.
 * - Gentle tempo stretch up to 1.12x (~12%).
 * - Detects runaway TTS (e.g. 12.8s for a short line) and triggers regeneration rather than truncating.
 * - Flags larger duration mismatches as `flagged_duration` for rephrase/review; never truncates.
 */
export function evaluateDurationFit(input: {
  readonly generatedDurationMs: number;
  readonly budgetMs: number;
  readonly spokenText: string;
  readonly analysis?: CueAudioAnalysis | undefined;
}): DurationFitDecision {
  const warnings: DubbingCueWarning[] = [];
  const { generatedDurationMs, budgetMs, spokenText, analysis } = input;

  if (generatedDurationMs < MIN_AUDIO_DURATION_MS || analysis?.silent) {
    warnings.push('short_audio');
    return {
      budgetMs,
      appliedTempo: 1,
      status: 'flagged_quality',
      warnings,
      needsRegeneration: true,
    };
  }

  if (analysis?.clipping) {
    warnings.push('clipping_detected');
  }

  const runawayThreshold = Math.max(budgetMs * RUNAWAY_TTS_RATIO, RUNAWAY_TTS_MIN_MS);
  if (generatedDurationMs > runawayThreshold) {
    warnings.push('runaway_tts');
    warnings.push('duration_overflow');
    return {
      budgetMs,
      appliedTempo: 1,
      status: 'flagged_duration',
      warnings,
      needsRegeneration: true,
    };
  }

  // Heuristic for suspicious repetition: > 450 ms per spoken character on a multi-second clip
  const charCount = Math.max(1, spokenText.replace(/\s+/g, '').length);
  if (generatedDurationMs > 4_000 && generatedDurationMs / charCount > 450) {
    warnings.push('repetition_suspected');
  }

  const requiredTempo = generatedDurationMs / budgetMs;
  if (requiredTempo <= 1.0) {
    return {
      budgetMs,
      appliedTempo: 1,
      status: warnings.length > 0 ? 'flagged_quality' : 'ready',
      warnings,
      needsRegeneration: false,
    };
  }

  if (requiredTempo <= MAX_GENTLE_TEMPO) {
    return {
      budgetMs,
      appliedTempo: Number(requiredTempo.toFixed(3)),
      status: warnings.length > 0 ? 'flagged_quality' : 'ready',
      warnings,
      needsRegeneration: false,
    };
  }

  // Exceeds gentle stretch (~12%): never truncate; flag for rephrase or regeneration
  warnings.push('duration_overflow');
  return {
    budgetMs,
    appliedTempo: MAX_GENTLE_TEMPO,
    status: 'flagged_duration',
    warnings,
    needsRegeneration: false,
  };
}

/**
 * Batch subtitle-to-speech runner with cache reuse, lock preservation, runaway-TTS retry,
 * and deterministic duration fitting. Never clones unauthorized voices.
 */
export async function synthesizeDubbingBatch(input: {
  readonly cues: readonly DubbingCue[];
  readonly voices: readonly DubbingVoiceAssignment[];
  readonly synthesizer: CueSynthesizer;
  readonly totalDurationMs?: number | undefined;
  readonly onProgress?: ((completed: number, total: number) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<{
  readonly cues: readonly DubbingCue[];
  readonly generatedPaths: ReadonlyMap<string, string>;
  readonly runawayPrevented: number;
}> {
  const voiceBySpeaker = new Map(input.voices.map((v) => [v.speakerId, v]));
  const updatedCues: DubbingCue[] = [];
  const generatedPaths = new Map<string, string>();
  let runawayPrevented = 0;

  for (let i = 0; i < input.cues.length; i++) {
    if (input.signal?.aborted) {
      throw new Error('DUBBING_CANCELLED');
    }
    const cue = input.cues[i]!;
    const voice = voiceBySpeaker.get(cue.speakerId) ?? input.voices[0];
    if (!voice || !voice.referenceAuthorized) {
      updatedCues.push({
        ...cue,
        status: 'failed',
        warnings: [...cue.warnings],
      });
      input.onProgress?.(i + 1, input.cues.length);
      continue;
    }

    const cacheKey = computeCueCacheKey(cue, voice);
    if (cue.locked || (cue.cacheKey === cacheKey && cue.generationId && cue.status === 'ready')) {
      updatedCues.push(cue);
      input.onProgress?.(i + 1, input.cues.length);
      continue;
    }

    const budgetMs = computeCueBudgetMs(input.cues, i, input.totalDurationMs);
    let finalCue: DubbingCue | null = null;
    let finalPath: string | null = null;
    let hadWorkerRetry = false;

    for (let attempt = 1; attempt <= MAX_TTS_RETRIES + 1; attempt++) {
      try {
        const synth = await input.synthesizer({ cue, voice, attempt });
        const wavBuf = await fsp.readFile(synth.filePath);
        const analysis = analyzePcmWav(wavBuf);
        const fit = evaluateDurationFit({
          generatedDurationMs: analysis.durationMs,
          budgetMs,
          spokenText: cue.spokenText,
          analysis,
        });

        const warnings = [...fit.warnings];
        if (hadWorkerRetry && !warnings.includes('worker_retry')) {
          warnings.push('worker_retry');
        }

        if (fit.needsRegeneration && attempt <= MAX_TTS_RETRIES) {
          if (fit.warnings.includes('runaway_tts')) runawayPrevented += 1;
          hadWorkerRetry = true;
          continue;
        }

        finalPath = synth.filePath;
        finalCue = {
          ...cue,
          status: fit.status,
          generationId: synth.generationId,
          generatedDurationMs: analysis.durationMs,
          appliedTempo: fit.appliedTempo,
          appliedPitch: voice.pitchRatio,
          warnings,
          cacheKey,
        };
        break;
      } catch (err) {
        if (err instanceof Error && err.message === 'TTS_REFERENCE_UNAUTHORIZED') {
          throw err;
        }
        hadWorkerRetry = true;
        if (attempt > MAX_TTS_RETRIES) {
          finalCue = {
            ...cue,
            status: 'failed',
            warnings: ['worker_retry'],
          };
        }
      }
    }

    if (finalCue) updatedCues.push(finalCue);
    if (finalPath && finalCue?.generationId) {
      generatedPaths.set(finalCue.id, finalPath);
    }
    input.onProgress?.(i + 1, input.cues.length);
  }

  return { cues: updatedCues, generatedPaths, runawayPrevented };
}

/**
 * Formats cues into standard SRT text using `captionText` (readable Khmer subtitles).
 */
export function formatDubbingSrt(cues: readonly DubbingCue[]): string {
  const fmt = (ms: number) => {
    const clamped = Math.max(0, Math.round(ms));
    const h = Math.floor(clamped / 3_600_000);
    const m = Math.floor((clamped % 3_600_000) / 60_000);
    const s = Math.floor((clamped % 60_000) / 1_000);
    const rem = clamped % 1_000;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(rem).padStart(3, '0')}`;
  };
  return cues
    .map((cue, idx) => {
      const text = cue.captionText.replace(/\|/g, '\n');
      return `${idx + 1}\n${fmt(cue.startMs)} --> ${fmt(cue.endMs)}\n${text}\n`;
    })
    .join('\n');
}

export function resolveDubbingAudioOutputDir(projectStateDir: string, sessionId: string): string {
  return path.join(projectStateDir, 'dubbing', sessionId);
}
