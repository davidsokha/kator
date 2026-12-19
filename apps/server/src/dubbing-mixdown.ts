import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { DubbingCue } from '@kator/contracts';
import type { SilenceInterval } from './dubbing-translation.js';
import { resolveRuntimeTool } from './runtime-tools.js';
import { validateWavBuffer } from './tts-generation.js';

function runFfmpeg(
  args: readonly string[],
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string }> {
  const ffmpeg = resolveRuntimeTool('ffmpeg') ?? 'ffmpeg';
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('DUBBING_CANCELLED'));
      return;
    }
    const child = spawn(ffmpeg, [...args], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const onAbort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.once('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) reject(new Error('DUBBING_CANCELLED'));
      else if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-400)}`));
    });
  });
}

/**
 * Detects silence intervals in a dialogue stem using FFmpeg `silencedetect`.
 * Used to filter hallucinated ASR cues during long silent passages (e.g. 75-115s in drama).
 */
export async function detectSilenceIntervals(
  wavPath: string,
  options: {
    readonly noiseDb?: number | undefined;
    readonly minDurationSec?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  } = {},
): Promise<readonly SilenceInterval[]> {
  const noiseDb = options.noiseDb ?? -38;
  const minDurationSec = options.minDurationSec ?? 2.0;
  const { stderr } = await runFfmpeg(
    [
      '-i',
      wavPath,
      '-af',
      `silencedetect=noise=${noiseDb}dB:d=${minDurationSec}`,
      '-f',
      'null',
      '-',
    ],
    options.signal,
  );

  const intervals: SilenceInterval[] = [];
  let currentStart: number | null = null;
  for (const line of stderr.split(/\r?\n/)) {
    const startMatch = line.match(/silence_start:\s*([0-9.]+)/);
    if (startMatch) {
      currentStart = Math.round(Number(startMatch[1]) * 1000);
      continue;
    }
    const endMatch = line.match(/silence_end:\s*([0-9.]+)/);
    if (endMatch && currentStart !== null) {
      const endMs = Math.round(Number(endMatch[1]) * 1000);
      if (endMs > currentStart) {
        intervals.push({ startMs: currentStart, endMs });
      }
      currentStart = null;
    }
  }
  return intervals;
}

export interface MixdownCueInput {
  readonly cue: DubbingCue;
  readonly wavPath: string;
}

/**
 * Builds a synchronized Khmer dub audio track (`dub-mix.wav`) at 44.1 kHz stereo PCM:
 * - Applies gentle tempo stretching (`atempo` up to 1.12x) and optional pitch shift per cue
 * - Places each cue at its exact `startMs` using FFmpeg `adelay` + `amix`
 * - Mixes over `meBedPath` (preserved music/effects bed) when provided, with gentle ducking
 * - Validates the resulting WAV before returning
 */
export async function mixDubbingAudio(input: {
  readonly cues: readonly MixdownCueInput[];
  readonly totalDurationMs: number;
  readonly outputPath: string;
  readonly meBedPath?: string | null | undefined;
  readonly meBedGain?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<{ readonly outputPath: string; readonly durationMs: number }> {
  await fsp.mkdir(path.dirname(input.outputPath), { recursive: true });
  const durationSec = Math.max(0.5, input.totalDurationMs / 1000);
  const args: string[] = ['-v', 'error', '-y'];
  const filterParts: string[] = [];
  const mixLabels: string[] = [];

  // Input 0: base bed (either preserved me_bed.wav or silent 44.1kHz stereo bed)
  if (input.meBedPath) {
    args.push('-i', input.meBedPath);
    const gain = input.meBedGain ?? 0.85;
    filterParts.push(
      `[0:a]aresample=44100,aformat=channel_layouts=stereo,volume=${gain},apad=whole_dur=${durationSec.toFixed(3)},atrim=0:${durationSec.toFixed(3)}[bed]`,
    );
    mixLabels.push('[bed]');
  } else {
    args.push('-f', 'lavfi', '-i', `anullsrc=r=44100:cl=stereo:d=${durationSec.toFixed(3)}`);
    filterParts.push(`[0:a]aformat=channel_layouts=stereo[bed]`);
    mixLabels.push('[bed]');
  }

  // Inputs 1..N: synthesized Khmer cues
  for (let i = 0; i < input.cues.length; i++) {
    const { cue, wavPath } = input.cues[i]!;
    const inputIdx = i + 1;
    args.push('-i', wavPath);

    const tempo =
      cue.appliedTempo && cue.appliedTempo > 1.001 ? Math.min(1.12, cue.appliedTempo) : 1.0;
    const delayMs = Math.max(0, Math.round(cue.startMs));
    const chain: string[] = ['aresample=44100', 'aformat=channel_layouts=stereo'];
    if (tempo > 1.001) {
      chain.push(`atempo=${tempo.toFixed(4)}`);
    }
    chain.push('afade=t=in:st=0:d=0.005');
    if (delayMs > 0) {
      chain.push(`adelay=${delayMs}|${delayMs}`);
    }
    const label = `[c${i}]`;
    filterParts.push(`[${inputIdx}:a]${chain.join(',')}${label}`);
    mixLabels.push(label);
  }

  filterParts.push(
    `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[out]`,
  );

  args.push(
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[out]',
    '-ar',
    '44100',
    '-ac',
    '2',
    '-c:a',
    'pcm_s16le',
    input.outputPath,
  );

  await runFfmpeg(args, input.signal);
  const buf = await fsp.readFile(input.outputPath);
  const info = validateWavBuffer(buf);
  return { outputPath: input.outputPath, durationMs: info.durationMs };
}
