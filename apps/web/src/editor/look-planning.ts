import type { ClipCrop, ClipFades, ClipLook, ClipMask, EditCommand } from '@kator/contracts';
import { DEFAULT_LOOK, FADE_MAX_MS } from '@kator/core';
import type { ClipClipboard } from './clipboard-planning.js';
import {
  MAX_EDIT_COMMANDS,
  MAX_TRACKS,
  TRACK_PREFIX,
  clipSettingPlan,
  isFree,
  nextTrackId,
  planTrimEdge,
  toFrames,
  withLinkedClips,
  type EditPlan,
} from './edit-planning.js';
import { pastedKeyframes } from './keyframe-view.js';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

const round = (value: number) => Math.round(value * 10_000) / 10_000;

function isDefaultLook(look: ClipLook): boolean {
  return (Object.keys(DEFAULT_LOOK) as (keyof ClipLook)[]).every(
    (key) => look[key] === DEFAULT_LOOK[key],
  );
}

export function planLook(clipId: string, look: ClipLook | null): EditPlan {
  return clipSettingPlan('Change look', [
    { kind: 'setClipLook', clipId, look: look && isDefaultLook(look) ? null : look },
  ]);
}

/**
 * Turns or flips the picture as it is shown now. Covered areas are places on the shown picture, so
 * they go along and keep hiding the same part of the footage. So does a crop.
 */
export function planTurn(clip: TimelineClipView, turn: 'clockwise' | 'flipX' | 'flipY'): EditPlan {
  const look = clip.look ?? DEFAULT_LOOK;
  // The source is rotated before it is flipped; one flip makes a turn run the other way.
  const step = look.flipX === look.flipY ? 90 : 270;
  const next: ClipLook =
    turn === 'clockwise'
      ? { ...look, rotate: ((look.rotate + step) % 360) as ClipLook['rotate'] }
      : { ...look, [turn]: !look[turn] };
  const crop = clip.framing?.crop;
  const masks = (clip.masks ?? []).map((mask): ClipMask => {
    if (turn === 'flipX') return { ...mask, x: round(1 - mask.x - mask.width) };
    if (turn === 'flipY') return { ...mask, y: round(1 - mask.y - mask.height) };
    return {
      ...mask,
      x: round(1 - mask.y - mask.height),
      y: mask.x,
      width: mask.height,
      height: mask.width,
    };
  });
  return clipSettingPlan(turn === 'clockwise' ? 'Rotate picture' : 'Flip picture', [
    { kind: 'setClipLook', clipId: clip.id, look: isDefaultLook(next) ? null : next },
    ...(masks.length ? [{ kind: 'setMasks' as const, clipId: clip.id, masks }] : []),
    ...(crop
      ? [
          {
            kind: 'setFraming' as const,
            clipId: clip.id,
            framing: { ...clip.framing!, crop: turnCrop(crop, turn) },
          },
        ]
      : []),
  ]);
}

function turnCrop(crop: ClipCrop, turn: 'clockwise' | 'flipX' | 'flipY'): ClipCrop {
  if (turn === 'flipX') return { ...crop, left: crop.right, right: crop.left };
  if (turn === 'flipY') return { ...crop, top: crop.bottom, bottom: crop.top };
  return { top: crop.left, right: crop.top, bottom: crop.right, left: crop.bottom };
}

/** Changes one or both fades of each clip, and leaves the other as that clip has it. */
export function planFades(
  clips: readonly TimelineClipView[],
  change: Partial<ClipFades>,
): EditPlan {
  const clampMs = (ms: number) => Math.round(Math.min(FADE_MAX_MS, Math.max(0, ms)));
  return clipSettingPlan(
    'Change fades',
    clips.map((clip) => {
      const next = { inMs: 0, outMs: 0, ...clip.fades, ...change };
      const fades = { inMs: clampMs(next.inMs), outMs: clampMs(next.outMs) };
      return {
        kind: 'setClipFades',
        clipId: clip.id,
        fades: fades.inMs || fades.outMs ? fades : null,
      };
    }),
  );
}

/**
 * Gives clips the settings of the copied one: framing, look, mask, covered areas, fades, volume and
 * keyframes, which keep their distance from the clip's start.
 * Pictures take them from the copied picture and sound from the copied sound. Speed is left out
 * because it would change how long a clip is.
 */
export function planPasteSettings(
  project: WorkspaceProjectView,
  clipboard: ClipClipboard,
  clipIds: readonly string[],
): EditPlan {
  const kindOf = (trackId: string) =>
    project.tracks.find((track) => track.id === trackId)?.kind ?? clipboard.trackKinds.get(trackId);
  const isSound = (clip: TimelineClipView) => kindOf(clip.trackId) === 'audio';
  const usable = (clip: TimelineClipView) => !clip.template && !clip.caption;
  const picture = clipboard.clips.find((clip) => usable(clip) && !isSound(clip));
  const sound =
    clipboard.clips.find((clip) => usable(clip) && isSound(clip)) ??
    (picture?.embeddedAudio === false ? undefined : picture);
  const targets = withLinkedClips(project, clipIds).filter(usable);
  const commands: EditCommand[] = [];
  for (const clip of targets) {
    const { id: clipId } = clip;
    const onSound = isSound(clip);
    const from = onSound ? sound : picture;
    if (!from || from.id === clipId) continue;
    if (clip.locked) return { ok: false, reason: `${clip.label} is locked. Unlock it first.` };
    const kind = project.media.find((item) => item.id === clip.mediaId)?.kind;
    if (!onSound) {
      commands.push(
        { kind: 'setFraming', clipId, framing: from.framing ?? null },
        { kind: 'setClipLook', clipId, look: from.look ?? null },
        { kind: 'setMasks', clipId, masks: from.masks ?? [] },
        { kind: 'setShape', clipId, shape: from.shape ?? null },
      );
    }
    commands.push({ kind: 'setClipFades', clipId, fades: from.fades ?? null });
    const plays = onSound || (kind === 'video' && clip.embeddedAudio !== false);
    if (plays && sound) {
      commands.push({
        kind: 'setClipAudio',
        clipId,
        volume: sound.volume ?? 100,
        duckOthers: sound.duckOthers ?? null,
      });
    }
    const keyframes = pastedKeyframes(
      clip,
      onSound ? undefined : picture,
      plays ? sound : undefined,
    );
    if (keyframes.length || clip.keyframes) {
      commands.push({ kind: 'setKeyframes', clipId, keyframes });
    }
  }
  if (!commands.length) {
    return { ok: false, reason: 'Select other clips of the same kind to paste the settings onto.' };
  }
  if (commands.length > MAX_EDIT_COMMANDS) {
    return { ok: false, reason: 'That is too many clips at once. Select fewer.' };
  }
  return clipSettingPlan('Paste settings', commands);
}

/** The nearest start or end of a clip before or after a frame, or null when there is none. */
export function nextEditPoint(
  project: WorkspaceProjectView,
  frame: number,
  direction: -1 | 1,
): number | null {
  const captions = new Set(
    project.tracks.filter((track) => track.kind === 'captions').map((track) => track.id),
  );
  let best: number | null = null;
  for (const clip of project.clips) {
    // Subtitles start and end every few seconds; stopping at each would hide the cuts.
    if (captions.has(clip.trackId)) continue;
    const start = toFrames(clip.startTime, project);
    for (const edge of [start, start + toFrames(clip.durationTime, project)]) {
      if ((edge - frame) * direction <= 0) continue;
      if (best === null || (best - edge) * direction > 0) best = edge;
    }
  }
  return best;
}

const DISSOLVE_SECONDS = 1;
const MIN_DISSOLVE_FRAMES = 3;

/**
 * Blends a clip in over the end of the one before it, without moving either cut or anything
 * behind it. The blend needs both pictures at once, so one of them is lengthened with footage that
 * was trimmed away, and the upper one fades. Clips on the same track end up on two.
 */
export function planDissolve(project: WorkspaceProjectView, clipId: string): EditPlan {
  const clip = project.clips.find((item) => item.id === clipId);
  const pictureTracks = project.tracks.filter(
    (track) => track.kind !== 'audio' && track.kind !== 'captions',
  );
  const level = (item: TimelineClipView) =>
    pictureTracks.findIndex((track) => track.id === item.trackId);
  if (!clip || clip.template || clip.caption || level(clip) < 0) {
    return { ok: false, reason: 'Select a video or photo to dissolve into.' };
  }
  const start = toFrames(clip.startTime, project);
  const length = toFrames(clip.durationTime, project);
  const before = project.clips
    .filter(
      (item) =>
        item.id !== clip.id &&
        !item.template &&
        level(item) >= 0 &&
        toFrames(item.startTime, project) + toFrames(item.durationTime, project) === start,
    )
    .sort((a, b) => Math.abs(level(a) - level(clip)) - Math.abs(level(b) - level(clip)))[0];
  if (!before) {
    return { ok: false, reason: 'No video or photo ends right where this one starts.' };
  }
  if (clip.locked || before.locked) {
    return { ok: false, reason: 'One of the two clips is locked. Unlock it first.' };
  }
  const wanted = Math.min(
    Math.round((DISSOLVE_SECONDS * project.fpsNumerator) / project.fpsDenominator),
    Math.floor(Math.min(length, toFrames(before.durationTime, project)) / 2),
  );

  const commands: EditCommand[] = [];
  let view = project;
  let incoming = clip;
  if (before.trackId === clip.trackId) {
    const own = project.tracks.findIndex((track) => track.id === clip.trackId);
    let trackId = project.tracks
      .slice(own + 1)
      .find(
        (track) =>
          track.kind === 'video' &&
          !track.locked &&
          isFree(project, track.id, start - wanted, length + wanted),
      )?.id;
    if (!trackId) {
      if (project.tracks.length >= MAX_TRACKS) {
        return { ok: false, reason: 'The project has no room for a new track.' };
      }
      trackId = nextTrackId(project, TRACK_PREFIX.video);
      commands.push({ kind: 'addTrack', trackId, trackKind: 'video' });
    }
    commands.push({ kind: 'move', clipId, trackId, at: clip.startTime });
    incoming = { ...clip, trackId };
    view = { ...project, clips: project.clips.map((item) => (item === clip ? incoming : item)) };
  }

  // Only the picture is lengthened: linked sound keeps its own cut.
  const lengthen = (item: TimelineClipView, edge: 'start' | 'end') => {
    const alone = {
      ...view,
      clips: view.clips.map((other) => (other === item ? { ...item, linkId: undefined } : other)),
    };
    const plan = planTrimEdge(alone, item.id, edge, edge === 'end' ? wanted : -wanted);
    if (!plan.ok) return { frames: 0, commands: [] };
    const now = toFrames(item.durationTime, project);
    return { frames: plan.preview.length - now, commands: plan.commands };
  };
  const tail = lengthen(before, 'end');
  const head = lengthen(incoming, 'start');
  const overlap = tail.frames >= head.frames ? tail : head;
  if (overlap.frames < MIN_DISSOLVE_FRAMES) {
    return {
      ok: false,
      reason:
        'A dissolve needs spare footage past the cut. Trim the end of the first clip or the start of the second by up to a second, then try again.',
    };
  }
  commands.push(...overlap.commands);
  const ms = Math.round((overlap.frames * 1000 * project.fpsDenominator) / project.fpsNumerator);
  const incomingOnTop = level(incoming) < 0 || level(incoming) > level(before);
  commands.push(
    incomingOnTop
      ? { kind: 'setClipFades', clipId, fades: { inMs: ms, outMs: clip.fades?.outMs ?? 0 } }
      : {
          kind: 'setClipFades',
          clipId: before.id,
          fades: { inMs: before.fades?.inMs ?? 0, outMs: ms },
        },
  );
  return clipSettingPlan(`Dissolve into ${clip.label}`, commands);
}
