import type { EditCommand, SafeScalar } from '@kator/contracts';
import { SOUND_EFFECTS, isSoundEffectId } from '@kator/contracts';
import {
  MOTION_ATTR,
  addRationalTime,
  createRationalTime,
  everyClip,
  inferTrackKind,
  parseClipMotionSequence,
  planMotionSequence,
  rationalTimeToSeconds,
  secondsToRationalTime,
  validateMotionSequence,
  validateMotionSequenceId,
  type MotionPlan,
  type NormalizedMotionSequence,
  type ParsedFilmDocument,
  type ParsedTrack,
  type TemplateProps,
  type TimebaseSpec,
} from '@kator/core';
import { ServerOperationError } from '../project/project-manager.js';
import { layoutMotionHud } from './motion-sequence-hud.js';
import { librarySoundMediaId } from '../sound-effects.js';

export interface MotionSequenceEditInput {
  readonly sequenceId: unknown;
  readonly sequence: unknown;
  readonly atSeconds?: unknown;
  readonly trackId?: unknown;
  readonly mediaId: string;
  readonly document: ParsedFilmDocument;
  readonly timebase: TimebaseSpec;
}

export interface MotionSequenceEdit {
  readonly sequenceId: string;
  readonly sequence: NormalizedMotionSequence;
  readonly plan: MotionPlan;
  readonly atSeconds: number;
  readonly durationSeconds: number;
  readonly pictureTrackId: string;
  readonly hudTrackId: string;
  readonly hudBaseTrackId: string;
  readonly audioTrackId: string;
  readonly commands: readonly EditCommand[];
  readonly clipIds: {
    readonly picture: string;
    readonly hudBase: string;
    readonly hudActive: readonly string[];
    readonly sfx: readonly string[];
  };
}

function invalid(message: string): never {
  throw new ServerOperationError('UNSUPPORTED_MUTATION', message, 400);
}

function scalarProps(props: TemplateProps): Record<string, SafeScalar> {
  const out: Record<string, SafeScalar> = {};
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[key] = value;
    }
  }
  return out;
}

function trackKind(track: ParsedTrack): 'video' | 'audio' | 'overlay' {
  return inferTrackKind(track.id, track.clips[0]?.tag);
}

function nextVideoTrackId(taken: ReadonlySet<string>): string {
  for (let index = 1; index < 10_000; index += 1) {
    const id = `v${String(index)}`;
    if (!taken.has(id)) return id;
  }
  return invalid('There is no free video track ID for the motion sequence');
}

function parseAtSeconds(value: unknown, timebase: TimebaseSpec) {
  const seconds = value === undefined ? 0 : value;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 || seconds > 86_400) {
    return invalid('atSeconds must be a finite number from 0 to 86400');
  }
  return {
    seconds,
    time: secondsToRationalTime(seconds, timebase.rateNumerator, timebase.rateDenominator, 'round'),
  };
}

/**
 * Builds the atomic edit batch for one declarative motion sequence: its baked picture clip
 * (carrying the sequence in `film.html`), the editable progress HUD, and the placed SFX clips.
 * Re-running the same sequence ID removes its derived clips first so every placement comes from
 * this sequence revision.
 */
export function planMotionSequenceEdit(input: MotionSequenceEditInput): MotionSequenceEdit {
  let sequenceId: string;
  let sequence: NormalizedMotionSequence;
  let plan: MotionPlan;
  try {
    sequenceId = validateMotionSequenceId(input.sequenceId);
    sequence = validateMotionSequence(input.sequence);
    plan = planMotionSequence(sequence, input.timebase);
  } catch (error) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      error instanceof Error ? error.message : 'Invalid motion sequence',
      400,
    );
  }
  const at = parseAtSeconds(input.atSeconds, input.timebase);
  const stage = { width: input.document.width, height: input.document.height };
  const fps = input.timebase.rateNumerator / input.timebase.rateDenominator;
  if (plan.frameCount < 1) invalid('The motion sequence is empty');

  const tracks = input.document.tracks;
  const takenTrackIds = new Set(tracks.map((track) => track.id));
  const commands: EditCommand[] = [];
  let pictureTrackId: string;
  if (input.trackId !== undefined) {
    if (typeof input.trackId !== 'string' || !input.trackId.trim()) {
      invalid('trackId must name an existing video track');
    }
    const requested = tracks.find((track) => track.id === input.trackId);
    if (!requested || trackKind(requested) !== 'video') {
      invalid(`Track "${input.trackId}" is not a video track`);
    }
    pictureTrackId = requested.id;
  } else {
    const firstVideo = tracks.find((track) => trackKind(track) === 'video');
    if (firstVideo) {
      pictureTrackId = firstVideo.id;
    } else {
      pictureTrackId = nextVideoTrackId(takenTrackIds);
      commands.push({ kind: 'addTrack', trackId: pictureTrackId, trackKind: 'video' });
      takenTrackIds.add(pictureTrackId);
    }
  }

  // Base rows and the active highlight overlap in time, so they sit on separate overlay
  // tracks, with the active row above the base.
  const hudBaseTrackId = `t-motion-${sequenceId}-base`;
  if (!takenTrackIds.has(hudBaseTrackId)) {
    commands.push({ kind: 'addTrack', trackId: hudBaseTrackId, trackKind: 'overlay' });
    takenTrackIds.add(hudBaseTrackId);
  }
  const hudTrackId = `t-motion-${sequenceId}-active`;
  if (!takenTrackIds.has(hudTrackId)) {
    commands.push({ kind: 'addTrack', trackId: hudTrackId, trackKind: 'overlay' });
    takenTrackIds.add(hudTrackId);
  }
  const audioTrackId = `a-motion-${sequenceId}`;
  if (!takenTrackIds.has(audioTrackId)) {
    commands.push({ kind: 'addTrack', trackId: audioTrackId, trackKind: 'audio' });
    takenTrackIds.add(audioTrackId);
  }

  const sequencePrefix = `motion-${sequenceId}-`;
  const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ownClipId = new RegExp(
    `^${escapePattern(sequencePrefix)}[a-f0-9]{12}-(?:picture|hud-base|hud-active-[0-9]{1,2}|sfx-[0-9]{1,2})$`,
  );
  const existing = new Set<string>();
  for (const clip of everyClip(input.document)) {
    if (ownClipId.test(clip.id)) existing.add(clip.id);
    const raw = clip.attrs[MOTION_ATTR];
    if (typeof raw === 'string') {
      try {
        if (parseClipMotionSequence(raw).sequenceId === sequenceId) existing.add(clip.id);
      } catch {
        // The film parser already refused an unreadable motion attribute.
      }
    }
  }
  for (const clipId of [...existing].sort()) {
    commands.push({ kind: 'removeClip', clipId });
  }

  // A short revision tag makes every real sequence change show as removed old clips and added
  // new clips in proposal review, while staying inside the 64-character clip ID limit.
  const revision = input.mediaId.startsWith('motion-')
    ? input.mediaId.slice('motion-'.length)
    : input.mediaId;
  const prefix = `motion-${sequenceId}-${revision.slice(0, 12)}-`;

  const zero = createRationalTime(0, input.timebase.rateNumerator, input.timebase.rateDenominator);
  const total = createRationalTime(
    plan.frameCount,
    input.timebase.rateNumerator,
    input.timebase.rateDenominator,
  );
  const frameTime = (frame: number) =>
    createRationalTime(frame, input.timebase.rateNumerator, input.timebase.rateDenominator);
  const pictureClipId = `${prefix}picture`;
  commands.push({
    kind: 'insertClip',
    clipId: pictureClipId,
    mediaId: input.mediaId,
    trackId: pictureTrackId,
    at: at.time,
    sourceIn: zero,
    sourceOut: total,
    motion: { sequenceId, sequence },
  });

  const hud = layoutMotionHud(plan, stage);
  const hudBaseClipId = `${prefix}hud-base`;
  const hudSolidKeyframes = [{ atMs: 0, opacity: 100 }] as const;
  commands.push({
    kind: 'applyTemplate',
    clipId: hudBaseClipId,
    trackId: hudBaseTrackId,
    at: at.time,
    duration: total,
    templateId: 'free_text',
    version: 1,
    props: scalarProps(hud.baseProps),
  });
  commands.push({
    kind: 'setKeyframes',
    clipId: hudBaseClipId,
    keyframes: hudSolidKeyframes,
  });
  const hudActive: string[] = [];
  for (const span of plan.hud) {
    const clipId = `${prefix}hud-active-${String(span.stepIndex + 1)}`;
    hudActive.push(clipId);
    const atTime = addRationalTime(at.time, frameTime(span.startFrame));
    const duration = frameTime(span.endFrame - span.startFrame);
    commands.push({
      kind: 'applyTemplate',
      clipId,
      trackId: hudTrackId,
      at: atTime,
      duration,
      templateId: 'free_text',
      version: 1,
      props: scalarProps(hud.activeProps[span.stepIndex]!),
    });
    commands.push({
      kind: 'setKeyframes',
      clipId,
      keyframes: hudSolidKeyframes,
    });
  }

  const sfx: string[] = [];
  for (let index = 0; index < plan.cues.length; index += 1) {
    const cue = plan.cues[index]!;
    if (!isSoundEffectId(cue.soundId)) continue;
    const sound = SOUND_EFFECTS.find((item) => item.id === cue.soundId);
    if (!sound) continue;
    const maxTicks = Math.floor((sound.seconds - 0.005) * fps);
    if (maxTicks < 1) continue;
    const remainingTicks = plan.frameCount - cue.frame;
    if (remainingTicks < 1) continue;
    const ticks = Math.min(maxTicks, remainingTicks);
    const clipId = `${prefix}sfx-${String(index + 1)}`;
    sfx.push(clipId);
    commands.push({
      kind: 'insertClip',
      clipId,
      mediaId: librarySoundMediaId(sound.id),
      trackId: audioTrackId,
      at: addRationalTime(at.time, frameTime(cue.frame)),
      sourceIn: zero,
      sourceOut: createRationalTime(
        ticks,
        input.timebase.rateNumerator,
        input.timebase.rateDenominator,
      ),
    });
  }

  return {
    sequenceId,
    sequence,
    plan,
    atSeconds: rationalTimeToSeconds(at.time),
    durationSeconds: plan.frameCount / fps,
    pictureTrackId,
    hudTrackId,
    hudBaseTrackId,
    audioTrackId,
    commands,
    clipIds: { picture: pictureClipId, hudBase: hudBaseClipId, hudActive, sfx },
  };
}
