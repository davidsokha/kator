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

export const MAX_GENTLE_TEMPO = 1.3;
export const MAX_TAIL_BORROW_MS = 1_200;
export const MIN_CUE_GAP_MS = 40;
export const SILENCE_TRIM_THRESHOLD = 0.01; // -40 dB
export const SILENCE_TRIM_HEAD_PAD_MS = 25;
export const SILENCE_TRIM_TAIL_PAD_MS = 35;
export const SILENCE_TRIM_MIN_SAVED_MS = 40;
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

/** The reading to ask for: each attempt must differ, because the same one comes out the same. */
export function takeForAttempt(cue: Pick<DubbingCue, 'take'>, attempt: number): number {
  return (((cue.take ?? 1) + attempt - 2) % 9) + 1;
}

export type CueSynthesizer = (input: CueSynthesizerInput) => Promise<CueSynthesizerOutput>;

/**
 * Deterministic cache key for a cue's synthesized audio so unaffected cues are reused
 * without re-running VoxPocket when another line is edited.
 */
export function computeCueCacheKey(
  cue: Pick<DubbingCue, 'spokenText' | 'speakerId' | 'startMs' | 'endMs' | 'take'>,
  voice: Pick<DubbingVoiceAssignment, 'referenceId' | 'pitchRatio'>,
  premium = false,
  speechQuality: import('@kator/contracts').DubQuality = 'standard',
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        spokenText: cue.spokenText.trim(),
        speakerId: cue.speakerId,
        referenceId: voice.referenceId,
        pitchRatio: Number(voice.pitchRatio.toFixed(3)),
        ...(premium ? { model: 'voxcpm2-10' } : {}),
        ...(speechQuality === 'standard' ? {} : { speechQuality }),
        ...((cue.take ?? 1) > 1 ? { take: cue.take } : {}),
        budgetWindow: cue.endMs - cue.startMs,
      }),
    )
    .digest('hex')
    .slice(0, 24);
}

/**
 * Computes the non-overlapping time budget for cue `index` in milliseconds.
 * Borrows unused silence after `cue.endMs` (up to `MAX_TAIL_BORROW_MS`) when the
 * next cue is far enough away, while always preserving at least `MIN_CUE_GAP_MS`
 * before the next cue so dialogue never overlaps.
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
      ? Math.min(cue.endMs + MAX_TAIL_BORROW_MS, next.startMs - MIN_CUE_GAP_MS)
      : totalDurationMs !== undefined
        ? Math.min(cue.endMs + MAX_TAIL_BORROW_MS, totalDurationMs - 30)
        : cue.endMs + MAX_TAIL_BORROW_MS;
  return Math.max(100, tailLimit - cue.startMs);
}

/**
 * Trims dead leading and trailing silence from a 16-bit PCM WAV buffer while keeping a small
 * consonant-safe head/tail pad. Returns the original buffer if not 16-bit PCM, if audio would
 * become too short, or if less than `SILENCE_TRIM_MIN_SAVED_MS` would be removed.
 */
export function trimPcmWavSilence(buf: Buffer): {
  readonly buffer: Buffer;
  readonly trimmed: boolean;
} {
  const info = validateWavBuffer(buf);
  if (info.bitsPerSample !== 16) return { buffer: buf, trimmed: false };

  let dataHeaderOffset = 12;
  let foundData = false;
  while (dataHeaderOffset + 8 <= buf.length) {
    const id = buf.toString('ascii', dataHeaderOffset, dataHeaderOffset + 4);
    const size = buf.readUInt32LE(dataHeaderOffset + 4);
    if (id === 'data') {
      foundData = true;
      break;
    }
    dataHeaderOffset += 8 + size + (size % 2);
  }
  if (!foundData) return { buffer: buf, trimmed: false };

  const dataOffset = dataHeaderOffset + 8;
  const bytesPerFrame = info.channels * 2;
  const totalFrames = Math.floor(Math.min(info.dataBytes, buf.length - dataOffset) / bytesPerFrame);
  if (totalFrames <= 0) return { buffer: buf, trimmed: false };

  const windowFrames = Math.max(1, Math.round((info.sampleRate * 10) / 1000));
  let firstActiveFrame = -1;
  let lastActiveFrame = -1;

  for (let frame = 0; frame < totalFrames; frame += windowFrames) {
    const endFrame = Math.min(totalFrames, frame + windowFrames);
    let peak = 0;
    for (let f = frame; f < endFrame; f++) {
      for (let ch = 0; ch < info.channels; ch++) {
        const sample = Math.abs(buf.readInt16LE(dataOffset + f * bytesPerFrame + ch * 2) / 32768);
        if (sample > peak) peak = sample;
      }
    }
    if (peak >= SILENCE_TRIM_THRESHOLD) {
      if (firstActiveFrame === -1) firstActiveFrame = frame;
      lastActiveFrame = endFrame;
    }
  }

  if (firstActiveFrame === -1 || lastActiveFrame <= firstActiveFrame) {
    return { buffer: buf, trimmed: false };
  }

  const headPadFrames = Math.round((info.sampleRate * SILENCE_TRIM_HEAD_PAD_MS) / 1000);
  const tailPadFrames = Math.round((info.sampleRate * SILENCE_TRIM_TAIL_PAD_MS) / 1000);
  const startFrame = Math.max(0, firstActiveFrame - headPadFrames);
  const endFrame = Math.min(totalFrames, lastActiveFrame + tailPadFrames);
  const keptFrames = endFrame - startFrame;
  const keptDurationMs = (keptFrames / info.sampleRate) * 1000;
  const savedMs = ((totalFrames - keptFrames) / info.sampleRate) * 1000;

  if (keptDurationMs < MIN_AUDIO_DURATION_MS || savedMs < SILENCE_TRIM_MIN_SAVED_MS) {
    return { buffer: buf, trimmed: false };
  }

  const keptBytes = keptFrames * bytesPerFrame;
  const out = Buffer.alloc(dataOffset + keptBytes);
  buf.copy(out, 0, 0, dataOffset);
  buf.copy(
    out,
    dataOffset,
    dataOffset + startFrame * bytesPerFrame,
    dataOffset + endFrame * bytesPerFrame,
  );
  out.writeUInt32LE(out.length - 8, 4);
  out.writeUInt32LE(keptBytes, dataHeaderOffset + 4);
  return { buffer: out, trimmed: true };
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
  readonly premium?: boolean;
  readonly speechQuality?: import('@kator/contracts').DubQuality;
  readonly regenerateCueId?: string | undefined;
  readonly synthesizer: CueSynthesizer;
  readonly concurrency?: number | undefined;
  readonly existingPaths?: ReadonlyMap<string, string> | undefined;
  readonly onCueReady?: (cue: DubbingCue, path: string) => void;
  readonly totalDurationMs?: number | undefined;
  readonly onProgress?: ((completed: number, total: number) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<{
  readonly cues: readonly DubbingCue[];
  readonly generatedPaths: ReadonlyMap<string, string>;
  readonly runawayPrevented: number;
}> {
  const voiceBySpeaker = new Map(input.voices.map((v) => [v.speakerId, v]));
  const updatedCues = new Array<DubbingCue>(input.cues.length);
  const generatedPaths = new Map<string, string>();
  let runawayPrevented = 0;
  let nextIndex = 0;
  let completedCount = 0;
  let fatalError: unknown = null;

  const processCue = async (i: number) => {
    if (input.signal?.aborted) {
      throw new Error('DUBBING_CANCELLED');
    }
    const cue = input.cues[i]!;
    const voice = voiceBySpeaker.get(cue.speakerId) ?? input.voices[0];
    if (!voice || !voice.referenceAuthorized) {
      updatedCues[i] = {
        ...cue,
        status: 'failed',
        warnings: [...cue.warnings],
      };
      completedCount += 1;
      input.onProgress?.(completedCount, input.cues.length);
      return;
    }

    const budgetMs = computeCueBudgetMs(input.cues, i, input.totalDurationMs);
    const cacheKey = computeCueCacheKey(cue, voice, input.premium, input.speechQuality);
    if (cue.locked || (input.regenerateCueId && cue.id !== input.regenerateCueId)) {
      updatedCues[i] = cue;
      completedCount += 1;
      input.onProgress?.(completedCount, input.cues.length);
      return;
    }
    if (
      cue.cacheKey === cacheKey &&
      cue.generationId &&
      (cue.status === 'ready' ||
        cue.status === 'flagged_quality' ||
        cue.status === 'flagged_duration')
    ) {
      if (cue.status === 'flagged_duration' && cue.generatedDurationMs !== null) {
        let effectiveDurationMs = cue.generatedDurationMs;
        const existingPath = input.existingPaths?.get(cue.id);
        if (existingPath) {
          try {
            const rawBuf = await fsp.readFile(existingPath);
            const trimmed = trimPcmWavSilence(rawBuf);
            if (trimmed.trimmed) {
              await fsp.writeFile(existingPath, trimmed.buffer);
              effectiveDurationMs = analyzePcmWav(trimmed.buffer).durationMs;
            }
          } catch {
            // Keep existing duration if cached file cannot be trimmed
          }
        }
        const refit = evaluateDurationFit({
          generatedDurationMs: effectiveDurationMs,
          budgetMs,
          spokenText: cue.spokenText,
        });
        const preservedWarnings = cue.warnings.filter(
          (w) => w !== 'duration_overflow' && w !== 'runaway_tts',
        );
        const mergedWarnings = Array.from(new Set([...preservedWarnings, ...refit.warnings]));
        const hasQualityWarning = mergedWarnings.some(
          (w) => w === 'clipping_detected' || w === 'repetition_suspected' || w === 'short_audio',
        );
        updatedCues[i] = {
          ...cue,
          generatedDurationMs: effectiveDurationMs,
          status: refit.status === 'ready' && hasQualityWarning ? 'flagged_quality' : refit.status,
          appliedTempo: refit.appliedTempo,
          warnings: mergedWarnings,
        };
      } else {
        updatedCues[i] = cue;
      }
      completedCount += 1;
      input.onProgress?.(completedCount, input.cues.length);
      return;
    }
    let finalCue: DubbingCue | null = null;
    let finalPath: string | null = null;
    let hadWorkerRetry = false;

    for (let attempt = 1; attempt <= MAX_TTS_RETRIES + 1; attempt++) {
      if (input.signal?.aborted) {
        throw new Error('DUBBING_CANCELLED');
      }
      try {
        const synth = await input.synthesizer({ cue, voice, attempt });
        const rawWavBuf = await fsp.readFile(synth.filePath);
        const trimmed = trimPcmWavSilence(rawWavBuf);
        const wavBuf = trimmed.buffer;
        if (trimmed.trimmed) {
          await fsp.writeFile(synth.filePath, wavBuf);
        }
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

    if (finalCue) updatedCues[i] = finalCue;
    if (finalPath && finalCue?.generationId) {
      generatedPaths.set(finalCue.id, finalPath);
      input.onCueReady?.(finalCue, finalPath);
    }
    completedCount += 1;
    input.onProgress?.(completedCount, input.cues.length);
  };

  const workerCount = Math.min(Math.max(1, input.concurrency ?? 1), Math.max(1, input.cues.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!fatalError) {
        const i = nextIndex;
        if (i >= input.cues.length) break;
        nextIndex += 1;
        try {
          await processCue(i);
        } catch (err) {
          fatalError ??= err;
          break;
        }
      }
    }),
  );

  if (fatalError) throw fatalError;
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
