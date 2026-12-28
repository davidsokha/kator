import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  BUILTIN_KHMER_VOICE_PRESETS,
  type DubbingCue,
  type EditCommand,
  type MediaAssetRecord,
  type DubbingVoiceAssignment,
} from '@kator/contracts';
import { createRationalTime, everyClip } from '@kator/core';
import {
  AudioSeparationError,
  type SeparationArtifactPaths,
  type getSeparationReadiness,
  type separateBackgroundAudio,
} from '../audio-separation.js';
import {
  AGENT_DUB_SOURCE,
  agentDubCommands,
  agentDubSignature,
  originalSounds,
  resolveDubPlacement,
} from '../dub-placement.js';
import { dubbingScope, saveDub, type DubbingRecord } from '../dubbing-checkpoint.js';
import { mixDubbingAudio } from '../dubbing-mixdown.js';
import type { DubbingRouteController } from '../dubbing-routes.js';
import { computeDubbingQualitySummary, createDubbingSession } from '../dubbing-session.js';
import { detectSourceLanguage } from '../dubbing-translation.js';
import {
  computeCueCacheKey,
  resolveDubbingAudioOutputDir,
  synthesizeDubbingBatch,
  takeForAttempt,
} from '../dubbing-tts.js';
import { ServerOperationError, type ProjectManager } from '../project/project-manager.js';
import { TtsGenerationError, validateWavBuffer } from '../tts-generation.js';
import {
  AGENT_VOICES,
  MAX_SPEECH_LINE_CHARS,
  speechFailure,
  type SpeechLine,
  type Voice,
} from './agent-speech.js';
import { WaitingJobs } from './waiting-jobs.js';

export const MAX_DUB_LINES = 60;
/** Times read from a transcript or subtitles can be off by a little at the edges of a clip. */
const EDGE_MS = 100;
/** Room for what recognition heard, well under the size limit of a reply. */
const MAX_HEARD_BYTES = 16 * 1024;

type Times = 'source' | 'timeline';
type Placement = NonNullable<ReturnType<typeof resolveDubPlacement>>;
interface DubLine extends SpeechLine {
  readonly startMs: number;
  readonly endMs: number;
}
type Dubs = Pick<DubbingRouteController, 'findDub' | 'openDub'>;
/** Takes the voices out of a recording and leaves its music and effects. */
interface MusicKeeper {
  readonly ready: () => ReturnType<typeof getSeparationReadiness>;
  readonly separate: (
    part: Omit<Parameters<typeof separateBackgroundAudio>[0], 'models'>,
  ) => Promise<SeparationArtifactPaths>;
}

const refuse = (message: string) => new ServerOperationError('UNSUPPORTED_MUTATION', message, 400);

/** Reads the lines, with times from the start of the clip. */
function parseDubLines(value: unknown, base: number, durationMs: number): readonly DubLine[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_DUB_LINES) {
    throw refuse(
      `dub_clip needs 1 to ${String(MAX_DUB_LINES)} lines. For more, split the clip and dub each piece`,
    );
  }
  let before = 0;
  return value.map((item: unknown, index) => {
    const line = (item !== null && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const name = `Line ${String(index + 1)}`;
    const text = typeof line['text'] === 'string' ? line['text'].trim() : '';
    if (!text || text.length > MAX_SPEECH_LINE_CHARS) {
      throw refuse(`${name} needs text of up to ${String(MAX_SPEECH_LINE_CHARS)} characters`);
    }
    if (detectSourceLanguage([text]) !== 'km') {
      throw refuse(`${name} is not Khmer. Kator dubs only into Khmer, so translate it first`);
    }
    const { voiceId, take } = line;
    if (!AGENT_VOICES.some(({ id }) => id === voiceId)) {
      throw refuse(
        `${name} needs a voiceId from the list in dub_clip. Other voices are for the user to choose in Dub`,
      );
    }
    if (take !== undefined && !(Number.isInteger(take) && Number(take) >= 1 && Number(take) <= 9)) {
      throw refuse(`${name}: take must be a whole number from 1 to 9`);
    }
    const [start, end] = [Number(line['startMs']) - base, Number(line['endMs']) - base];
    if (!(start >= -EDGE_MS && end <= durationMs + EDGE_MS)) {
      throw refuse(
        `${name} is outside the clip, which plays ${String(base)} to ${String(base + durationMs)} ms`,
      );
    }
    const startMs = Math.max(0, Math.round(start));
    const endMs = Math.min(durationMs, Math.round(end));
    if (endMs <= startMs) throw refuse(`${name} must end after it starts`);
    if (startMs < before) throw refuse(`${name} starts before the line before it ends`);
    before = endMs;
    return {
      ...{ text, startMs, endMs },
      voiceId: voiceId as string,
      take: take as number | undefined,
    };
  });
}

const voiceOf = (record: DubbingRecord, cue: DubbingCue) =>
  record.session.voices.find(({ speakerId }) => speakerId === cue.speakerId)?.referenceId;

/** Words only: recognition writes no spaces or punctuation. */
const words = (text: string) => text.replace(/[\s\p{P}\u200b]/gu, '');

/**
 * Dubs a clip with lines an agent wrote. The dub is an ordinary one: it is kept with those of the
 * Dub panel, where the user can listen to it and change its lines.
 */
export class AgentDubber {
  private readonly jobs: WaitingJobs<{
    readonly lines: readonly object[];
    readonly commands?: readonly EditCommand[];
  }>;
  /** What recognition made of a recording. */
  private readonly heard = new Map<string, string | undefined>();

  constructor(
    private readonly options: {
      readonly stateDir: string;
      readonly voice: Voice;
      readonly dubs: Dubs;
      readonly music: MusicKeeper;
      /** Whether the better voice model speaks, which is part of what a line is known by. */
      readonly premium: () => Promise<boolean>;
      readonly waitMs?: number | undefined;
    },
  ) {
    this.jobs = new WaitingJobs(
      'Still dubbing. Call dub_clip again with only this jobId to wait for it.',
      options.waitMs,
    );
  }

  /** Waits for a dub that an earlier call left running. */
  resume(jobId: unknown, signal?: AbortSignal) {
    return this.jobs.resume(jobId, signal);
  }

  /** Stops everything, when Kator closes or opens another project. */
  close(): void {
    this.jobs.close();
    this.heard.clear();
  }

  async dub(input: {
    readonly args: Record<string, unknown>;
    readonly project: Pick<ProjectManager, 'readState' | 'prepareGeneratedAudio'>;
    readonly signal?: AbortSignal | undefined;
  }) {
    const { args, project } = input;
    const state = project.readState();
    const { document, metadata } = state;
    const clip = everyClip(document).find(({ id }) => id === args['clipId']);
    const asset = clip && metadata.assets.find(({ aliasPath }) => aliasPath === clip.sourcePath);
    const placement =
      asset && resolveDubPlacement(state, asset.assetId, clip.id, metadata.activeRevision);
    if (!asset || !placement) {
      throw refuse(
        'dub_clip needs the clipId of a video or sound clip that is in the project now, is switched on and plays at normal speed',
      );
    }
    const times = args['times'];
    if (times !== 'source' && times !== 'timeline') {
      throw refuse(
        'dub_clip.times must be "source" for times of a transcript, or "timeline" for times of the film, such as those of subtitles',
      );
    }
    const base = times === 'source' ? placement.inMs : placement.atMs;
    const scope = dubbingScope(
      metadata.projectId,
      asset.assetId,
      `${asset.sha256}:${agentDubSignature(clip.id, placement.inMs, placement.durationMs)}`,
    );
    const { dubs, stateDir, voice } = this.options;
    const find = () => {
      try {
        return dubs.findDub(stateDir, scope, asset.assetId);
      } catch {
        throw refuse('The saved dub of this clip could not be read. Tell the user.');
      }
    };
    if (args['lines'] === undefined) return this.read(find(), times, base);
    const lines = parseDubLines(args['lines'], base, placement.durationMs);
    keepsWhatTheUserChose(find(), lines, base);
    const keepMusic = args['keepMusic'] ?? Boolean(find()?.session.separation);
    if (typeof keepMusic !== 'boolean') throw refuse('dub_clip.keepMusic must be true or false');
    if (keepMusic) await this.canKeepMusic(asset, originalSounds(document, placement.clip));
    try {
      await voice.ready(lines.map(({ voiceId }) => voiceId));
    } catch (error) {
      throw speechFailure(error);
    }
    const jobId = createHash('sha256')
      .update(
        JSON.stringify([
          ...[scope, metadata.activeRevision, lines, keepMusic],
          find()?.session.updatedAt ?? null,
        ]),
      )
      .digest('hex')
      .slice(0, 16);
    return this.jobs.run(
      jobId,
      async (signal, progress) => {
        // The user may have used the panel while this waited for other work.
        const prior = find();
        keepsWhatTheUserChose(prior, lines, base);
        if (prior?.abortController) {
          throw refuse('The user is generating this dub in Dub now. Wait until that is done.');
        }
        const record = this.record(prior, {
          ...{ scope, lines, clipId: clip.id, assetId: asset.assetId },
          ...{ revision: metadata.activeRevision, premium: await this.options.premium() },
          ...{ placement, keepMusic },
        });
        dubs.openDub(record);
        const recording = await this.speak(record, {
          ...{ asset, placement, keepMusic, progress },
          outer: signal,
          keep: (mix) => project.prepareGeneratedAudio(mix, 'Khmer dub'),
        });
        const reply = await this.describe(record, signal);
        if (!recording) return { lines: reply, note: NOT_READY };
        const name = `${recording.assetId.slice(-12)}-${jobId.slice(0, 6)}`;
        const commands = agentDubCommands(document, placement, recording, name, keepMusic);
        return commands
          ? { lines: reply, commands, note: keepMusic ? `${READY} ${WITH_MUSIC}` : READY }
          : { lines: reply, note: OTHER_DUB_THERE };
      },
      input.signal,
    );
  }

  private async canKeepMusic(
    asset: MediaAssetRecord,
    sounds: ReturnType<typeof originalSounds>,
  ): Promise<void> {
    if (!sounds) {
      throw refuse(
        'keepMusic switches the original sound of the clip off, but its track is locked or its volume changes over time. Leave keepMusic out, or ask the user',
      );
    }
    if (!asset.hasAudio || !sounds.length) {
      throw refuse('This clip plays no sound of its own, so there is no music to keep');
    }
    const { modelInstalled, workerAvailable } = await this.options.music.ready();
    if (!workerAvailable) throw refuse('Kator cannot separate voices from music on this computer');
    if (!modelInstalled) throw refuse(NO_MUSIC_MODEL);
  }

  /** The lines as they are now, also after the user changed them in the panel. */
  private read(record: DubbingRecord | null, times: Times, base: number) {
    return {
      status: 'completed' as const,
      times,
      ...(record?.session.separation ? { keepMusic: true } : {}),
      lines: (record?.session.cues ?? []).map((cue) => ({
        startMs: cue.startMs + base,
        endMs: cue.endMs + base,
        text: cue.spokenText,
        voiceId: voiceOf(record!, cue),
        ...((cue.take ?? 1) > 1 ? { take: cue.take } : {}),
        ...(cue.locked ? { locked: true } : {}),
      })),
    };
  }

  /** The dub with the new lines. Recordings of words that stay are used again. */
  private record(
    prior: DubbingRecord | null,
    input: {
      readonly scope: string;
      readonly lines: readonly DubLine[];
      readonly clipId: string;
      readonly assetId: string;
      readonly revision: string;
      readonly premium: boolean;
      readonly placement: Placement;
      readonly keepMusic: boolean;
    },
  ): DubbingRecord {
    const { scope, lines, clipId, assetId, revision, premium } = input;
    const kept = input.keepMusic ? prior : null;
    const { atMs, inMs, durationMs } = input.placement;
    const voices = [...new Set(lines.map(({ voiceId }) => voiceId))].map(
      (id): DubbingVoiceAssignment => {
        const { label, role, pitchRatio } = BUILTIN_KHMER_VOICE_PRESETS.find((p) => p.id === id)!;
        return {
          ...{ speakerId: id, label, role, pitchRatio },
          ...{ referenceId: id, referenceAuthorized: true },
        };
      },
    );
    const speechModel = premium ? 'VoxCPM2' : 'VoxPocket';
    // A better voice model speaks everything again, except what the user locked.
    const spare = (prior?.session.cues ?? []).filter(
      ({ locked }) => locked || prior?.session.speechModel === speechModel,
    );
    const cueAudioPaths = new Map<string, string>();
    const cues = lines.map((line, index): DubbingCue => {
      const { text, startMs, endMs, voiceId } = line;
      const matches = (cue: DubbingCue) =>
        cue.spokenText.trim() === text &&
        voiceOf(prior!, cue) === voiceId &&
        (line.take === undefined || (cue.take ?? 1) === line.take);
      const sameTime = spare.findIndex((cue) => matches(cue) && cue.startMs === startMs);
      const at = sameTime >= 0 ? sameTime : spare.findIndex((cue) => matches(cue) && !cue.locked);
      const old = at >= 0 ? spare.splice(at, 1)[0] : undefined;
      const file = old && prior?.cueAudioPaths.get(old.id);
      const take = line.take ?? old?.take;
      const cue: DubbingCue = {
        ...{ id: `dub-cue-${String(index + 1)}`, index, startMs, endMs, speakerId: voiceId },
        ...{ sourceText: text, sourceOrigin: 'manual', spokenText: text },
        captionText: old?.captionText || text,
        ...{ status: 'pending', locked: old?.locked ?? false, warnings: [], cacheKey: null },
        ...{ generationId: null, generatedDurationMs: null, appliedTempo: null },
        appliedPitch: null,
        ...(take && take > 1 ? { take } : {}),
      };
      if (!old?.generationId || !old.cacheKey || !file) return cue;
      cueAudioPaths.set(cue.id, file);
      return {
        ...cue,
        // Fitted to its time again, which may have changed together with that of its neighbours.
        status: 'flagged_duration',
        ...{ generationId: old.generationId, generatedDurationMs: old.generatedDurationMs },
        ...{ appliedPitch: old.appliedPitch, warnings: old.warnings },
        cacheKey: computeCueCacheKey(
          cue,
          voices.find(({ speakerId }) => speakerId === voiceId)!,
          premium,
        ),
      };
    });
    const session = prior?.session ?? createDubbingSession({ assetId });
    return {
      ...{ scope, abortController: null, cueAudioPaths, mixAudioPath: null },
      ...{ dialoguePath: kept?.dialoguePath ?? null, meBedPath: kept?.meBedPath ?? null },
      session: {
        ...session,
        target: { clipId, revision, source: AGENT_DUB_SOURCE },
        placement: {
          ...{ atMs, inMs, durationMs },
          options: [{ value: AGENT_DUB_SOURCE, label: 'Agent’s dub' }],
          signature: agentDubSignature(clipId, inMs, durationMs),
        },
        resolvedMode: voices.length > 1 ? 'dialogue' : 'narration',
        sourceLanguage: 'km',
        ...{ voices, cues, stage: 'synthesizing', failedStep: null, errorCode: null },
        ...{ speechQuality: 'standard', speechModel },
        ...{ mixAvailable: false, stagedProposalId: null, progress: 0 },
        separation: kept?.meBedPath ? kept.session.separation : null,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  /** Speaks the lines that are new, and mixes all of them once each fits its time. */
  private async speak(
    record: DubbingRecord,
    input: {
      readonly asset: MediaAssetRecord;
      readonly placement: Placement;
      readonly keepMusic: boolean;
      readonly outer: AbortSignal;
      readonly progress: (fraction: number) => void;
      readonly keep: (mix: string) => Promise<MediaAssetRecord>;
    },
  ): Promise<MediaAssetRecord | null> {
    const { asset, keepMusic, outer, progress, keep } = input;
    const { inMs, durationMs } = input.placement;
    const { stateDir, voice } = this.options;
    const outDir = resolveDubbingAudioOutputDir(stateDir, record.session.sessionId);
    const cuesDir = path.join(outDir, 'cues');
    await fsp.mkdir(cuesDir, { recursive: true, mode: 0o700 });
    // Cancel in the panel stops the work of the agent too.
    const controller = new AbortController();
    record.abortController = controller;
    const signal = AbortSignal.any([outer, controller.signal]);
    const { cues } = record.session;
    const lockedIds = new Set(cues.filter(({ locked }) => locked).map(({ id }) => id));
    const update = (change: Partial<DubbingRecord['session']>) => {
      record.session = { ...record.session, ...change, updatedAt: new Date().toISOString() };
    };
    let broken: unknown;
    try {
      saveDub(stateDir, record);
      const batch = await synthesizeDubbingBatch({
        // Locked lines keep their recording, but are still fitted and mixed like the others.
        cues: cues.map((cue) => ({ ...cue, locked: false })),
        voices: record.session.voices,
        premium: record.session.speechModel === 'VoxCPM2',
        existingPaths: record.cueAudioPaths,
        totalDurationMs: durationMs,
        signal,
        onProgress: (done, total) => {
          progress((done / total) * (keepMusic && !record.meBedPath ? 0.5 : 1));
          update({ progress: done / total });
        },
        onCueReady: (cue, file) => {
          record.cueAudioPaths.set(cue.id, file);
          update({
            cues: record.session.cues.map((old) =>
              old.id === cue.id ? { ...cue, locked: old.locked } : old,
            ),
          });
          saveDub(stateDir, record);
        },
        synthesizer: async ({ cue, voice: { referenceId }, attempt }) => {
          if (broken) throw broken;
          try {
            const filePath = await voice.speak({
              ...{ text: cue.spokenText, voiceId: referenceId, outputDir: cuesDir, signal },
              take: takeForAttempt(cue, attempt),
            });
            const { durationMs } = validateWavBuffer(await fsp.readFile(filePath));
            return { generationId: path.basename(filePath, '.wav'), filePath, durationMs };
          } catch (error) {
            // Only a bad recording is worth another try, and only for its own line.
            if (!(error instanceof TtsGenerationError && error.code === 'TTS_INVALID_OUTPUT')) {
              broken = error;
            }
            throw error;
          }
        },
      });
      signal.throwIfAborted();
      if (broken) throw broken;
      const fitted = batch.cues.map((cue) =>
        lockedIds.has(cue.id) ? { ...cue, locked: true } : cue,
      );
      const ready = fitted.every(
        ({ status }) => status === 'ready' || status === 'flagged_quality',
      );
      let recording: MediaAssetRecord | null = null;
      if (ready) {
        update({ cues: fitted });
        if (keepMusic && !record.meBedPath) {
          update({ stage: 'separating', progress: null });
          saveDub(stateDir, record);
          const { dialoguePath, meBedPath, result } = await this.options.music.separate({
            ...{ assetId: asset.assetId, sourceMediaPath: asset.locator, signal },
            outputRootDir: path.join(outDir, 'separation'),
            range: {
              ...{ startMs: inMs, durationMs },
              streamIndex: asset.selectedAudioStream?.streamIndex,
            },
            onProgress: (fraction) => {
              progress(0.5 + fraction / 2);
              update({ workFraction: fraction });
            },
          });
          Object.assign(record, { dialoguePath, meBedPath });
          update({ separation: result, workFraction: null });
        }
        update({ stage: 'mixing' });
        const outputPath = path.join(outDir, 'dub-mix.wav');
        await mixDubbingAudio({
          cues: fitted.map((cue) => ({ cue, wavPath: record.cueAudioPaths.get(cue.id)! })),
          ...{ totalDurationMs: durationMs, outputPath, signal, meBedPath: record.meBedPath },
        });
        recording = await keep(outputPath);
        record.mixAudioPath = outputPath;
      }
      const failed = fitted.some(({ status }) => status === 'failed');
      update({
        cues: fitted.map((cue) => (cue.locked && ready ? { ...cue, status: 'locked' } : cue)),
        quality: computeDubbingQualitySummary(fitted, 0, batch.runawayPrevented),
        ...(failed
          ? { stage: 'failed', failedStep: 'synthesizing', errorCode: 'DUBBING_SPEECH_FAILED' }
          : { stage: 'review' }),
        ...{ mixAvailable: ready, progress: 1 },
      });
      saveDub(stateDir, record);
      return recording;
    } catch (error) {
      const unseparated = error instanceof AudioSeparationError && !signal.aborted;
      update({
        stage: signal.aborted ? 'cancelled' : 'failed',
        failedStep: record.session.stage,
        errorCode: signal.aborted ? null : unseparated ? error.code : 'DUBBING_SPEECH_FAILED',
        ...{ progress: null, workFraction: null },
      });
      try {
        saveDub(stateDir, record);
      } catch {
        // The first error says more.
      }
      if (unseparated) throw refuse(MUSIC_FAILED);
      throw speechFailure(signal.aborted ? new TtsGenerationError('TTS_CANCELLED') : error);
    } finally {
      record.abortController = null;
    }
  }

  /** What the agent must know of each line, and nothing of those that are fine. */
  private async describe(record: DubbingRecord, signal: AbortSignal) {
    let room = MAX_HEARD_BYTES;
    const reply: object[] = [];
    for (const [index, cue] of record.session.cues.entries()) {
      const problem = problemOf(cue);
      const file = record.cueAudioPaths.get(cue.id);
      if (file && cue.generationId && !this.heard.has(cue.generationId)) {
        const { generationId } = cue;
        const { durationMs } = validateWavBuffer(await fsp.readFile(file));
        const duration = createRationalTime(String(durationMs), 1000, 1);
        this.heard.set(
          generationId,
          await this.options.voice.hear(
            {
              ...{ assetId: generationId, locator: file, duration },
              sha256: createHash('sha256')
                .update(await fsp.readFile(file))
                .digest('hex'),
            },
            cue.speakerId,
          ),
        );
        signal.throwIfAborted();
      }
      const text = cue.generationId ? this.heard.get(cue.generationId) : undefined;
      const differs = text !== undefined && words(text) !== words(cue.spokenText);
      const heard = differs && room > 0 ? text.slice(0, MAX_SPEECH_LINE_CHARS) : undefined;
      if (heard) room -= Buffer.byteLength(heard);
      if (!problem && !heard) continue;
      reply.push({
        line: index + 1,
        ...(problem ? { problem } : {}),
        ...(heard ? { heard } : {}),
      });
    }
    return reply;
  }
}

const READY =
  'Every line fits. Put these commands into your edit as they are. lines names only those worth a look: compare heard with what you wrote.';
const WITH_MUSIC =
  'They switch the original sound of the clip off, because its music and effects are in the dub now.';
const NO_MUSIC_MODEL =
  'keepMusic needs the model that separates voices from music. Ask the user to download it in Settings -> Local AI, or leave keepMusic out.';
const MUSIC_FAILED =
  'Kator could not separate the voices from the music of this clip. The spoken lines are kept: send them again to try once more, or with keepMusic false.';
const NOT_READY =
  'There is no recording yet, because some lines have a problem. Correct those and send all lines again; the others are not spoken again.';
const OTHER_DUB_THERE =
  'The dub is made and opens under Voice, Dub. It cannot be placed, because other dubbing lies over a part of this clip on the timeline, or the original sound cannot be switched off. Ask the user what to do with that.';

/** Lines the user locked, and voices only the user may choose, are not for an agent to replace. */
function keepsWhatTheUserChose(
  prior: DubbingRecord | null,
  lines: readonly DubLine[],
  base: number,
): void {
  if (!prior) return;
  const { cues } = prior.session;
  if (cues.some((cue) => !AGENT_VOICES.some(({ id }) => id === voiceOf(prior, cue)))) {
    throw refuse(
      'The user chose a voice of their own for this dub, so only the user can change it, under Voice, Dub. Tell them.',
    );
  }
  for (const cue of cues) {
    if (!cue.locked) continue;
    const kept = lines.some(
      (line) =>
        line.startMs === cue.startMs &&
        line.endMs === cue.endMs &&
        line.text === cue.spokenText.trim() &&
        line.voiceId === voiceOf(prior, cue) &&
        (line.take === undefined || line.take === (cue.take ?? 1)),
    );
    if (!kept) {
      throw refuse(
        `The user locked the line at ${String(cue.startMs + base)} to ${String(cue.endMs + base)} ms. Read the dub with only clipId and times, and send that line as it is`,
      );
    }
  }
}

function problemOf(cue: DubbingCue): string | undefined {
  if (cue.status === 'failed') {
    return 'Kator could not speak this line cleanly. Word it differently or split it.';
  }
  if (cue.status !== 'flagged_duration') return undefined;
  const seconds = ((cue.generatedDurationMs ?? 0) / 1000).toFixed(1);
  const room = ((cue.endMs - cue.startMs) / 1000).toFixed(1);
  return `Too long: it takes ${seconds} s and has about ${room} s, even spoken as fast as still sounds natural. Shorten the words, or let it end later.`;
}
