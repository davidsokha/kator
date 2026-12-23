import type { RationalTime } from '@kator/contracts';
import {
  DEFAULT_CAPTION_STYLE,
  layoutTemplate,
  measureTemplateText,
  normalizeTemplateProps,
  type PixelRect,
} from '@kator/core';
import { pictureRect } from './picture-layout.js';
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

/** The space a title takes up: its boxes and lines of text. */
function templateRects(clip: TimelineClipView, stage: StageSize): PixelRect[] {
  const templateId = clip.template?.templateId;
  if (
    templateId !== 'editorial_title' &&
    templateId !== 'lower_third' &&
    templateId !== 'callout'
  ) {
    return [];
  }
  try {
    const layout = layoutTemplate(
      templateId,
      normalizeTemplateProps(templateId, 1, clip.template?.props ?? {}),
      stage,
    );
    return layout.boxes.map((box) => ({ x: box.x, y: box.y, width: box.w, height: box.h }));
  } catch {
    // Text that does not fit is not drawn either.
    return [];
  }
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
 * Layers are tried in drawing order from the top: subtitles, then titles and pictures by track.
 */
export function clipAtPreviewPoint(
  project: WorkspaceProjectView,
  playhead: RationalTime,
  point: { readonly x: number; readonly y: number },
): TimelineClipView | null {
  const stage = stageOf(project);
  const slop = Math.min(stage.width, stage.height) * TEXT_SLOP;
  const tracks = new Map(project.tracks.map((track) => [track.id, track]));
  for (const clip of project.clips) {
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
  for (const clip of visuals) {
    if (clip.template) {
      if (templateRects(clip, stage).some((rect) => contains(rect, point.x, point.y, slop))) {
        return clip;
      }
      continue;
    }
    const rect = pictureRect(clip, media.get(clip.mediaId), stage);
    // Without a known size the picture is taken to fill the stage.
    if (!rect || contains(rect, point.x, point.y)) return clip;
  }
  return null;
}
