import type { EditCommand, RationalTime } from '@kator/contracts';
import {
  compareRationalTime,
  convertRationalTime,
  formatMediaFragmentSeconds,
  reconstructRationalSeconds,
  createRationalTime,
  STAGE_SIDE_MAX,
  STAGE_SIDE_MIN,
} from '@kator/core';
import { stageOf, type TimelineClipView, type WorkspaceProjectView } from './workspace-store.js';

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
  readonly preview: { readonly start: number; readonly length: number };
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
function neighbourBounds(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
  frames: ClipFrames,
  timebase: Timebase,
): { readonly prevEnd: number; readonly nextStart: number } {
  const end = frames.start + (frames.sourceOut - frames.sourceIn);
  let prevEnd = 0;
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

/** Moves one clip edge by `deltaFrames`, stopping at the source bounds and neighbouring clips. */
export function planTrimEdge(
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

  if (edge === 'end') {
    const maxOut = Math.min(
      f.sourceLength ?? Number.POSITIVE_INFINITY,
      f.sourceIn + (nextStart - f.start),
    );
    const newOut = clamp(f.sourceOut + deltaFrames, f.sourceIn + 1, Math.max(maxOut, f.sourceOut));
    if (newOut === f.sourceOut) return noChange();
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

/** Moves a clip along its track by `deltaFrames`, stopping at neighbouring clips and zero. */
export function planMove(
  project: WorkspaceProjectView,
  clipId: string,
  deltaFrames: number,
): EditPlan {
  const clip = findClip(project, clipId);
  if (!clip) return { ok: false, reason: 'That clip is no longer on the timeline.' };
  if (isPropertyLocked(clip, 'move')) return { ok: false, reason: LOCK_REASONS.move };
  const tb = project;
  const f = clipFrames(clip, tb);
  const length = f.sourceOut - f.sourceIn;
  const { prevEnd, nextStart } = neighbourBounds(project, clip, f, tb);
  const newStart = clamp(
    f.start + deltaFrames,
    Math.min(prevEnd, f.start),
    Math.max(nextStart - length, f.start),
  );
  if (newStart === f.start) {
    if (deltaFrames === 0) return noChange();
    return {
      ok: false,
      reason:
        deltaFrames < 0
          ? 'This clip cannot move earlier: it already meets the previous clip or the start.'
          : 'This clip cannot move later: it already meets the next clip.',
    };
  }
  return {
    ok: true,
    commands: [{ kind: 'move', clipId, trackId: clip.trackId, at: fromFrames(newStart, tb) }],
    preview: { start: newStart, length },
    summary: `Move ${clip.label}`,
  };
}

/** A clip id not used anywhere in the project, following the `clip-NN` pattern. */
export function nextClipId(project: WorkspaceProjectView): string {
  const used = new Set(project.clips.map((clip) => clip.id));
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
  const f = clipFrames(clip, project);
  const length = f.sourceOut - f.sourceIn;
  if (frame <= f.start || frame >= f.start + length) {
    return { ok: false, reason: 'Move the playhead inside the clip to split it.' };
  }
  return {
    ok: true,
    commands: [
      { kind: 'split', clipId, at: fromFrames(frame, project), newClipId: nextClipId(project) },
    ],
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
): EditPlan {
  const clip = findClip(project, clipId);
  if (!clip) return { ok: false, reason: 'That clip is no longer on the timeline.' };
  const f = clipFrames(clip, project);
  const end = f.start + (f.sourceOut - f.sourceIn);
  if (frame <= f.start || frame >= end) {
    return { ok: false, reason: 'Move the playhead inside the clip to trim it there.' };
  }
  return edge === 'start'
    ? planTrimEdge(project, clipId, 'start', frame - f.start)
    : planTrimEdge(project, clipId, 'end', frame - end);
}

export type EditIntentLike =
  | { readonly kind: 'split' }
  | { readonly kind: 'remove' }
  | { readonly kind: 'trim_to_playhead'; readonly edge: 'start' | 'end' }
  | { readonly kind: 'nudge'; readonly frames: number };

/**
 * Plans a keyboard or toolbar edit. Split and trim act on the selected clip under the playhead,
 * or the clip under the playhead when nothing selected is there. Nudge needs exactly one
 * selected clip.
 */
export function planEditIntent(
  project: WorkspaceProjectView,
  intent: EditIntentLike,
  playhead: RationalTime,
  selectedClipIds: readonly string[],
): EditPlan {
  if (intent.kind === 'remove') {
    const clips = project.clips.filter((clip) => selectedClipIds.includes(clip.id));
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
  if (intent.kind === 'nudge') {
    if (selectedClipIds.length !== 1 || !selectedClipIds[0]) {
      return { ok: false, reason: 'Select one clip to move it.' };
    }
    return planMove(project, selectedClipIds[0], intent.frames);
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
    : planTrimToFrame(project, clip.id, intent.edge, frame);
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

/** Places a registered media item at an explicit whole-frame position without ripple. */
export function planInsertMedia(
  project: WorkspaceProjectView,
  mediaId: string,
  trackId: string,
  frame: number,
): EditPlan {
  const media = project.media.find((item) => item.id === mediaId);
  const track = project.tracks.find((item) => item.id === trackId);
  if (!media || media.status !== 'ready') return { ok: false, reason: 'Media is unavailable.' };
  if (!track || track.locked || track.kind !== (media.kind === 'audio' ? 'audio' : 'video'))
    return { ok: false, reason: 'Choose an unlocked compatible track.' };
  const duration = media.durationTime;
  const timebase = { rateNumerator: project.fpsNumerator, rateDenominator: project.fpsDenominator };
  const length = duration
    ? Number(
        convertRationalTime(duration, project.fpsNumerator, project.fpsDenominator, 'floor').ticks,
      )
    : Math.floor((media.durationSeconds * project.fpsNumerator) / project.fpsDenominator);
  if (length < 1 || !Number.isSafeInteger(frame) || frame < 0)
    return { ok: false, reason: 'Invalid media range or position.' };
  // Use the full range when it fits the persisted format. If rounding would overrun the
  // source, use the last whole project frame that fits.
  const sourceOut =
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
      : fromFrames(length, project);
  return {
    ok: true,
    commands: [
      {
        kind: 'insertClip',
        clipId: `clip-${crypto.randomUUID()}`,
        mediaId,
        trackId,
        at: fromFrames(frame, project),
        sourceIn: fromFrames(0, project),
        sourceOut,
      },
    ],
    preview: { start: frame, length },
    summary: `Insert ${media.name}`,
  };
}
