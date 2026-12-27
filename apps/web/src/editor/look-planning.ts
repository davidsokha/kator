import type {
  ClipBlend,
  ClipCrop,
  ClipFades,
  ClipLook,
  ClipMask,
  EditCommand,
} from '@kator/contracts';
import { DEFAULT_LOOK, FADE_MAX_MS } from '@kator/core';
import type { ClipClipboard } from './clipboard-planning.js';
import {
  MAX_EDIT_COMMANDS,
  clipSettingPlan,
  toFrames,
  withLinkedClips,
  type EditPlan,
} from './edit-planning.js';
import { pastedKeyframes } from './keyframe-view.js';
import { isSheet } from './picture-layout.js';
import { blendCommands } from './transition-planning.js';
import type { TimelineClipView, WorkspaceProjectView } from './workspace-store.js';

const round = (value: number) => Math.round(value * 10_000) / 10_000;

function isDefaultLook(look: ClipLook): boolean {
  return (Object.keys(DEFAULT_LOOK) as (keyof ClipLook)[]).every(
    (key) => look[key] === DEFAULT_LOOK[key],
  );
}

export function planLook(
  clipId: string,
  look: ClipLook | null,
  /** Done in the same step. */
  more: readonly EditCommand[] = [],
): EditPlan {
  return clipSettingPlan('Change look', [
    { kind: 'setClipLook', clipId, look: look && isDefaultLook(look) ? null : look },
    ...more,
  ]);
}

export function planBlend(
  project: WorkspaceProjectView,
  clipId: string,
  blend: ClipBlend | null,
): EditPlan {
  return clipSettingPlan('Change blending', blendCommands(project, clipId, blend));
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
 * Gives clips the settings of the copied one: framing, look, blending, mask, covered areas, fades,
 * volume and keyframes, which keep their distance from the clip's start.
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
  const usable = (clip: TimelineClipView) => !isSheet(clip) && !clip.caption;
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
        ...(from.blend || clip.blend
          ? [{ kind: 'setClipBlend' as const, clipId, blend: from.blend ?? null }]
          : []),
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
