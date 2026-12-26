import type { ClipFraming } from '@kator/contracts';
import { DEFAULT_FRAMING, FRAMING_OFFSET_MAX, shownPicture } from '@kator/core';
import { MAX_EDIT_COMMANDS, clipSettingPlan, type EditPlan } from './edit-planning.js';
import { homeMiddle, pictureRect, pictureSize } from './picture-layout.js';
import {
  stageOf,
  type StageSize,
  type TimelineClipView,
  type WorkspaceProjectView,
} from './workspace-store.js';

/** Where a picture goes in the frame: across it, or up and down. The other direction stays. */
export type Alignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

const PLACES: Readonly<Record<Alignment, { readonly axis: 'x' | 'y'; readonly part: number }>> = {
  left: { axis: 'x', part: 0 },
  center: { axis: 'x', part: 0.5 },
  right: { axis: 'x', part: 1 },
  top: { axis: 'y', part: 0 },
  middle: { axis: 'y', part: 0.5 },
  bottom: { axis: 'y', part: 1 },
};

/** The chosen titles, and the clips that show a picture whose size is known. */
export function alignableClips(
  project: WorkspaceProjectView,
  clipIds: readonly string[],
): readonly TimelineClipView[] {
  const chosen = new Set(clipIds);
  const pictureTracks = new Set(
    project.tracks.filter((track) => track.kind !== 'audio').map((track) => track.id),
  );
  return project.clips.filter(
    (clip) =>
      chosen.has(clip.id) &&
      pictureTracks.has(clip.trackId) &&
      !clip.caption &&
      (clip.template !== undefined ||
        pictureSize(project.media.find((item) => item.id === clip.mediaId)) !== null),
  );
}

/** Framing that puts the picture's edge, or centre, on the frame's. Its size does not change. */
function alignedFraming(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
  alignment: Alignment,
  stage: StageSize,
): ClipFraming {
  const { axis, part } = PLACES[alignment];
  const framing = clip.framing ?? DEFAULT_FRAMING;
  const media = project.media.find((item) => item.id === clip.mediaId);
  const rect = pictureRect(clip, media, stage);
  // A title whose words do not fit is not drawn anywhere.
  if (!rect) return framing;
  const { bounds } = shownPicture(framing, rect);
  const side = axis === 'x' ? 'width' : 'height';
  const [frame, picture] = [stage[side], bounds[side]];
  // With a crop, what is shown is not in the middle of the picture.
  const aside = bounds[axis] + picture / 2 - (rect[axis] + rect[side] / 2);
  // A title starts from where its design puts it, which is rarely the middle of the frame.
  const home = homeMiddle(clip, stage)[axis] - frame / 2;
  const offset = ((part - 0.5) * (frame - picture) - aside - home) / frame;
  // Rounded as it is saved; that is less than half a pixel, so the edges still meet exactly.
  const saved = Math.round(offset * 10_000) / 10_000;
  return {
    ...framing,
    [axis]: Math.min(FRAMING_OFFSET_MAX, Math.max(-FRAMING_OFFSET_MAX, saved)) || 0,
  };
}

/** Aligns each picture to the frame by its own size. Pictures already there are left alone. */
export function planAlign(
  project: WorkspaceProjectView,
  clipIds: readonly string[],
  alignment: Alignment,
): EditPlan {
  const clips = alignableClips(project, clipIds);
  if (!clips.length) return { ok: false, reason: 'Select a video or picture to align.' };
  const locked = clips.find((clip) => clip.locked);
  if (locked) return { ok: false, reason: `${locked.label} is locked. Unlock it first.` };
  const stage = stageOf(project);
  const commands = clips.flatMap((clip) => {
    const current = clip.framing ?? DEFAULT_FRAMING;
    const framing = alignedFraming(project, clip, alignment, stage);
    if (framing.x === current.x && framing.y === current.y) return [];
    return [{ kind: 'setFraming' as const, clipId: clip.id, framing }];
  });
  if (commands.length > MAX_EDIT_COMMANDS) {
    return { ok: false, reason: 'That is too many clips to align at once. Select fewer.' };
  }
  return clipSettingPlan(`Align ${alignment}`, commands);
}
