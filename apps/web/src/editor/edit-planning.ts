import type {
  AddableTrackKind,
  CaptionCue,
  CaptionStyle,
  ClipFraming,
  ClipMask,
  EditCommand,
  RationalTime,
  SafeScalar,
  TemplateId,
} from '@kator/contracts';
import {
  addRationalTime,
  DEFAULT_CAPTION_STYLE,
  MIN_CAPTION_MS,
  captionTextProblem,
  compareRationalTime,
  convertRationalTime,
  formatMediaFragmentSeconds,
  layoutTemplate,
  type FreeTitleProps,
  normalizeCaptionText,
  normalizeSpeaker,
  normalizeTemplateProps,
  rationalTimeToSeconds,
  reconstructRationalSeconds,
  createRationalTime,
  sourceTimeAtOffset,
  speedDuration,
  STAGE_SIDE_MAX,
  STAGE_SIDE_MIN,
} from '@kator/core';
import {
  stageOf,
  type MediaItemView,
  type TimelineClipView,
  type WorkspaceProjectView,
} from './workspace-store.js';
import { inOpenGroup } from './group-planning.js';
import { openGroup, takenIds } from './group-view.js';
import { isSheet } from './picture-layout.js';
import { planShapeDesign, shapeDesign } from './drawn-shape-planning.js';
import { planRippleRemove, planRippleTrim } from './ripple-planning.js';
import { replaceInLines } from './script-lines.js';
import { nearestShape } from './project-shapes.js';

/**
 * Plans manual timeline edits as server commands. Everything is computed in whole project
 * frames with `@kator/core`; the server validates each command again before it is accepted.
 * Planning only clamps a drag to what can be accepted: it never writes project state itself.
 */

export type EditProperty = 'trim' | 'split' | 'move';

export interface ClipFrames {
  readonly start: number;
  readonly sourceIn: number;
  readonly sourceOut: number;
  /** Whole project frames the source holds, or null when the source length is unknown. */
  readonly sourceLength: number | null;
}

export interface PlannedEdit {
  readonly ok: true;
  readonly commands: readonly EditCommand[];
  /** Where the clip would sit after the edit, in project frames, for the drag preview. */
  readonly preview: {
    readonly start: number;
    readonly length: number;
    readonly trackId?: string | undefined;
  };
  readonly summary: string;
}

export interface RefusedEdit {
  readonly ok: false;
  readonly reason: string;
}

export type EditPlan = PlannedEdit | RefusedEdit;

export interface Timebase {
  readonly fpsNumerator: number;
  readonly fpsDenominator: number;
}

export function toFrames(time: RationalTime, timebase: Timebase): number {
  return Number(
    convertRationalTime(time, timebase.fpsNumerator, timebase.fpsDenominator, 'round').ticks,
  );
}

/** The whole frames up to a time, or up to the next one, for a limit that must not be passed. */
function wholeFrames(time: RationalTime, timebase: Timebase, rounding: 'floor' | 'ceil' = 'floor') {
  return Number(
    convertRationalTime(time, timebase.fpsNumerator, timebase.fpsDenominator, rounding).ticks,
  );
}

export function fromFrames(frames: number, timebase: Timebase): RationalTime {
  return createRationalTime(String(frames), timebase.fpsNumerator, timebase.fpsDenominator);
}

/** Converts a pointer distance to whole frames, rounding to the nearest frame. */
export function pixelsToFrames(px: number, pxPerSecond: number, timebase: Timebase): number {
  if (!(pxPerSecond > 0)) return 0;
  const frames = Math.round(((px / pxPerSecond) * timebase.fpsNumerator) / timebase.fpsDenominator);
  return Object.is(frames, -0) ? 0 : frames;
}

export function clipFrames(clip: TimelineClipView, timebase: Timebase): ClipFrames {
  const sourceIn = clip.sourceIn ? toFrames(clip.sourceIn, timebase) : 0;
  return {
    start: toFrames(clip.startTime, timebase),
    sourceIn,
    sourceOut: clip.sourceOut
      ? toFrames(clip.sourceOut, timebase)
      : sourceIn + toFrames(clip.durationTime, timebase),
    sourceLength: clip.sourceDuration
      ? Number(
          convertRationalTime(
            clip.sourceDuration,
            timebase.fpsNumerator,
            timebase.fpsDenominator,
            'floor',
          ).ticks,
        )
      : null,
  };
}

export function isPropertyLocked(clip: TimelineClipView, property: EditProperty): boolean {
  const locked = clip.lockedProperties ?? (clip.locked ? ['*'] : []);
  return locked.includes('*') || locked.includes(property);
}

const LOCK_REASONS: Record<EditProperty, string> = {
  trim: 'This clip is locked against trimming.',
  split: 'This clip is locked against splitting.',
  move: 'This clip is locked against moving.',
};

/**
 * The free room around a clip on its own track: the end of the nearest clip before it and the
 * start of the nearest clip after it. Clips that already overlap it are ignored, so an
 * intentional overlap never forces the clip to jump.
 */
/** Where the first clip can start: at the film's start, or that of the group that is open. */
export function firstFrame(project: WorkspaceProjectView): number {
  const { inside } = project;
  const group = inside?.film.clips.find((clip) => clip.id === inside.groupId);
  if (!group) return 0;
  const start = rationalTimeToSeconds(group.startTime);
  const hidden = group.sourceIn ? rationalTimeToSeconds(group.sourceIn) : 0;
  return Math.ceil(((start - hidden) * project.fpsNumerator) / project.fpsDenominator - 1e-6);
}

function neighbourBounds(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
  frames: ClipFrames,
  timebase: Timebase,
): { readonly prevEnd: number; readonly nextStart: number } {
  const end = frames.start + toFrames(clip.durationTime, timebase);
  let prevEnd = firstFrame(project);
  let nextStart = Number.POSITIVE_INFINITY;
  for (const other of project.clips) {
    if (other.id === clip.id || other.trackId !== clip.trackId) continue;
    const otherStart = toFrames(other.startTime, timebase);
    const otherEnd = otherStart + toFrames(other.durationTime, timebase);
    if (otherEnd <= frames.start) prevEnd = Math.max(prevEnd, otherEnd);
    else if (otherStart >= end) nextStart = Math.min(nextStart, otherStart);
  }
  return { prevEnd, nextStart };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function noChange(): RefusedEdit {
  return { ok: false, reason: 'No change.' };
}

function findClip(project: WorkspaceProjectView, clipId: string): TimelineClipView | undefined {
  return project.clips.find((clip) => clip.id === clipId);
}

/** The last whole millisecond at or before a frame, so a caption covers exactly its frames. */
export function frameToMs(frame: number, timebase: Timebase): number {
  return Math.floor((frame * 1000 * timebase.fpsDenominator) / timebase.fpsNumerator + 1e-6);
}

function planCaptionTiming(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
  start: number,
  end: number,
  summary: string,
): EditPlan {
  const startMs = frameToMs(start, project);
  return {
    ok: true,
    commands: [
      {
        kind: 'setCaption',
        trackId: clip.trackId,
        cue: {
          clipId: clip.id,
          startMs,
          // Whole frames can come out just below the shortest length a subtitle may have.
          endMs: Math.max(frameToMs(end, project), startMs + MIN_CAPTION_MS),
          text: clip.caption?.text ?? '',
          ...(clip.caption?.originalText ? { originalText: clip.caption.originalText } : {}),
          ...(clip.caption?.translatedText ? { translatedText: clip.caption.translatedText } : {}),
          ...(clip.caption?.speaker ? { speaker: clip.caption.speaker } : {}),
        },
      },
    ],
    preview: { start, length: end - start },
    summary,
  };
}

function minCaptionFrames(timebase: Timebase): number {
  return Math.ceil((MIN_CAPTION_MS * timebase.fpsNumerator) / timebase.fpsDenominator / 1000) + 1;
}

/** Commands one edit may hold; see `validateEditRequest` in `@kator/core`. */
export const MAX_EDIT_COMMANDS = 100;

const LINKED_LOCKED: RefusedEdit = {
  ok: false,
  reason: 'A linked clip is locked. Unlock it, or unlink the clips to edit this one alone.',
};

export function newLinkId(): string {
  return `link-${crypto.randomUUID().slice(0, 12)}`;
}

/** The other clips linked to a clip. */
export function linkedPartners(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
): readonly TimelineClipView[] {
  if (!clip.linkId) return [];
  return project.clips.filter((other) => other.id !== clip.id && other.linkId === clip.linkId);
}

/** The named clips and every clip linked to one of them, in timeline order of the project. */
export function withLinkedClips(
  project: WorkspaceProjectView,
  clipIds: readonly string[],
): readonly TimelineClipView[] {
  const wanted = new Set(clipIds);
  const links = new Set(
    project.clips.flatMap((clip) => (wanted.has(clip.id) && clip.linkId ? [clip.linkId] : [])),
  );
  return project.clips.filter(
    (clip) => wanted.has(clip.id) || (clip.linkId !== undefined && links.has(clip.linkId)),
  );
}

/** Links pictures with their sound. */
export function planLink(project: WorkspaceProjectView, clipIds: readonly string[]): EditPlan {
  const clips = project.clips.filter((clip) => clipIds.includes(clip.id));
  const kinds = new Map(project.tracks.map((track) => [track.id, track.kind]));
  const media = clips.filter((clip) => !clip.caption && !isSheet(clip));
  const sounds = media.filter((clip) => kinds.get(clip.trackId) === 'audio').length;
  if (media.length !== clips.length || !sounds || sounds === media.length) {
    return { ok: false, reason: 'Select a video clip and an audio clip to link them.' };
  }
  if (clips.some((clip) => isPropertyLocked(clip, 'move'))) {
    return { ok: false, reason: 'Unlock the selected clips before linking them.' };
  }
  const [first] = clips;
  if (
    first?.linkId &&
    withLinkedClips(project, [first.id]).length === clips.length &&
    clips.every((clip) => clip.linkId === first.linkId)
  ) {
    return { ok: false, reason: 'These clips are already linked.' };
  }
  return clipSettingPlan('Link clips', [
    { kind: 'setLink', clipIds: clips.map((clip) => clip.id), linkId: newLinkId() },
  ]);
}

/** Unlinks the clips when they are one linked group; otherwise links them. */
export function planToggleLink(
  project: WorkspaceProjectView,
  clipIds: readonly string[],
): EditPlan {
  const clips = project.clips.filter((clip) => clipIds.includes(clip.id));
  const link = clips[0]?.linkId;
  return link && clips.every((clip) => clip.linkId === link)
    ? planUnlink(project, clipIds)
    : planLink(project, clipIds);
}

export function planUnlink(project: WorkspaceProjectView, clipIds: readonly string[]): EditPlan {
  const clips = withLinkedClips(project, clipIds).filter((clip) => clip.linkId);
  if (!clips.length) return { ok: false, reason: 'These clips are not linked.' };
  if (clips.some((clip) => isPropertyLocked(clip, 'move'))) return LINKED_LOCKED;
  return clipSettingPlan('Unlink clips', [
    { kind: 'setLink', clipIds: clips.map((clip) => clip.id), linkId: null },
  ]);
}

/** Moves a video clip's own sound to a linked clip on an audio track. */
export function planSeparateAudio(project: WorkspaceProjectView, clipId: string): EditPlan {
  const clip = findClip(project, clipId);
  const media = project.media.find((item) => item.id === clip?.mediaId);
  const kind = project.tracks.find((track) => track.id === clip?.trackId)?.kind;
  if (!clip || media?.kind !== 'video' || kind === 'audio' || clip.embeddedAudio === false) {
    return { ok: false, reason: 'This clip has no sound of its own to separate.' };
  }
  if (media.hasAudio === false) return { ok: false, reason: 'This video has no sound.' };
  if (clip.locked) return { ok: false, reason: 'Unlock the clip before separating its sound.' };
  const f = clipFrames(clip, project);
  const length = toFrames(clip.durationTime, project);
  const track = audioTrackFor(project, f.start, length);
  if (!track) return { ok: false, reason: 'The project has no room for another track.' };
  const soundId = `clip-${crypto.randomUUID()}`;
  const linkId = clip.linkId ?? newLinkId();
  const soundKeyframes = (clip.keyframes ?? []).flatMap(({ atMs, ease, volume }) =>
    volume === undefined ? [] : [{ atMs, volume, ...(ease ? { ease } : {}) }],
  );
  return clipSettingPlan('Separate audio', [
    ...track.commands,
    {
      kind: 'insertClip',
      clipId: soundId,
      mediaId: clip.mediaId,
      trackId: track.trackId,
      at: clip.startTime,
      sourceIn: clip.sourceIn ?? fromFrames(f.sourceIn, project),
      sourceOut: clip.sourceOut ?? fromFrames(f.sourceOut, project),
      linkId,
    },
    ...(clip.speed
      ? [
          {
            kind: 'setSpeed' as const,
            clipId: soundId,
            speed: clip.speed,
            duration: clip.durationTime,
          },
        ]
      : []),
    ...(clip.volume !== undefined || typeof clip.duckOthers === 'number'
      ? [
          {
            kind: 'setClipAudio' as const,
            clipId: soundId,
            volume: clip.volume ?? 100,
            duckOthers: clip.duckOthers ?? null,
          },
        ]
      : []),
    ...(clip.fades ? [{ kind: 'setClipFades' as const, clipId: soundId, fades: clip.fades }] : []),
    ...(soundKeyframes.length
      ? [{ kind: 'setKeyframes' as const, clipId: soundId, keyframes: soundKeyframes }]
      : []),
    { kind: 'setEmbeddedAudio', clipId, enabled: false },
    ...(clip.linkId ? [] : [{ kind: 'setLink' as const, clipIds: [clipId], linkId }]),
  ]);
}

/** Lets a video clip play its own sound again, after its separated sound was removed. */
export function planRestoreAudio(project: WorkspaceProjectView, clipId: string): EditPlan {
  const clip = findClip(project, clipId);
  if (clip?.embeddedAudio !== false) {
    return { ok: false, reason: 'This clip already plays its own sound.' };
  }
  if (clip.locked) return { ok: false, reason: 'Unlock the clip before changing its sound.' };
  return clipSettingPlan('Use clip sound', [{ kind: 'setEmbeddedAudio', clipId, enabled: true }]);
}

/**
 * Trims a clip with a changed speed. The edge follows the pointer in timeline frames; the source
 * range follows at the clip's speed, in milliseconds rather than whole frames.
 */
function trimSpedEdge(
  clip: TimelineClipView,
  speed: number,
  edge: 'start' | 'end',
  deltaFrames: number,
  prevEnd: number,
  nextStart: number,
  tb: Timebase,
): EditPlan {
  const timebase = { rateNumerator: tb.fpsNumerator, rateDenominator: tb.fpsDenominator };
  const start = toFrames(clip.startTime, tb);
  const length = toFrames(clip.durationTime, tb);
  const sourceIn = clip.sourceIn ?? fromFrames(0, tb);
  const sourceOut =
    clip.sourceOut ?? sourceTimeAtOffset(sourceIn, clip.durationTime, speed, timebase);
  const inSec = rationalTimeToSeconds(sourceIn);
  const outSec = rationalTimeToSeconds(sourceOut);
  const lengthFor = (from: RationalTime, to: RationalTime) =>
    toFrames(speedDuration(from, to, speed, timebase), tb);
  const secondsPerFrame = (tb.fpsDenominator / tb.fpsNumerator) * speed;
  const sourceEnd = clip.sourceDuration ? rationalTimeToSeconds(clip.sourceDuration) : null;
  const extra = sourceEnd === null ? Infinity : Math.floor((sourceEnd - outSec) / secondsPerFrame);

  if (edge === 'end') {
    const room = Math.max(length, nextStart - start);
    const wanted = clamp(length + deltaFrames, 1, Math.min(room, length + Math.max(0, extra)));
    if (wanted === length) return noChange();
    const newOut = sourceTimeAtOffset(sourceOut, fromFrames(wanted - length, tb), speed, timebase);
    if (compareRationalTime(newOut, sourceIn) <= 0) return noChange();
    const newLength = lengthFor(sourceIn, newOut);
    if (newLength > room) return noChange();
    return {
      ok: true,
      commands: [{ kind: 'trim', clipId: clip.id, sourceIn, sourceOut: newOut }],
      preview: { start, length: newLength },
      summary: `Trim end of ${clip.label}`,
    };
  }
  const before = Math.floor(inSec / secondsPerFrame + 1e-6);
  const delta = clamp(
    deltaFrames,
    Math.max(-before, Math.min(0, prevEnd - start), -start),
    length - 1,
  );
  if (delta === 0) return noChange();
  const newIn = sourceTimeAtOffset(sourceIn, fromFrames(delta, tb), speed, timebase);
  if (compareRationalTime(newIn, sourceOut) >= 0) return noChange();
  const newLength = lengthFor(newIn, sourceOut);
  const newStart = start + length - newLength;
  if (newStart < 0) return noChange();
  return {
    ok: true,
    commands: [
      { kind: 'trim', clipId: clip.id, sourceIn: newIn, sourceOut },
      { kind: 'move', clipId: clip.id, trackId: clip.trackId, at: fromFrames(newStart, tb) },
    ],
    preview: { start: newStart, length: newLength },
    summary: `Trim start of ${clip.label}`,
  };
}

/**
 * Moves one clip edge by `deltaFrames`, stopping at the source bounds and neighbouring clips.
 * Linked clips are trimmed by the same amount, so the edge stops where the first of them must.
 */
export function planTrimEdge(
  project: WorkspaceProjectView,
  clipId: string,
  edge: 'start' | 'end',
  deltaFrames: number,
): EditPlan {
  const first = trimSingleEdge(project, clipId, edge, deltaFrames);
  const clip = findClip(project, clipId);
  if (!first.ok || !clip) return first;
  const partners = linkedPartners(project, clip);
  if (!partners.length) return first;
  if (
    partners.some(
      (partner) =>
        isPropertyLocked(partner, 'trim') ||
        (edge === 'start' && isPropertyLocked(partner, 'move')),
    )
  ) {
    return LINKED_LOCKED;
  }
  const moved = (part: TimelineClipView, plan: PlannedEdit) => {
    const start = toFrames(part.startTime, project);
    return edge === 'start'
      ? plan.preview.start - start
      : plan.preview.start + plan.preview.length - start - toFrames(part.durationTime, project);
  };
  let delta = moved(clip, first);
  // Each pass can only shorten the trim, so a few passes settle it.
  for (let pass = 0; pass < 4 && delta !== 0; pass += 1) {
    const plans: PlannedEdit[] = [];
    let shortest = delta;
    for (const part of [clip, ...partners]) {
      const plan = trimSingleEdge(project, part.id, edge, delta);
      const reached = plan.ok ? moved(part, plan) : 0;
      if (Math.abs(reached) < Math.abs(shortest)) shortest = reached;
      if (plan.ok) plans.push(plan);
    }
    if (shortest === delta) {
      return { ...plans[0]!, commands: plans.flatMap((plan) => plan.commands) };
    }
    delta = shortest;
  }
  return noChange();
}

interface MovingPart {
  readonly clip: TimelineClipView;
  /** Where the clip goes; its own track unless it changes. */
  readonly trackId: string;
  readonly start: number;
  readonly end: number;
}

/**
 * The amount nearest to `wanted` by which all parts can move without landing on another clip, or
 * null when there is none. Parts that already overlap a clip stay free to do so.
 */
function nearestSharedDelta(
  project: WorkspaceProjectView,
  parts: readonly MovingPart[],
  wanted: number,
): number | null {
  const ids = new Set(parts.map(({ clip }) => clip.id));
  const others = new Map<string, { readonly start: number; readonly end: number }[]>();
  for (const other of project.clips) {
    if (ids.has(other.id)) continue;
    const start = toFrames(other.startTime, project);
    const span = { start, end: start + toFrames(other.durationTime, project) };
    const list = others.get(other.trackId);
    if (list) list.push(span);
    else others.set(other.trackId, [span]);
  }
  // Amounts at which a part would overlap a neighbour, as open intervals.
  const blocked: { readonly from: number; to: number }[] = [];
  for (const { clip, trackId, start, end } of parts) {
    for (const other of others.get(trackId) ?? []) {
      if (trackId === clip.trackId && other.start < end && other.end > start) continue;
      blocked.push({ from: other.start - end, to: other.end - start });
    }
  }
  blocked.sort((a, b) => a.from - b.from);
  // Joined, so the free amounts are the edges between the intervals that are left.
  const joined: { readonly from: number; to: number }[] = [];
  for (const span of blocked) {
    const last = joined.at(-1);
    if (last && span.from < last.to) last.to = Math.max(last.to, span.to);
    else joined.push({ ...span });
  }
  // A subtitle can start between frames; rounding up would let it pass the start.
  const earliest =
    firstFrame(project) -
    Math.min(...parts.map(({ clip }) => wholeFrames(clip.startTime, project)));
  const desired = Math.max(earliest, wanted);
  const allowed = (delta: number) =>
    delta >= earliest && !joined.some(({ from, to }) => delta > from && delta < to);
  let best: number | null = null;
  for (const delta of [desired, earliest, ...joined.flatMap(({ from, to }) => [from, to])]) {
    if (!allowed(delta)) continue;
    if (best === null || Math.abs(delta - desired) < Math.abs(best - desired)) best = delta;
  }
  return best;
}

/**
 * Moves linked clips by one amount: the one nearest to where the dragged clip was asked to go at
 * which none of them lands on another clip. Clips that already overlap one stay free to do so.
 */
function moveLinked(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
  partners: readonly TimelineClipView[],
  trackId: string,
  desiredStart: number,
): EditPlan {
  if (partners.some((partner) => isPropertyLocked(partner, 'move'))) return LINKED_LOCKED;
  const from = toFrames(clip.startTime, project);
  const to = from + toFrames(clip.durationTime, project);
  // They move together, so a partner that is in the way on the other track always will be.
  const covered = partners.some((partner) => {
    const at = toFrames(partner.startTime, project);
    return (
      partner.trackId === trackId && at < to && at + toFrames(partner.durationTime, project) > from
    );
  });
  if (covered && trackId !== clip.trackId) {
    return { ok: false, reason: 'A linked clip is in the way on that track.' };
  }
  const parts = [clip, ...partners].map((part) => {
    const start = toFrames(part.startTime, project);
    return {
      clip: part,
      trackId: part === clip ? trackId : part.trackId,
      start,
      end: start + toFrames(part.durationTime, project),
    };
  });
  const start = parts[0]!.start;
  const delta = nearestSharedDelta(project, parts, desiredStart - start);
  if (delta === null || (delta === 0 && trackId === clip.trackId)) {
    return desiredStart === start
      ? noChange()
      : { ok: false, reason: 'These linked clips have no free space there.' };
  }
  return {
    ok: true,
    commands: parts.map((entry) => ({
      kind: 'move',
      clipId: entry.clip.id,
      trackId: entry.trackId,
      at: fromFrames(entry.start + delta, project),
    })),
    preview: {
      start: start + delta,
      length: toFrames(clip.durationTime, project),
      ...(trackId === clip.trackId ? {} : { trackId }),
    },
    summary: `Move ${clip.label}`,
  };
}

/**
 * Moves several clips, with everything linked to them, by one amount. Aiming the dragged clip at
 * another track takes along the chosen clips that share its track, unless some already are there.
 */
export function planMoveClips(
  project: WorkspaceProjectView,
  leadId: string,
  clipIds: readonly string[],
  deltaFrames: number,
  targetTrackId?: string,
): EditPlan {
  const lead = findClip(project, leadId);
  if (!lead) return { ok: false, reason: 'That clip is no longer on the timeline.' };
  const clips = withLinkedClips(project, [leadId, ...clipIds]);
  if (clips.length === 1 + linkedPartners(project, lead).length) {
    return planMove(project, leadId, deltaFrames, targetTrackId);
  }
  const locked = clips.find((clip) => isPropertyLocked(clip, 'move'));
  if (locked) {
    return { ok: false, reason: `${locked.label} is locked against moving. Unlock it first.` };
  }
  const from = project.tracks.find((track) => track.id === lead.trackId);
  const to = project.tracks.find((track) => track.id === targetTrackId);
  const changesTrack =
    to !== undefined &&
    to.id !== lead.trackId &&
    !to.locked &&
    to.kind !== 'captions' &&
    from?.kind !== 'captions' &&
    (from?.kind === 'audio') === (to.kind === 'audio') &&
    !clips.some((clip) => clip.trackId === to.id);
  const parts = clips.map((clip) => {
    const start = toFrames(clip.startTime, project);
    return {
      clip,
      start,
      end: start + toFrames(clip.durationTime, project),
      trackId: changesTrack && clip.trackId === lead.trackId ? to.id : clip.trackId,
    };
  });
  const delta = nearestSharedDelta(project, parts, deltaFrames);
  if (delta === null || (delta === 0 && !changesTrack)) {
    return deltaFrames === 0
      ? noChange()
      : { ok: false, reason: 'These clips have no free space there.' };
  }
  const staying = parts.filter((part) => part.trackId === part.clip.trackId);
  const commands: EditCommand[] = parts
    .filter((part) => part.trackId !== part.clip.trackId)
    .map((part) => ({
      kind: 'move',
      clipId: part.clip.id,
      trackId: part.trackId,
      at: fromFrames(part.start + delta, project),
    }));
  if (commands.length >= MAX_EDIT_COMMANDS) {
    return { ok: false, reason: 'That is too many clips to move to another track at once.' };
  }
  if (delta !== 0 && staying.length) {
    commands.push({
      kind: 'shiftClips',
      clipIds: staying.map((part) => part.clip.id),
      delta: fromFrames(delta, project),
    });
  }
  return {
    ok: true,
    commands,
    preview: {
      start: toFrames(lead.startTime, project) + delta,
      length: toFrames(lead.durationTime, project),
      ...(changesTrack ? { trackId: to.id } : {}),
    },
    summary: `Move ${String(clips.length)} clips`,
  };
}

/** Moves one edge of one clip, stopping at the source bounds and neighbouring clips. */
function trimSingleEdge(
  project: WorkspaceProjectView,
  clipId: string,
  edge: 'start' | 'end',
  deltaFrames: number,
): EditPlan {
  const clip = findClip(project, clipId);
  if (!clip) return { ok: false, reason: 'That clip is no longer on the timeline.' };
  if (isPropertyLocked(clip, 'trim')) return { ok: false, reason: LOCK_REASONS.trim };
  if (edge === 'start' && isPropertyLocked(clip, 'move')) {
    return { ok: false, reason: LOCK_REASONS.move };
  }
  const tb = project;
  const f = clipFrames(clip, tb);
  const { prevEnd, nextStart } = neighbourBounds(project, clip, f, tb);

  if (clip.caption) {
    const end = f.start + (f.sourceOut - f.sourceIn);
    const min = minCaptionFrames(tb);
    const next =
      edge === 'end'
        ? { start: f.start, end: clamp(end + deltaFrames, f.start + min, nextStart) }
        : {
            // One already at its shortest stays where it is.
            start: clamp(
              f.start + deltaFrames,
              Math.min(prevEnd, f.start),
              Math.max(f.start, end - min),
            ),
            end,
          };
    if (next.start === f.start && next.end === end) return noChange();
    return planCaptionTiming(project, clip, next.start, next.end, 'Change subtitle timing');
  }

  if (clip.speed) return trimSpedEdge(clip, clip.speed, edge, deltaFrames, prevEnd, nextStart, tb);

  if (edge === 'end') {
    const maxOut = Math.min(
      f.sourceLength ?? Number.POSITIVE_INFINITY,
      f.sourceIn + (nextStart - f.start),
    );
    const newOut = clamp(f.sourceOut + deltaFrames, f.sourceIn + 1, Math.max(maxOut, f.sourceOut));
    if (newOut === f.sourceOut) return noChange();
    // A shape lasts as long as it is pulled, which a title does not.
    const design = shapeDesign(clip);
    const own = clip.template?.durationSeconds ?? 0;
    if (design && newOut > Math.round((own * tb.fpsNumerator) / tb.fpsDenominator)) {
      return planShapeDesign(project, clip, design, newOut);
    }
    return {
      ok: true,
      commands: [
        {
          kind: 'trim',
          clipId,
          sourceIn: fromFrames(f.sourceIn, tb),
          sourceOut: fromFrames(newOut, tb),
        },
      ],
      preview: { start: f.start, length: newOut - f.sourceIn },
      summary: `Trim end of ${clip.label}`,
    };
  }

  // Dragging the start edge keeps the rest of the clip where it is on the timeline.
  const minDelta = Math.max(-f.sourceIn, Math.min(0, prevEnd - f.start));
  const delta = clamp(deltaFrames, minDelta, f.sourceOut - f.sourceIn - 1);
  if (delta === 0) return noChange();
  const newIn = f.sourceIn + delta;
  const newStart = f.start + delta;
  return {
    ok: true,
    commands: [
      {
        kind: 'trim',
        clipId,
        sourceIn: fromFrames(newIn, tb),
        sourceOut: fromFrames(f.sourceOut, tb),
      },
      { kind: 'move', clipId, trackId: clip.trackId, at: fromFrames(newStart, tb) },
    ],
    preview: { start: newStart, length: f.sourceOut - newIn },
    summary: `Trim start of ${clip.label}`,
  };
}

/**
 * The nearest start frame where a clip of `length` frames fits on its track without overlapping
 * another clip. When the pointer crosses a neighbour, the clip can jump to the next open gap.
 */
function nearestFreeStart(
  project: WorkspaceProjectView,
  trackId: string,
  excludeClipId: string | null,
  length: number,
  desiredStart: number,
  timebase: Timebase,
): number {
  const occupied = project.clips
    .filter((other) => other.id !== excludeClipId && other.trackId === trackId)
    .map((other) => {
      const start = toFrames(other.startTime, timebase);
      return { start, end: start + toFrames(other.durationTime, timebase) };
    })
    .sort((a, b) => a.start - b.start);
  const ranges: { readonly min: number; readonly max: number }[] = [];
  let cursor = firstFrame(project);
  for (const interval of occupied) {
    const start = Math.max(cursor, interval.start);
    const end = Math.max(start, interval.end);
    if (end <= cursor) continue;
    if (start - cursor >= length) ranges.push({ min: cursor, max: start - length });
    cursor = Math.max(cursor, end);
  }
  ranges.push({ min: cursor, max: Number.POSITIVE_INFINITY });
  let best = ranges[0]!.min;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const range of ranges) {
    if (desiredStart >= range.min && desiredStart <= range.max) return desiredStart;
    const candidate = desiredStart < range.min ? range.min : range.max;
    const distance = Math.abs(candidate - desiredStart);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

/** Moves a clip along its track (or onto a compatible target track) into free space. */
export function planMove(
  project: WorkspaceProjectView,
  clipId: string,
  deltaFrames: number,
  targetTrackId?: string,
): EditPlan {
  const clip = findClip(project, clipId);
  if (!clip) return { ok: false, reason: 'That clip is no longer on the timeline.' };
  if (isPropertyLocked(clip, 'move')) return { ok: false, reason: LOCK_REASONS.move };
  let destinationTrackId = clip.trackId;
  if (targetTrackId && targetTrackId !== clip.trackId && !clip.caption) {
    const sourceTrack = project.tracks.find((item) => item.id === clip.trackId);
    const targetTrack = project.tracks.find((item) => item.id === targetTrackId);
    if (
      targetTrack &&
      !targetTrack.locked &&
      targetTrack.kind !== 'captions' &&
      (sourceTrack?.kind === 'audio' ? targetTrack.kind === 'audio' : targetTrack.kind !== 'audio')
    ) {
      destinationTrackId = targetTrack.id;
    }
  }
  const tb = project;
  const f = clipFrames(clip, tb);
  const length = toFrames(clip.durationTime, tb);
  const end = f.start + length;
  const desiredStart = Math.max(firstFrame(project), f.start + deltaFrames);
  const desiredEnd = desiredStart + length;
  const neighbours = project.clips
    .filter((other) => other.id !== clip.id && other.trackId === destinationTrackId)
    .map((other) => {
      const start = toFrames(other.startTime, tb);
      return { id: other.id, start, end: start + toFrames(other.durationTime, tb) };
    });
  const originalOverlaps =
    destinationTrackId === clip.trackId
      ? new Set(
          neighbours
            .filter((other) => other.start < end && other.end > f.start)
            .map((other) => other.id),
        )
      : new Set<string>();
  const desiredOverlaps = neighbours.filter(
    (other) => other.start < desiredEnd && other.end > desiredStart,
  );
  // Preserve an existing intentional overlap while moving, but let the clip leave it for free
  // space (including jumping past other clips); never create a new overlap.
  let newStart: number;
  if (desiredStart >= 0 && desiredOverlaps.every((other) => originalOverlaps.has(other.id))) {
    newStart = desiredStart;
  } else {
    newStart = nearestFreeStart(project, destinationTrackId, clip.id, length, desiredStart, tb);
  }
  if (newStart === f.start && destinationTrackId === clip.trackId) {
    if (deltaFrames === 0) return noChange();
    return {
      ok: false,
      reason:
        deltaFrames < 0
          ? 'This clip cannot move earlier: it already meets the previous clip or the start.'
          : 'This clip cannot move later: it already meets the next clip.',
    };
  }
  if (clip.caption) {
    return planCaptionTiming(project, clip, newStart, newStart + length, 'Move subtitle');
  }
  const partners = linkedPartners(project, clip);
  if (partners.length) {
    return moveLinked(project, clip, partners, destinationTrackId, f.start + deltaFrames);
  }
  return {
    ok: true,
    commands: [{ kind: 'move', clipId, trackId: destinationTrackId, at: fromFrames(newStart, tb) }],
    preview:
      destinationTrackId !== clip.trackId
        ? { start: newStart, length, trackId: destinationTrackId }
        : { start: newStart, length },
    summary: `Move ${clip.label}`,
  };
}

/**
 * Pulls a drag onto the nearest edge of another clip, a marker, the playhead or the start, when either
 * moving edge comes within `threshold` frames of it.
 */
export function snapDelta(
  project: WorkspaceProjectView,
  clipId: string,
  mode: 'start' | 'end' | 'move',
  deltaFrames: number,
  threshold: number,
  playheadFrame: number,
  /** Other clips that move along, whose edges are not something to snap to. */
  movingIds?: ReadonlySet<string>,
): number {
  const clip = findClip(project, clipId);
  if (!clip || threshold < 1) return deltaFrames;
  const start = toFrames(clip.startTime, project);
  const end = start + toFrames(clip.durationTime, project);
  const moving = mode === 'start' ? [start] : mode === 'end' ? [end] : [start, end];
  const targets = [0, playheadFrame];
  for (const marker of project.markers ?? []) targets.push(toFrames(marker.at, project));
  for (const other of project.clips) {
    // Linked clips move along, so their edges are not something to snap to.
    if (other.id === clipId || (clip.linkId && other.linkId === clip.linkId)) continue;
    if (movingIds?.has(other.id)) continue;
    const at = toFrames(other.startTime, project);
    targets.push(at, at + toFrames(other.durationTime, project));
  }
  let best = deltaFrames;
  let bestDistance = threshold + 1;
  for (const edge of moving) {
    for (const target of targets) {
      const distance = Math.abs(edge + deltaFrames - target);
      if (distance < bestDistance) {
        best = target - edge;
        bestDistance = distance;
      }
    }
  }
  return best;
}

/** A clip id not used anywhere in the project, following the `clip-NN` pattern. */
export function nextClipId(project: WorkspaceProjectView): string {
  const used = takenIds(project).clips;
  let highest = 0;
  for (const id of used) {
    const match = /^clip-(\d+)$/.exec(id);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  let candidate = highest + 1;
  while (used.has(`clip-${String(candidate).padStart(2, '0')}`)) candidate += 1;
  return `clip-${String(candidate).padStart(2, '0')}`;
}

/** The clip under the playhead on a track, preferring the given clip ids (the selection). */
export function clipAtFrame(
  project: WorkspaceProjectView,
  frame: number,
  preferredIds: readonly string[],
): TimelineClipView | undefined {
  const covering = project.clips.filter((clip) => {
    // A subtitle or group is cut only when it is the selected clip, never because it lies on the
    // playhead.
    if ((clip.caption || clip.group) && !preferredIds.includes(clip.id)) return false;
    const start = toFrames(clip.startTime, project);
    return frame > start && frame < start + toFrames(clip.durationTime, project);
  });
  return covering.find((clip) => preferredIds.includes(clip.id)) ?? covering[0];
}

/** Splits a clip at a frame strictly inside it. */
export function planSplit(project: WorkspaceProjectView, clipId: string, frame: number): EditPlan {
  const clip = findClip(project, clipId);
  if (!clip) return { ok: false, reason: 'That clip is no longer on the timeline.' };
  if (isPropertyLocked(clip, 'split')) return { ok: false, reason: LOCK_REASONS.split };
  if (clip.caption) {
    return {
      ok: false,
      reason: 'A subtitle cannot be split. Shorten this one and add another after it.',
    };
  }
  if (clip.group) {
    return {
      ok: false,
      reason: 'A group cannot be split. Open it to split what is in it, or ungroup it first.',
    };
  }
  const f = clipFrames(clip, project);
  const length = toFrames(clip.durationTime, project);
  if (frame <= f.start || frame >= f.start + length) {
    return { ok: false, reason: 'Move the playhead inside the clip to split it.' };
  }
  const partners = linkedPartners(project, clip).filter((partner) => {
    const start = toFrames(partner.startTime, project);
    return frame > start && frame < start + toFrames(partner.durationTime, project);
  });
  if (partners.some((partner) => isPropertyLocked(partner, 'split'))) return LINKED_LOCKED;
  const at = fromFrames(frame, project);
  const commands: EditCommand[] = [];
  const secondHalves: string[] = [];
  let view = project;
  for (const part of [clip, ...partners]) {
    const newClipId = nextClipId(view);
    view = { ...view, clips: [...view.clips, { ...part, id: newClipId }] };
    commands.push({ kind: 'split', clipId: part.id, at, newClipId });
    secondHalves.push(newClipId);
  }
  // The second halves belong to each other now, not to the first halves.
  if (partners.length) {
    commands.push({ kind: 'setLink', clipIds: secondHalves, linkId: newLinkId() });
  }
  return {
    ok: true,
    commands,
    preview: { start: f.start, length: frame - f.start },
    summary: `Split ${clip.label}`,
  };
}

/** Trims the start or end of a clip to the playhead frame. */
export function planTrimToFrame(
  project: WorkspaceProjectView,
  clipId: string,
  edge: 'start' | 'end',
  frame: number,
  ripple = false,
): EditPlan {
  const clip = findClip(project, clipId);
  if (!clip) return { ok: false, reason: 'That clip is no longer on the timeline.' };
  const f = clipFrames(clip, project);
  const end = f.start + toFrames(clip.durationTime, project);
  if (frame <= f.start || frame >= end) {
    return { ok: false, reason: 'Move the playhead inside the clip to trim it there.' };
  }
  const plan = ripple ? planRippleTrim : planTrimEdge;
  return plan(project, clipId, edge, frame - (edge === 'start' ? f.start : end));
}

export type EditIntentLike =
  | { readonly kind: 'split' }
  | { readonly kind: 'remove' }
  | { readonly kind: 'ripple_remove' }
  | { readonly kind: 'toggle_link' }
  | {
      readonly kind: 'trim_to_playhead';
      readonly edge: 'start' | 'end';
      readonly ripple?: boolean;
    }
  | { readonly kind: 'nudge'; readonly frames: number };

/**
 * Plans a keyboard or toolbar edit. Split and trim act on the selected clip under the playhead,
 * or the clip under the playhead when nothing selected is there. Nudge moves every selected clip.
 */
export function planEditIntent(
  project: WorkspaceProjectView,
  intent: EditIntentLike,
  playhead: RationalTime,
  selectedClipIds: readonly string[],
): EditPlan {
  if (intent.kind === 'toggle_link') return planToggleLink(project, selectedClipIds);
  if (intent.kind === 'remove') {
    const clips = withLinkedClips(project, selectedClipIds);
    if (!clips.length) return { ok: false, reason: 'Select timeline clips to remove.' };
    if (clips.some((clip) => clip.locked || (clip.lockedProperties?.length ?? 0) > 0))
      return { ok: false, reason: 'Unlock the selected clips before removing them.' };
    return {
      ok: true,
      commands: clips.map((clip) => ({ kind: 'removeClip', clipId: clip.id })),
      preview: { start: 0, length: 0 },
      summary: 'Remove selected clips (leave gaps)',
    };
  }
  if (intent.kind === 'ripple_remove') return planRippleRemove(project, selectedClipIds);
  if (intent.kind === 'nudge') {
    return selectedClipIds[0]
      ? planMoveClips(project, selectedClipIds[0], selectedClipIds, intent.frames)
      : { ok: false, reason: 'Select a clip to move it.' };
  }
  const frame = toFrames(playhead, project);
  const clip = clipAtFrame(project, frame, selectedClipIds);
  if (!clip) {
    return {
      ok: false,
      reason:
        intent.kind === 'split'
          ? 'Place the playhead inside a clip to split it.'
          : 'Place the playhead inside a clip to trim it.',
    };
  }
  return intent.kind === 'split'
    ? planSplit(project, clip.id, frame)
    : planTrimToFrame(project, clip.id, intent.edge, frame, intent.ripple);
}

/**
 * Turns a refused command (`CODE: message` from the server client) into a sentence for the
 * timeline. Nothing was changed when an edit is refused.
 */
export function describeEditError(message: string): string {
  const match = /^([A-Z_]+):\s*(.*)$/s.exec(message);
  const code = match?.[1] ?? '';
  const detail = match?.[2]?.trim() || message;
  switch (code) {
    case 'STALE_REVISION':
      return 'The project changed before this edit arrived, so it was not applied. The timeline now shows the latest version; try the edit again.';
    case 'LOCKED_PROPERTY':
      return `The edit was not applied because a lock protects it. ${detail}`;
    case 'SOURCE_RANGE_OUT_OF_BOUNDS':
      return `The edit was not applied because it goes past the clip's source media. ${detail}`;
    case 'UNRECONCILED_RECOVERY_STATE':
      return 'Editing is paused until the interrupted operation is resolved.';
    default:
      return `The edit was not applied. ${detail}`;
  }
}

/** Plans a stage (output frame) size change; the server checks the same limits again. */
export function planStageChange(
  project: WorkspaceProjectView,
  width: number,
  height: number,
): EditPlan {
  for (const [label, value] of [
    ['Width', width],
    ['Height', height],
  ] as const) {
    if (!Number.isInteger(value)) return { ok: false, reason: `${label} must be a whole number.` };
    if (value < STAGE_SIDE_MIN || value > STAGE_SIDE_MAX) {
      return {
        ok: false,
        reason: `${label} must be between ${String(STAGE_SIDE_MIN)} and ${String(STAGE_SIDE_MAX)} pixels.`,
      };
    }
    if (value % 2 !== 0) {
      return { ok: false, reason: `${label} must be an even number, which MP4 video needs.` };
    }
  }
  const current = stageOf(project);
  if (current.width === width && current.height === height) {
    return { ok: false, reason: 'The stage is already that size.' };
  }
  return {
    ok: true,
    commands: [{ kind: 'setStage', width, height }],
    preview: { start: 0, length: 0 },
    summary: `Stage ${String(width)} × ${String(height)}`,
  };
}

export type TrackFlag = 'locked' | 'muted' | 'hidden';

const TRACK_FLAG_SUMMARY: Record<TrackFlag, [on: string, off: string]> = {
  locked: ['Lock', 'Unlock'],
  muted: ['Mute', 'Unmute'],
  hidden: ['Hide', 'Show'],
};

/** Plans turning one track flag on or off; the server records it as a normal, undoable edit. */
export function planTrackFlag(
  project: WorkspaceProjectView,
  trackId: string,
  flag: TrackFlag,
  value: boolean,
): EditPlan {
  const track = project.tracks.find((t) => t.id === trackId);
  if (!track) return { ok: false, reason: 'That track no longer exists.' };
  if (Boolean(track[flag]) === value) {
    return { ok: false, reason: 'The track is already in that state.' };
  }
  const [on, off] = TRACK_FLAG_SUMMARY[flag];
  return {
    ok: true,
    commands: [{ kind: 'setTrack', trackId, [flag]: value }],
    preview: { start: 0, length: 0 },
    summary: `${value ? on : off} ${track.label}`,
  };
}

/** Tracks Kator fills itself (speech and dubs); the sound of footage is not put on them. */
export const GENERATED_AUDIO_TRACK = /^audio-/;
/** The most tracks a project can hold; see `addTrack` in `@kator/core`. */
export const MAX_TRACKS = 24;

/**
 * An unlocked audio track that is free for a span, or the commands and ID for a new one. Null when
 * the project cannot hold another track.
 */
function audioTrackFor(
  project: WorkspaceProjectView,
  start: number,
  length: number,
): { readonly trackId: string; readonly commands: readonly EditCommand[] } | null {
  const free = project.tracks.find(
    (track) =>
      track.kind === 'audio' &&
      !track.locked &&
      !GENERATED_AUDIO_TRACK.test(track.id) &&
      isFree(project, track.id, start, length),
  );
  if (free) return { trackId: free.id, commands: [] };
  if (project.tracks.length >= MAX_TRACKS) return null;
  const trackId = nextTrackId(project, 'a');
  return { trackId, commands: [{ kind: 'addTrack', trackId, trackKind: 'audio' }] };
}

/**
 * What of a video goes on the timeline. `both` makes two linked clips, the picture and its sound
 * on an audio track; `joined` one clip that plays its own sound. Other media ignore this.
 */
export type MediaParts = 'both' | 'joined' | 'video' | 'audio';

/** The part of a source to place, in whole project frames from its start; `end` is exclusive. */
export interface SourceRange {
  readonly start: number;
  readonly end: number;
}

/** Whether a media item has the picture or the sound to place alone. */
export function canInsertPart(media: MediaItemView, part: 'video' | 'audio'): boolean {
  return media.kind === 'video' && (part === 'video' || media.hasAudio !== false);
}

/** The kind of track that takes a media item, or the chosen part of it. */
function trackKindFor(media: MediaItemView, parts: MediaParts): 'video' | 'audio' {
  return media.kind === 'audio' || (media.kind === 'video' && parts === 'audio')
    ? 'audio'
    : 'video';
}

/** Places a registered media item at an explicit whole-frame position without ripple. */
export function planInsertMedia(
  project: WorkspaceProjectView,
  mediaId: string,
  trackId: string,
  frame: number,
  avoidOverlap = false,
  parts: MediaParts = 'both',
  range?: SourceRange,
): EditPlan {
  const media = project.media.find((item) => item.id === mediaId);
  const track = project.tracks.find((item) => item.id === trackId);
  if (!media || media.status !== 'ready') return { ok: false, reason: 'Media is unavailable.' };
  if (media.kind === 'video' && parts === 'audio' && !canInsertPart(media, 'audio'))
    return { ok: false, reason: 'This video has no sound.' };
  if (!track || track.locked || track.kind !== trackKindFor(media, parts))
    return { ok: false, reason: 'Choose an unlocked compatible track.' };
  const duration = media.durationTime;
  const timebase = { rateNumerator: project.fpsNumerator, rateDenominator: project.fpsDenominator };
  const sourceLength = duration
    ? Number(
        convertRationalTime(duration, project.fpsNumerator, project.fpsDenominator, 'floor').ticks,
      )
    : Math.floor((media.durationSeconds * project.fpsNumerator) / project.fpsDenominator);
  const from = range?.start ?? 0;
  const to = Math.min(range?.end ?? sourceLength, sourceLength);
  const length = to - from;
  if (length < 1 || from < 0 || ![from, to, frame].every(Number.isSafeInteger) || frame < 0)
    return { ok: false, reason: 'Invalid media range or position.' };
  const start = avoidOverlap
    ? nearestFreeStart(project, trackId, null, length, frame, project)
    : frame;
  // Use the full range when it fits the persisted format. If rounding would overrun the
  // source, use the last whole project frame that fits.
  const sourceOut =
    to === sourceLength &&
    duration &&
    compareRationalTime(
      reconstructRationalSeconds(
        formatMediaFragmentSeconds(duration, 3),
        timebase,
        'media duration',
      ),
      duration,
    ) <= 0
      ? duration
      : fromFrames(to, project);
  const insert = {
    kind: 'insertClip',
    mediaId,
    at: fromFrames(start, project),
    sourceIn: fromFrames(from, project),
    sourceOut,
  } as const;
  const clipId = `clip-${crypto.randomUUID()}`;
  const sound =
    parts === 'both' && canInsertPart(media, 'audio')
      ? audioTrackFor(project, start, length)
      : null;
  const linkId = newLinkId();
  return {
    ok: true,
    commands: sound
      ? [
          ...sound.commands,
          { ...insert, clipId, trackId, linkId, embeddedAudio: false },
          {
            ...insert,
            clipId: `clip-${crypto.randomUUID()}`,
            trackId: sound.trackId,
            linkId,
          },
        ]
      : [
          {
            ...insert,
            clipId,
            trackId,
            ...(parts === 'video' && canInsertPart(media, 'audio')
              ? { embeddedAudio: false as const }
              : {}),
          },
        ],
    preview: { start, length },
    summary: `Insert ${media.name}${
      media.kind !== 'video'
        ? ''
        : parts === 'video'
          ? ' (video only)'
          : parts === 'audio'
            ? ' (audio only)'
            : ''
    }`,
  };
}

/** The first unused track id with this prefix: `a1`, `a2`, … */
export function nextTrackId(project: WorkspaceProjectView, prefix: string): string {
  const used = takenIds(project).tracks;
  let n = 1;
  while (used.has(`${prefix}${String(n)}`)) n += 1;
  return `${prefix}${String(n)}`;
}

export const TRACK_PREFIX: Record<Exclude<AddableTrackKind, 'captions'>, string> = {
  video: 'v',
  audio: 'a',
  overlay: 't',
};

export function planAddTrack(
  project: WorkspaceProjectView,
  trackKind: Exclude<AddableTrackKind, 'captions'>,
): PlannedEdit {
  const trackId = nextTrackId(project, TRACK_PREFIX[trackKind]);
  return {
    ok: true,
    commands: [{ kind: 'addTrack', trackId, trackKind }],
    preview: { start: 0, length: 0 },
    summary: `Add track ${trackId.toUpperCase()}`,
  };
}

/** Removes a track that holds nothing. */
export function planRemoveTrack(project: WorkspaceProjectView, trackId: string): EditPlan {
  if (project.clips.some((clip) => clip.trackId === trackId)) {
    return { ok: false, reason: 'Remove the clips on this track first.' };
  }
  return {
    ok: true,
    commands: [{ kind: 'removeTrack', trackId }],
    preview: { start: 0, length: 0 },
    summary: `Remove track ${trackId.toUpperCase()}`,
  };
}

function trackEndFrame(project: WorkspaceProjectView, trackId: string): number {
  return project.clips
    .filter((clip) => clip.trackId === trackId)
    .reduce(
      (end, clip) =>
        Math.max(end, toFrames(clip.startTime, project) + toFrames(clip.durationTime, project)),
      0,
    );
}

export function isFree(
  project: WorkspaceProjectView,
  trackId: string,
  start: number,
  length: number,
): boolean {
  return !project.clips.some((clip) => {
    if (clip.trackId !== trackId) return false;
    const at = toFrames(clip.startTime, project);
    return at < start + length && at + toFrames(clip.durationTime, project) > start;
  });
}

/**
 * Places media where an editor expects it, never on top of another clip: at the playhead when a
 * track of its kind is free there, otherwise video goes after the last clip of the main track,
 * and sound or a picture goes on a new track of its own.
 */
export function planPlaceMedia(
  project: WorkspaceProjectView,
  mediaId: string,
  frame: number,
  parts: MediaParts = 'both',
  range?: SourceRange,
): EditPlan {
  const media = project.media.find((item) => item.id === mediaId);
  if (!media || media.status !== 'ready') return { ok: false, reason: 'Media is unavailable.' };
  const trackKind = trackKindFor(media, parts);
  const whole = Math.floor((media.durationSeconds * project.fpsNumerator) / project.fpsDenominator);
  const length = Math.max(1, range ? Math.min(range.end, whole) - range.start : whole);
  const soundOfVideo = trackKind === 'audio' && media.kind === 'video';
  const tracks = project.tracks.filter(
    (track) =>
      track.kind === trackKind &&
      !track.locked &&
      !(soundOfVideo && GENERATED_AUDIO_TRACK.test(track.id)),
  );
  const free = tracks.find((track) => isFree(project, track.id, frame, length));
  if (free) return planInsertMedia(project, mediaId, free.id, frame, false, parts, range);
  const main = tracks[0];
  if (trackKind === 'video' && media.kind === 'video' && main) {
    return planInsertMedia(
      project,
      mediaId,
      main.id,
      trackEndFrame(project, main.id),
      false,
      parts,
      range,
    );
  }
  const trackId = nextTrackId(project, TRACK_PREFIX[trackKind]);
  const plan = planInsertMedia(
    {
      ...project,
      tracks: [
        ...project.tracks,
        { id: trackId, label: trackId, kind: trackKind, locked: false, muted: false },
      ],
    },
    mediaId,
    trackId,
    frame,
    false,
    parts,
    range,
  );
  return plan.ok
    ? { ...plan, commands: [{ kind: 'addTrack', trackId, trackKind }, ...plan.commands] }
    : plan;
}

/**
 * Places a sound at `volume` percent, as one edit with what it belongs to: `alongside` plans that
 * on the same project, so one undo removes both.
 */
export function planPlaceSound(
  project: WorkspaceProjectView,
  mediaId: string,
  frame: number,
  options: {
    readonly volume?: number;
    readonly alongside?: (project: WorkspaceProjectView) => EditPlan;
    /** Places both in this group, while it is there. */
    readonly groupId?: string | null;
  } = {},
): EditPlan {
  const { groupId, ...rest } = options;
  const group = openGroup(project, groupId ?? null);
  if (group) return inOpenGroup(group, planPlaceSound(group, mediaId, frame, rest));
  const plan = planPlaceMedia(project, mediaId, frame);
  if (!plan.ok) return plan;
  const { volume } = options;
  const commands: EditCommand[] = [...plan.commands];
  if (volume !== undefined) {
    for (const command of plan.commands) {
      if (command.kind !== 'insertClip') continue;
      commands.push({ kind: 'setClipAudio', clipId: command.clipId, volume, duckOthers: null });
    }
  }
  const main = options.alongside?.(project);
  if (!main) return { ...plan, commands };
  return main.ok ? { ...main, commands: [...main.commands, ...commands] } : main;
}

/**
 * Puts newly imported files on the timeline in order: videos end to end, sound from the start.
 * `matchShape` also gives the project the shape closest to the first picture, in the same edit.
 */
export function planPlaceImported(
  project: WorkspaceProjectView,
  mediaIds: readonly string[],
  matchShape = false,
): EditPlan {
  const first = matchShape
    ? mediaIds
        .map((id) => project.media.find((item) => item.id === id))
        .find((item) => item?.width && item.height)
    : undefined;
  const shape = first && nearestShape(first.width!, first.height!);
  const resize = shape && planStageChange(project, shape.width, shape.height);
  // Refused when the project already has that shape.
  const before = resize?.ok ? resize.commands : [];
  const plan = placeInOrder(project, mediaIds, 'both');
  // Separating the sound takes two commands a video. A larger import keeps the sound in the
  // picture clips, so it still arrives as one edit; it can be separated clip by clip.
  const fitted =
    plan.ok && before.length + plan.commands.length > MAX_EDIT_COMMANDS
      ? placeInOrder(project, mediaIds, 'joined')
      : plan;
  return fitted.ok ? { ...fitted, commands: [...before, ...fitted.commands] } : fitted;
}

function placeInOrder(
  project: WorkspaceProjectView,
  mediaIds: readonly string[],
  parts: MediaParts,
): EditPlan {
  let view = project;
  const commands: EditCommand[] = [];
  for (const mediaId of mediaIds) {
    const media = view.media.find((item) => item.id === mediaId);
    if (!media) continue;
    const main = view.tracks.find((track) => track.kind === 'video' && !track.locked);
    const frame = media.kind === 'audio' || !main ? 0 : trackEndFrame(view, main.id);
    const plan = planPlaceMedia(view, mediaId, frame, parts);
    if (!plan.ok) return plan;
    commands.push(...plan.commands);
    for (const command of plan.commands) {
      if (command.kind === 'addTrack' && command.trackKind !== 'captions') {
        view = {
          ...view,
          tracks: [
            ...view.tracks,
            {
              id: command.trackId,
              label: command.trackId,
              kind: command.trackKind,
              locked: false,
              muted: false,
            },
          ],
        };
      } else if (command.kind === 'insertClip') {
        view = {
          ...view,
          clips: [
            ...view.clips,
            {
              id: command.clipId,
              mediaId,
              trackId: command.trackId,
              label: media.name,
              startTime: fromFrames(plan.preview.start, view),
              durationTime: fromFrames(plan.preview.length, view),
              locked: false,
              missing: false,
            },
          ],
        };
      }
    }
  }
  if (!commands.length) return { ok: false, reason: 'There is nothing to place.' };
  return {
    ok: true,
    commands,
    preview: { start: 0, length: 0 },
    summary: 'Place imported media',
  };
}

export function clipSettingPlan(summary: string, commands: readonly EditCommand[]): EditPlan {
  return commands.length
    ? { ok: true, commands, preview: { start: 0, length: 0 }, summary }
    : { ok: false, reason: 'No change.' };
}

/**
 * Shows another part of the source in the same place and for the same time. Linked clips go along,
 * so sound and picture stay together.
 */
export function planSlip(
  project: WorkspaceProjectView,
  clipId: string,
  deltaFrames: number,
): EditPlan {
  const clip = findClip(project, clipId);
  if (!clip) return { ok: false, reason: 'That clip is no longer on the timeline.' };
  const parts = [clip, ...linkedPartners(project, clip)].filter(
    (part) =>
      part.sourceIn &&
      part.sourceOut &&
      project.media.find((item) => item.id === part.mediaId)?.kind !== 'image',
  );
  if (parts.some((part) => isPropertyLocked(part, 'trim'))) {
    return parts.length > 1 ? LINKED_LOCKED : { ok: false, reason: LOCK_REASONS.trim };
  }
  let delta = deltaFrames;
  for (const part of parts) {
    const { sourceLength } = clipFrames(part, project);
    // The ends of a sped clip can lie between frames, so only whole free frames count.
    delta = Math.max(-wholeFrames(part.sourceIn!, project), delta);
    if (sourceLength !== null) {
      const free = sourceLength - wholeFrames(part.sourceOut!, project, 'ceil');
      delta = Math.min(Math.max(0, free), delta);
    }
  }
  if (!delta) return { ok: false, reason: 'No change.' };
  const shift = fromFrames(delta, project);
  return clipSettingPlan(
    'Change source part',
    parts.map((part) => ({
      kind: 'trim',
      clipId: part.id,
      sourceIn: addRationalTime(part.sourceIn!, shift),
      sourceOut: addRationalTime(part.sourceOut!, shift),
    })),
  );
}

/** Reframes clips; null shows the whole picture again. */
export function planFraming(clipIds: readonly string[], framing: ClipFraming | null): EditPlan {
  return clipSettingPlan(
    'Change framing',
    clipIds.map((clipId) => ({ kind: 'setFraming', clipId, framing })),
  );
}

export function planMasks(clipIds: readonly string[], masks: readonly ClipMask[]): EditPlan {
  return clipSettingPlan(
    'Change covered areas',
    clipIds.map((clipId) => ({ kind: 'setMasks', clipId, masks })),
  );
}

export function planClipAudio(clipId: string, volume: number, duckOthers: number | null): EditPlan {
  return clipSettingPlan('Change volume', [{ kind: 'setClipAudio', clipId, volume, duckOthers }]);
}

/** Sets one volume for several clips, keeping whether each lowers the others. */
export function planClipsVolume(clips: readonly TimelineClipView[], volume: number): EditPlan {
  if (clips.length > MAX_EDIT_COMMANDS) {
    return { ok: false, reason: 'That is too many clips to change at once. Select fewer.' };
  }
  return clipSettingPlan(
    'Change volume',
    clips.map((clip) => ({
      kind: 'setClipAudio' as const,
      clipId: clip.id,
      volume,
      duckOthers: clip.duckOthers ?? null,
    })),
  );
}

export type CaptionText = Pick<
  CaptionCue,
  'startMs' | 'endMs' | 'text' | 'speaker' | 'originalText' | 'translatedText'
>;

export function captionTrackOf(project: WorkspaceProjectView) {
  return project.tracks.find((track) => track.kind === 'captions') ?? null;
}

/** A project's subtitles in time order. */
export function captionCuesOf(project: WorkspaceProjectView): CaptionCue[] {
  return project.clips
    .flatMap((clip) => (clip.caption ? [{ clipId: clip.id, ...clip.caption }] : []))
    .sort((a, b) => a.startMs - b.startMs || a.clipId.localeCompare(b.clipId));
}

function lockedCaptionIdsOf(project: WorkspaceProjectView): Set<string> {
  return new Set(
    project.clips.filter((clip) => clip.caption && clip.locked).map((clip) => clip.id),
  );
}

function sameCaptionCue(a: CaptionCue, b: CaptionCue): boolean {
  return (
    a.clipId === b.clipId &&
    a.startMs === b.startMs &&
    a.endMs === b.endMs &&
    a.text === b.text &&
    (a.speaker ?? '') === (b.speaker ?? '') &&
    (a.originalText ?? '') === (b.originalText ?? '') &&
    (a.translatedText ?? '') === (b.translatedText ?? '')
  );
}

function lockedChangeReason(
  project: WorkspaceProjectView,
  nextCues: readonly CaptionCue[],
): string | null {
  const lockedIds = lockedCaptionIdsOf(project);
  if (lockedIds.size === 0) return null;
  const previous = new Map(captionCuesOf(project).map((cue) => [cue.clipId, cue]));
  const next = new Map(nextCues.map((cue) => [cue.clipId, cue]));
  for (const id of lockedIds) {
    const before = previous.get(id);
    const after = next.get(id);
    if (before && (!after || !sameCaptionCue(before, after))) {
      return 'Unlock the locked subtitles before changing them.';
    }
  }
  return null;
}

function newCaptionId(): string {
  return `cap-${crypto.randomUUID().slice(0, 12)}`;
}

/** Adds or changes one subtitle, creating the subtitle track the first time. */
export function planSetCaption(
  project: WorkspaceProjectView,
  cue: CaptionText & { readonly clipId?: string | undefined },
): EditPlan {
  const problem = captionTextProblem(cue.text);
  if (problem) return { ok: false, reason: problem };
  const speaker = normalizeSpeaker(cue.speaker ?? '');
  const full: CaptionCue = {
    clipId: cue.clipId ?? newCaptionId(),
    startMs: Math.max(0, Math.round(cue.startMs)),
    endMs: Math.round(cue.endMs),
    text: normalizeCaptionText(cue.text),
    ...(cue.originalText ? { originalText: cue.originalText } : {}),
    ...(cue.translatedText ? { translatedText: cue.translatedText } : {}),
    ...(speaker ? { speaker } : {}),
  };
  if (full.endMs - full.startMs < MIN_CAPTION_MS) {
    return { ok: false, reason: 'A subtitle must end at least 0.1 s after it starts.' };
  }
  const track = captionTrackOf(project);
  if (track?.locked) return { ok: false, reason: 'Unlock the subtitle track first.' };
  if (cue.clipId && lockedCaptionIdsOf(project).has(cue.clipId)) {
    return { ok: false, reason: 'Unlock this subtitle before editing it.' };
  }
  return clipSettingPlan(cue.clipId ? 'Change subtitle' : 'Add subtitle', [
    track
      ? { kind: 'setCaption', trackId: track.id, cue: full }
      : {
          kind: 'setCaptions',
          trackId: 't-captions',
          cues: [full],
          style: DEFAULT_CAPTION_STYLE,
        },
  ]);
}

/** Replaces subtitle text in place, keeping IDs, timing, speakers and style for one undo. */
export function planReplaceCaptionCues(
  project: WorkspaceProjectView,
  cues: readonly CaptionCue[],
  summary = 'Translate subtitles',
): EditPlan {
  const track = captionTrackOf(project);
  if (track?.locked) return { ok: false, reason: 'Unlock the subtitle track first.' };
  const normalized = cues.map(
    ({ clipId, startMs, endMs, text, speaker, originalText, translatedText }) => ({
      ...(originalText ? { originalText } : {}),
      ...(translatedText ? { translatedText } : {}),
      clipId,
      startMs,
      endMs,
      text,
      ...(speaker ? { speaker } : {}),
    }),
  );
  const lockedReason = lockedChangeReason(project, normalized);
  if (lockedReason) return { ok: false, reason: lockedReason };
  return clipSettingPlan(summary, [
    {
      kind: 'setCaptions',
      trackId: track?.id ?? 't-captions',
      cues: normalized,
      style: track?.captionStyle ?? DEFAULT_CAPTION_STYLE,
    },
  ]);
}

/** Replaces every subtitle, for example with an imported file, keeping the current style. */
export function planReplaceCaptions(
  project: WorkspaceProjectView,
  cues: readonly CaptionText[],
): EditPlan {
  const track = captionTrackOf(project);
  if (track?.locked) return { ok: false, reason: 'Unlock the subtitle track first.' };
  if (lockedCaptionIdsOf(project).size > 0) {
    return { ok: false, reason: 'Unlock the locked subtitles before replacing them.' };
  }
  return clipSettingPlan('Replace subtitles', [
    {
      kind: 'setCaptions',
      trackId: track?.id ?? 't-captions',
      cues: cues.map(({ startMs, endMs, text }) => ({
        clipId: newCaptionId(),
        startMs,
        endMs,
        text,
      })),
      style: track?.captionStyle ?? DEFAULT_CAPTION_STYLE,
    },
  ]);
}

/**
 * Sets the whole subtitle list to `cues`, which already holds every existing subtitle unchanged
 * plus the lines added from a transcript. One edit, so one undo.
 */
export function planAddTranscriptCaptions(
  project: WorkspaceProjectView,
  cues: readonly CaptionCue[],
  added: number,
): EditPlan {
  const track = captionTrackOf(project);
  if (track?.locked) return { ok: false, reason: 'Unlock the subtitle track first.' };
  if (added === 0) return { ok: false, reason: 'No change.' };
  return clipSettingPlan(`Add ${String(added)} subtitles from a transcript`, [
    {
      kind: 'setCaptions',
      trackId: track?.id ?? 't-captions',
      cues: [...cues],
      style: track?.captionStyle ?? DEFAULT_CAPTION_STYLE,
    },
  ]);
}

/** Finds and replaces text across every subtitle as one edit, keeping times and speakers. */
export function planReplaceText(
  project: WorkspaceProjectView,
  find: string,
  replacement: string,
): EditPlan {
  const track = captionTrackOf(project);
  if (!track) return { ok: false, reason: 'Add a subtitle first.' };
  if (track.locked) return { ok: false, reason: 'Unlock the subtitle track first.' };
  const result = replaceInLines(captionCuesOf(project), find, replacement);
  if (!result.ok) return result;
  const lockedReason = lockedChangeReason(project, result.cues);
  if (lockedReason) return { ok: false, reason: lockedReason };
  return clipSettingPlan('Replace text in subtitles', [
    {
      kind: 'setCaptions',
      trackId: track.id,
      cues: [...result.cues],
      style: track.captionStyle ?? DEFAULT_CAPTION_STYLE,
    },
  ]);
}

export function planCaptionStyle(project: WorkspaceProjectView, style: CaptionStyle): EditPlan {
  const track = captionTrackOf(project);
  if (!track) return { ok: false, reason: 'Add a subtitle first.' };
  return clipSettingPlan('Change subtitle style', [
    { kind: 'setCaptionStyle', trackId: track.id, style },
  ]);
}

export interface ApplyTemplateInput {
  readonly clipId?: string | undefined;
  readonly trackId?: string | undefined;
  readonly templateId: TemplateId;
  readonly frame: number;
  readonly durationSeconds: number;
  readonly text: string;
  readonly subtitle?: string | undefined;
  readonly anchor?: string | undefined;
  readonly motion?: string | undefined;
  /** Free text only: how it looks and where it stands. */
  readonly style?: FreeTitleProps | undefined;
}

/** Plans an `applyTemplate` command for titles, lower-thirds/subtitles, and callouts. */
export function planApplyTemplate(
  project: WorkspaceProjectView,
  input: ApplyTemplateInput,
): EditPlan {
  const track = input.trackId
    ? project.tracks.find((item) => item.id === input.trackId)
    : project.tracks.find((item) => !item.locked && item.kind === 'overlay');
  if (track?.locked || (input.trackId && !track)) {
    return { ok: false, reason: 'Choose an unlocked track for the title.' };
  }
  // Titles get a track of their own rather than lying among the footage.
  const trackId = track?.id ?? nextTrackId(project, TRACK_PREFIX.overlay);
  const length = Math.round(
    (input.durationSeconds * project.fpsNumerator) / project.fpsDenominator,
  );
  if (!Number.isSafeInteger(input.frame) || input.frame < 0 || length < 1) {
    return { ok: false, reason: 'Duration must be at least 1 frame.' };
  }
  const free = input.templateId === 'free_text';
  const rawProps: Record<string, SafeScalar> = {
    text: input.text,
    ...(free ? input.style : {}),
  };
  if (!free && input.subtitle && input.subtitle.trim().length > 0) {
    rawProps['subtitle'] = input.subtitle;
  }
  if (input.templateId === 'callout' && input.anchor) {
    rawProps['anchor'] = input.anchor;
  }
  if (input.motion) rawProps['motion'] = input.motion;
  try {
    const normalized = normalizeTemplateProps(input.templateId, 1, rawProps);
    layoutTemplate(input.templateId, normalized, stageOf(project));
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'This title could not be laid out.',
    };
  }
  const clipId = input.clipId ?? `tpl-${crypto.randomUUID().slice(0, 8)}`;
  return {
    ok: true,
    commands: [
      ...(track ? [] : [{ kind: 'addTrack', trackId, trackKind: 'overlay' } as const]),
      {
        kind: 'applyTemplate',
        clipId,
        trackId,
        at: fromFrames(input.frame, project),
        duration: fromFrames(length, project),
        templateId: input.templateId,
        version: 1,
        props: rawProps,
      },
    ],
    preview: { start: input.frame, length },
    summary: input.clipId ? `Update ${input.templateId}` : `Add ${input.templateId}`,
  };
}
