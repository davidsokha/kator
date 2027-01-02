import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  BUILTIN_KHMER_VOICE_PRESETS,
  KOKORO_DEFAULT_VOICE_ID,
  KOKORO_VOICES,
  isKokoroVoiceId as isEnglish,
  type MediaAssetRecord,
  type ProjectMetadata,
} from '@kator/contracts';
import { rationalTimeToSeconds } from '@kator/core';
import { acquireAsrTranscript, asrModelAvailable } from '../asr-acquisition.js';
import { detectSourceLanguage } from '../dubbing-translation.js';
import { MAX_GENTLE_TEMPO } from '../dubbing-tts.js';
import { resolveKrama } from '../krama.js';
import type { LocalModelManager } from '../local-models.js';
import type { LocalTaskSupervisor } from '../local-tasks.js';
import { ServerOperationError } from '../project/project-manager.js';
import { resolveRuntimeTool } from '../runtime-tools.js';
import {
  TtsGenerationError,
  generateEnglishSpeech,
  generateKhmerSpeech,
  speechInventory,
  ttsModelAvailable,
  validateWavBuffer,
} from '../tts-generation.js';
import { resolveBuiltinVoicePreset } from '../voice-presets.js';
import { WaitingJobs } from './waiting-jobs.js';

const run = promisify(execFile);
const TEMPO_TIMEOUT_MS = 60_000;
export const MAX_SPEECH_LINES = 40;
export const MAX_SPEECH_LINE_CHARS = 500;
/** Lines made before are not made again when an agent changes some of them. */
const REMEMBERED_LINES = 400;

/**
 * The Khmer voices an agent may speak with: only the ones that come with Kator, which are
 * recordings of nobody. Voices on this computer that belong to a person are for the user to choose.
 */
export const AGENT_VOICES = BUILTIN_KHMER_VOICE_PRESETS.map(({ id, label }) => ({ id, label }));

/** The English voices are for narration only: a dub is Khmer. */
const englishVoiceIds = (gender: 'female' | 'male', accent: 'american' | 'british') =>
  KOKORO_VOICES.filter((voice) => voice.gender === gender && voice.accent === accent)
    .map(({ id }) => id)
    .join(', ');
/** Best first in each group, as their makers grade them. */
export const ENGLISH_VOICES_TEXT = `American women: ${englishVoiceIds('female', 'american')}; American men: ${englishVoiceIds('male', 'american')}; British women: ${englishVoiceIds('female', 'british')}; British men: ${englishVoiceIds('male', 'british')}`;
export const SPEECH_VOICES: readonly { readonly id: string; readonly label: string }[] = [
  ...AGENT_VOICES,
  ...KOKORO_VOICES.map(({ id, name }) => ({ id, label: name })),
];

/**
 * How fast each take of an English line is said. The engine reads the same words the same way
 * every time, so only another pace gives another reading.
 */
const ENGLISH_PACES = [1, 0.93, 1.07, 0.96, 1.04, 0.9, 1.1, 0.87, 1.13];

export interface SpeechLine {
  readonly text: string;
  readonly voiceId: string;
  readonly maxSeconds?: number | undefined;
  /** Another number is another reading of the same words. */
  readonly take?: number | undefined;
}

/** One recording, or without `mediaId` only the reason why there is none. */
interface SpokenLine {
  readonly mediaId?: string;
  readonly seconds?: number;
  readonly sourceOutTicks?: string;
  readonly tempo?: number;
  /** What speech recognition on this computer made of it. */
  readonly heard?: string;
  readonly problem?: string;
}

interface MadeLine {
  readonly line: SpokenLine;
  /** The recording, until it is checked. */
  readonly unchecked?: MediaAssetRecord;
}

/** Speaks one text into a WAV file in `outputDir`, and returns its path. */
export type SpeakLine = (input: {
  readonly text: string;
  readonly voiceId: string;
  readonly take?: number | undefined;
  readonly outputDir: string;
  readonly signal: AbortSignal;
}) => Promise<string>;

/** Writes down the speech in a recording; undefined when that is not possible here. */
export type HearLine = (
  recording: Pick<MediaAssetRecord, 'assetId' | 'sha256' | 'locator' | 'duration' | 'displayName'>,
  voiceId: string,
) => Promise<string | undefined>;

/** What makes and checks speech on this computer. */
export interface Voice {
  readonly speak: SpeakLine;
  /** Refuses when one of these voices cannot speak now. */
  readonly ready: (voiceIds: readonly string[]) => Promise<void>;
  readonly hear: HearLine;
}

/** Quiet put around a recording before it is checked, in milliseconds. */
const QUIET_MS = 400;

/**
 * Copies a recording with quiet around it. Speech ends where its last sound ends, and recognition
 * mishears a first or last word that has no quiet beside it.
 */
export async function surroundWithQuiet(
  file: string,
  copy: string,
  signal?: AbortSignal,
): Promise<void> {
  const quiet = `adelay=${String(QUIET_MS)}:all=1,apad=pad_dur=${String(QUIET_MS)}ms`;
  await run(
    resolveRuntimeTool('ffmpeg'),
    [
      ...['-v', 'error', '-nostdin', '-y', '-i', file],
      ...['-af', quiet, '-map_metadata', '-1', '-c:a', 'pcm_s16le', copy],
    ],
    { timeout: TEMPO_TIMEOUT_MS, signal },
  );
}

/**
 * Copies a recording without the quiet around its words, but for a breath. The English voice puts
 * about 0.3 s before them and 0.5 s after, which would count against the time a line has.
 */
export async function trimQuiet(file: string, copy: string, signal?: AbortSignal): Promise<void> {
  const start = 'silenceremove=start_periods=1:start_silence=0.06:start_threshold=-50dB';
  await run(
    resolveRuntimeTool('ffmpeg'),
    [
      ...['-v', 'error', '-nostdin', '-y', '-i', file],
      ...['-af', `${start},areverse,${start},areverse`, '-map_metadata', '-1'],
      ...['-fflags', '+bitexact', '-c:a', 'pcm_s16le', copy],
    ],
    { timeout: TEMPO_TIMEOUT_MS, signal },
  );
}

/** As loud as the music Kator comes with, and near what phones and social sites play films at. */
const SPEECH_LUFS = -16;
/** More than this would mostly lift noise. */
const MAX_SPEECH_GAIN_DB = 20;

/**
 * Copies a recording at the loudness of a finished film. The voice engines speak at about -26 LUFS,
 * which made every film quiet. One gain for the whole line keeps its expression; only the highest
 * peaks are held down.
 */
export async function levelSpeech(file: string, copy: string, signal?: AbortSignal): Promise<void> {
  const ffmpeg = resolveRuntimeTool('ffmpeg');
  const options = { timeout: TEMPO_TIMEOUT_MS, signal };
  // Heard four times over: loudness is not measured below 0.4 s, and a line can be one word.
  const { stderr } = await run(
    ffmpeg,
    [
      ...['-hide_banner', '-nostats', '-nostdin', '-stream_loop', '3', '-i', file],
      ...['-af', 'ebur128=framelog=quiet', '-f', 'null', '-'],
    ],
    options,
  );
  const loudness = Number(/\bI:\s*(-?[\d.]+) LUFS/.exec(stderr)?.[1]);
  // Silence reads as -70.
  const gain =
    loudness > -69 ? Math.min(MAX_SPEECH_GAIN_DB, Math.max(-20, SPEECH_LUFS - loudness)) : 0;
  const level = `volume=${gain.toFixed(2)}dB:precision=double,alimiter=limit=0.75:attack=5:release=60:level=disabled:latency=1`;
  await run(
    ffmpeg,
    [
      ...['-v', 'error', '-nostdin', '-y', '-i', file, '-af', level, '-map_metadata', '-1'],
      ...['-fflags', '+bitexact', '-c:a', 'pcm_s16le', copy],
    ],
    options,
  );
}

const refuse = (message: string) => new ServerOperationError('UNSUPPORTED_MUTATION', message, 400);

export function parseSpeechLines(value: unknown): readonly SpeechLine[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_SPEECH_LINES) {
    throw refuse(`make_speech needs 1 to ${String(MAX_SPEECH_LINES)} lines`);
  }
  return value.map((item: unknown, index) => {
    const line = (item !== null && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const { voiceId, maxSeconds, take } = line;
    const text = typeof line['text'] === 'string' ? line['text'].trim() : '';
    const name = `Line ${String(index + 1)}`;
    if (!text || text.length > MAX_SPEECH_LINE_CHARS) {
      throw refuse(`${name} needs text of up to ${String(MAX_SPEECH_LINE_CHARS)} characters`);
    }
    if (!SPEECH_VOICES.some(({ id }) => id === voiceId)) {
      throw refuse(
        `${name} needs a voiceId from the list in make_speech. Other voices are for the user to choose under Voice`,
      );
    }
    const english = isEnglish(voiceId as string);
    if (detectSourceLanguage([text]) !== (english ? 'en' : 'km')) {
      throw refuse(
        english
          ? `${name} is not English, and its voice speaks only English. Use a Khmer voice for Khmer, and translate other languages first`
          : `${name} is not Khmer, and its voice speaks only Khmer. Use ${KOKORO_DEFAULT_VOICE_ID} for English, and translate other languages first`,
      );
    }
    if (
      maxSeconds !== undefined &&
      (typeof maxSeconds !== 'number' || !(maxSeconds >= 0.3 && maxSeconds <= 120))
    ) {
      throw refuse(`${name}: maxSeconds must be from 0.3 to 120`);
    }
    if (take !== undefined && !(Number.isInteger(take) && Number(take) >= 1 && Number(take) <= 9)) {
      throw refuse(`${name}: take must be a whole number from 1 to 9`);
    }
    return { text, voiceId: voiceId as string, maxSeconds, take: take as number | undefined };
  });
}

const NO_ENGLISH_MODEL =
  'English speech needs a voice model that is not installed. Tell the user to download Kokoro-82M in Settings → Local AI, then ask again.';

const NO_ENGLISH_VOICES = `That English voice is not installed. Use ${KOKORO_DEFAULT_VOICE_ID}, or tell the user to download Kokoro English voices in Settings → Local AI, then ask again.`;

export function speechFailure(error: unknown): unknown {
  if (!(error instanceof TtsGenerationError)) return error;
  const problem = (code: 'PROVIDER_UNAVAILABLE' | 'UNSUPPORTED_MUTATION', message: string) =>
    new ServerOperationError(code, message, code === 'PROVIDER_UNAVAILABLE' ? 503 : 422);
  switch (error.code) {
    case 'TTS_MODEL_NOT_INSTALLED':
      return problem(
        'PROVIDER_UNAVAILABLE',
        'Khmer speech needs a voice model that is not installed. Tell the user to download VoxPocket or VoxCPM2 in Settings → Local AI, then ask again.',
      );
    case 'TTS_WORKER_UNAVAILABLE':
      return problem(
        'PROVIDER_UNAVAILABLE',
        'This speech cannot be made on this computer: this build of Kator has no voice engine for it. Tell the user.',
      );
    case 'TTS_CANCELLED':
      return problem('PROVIDER_UNAVAILABLE', 'Making speech was stopped');
    case 'TTS_QUEUE_FULL':
      return problem('PROVIDER_UNAVAILABLE', 'Too much local work is waiting. Try again later.');
    case 'TTS_TIMEOUT':
      return problem('UNSUPPORTED_MUTATION', 'Making speech took too long and was stopped');
    default:
      return problem('UNSUPPORTED_MUTATION', 'The voice engine could not make this speech');
  }
}

/** Makes the speech agents ask for, on this computer and line by line. */
export class AgentSpeechMaker {
  private readonly jobs: WaitingJobs<{ readonly lines: readonly SpokenLine[] }>;
  private readonly made = new Map<string, MadeLine>();

  constructor(
    private readonly outputDir: string,
    private readonly speak: SpeakLine,
    /** Refuses when a voice cannot speak now, before a job starts. */
    private readonly ready: Voice['ready'] = async () => undefined,
    waitMs?: number,
    private readonly hear: HearLine = async () => undefined,
  ) {
    this.jobs = new WaitingJobs(
      'Still speaking. Call make_speech again with only this jobId to wait for it.',
      waitMs,
    );
  }

  async make(input: {
    readonly lines: readonly SpeechLine[];
    readonly metadata: ProjectMetadata;
    /** Keeps a recording in the project's own media, named by its words. */
    readonly keep: (file: string, text: string) => Promise<MediaAssetRecord>;
    readonly signal?: AbortSignal | undefined;
  }) {
    try {
      await this.ready(input.lines.map(({ voiceId }) => voiceId));
    } catch (error) {
      throw speechFailure(error);
    }
    const { lines, metadata } = input;
    const { defaultTimebase: timebase, projectId } = metadata;
    const hash = (value: unknown) =>
      createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
    return this.jobs.run(
      hash([projectId, timebase, lines]),
      async (signal, progress) => {
        const keys = lines.map((line) => hash([projectId, timebase, line]));
        const remember = (key: string, made: MadeLine) => {
          this.made.set(key, made);
          if (this.made.size > REMEMBERED_LINES) {
            this.made.delete(this.made.keys().next().value!);
          }
        };
        const spoken: MadeLine[] = [];
        for (const [index, line] of lines.entries()) {
          const key = keys[index]!;
          const made = this.made.get(key) ?? (await this.line(line, timebase, input.keep, signal));
          // A line that failed is tried again when it is asked for again.
          if (made.line.mediaId) remember(key, made);
          spoken.push(made);
          progress(spoken.length / (2 * lines.length));
        }
        // Checked together at the end: recognition takes the place of the voice in memory, and
        // loading the voice again for each line takes longer than speaking it.
        const checked: SpokenLine[] = [];
        for (const [index, { line, unchecked }] of spoken.entries()) {
          const heard = unchecked && (await this.hear(unchecked, lines[index]!.voiceId));
          signal.throwIfAborted();
          const result = heard ? { ...line, heard: heard.slice(0, MAX_SPEECH_LINE_CHARS) } : line;
          if (unchecked) remember(keys[index]!, { line: result });
          checked.push(result);
          progress((lines.length + checked.length) / (2 * lines.length));
        }
        return { timebase, lines: checked };
      },
      input.signal,
    );
  }

  /** Waits for speech that an earlier call left running. */
  resume(jobId: unknown, signal?: AbortSignal) {
    return this.jobs.resume(jobId, signal);
  }

  /** Stops everything, when Kator closes or opens another project. */
  close(): void {
    this.jobs.close();
    this.made.clear();
  }

  private async line(
    { text, voiceId, maxSeconds, take }: SpeechLine,
    timebase: ProjectMetadata['defaultTimebase'],
    keep: (file: string, text: string) => Promise<MediaAssetRecord>,
    signal: AbortSignal,
  ): Promise<MadeLine> {
    await fsp.mkdir(this.outputDir, { recursive: true, mode: 0o700 });
    const work = await fsp.mkdtemp(path.join(this.outputDir, 'line-'));
    try {
      let file: string;
      try {
        file = await this.speak({ text, voiceId, take, outputDir: work, signal });
      } catch (error) {
        // Every attempt was silent, distorted or repeated itself. The other lines are still good.
        if (error instanceof TtsGenerationError && error.code === 'TTS_INVALID_OUTPUT') {
          return {
            line: {
              problem: 'Kator could not speak this line cleanly. Word it differently or split it.',
            },
          };
        }
        throw error;
      }
      const natural = validateWavBuffer(await fsp.readFile(file)).durationMs / 1000;
      let tempo = 1;
      if (maxSeconds !== undefined && natural > maxSeconds) {
        tempo = Math.min(MAX_GENTLE_TEMPO, natural / maxSeconds);
        const faster = path.join(work, 'faster.wav');
        await run(
          resolveRuntimeTool('ffmpeg'),
          [
            ...['-v', 'error', '-nostdin', '-y', '-i', file],
            ...['-af', `atempo=${tempo.toFixed(4)}`, '-map_metadata', '-1'],
            ...['-fflags', '+bitexact', '-c:a', 'pcm_s16le', faster],
          ],
          { timeout: TEMPO_TIMEOUT_MS, signal },
        );
        file = faster;
      }
      const levelled = path.join(work, 'levelled.wav');
      await levelSpeech(file, levelled, signal);
      const asset = await keep(levelled, text);
      signal.throwIfAborted();
      const seconds = rationalTimeToSeconds(asset.duration);
      const fps = timebase.rateNumerator / timebase.rateDenominator;
      // Changing the pace is exact to a few milliseconds only.
      const over = maxSeconds !== undefined && seconds > maxSeconds + 0.05;
      const line: SpokenLine = {
        mediaId: asset.assetId,
        seconds: Number(seconds.toFixed(2)),
        sourceOutTicks: String(Math.max(1, Math.floor(seconds * fps + 1e-6))),
        ...(tempo > 1 ? { tempo: Number(tempo.toFixed(2)) } : {}),
        ...(over
          ? {
              problem: `Too long for ${String(maxSeconds)} s, even spoken as fast as still sounds natural. Shorten the text or give it more time.`,
            }
          : {}),
      };
      return { line, unchecked: asset };
    } catch (error) {
      if (signal.aborted) throw speechFailure(new TtsGenerationError('TTS_CANCELLED'));
      throw speechFailure(error);
    } finally {
      await fsp.rm(work, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
    }
  }
}

/** The voice engines of this computer, and its speech recognition. */
export function localVoice(input: {
  readonly stateDir: string;
  readonly models: LocalModelManager;
  readonly tasks: LocalTaskSupervisor | undefined;
}): Voice {
  const { stateDir, models, tasks } = input;
  return {
    speak: async ({ text, voiceId, take, outputDir, signal }) => {
      if (!tasks) throw new TtsGenerationError('TTS_WORKER_UNAVAILABLE');
      if (isEnglish(voiceId)) {
        const speed = ENGLISH_PACES[(take ?? 1) - 1];
        const { filePath } = await generateEnglishSpeech({
          ...{ text, voiceId, speed, signal, models, tasks, outputDir },
        });
        const trimmed = path.join(outputDir, 'trimmed.wav');
        await trimQuiet(filePath, trimmed, signal);
        return trimmed;
      }
      const voice = await resolveBuiltinVoicePreset(voiceId, stateDir, { models, tasks, signal });
      if (!voice || !fs.existsSync(voice.audioPath)) {
        throw new TtsGenerationError('TTS_REFERENCE_INVALID');
      }
      const { filePath } = await generateKhmerSpeech({
        ...{ text, take: take ?? 1, quality: 'standard', signal, models, tasks, outputDir },
        referenceAudioPath: voice.audioPath,
        referenceText: voice.referenceText,
        referenceAuthorized: true,
      });
      return filePath;
    },
    ready: async (voiceIds) => {
      if (voiceIds.some(isEnglish)) {
        if (!tasks?.kokoroWorkerAvailability().available) {
          throw new TtsGenerationError('TTS_WORKER_UNAVAILABLE');
        }
        const { englishInstalled, englishVoicesInstalled } = await speechInventory(models);
        if (!englishInstalled) {
          throw new ServerOperationError('PROVIDER_UNAVAILABLE', NO_ENGLISH_MODEL, 503);
        }
        const others = voiceIds.some((id) => isEnglish(id) && id !== KOKORO_DEFAULT_VOICE_ID);
        if (others && !englishVoicesInstalled) {
          throw new ServerOperationError('PROVIDER_UNAVAILABLE', NO_ENGLISH_VOICES, 503);
        }
      }
      if (voiceIds.every(isEnglish)) return;
      if (!tasks?.ttsWorkerAvailability().available) {
        throw new TtsGenerationError('TTS_WORKER_UNAVAILABLE');
      }
      if (!(await ttsModelAvailable(models))) {
        throw new TtsGenerationError('TTS_MODEL_NOT_INSTALLED');
      }
    },
    hear: async (asset, voiceId) => {
      const language = isEnglish(voiceId) ? 'en' : 'km';
      let mode: 'fast' | 'accurate' = 'accurate';
      if (language === 'km') {
        if (!tasks?.kramaAvailable() || !(await resolveKrama(models))) return undefined;
      } else {
        const can = async (kind: typeof mode) =>
          Boolean(tasks?.asrWorkerAvailability(kind).available) &&
          (await asrModelAvailable(models, kind));
        if (!(await can('accurate'))) mode = 'fast';
        if (!tasks || (mode === 'fast' && !(await can('fast')))) return undefined;
      }
      const outputDir = path.join(stateDir, 'agent-speech');
      let work: string | undefined;
      try {
        await fsp.mkdir(outputDir, { recursive: true, mode: 0o700 });
        work = await fsp.mkdtemp(path.join(outputDir, 'check-'));
        const locator = path.join(work, 'quiet.wav');
        await surroundWithQuiet(asset.locator, locator);
        const { transcript } = await acquireAsrTranscript({
          ...{ asset: { ...asset, locator }, mode, language, models, tasks },
          durationSeconds: rationalTimeToSeconds(asset.duration) + (2 * QUIET_MS) / 1000,
          commit: () => undefined,
        });
        // Long lines come back as several rows of a caption.
        return transcript.cues
          .map((cue) => cue.text)
          .join(' ')
          .replace(/\s+/gu, ' ');
      } catch {
        // The recording is still good; it is only not checked.
        return undefined;
      } finally {
        if (work)
          await fsp
            .rm(work, { recursive: true, force: true, maxRetries: 5 })
            .catch(() => undefined);
      }
    },
  };
}

/** Speech from the voice engine of this computer. */
export function localSpeech(input: Parameters<typeof localVoice>[0]): AgentSpeechMaker {
  const { speak, ready, hear } = localVoice(input);
  const dir = path.join(input.stateDir, 'agent-speech');
  return new AgentSpeechMaker(dir, speak, ready, undefined, hear);
}
