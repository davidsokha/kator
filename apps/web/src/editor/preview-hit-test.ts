import type { RationalTime } from '@kator/contracts';
import {
  DEFAULT_CAPTION_STYLE,
  isInShape,
  isOnDrawnShape,
  measureTemplateText,
  shownPicture,
  type PixelRect,
} from '@kator/core';
import { clipAtTime, groupAround } from './group-view.js';
import {
  isOnPicture,
  isPlacedTitle,
  ontoSheet,
  pictureRect,
  throughGroup,
  titleLayout,
} from './picture-layout.js';
import { compositionZOrder } from './template-overlay.js';
import {
  clipCoversTime,
  stageOf,
  type StageSize,
  type TimelineClipView,
  type WorkspaceProjectView,
} from './workspace-store.js';

/** A little room around text, so small titles and subtitles can be clicked. */
const TEXT_SLOP = 0.01;
const CAPTION_LINE_HEIGHT = 1.35;

function contains(rect: PixelRect, x: number, y: number, slop = 0): boolean {
  return (
    x >= rect.x - slop &&
    x < rect.x + rect.width + slop &&
    y >= rect.y - slop &&
    y < rect.y + rect.height + slop
  );
}

/** The space a title takes up where its design puts it: its boxes and lines of text. */
function templateRects(clip: TimelineClipView, stage: StageSize): PixelRect[] {
  const layout = titleLayout(clip, stage);
  if (!layout) return [];
  const boxes = layout.shape ? [layout.shape.box] : layout.free ? [layout.free.box] : layout.boxes;
  return boxes.map((box) => ({ x: box.x, y: box.y, width: box.w, height: box.h }));
}

/** Whether a stage point is on a title as its settings place, turn and mask it. */
function isOnTitle(
  clip: TimelineClipView,
  stage: StageSize,
  point: { readonly x: number; readonly y: number },
  slop: number,
): boolean {
  const { x, y, zoom } = ontoSheet(clip, stage, point);
  const drawn = titleLayout(clip, stage)?.shape;
  return (
    (drawn
      ? // Inside a frame or beside a slanted line is what lies below it.
        isOnDrawnShape(drawn, { x, y }, slop / zoom)
      : templateRects(clip, stage).some((box) => contains(box, x, y, slop / zoom))) &&
    (!clip.shape || isInShape(clip.shape, stage, { x, y }))
  );
}

/** About where a subtitle is drawn: centred, its lines above the style's bottom edge. */
function captionRect(
  clip: TimelineClipView,
  project: WorkspaceProjectView,
  stage: StageSize,
): PixelRect | null {
  if (!clip.caption) return null;
  const style =
    project.tracks.find((track) => track.id === clip.trackId)?.captionStyle ??
    DEFAULT_CAPTION_STYLE;
  const size = (Math.min(stage.width, stage.height) * style.size) / 100;
  const lines = clip.caption.text.split('\n');
  const longest = Math.max(...lines.map((line) => measureTemplateText(line, size)));
  // A line that is too long for the stage wraps when it is drawn.
  const rows = lines.length + Math.floor(longest / (stage.width * 0.9));
  const width = Math.min(stage.width, longest + size);
  const height = rows * size * CAPTION_LINE_HEIGHT;
  return {
    x: (stage.width - width) / 2,
    y: stage.height * (1 - style.bottom / 100) - height,
    width,
    height,
  };
}

/**
 * The topmost clip drawn at a point of the preview, in stage pixels, or null for an empty place.
 * Layers are tried in drawing order from the top: subtitles, then titles and pictures by track. A
 * piece of a group stands for the group, unless that is the open one: then only its pieces count.
 */
export function clipAtPreviewPoint(
  /** The film with the pieces of its groups; see `flatProject`. */
  project: WorkspaceProjectView,
  playhead: RationalTime,
  point: { readonly x: number; readonly y: number },
  openGroupId: string | null = null,
): TimelineClipView | null {
  const stage = stageOf(project);
  const slop = Math.min(stage.width, stage.height) * TEXT_SLOP;
  const tracks = new Map(project.tracks.map((track) => [track.id, track]));
  for (const clip of openGroupId === null ? project.clips : []) {
    if (!clip.caption || tracks.get(clip.trackId)?.hidden || !clipCoversTime(clip, playhead)) {
      continue;
    }
    const rect = captionRect(clip, project, stage);
    if (rect && contains(rect, point.x, point.y, slop)) return clip;
  }
  const order = compositionZOrder(project, playhead);
  const visuals = project.clips
    .filter((clip) => order.has(clip.id) && !clip.caption)
    .sort((a, b) => order.get(b.id)! - order.get(a.id)!);
  const media = new Map(project.media.map((item) => [item.id, item]));
  const isAt = (
    clip: TimelineClipView,
    { x, y, zoom }: { readonly x: number; readonly y: number; readonly zoom: number },
  ) => {
    if (clip.template) return isOnTitle(clip, stage, { x, y }, slop / zoom);
    const rect = pictureRect(clip, media.get(clip.mediaId), stage);
    // Without a known size the picture is taken to fill the stage.
    return !rect || isOnPicture(clip, rect, { x, y });
  };
  for (const visual of visuals) {
    const { group, piece } = visual;
    if (group || (openGroupId !== null && piece?.groupId !== openGroupId)) continue;
    const clip = clipAtTime(project, visual, playhead);
    const around = groupAround(project, visual, playhead);
    const at = around ? ontoSheet(around, stage, point) : { ...point, zoom: 1 };
    // A group's picture is as large as the stage, and seen through its mask.
    if (
      around &&
      (!contains({ x: 0, y: 0, ...stage }, at.x, at.y) ||
        (around.shape && !isInShape(around.shape, stage, at)))
    ) {
      continue;
    }
    if (!isAt(clip, at)) continue;
    const whole = piece && project.clips.find(({ id }) => id === piece.groupId);
    return openGroupId === null && whole ? clipAtTime(project, whole, playhead) : clip;
  }
  return null;
}

export interface ClipOutline {
  /** What `angle` turns around the middle of, in stage pixels. */
  readonly around: PixelRect;
  readonly angle: number;
  /** What is seen of the clip, measured from the corner of `around`. */
  readonly box: PixelRect;
}

/** Where a clip is drawn on the stage at a moment, or null when that is not known. */
export function clipOutline(
  project: WorkspaceProjectView,
  shown: TimelineClipView,
  playhead: RationalTime,
): ClipOutline | null {
  const stage = stageOf(project);
  const clip = clipAtTime(project, shown, playhead);
  const group = groupAround(project, clip, playhead);
  const seen = (outline: ClipOutline | null): ClipOutline | null => {
    if (!outline || !group) return outline;
    const { around, box } = outline;
    const { rect, angle, zoom } = throughGroup(group, stage, {
      rect: around,
      masked: around,
      angle: outline.angle,
    });
    const larger = {
      x: box.x * zoom,
      y: box.y * zoom,
      width: box.width * zoom,
      height: box.height * zoom,
    };
    return { around: rect, angle, box: larger };
  };
  const upright = (rects: readonly PixelRect[]): ClipOutline | null => {
    if (!rects.length) return null;
    const slop = Math.min(stage.width, stage.height) * TEXT_SLOP;
    const x = Math.max(0, Math.min(...rects.map((rect) => rect.x)) - slop);
    const y = Math.max(0, Math.min(...rects.map((rect) => rect.y)) - slop);
    const right = Math.min(stage.width, Math.max(...rects.map((r) => r.x + r.width)) + slop);
    const bottom = Math.min(stage.height, Math.max(...rects.map((r) => r.y + r.height)) + slop);
    const around = { x, y, width: right - x, height: bottom - y };
    return { around, angle: 0, box: { ...around, x: 0, y: 0 } };
  };
  if (clip.caption) {
    const rect = captionRect(clip, project, stage);
    return upright(rect ? [rect] : []);
  }
  if (clip.template && !isPlacedTitle(clip)) return seen(upright(templateRects(clip, stage)));
  const rect = pictureRect(
    clip,
    project.media.find((item) => item.id === clip.mediaId),
    stage,
  );
  if (!rect) return null;
  const { crop, angle } = shownPicture(clip.framing ?? null, rect);
  return seen({ around: rect, angle, box: crop ?? { ...rect, x: 0, y: 0 } });
}
