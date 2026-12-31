import type { CSSProperties } from 'react';
import {
  framingRect,
  hasMotion,
  isInShape,
  isTemplateId,
  layoutTemplate,
  lookColor,
  maskBlurSigma,
  maskPixelRect,
  normalizeTemplateProps,
  placedTitleBox,
  shownPicture,
  titleBox,
  turnedSize,
  type PixelRect,
  type TemplateLayout,
} from '@kator/core';
import type { MediaItemView, StageSize, TimelineClipView } from './workspace-store.js';

/** The picture's size in pixels, or null when it is not known (older fixtures). */
export function pictureSize(media: MediaItemView | undefined): StageSize | null {
  return media?.width && media.height ? { width: media.width, height: media.height } : null;
}

const titleLayouts = new WeakMap<object, { readonly key: string; layout: TemplateLayout | null }>();

/** Where a title's design puts its boxes and words, or null when it cannot be drawn. */
export function titleLayout(clip: TimelineClipView, stage: StageSize): TemplateLayout | null {
  const { template } = clip;
  if (!template) return null;
  const key = `${String(stage.width)}x${String(stage.height)}`;
  const known = titleLayouts.get(template);
  if (known?.key === key) return known.layout;
  let layout: TemplateLayout | null = null;
  try {
    const { templateId, props = {} } = template;
    if (isTemplateId(templateId)) {
      layout = layoutTemplate(templateId, normalizeTemplateProps(templateId, 1, props), stage);
    }
  } catch {
    // Text that does not fit is not drawn either.
  }
  titleLayouts.set(template, { key, layout });
  return layout;
}

/**
 * The middle a clip's picture has when it is not moved: the stage's, where a title's design is, or
 * what a group turns around.
 */
export function homeMiddle(
  clip: TimelineClipView,
  stage: StageSize,
): { readonly x: number; readonly y: number } {
  if (clip.group) return clip.group.middle;
  const layout = titleLayout(clip, stage);
  if (!layout) return { x: stage.width / 2, y: stage.height / 2 };
  const box = titleBox(layout);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Titles and groups: drawn on a see-through picture as large as the stage, which is then placed. */
export function isSheet(clip: TimelineClipView): boolean {
  return Boolean(clip.template || clip.group);
}

/**
 * Whether a title or group is drawn as one picture: it has settings of its own, which move, mask,
 * fade or blend it, or its pieces blend with each other.
 */
export function isPlacedTitle(clip: TimelineClipView): boolean {
  return hasOwnSettings(clip) || Boolean(clip.group?.blends);
}

/** Whether a title or group is itself moved, masked, faded, blended or animated. */
export function hasOwnSettings(clip: TimelineClipView): boolean {
  return Boolean(
    (clip.template || clip.group) &&
    (clip.framing || clip.look || clip.blend || clip.shape || clip.keyframes || clip.fades),
  );
}

/**
 * How a title or group is shown by its own settings, for an element that covers the stage, by the rule
 * export uses. `slide` is what its design moves it by now, in stage pixels.
 */
export function placedTitleStyle(
  clip: TimelineClipView,
  stage: StageSize,
  slide: { readonly x: number; readonly y: number },
): CSSProperties {
  const { zoom = 1, x = 0, y = 0, angle } = clip.framing ?? {};
  const middle = homeMiddle(clip, stage);
  const across = x + slide.x / stage.width;
  const down = y + slide.y / stage.height;
  const transform = [
    ...(across || down ? [`translate(${pct(across, 1)}, ${pct(down, 1)})`] : []),
    ...(angle ? [`rotate(${String(angle)}deg)`] : []),
    ...(zoom === 1 ? [] : [`scale(${String(zoom)})`]),
  ].join(' ');
  return {
    ...(transform
      ? {
          transform,
          transformOrigin: `${pct(middle.x, stage.width)} ${pct(middle.y, stage.height)}`,
        }
      : {}),
    ...(clip.shape ? { mask: shapeMaskUrl(clip.id) } : {}),
  };
}

/** The size of a clip's picture as it is shown: a quarter turn swaps width and height. */
export function shownSize(
  clip: TimelineClipView,
  media: MediaItemView | undefined,
): StageSize | null {
  const size = pictureSize(media);
  return size ? turnedSize(size, clip.look) : null;
}

/** Whether a clip's picture is drawn exactly where it is, not fitted between black bars. */
export function isPlaced(clip: TimelineClipView): boolean {
  return Boolean(
    clip.framing || clip.look || clip.blend || clip.fades || clip.shape || clip.piece?.boxed,
  );
}

/** The turn and colours of a clip's picture, by the same rule export uses. */
export function lookStyle(clip: TimelineClipView): CSSProperties {
  const { look } = clip;
  const angle = clip.framing?.angle;
  const spin = angle ? [`rotate(${String(angle)}deg)`] : [];
  if (!look) return angle ? { transform: spin[0]! } : {};
  const transform = [
    ...spin,
    ...(look.flipX ? ['scaleX(-1)'] : []),
    ...(look.flipY ? ['scaleY(-1)'] : []),
    ...(look.rotate ? [`rotate(${String(look.rotate)}deg)`] : []),
  ].join(' ');
  const color = lookColor(look);
  return {
    ...(transform ? { transform } : {}),
    ...(color
      ? {
          filter: `saturate(${String(color.saturation)}) brightness(${String(color.brightness)}) contrast(${String(color.contrast)})`,
        }
      : {}),
  };
}

/** What the pieces of a group cover of the stage where they rest. */
export function restingBoxes(
  pieces: readonly TimelineClipView[],
  media: readonly MediaItemView[],
  stage: StageSize,
): PixelRect[] {
  const whole = { x: 0, y: 0, ...stage };
  return pieces.flatMap((clip) => {
    const item = media.find(({ id }) => id === clip.mediaId);
    const rect = pictureRect(clip, item, stage) ?? whole;
    // What lies outside the stage is not drawn.
    return visibleRect(shownPicture(clip.framing ?? null, rect).bounds, stage) ?? [];
  });
}

/** The smallest box around `middle` that holds the pieces of a group where they rest. */
export function spaceAround(
  middle: { readonly x: number; readonly y: number },
  pieces: readonly TimelineClipView[],
  media: readonly MediaItemView[],
  stage: StageSize,
): PixelRect {
  let [across, down] = [2, 2];
  for (const box of restingBoxes(pieces, media, stage)) {
    across = Math.max(across, 2 * (middle.x - box.x), 2 * (box.x + box.width - middle.x));
    down = Math.max(down, 2 * (middle.y - box.y), 2 * (box.y + box.height - middle.y));
  }
  return { x: middle.x - across / 2, y: middle.y - down / 2, width: across, height: down };
}

/** Where a clip's picture, or the space of a title or group, lies on the stage, as export puts it. */
export function pictureRect(
  clip: TimelineClipView,
  media: MediaItemView | undefined,
  stage: StageSize,
): PixelRect | null {
  if (clip.group) return placedTitleBox(clip.group.box, clip.framing ?? null, stage);
  if (clip.template) {
    const layout = titleLayout(clip, stage);
    return layout && placedTitleBox(titleBox(layout), clip.framing ?? null, stage);
  }
  const size = shownSize(clip, media);
  return size ? framingRect(clip.framing ?? null, size, stage, isMoving(clip)) : null;
}

/**
 * What a clip's mask is measured on: its picture, or for a title or group the stage it was made
 * on, as large and where its settings put it. It turns around the middle of `pictureRect`.
 */
export function shapeRect(
  clip: TimelineClipView,
  media: MediaItemView | undefined,
  stage: StageSize,
): PixelRect | null {
  if (!isSheet(clip)) return pictureRect(clip, media, stage);
  const { zoom = 1, x = 0, y = 0 } = clip.framing ?? {};
  const middle = homeMiddle(clip, stage);
  return {
    x: middle.x * (1 - zoom) + x * stage.width,
    y: middle.y * (1 - zoom) + y * stage.height,
    width: stage.width * zoom,
    height: stage.height * zoom,
  };
}

/** A picture its keyframes move is placed between pixels, so that it does not shake. */
function isMoving(clip: TimelineClipView): boolean {
  return Boolean(clip.keyframes && hasMotion(clip.keyframes));
}

/** The part of a picture that lies on the stage, or null when none of it does. */
export function visibleRect(rect: PixelRect, stage: StageSize): PixelRect | null {
  const x = Math.max(0, rect.x);
  const y = Math.max(0, rect.y);
  const width = Math.min(stage.width, rect.x + rect.width) - x;
  const height = Math.min(stage.height, rect.y + rect.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

const pct = (part: number, whole: number) => `${String((part / whole) * 100)}%`;

export function rectStyle(rect: PixelRect, stage: StageSize): CSSProperties {
  return {
    left: pct(rect.x, stage.width),
    top: pct(rect.y, stage.height),
    width: pct(rect.width, stage.width),
    height: pct(rect.height, stage.height),
  };
}

/** Where the element is laid out: as recorded, around the same centre. It is turned afterwards. */
function asRecorded(clip: TimelineClipView, rect: PixelRect): PixelRect {
  return clip.look && clip.look.rotate % 180 !== 0
    ? {
        x: rect.x + (rect.width - rect.height) / 2,
        y: rect.y + (rect.height - rect.width) / 2,
        width: rect.height,
        height: rect.width,
      }
    : rect;
}

/**
 * Browsers put an upright video on whole pixels however it is moved, but not one that is turned.
 * In degrees: over a picture 4000 pixels wide this is a tenth of a pixel.
 */
const UNSEEN_TURN = 0.002;

/**
 * A picture its keyframes move keeps one place in the layout and is moved and scaled from there.
 * Browsers put each edge of a laid out box on a whole pixel, on its own, so a slow zoom that
 * changed the box made the picture wobble.
 */
function movingPictureStyle(
  clip: TimelineClipView,
  media: MediaItemView | undefined,
  stage: StageSize,
  rect: PixelRect,
): CSSProperties {
  const framing = clip.framing ? { ...clip.framing, zoom: 1, x: 0, y: 0 } : null;
  const home = framingRect(framing, shownSize(clip, media)!, stage, true);
  const box = asRecorded(clip, home);
  const across = rect.x + rect.width / 2 - (home.x + home.width / 2);
  const down = rect.y + rect.height / 2 - (home.y + home.height / 2);
  const look = lookStyle(clip);
  return {
    position: 'absolute',
    right: 'auto',
    bottom: 'auto',
    objectFit: 'fill',
    maxWidth: 'none',
    ...rectStyle(box, stage),
    ...cropStyle(clip, rect),
    ...look,
    transform: [
      `translate(${pct(across, box.width)}, ${pct(down, box.height)})`,
      `scale(${String(rect.width / home.width)})`,
      ...(media?.kind === 'video' ? [`rotate(${String(UNSEEN_TURN)}deg)`] : []),
      ...(look.transform ? [look.transform] : []),
    ].join(' '),
    ...(clip.shape ? { mask: shapeMaskUrl(clip.id) } : {}),
  };
}

/** Extra style for a changed picture; null keeps the plain fitted picture. */
export function framedPictureStyle(
  clip: TimelineClipView,
  media: MediaItemView | undefined,
  stage: StageSize,
): CSSProperties | null {
  if (!isPlaced(clip)) return null;
  const rect = pictureRect(clip, media, stage);
  if (rect && isMoving(clip)) return movingPictureStyle(clip, media, stage, rect);
  const box = rect && asRecorded(clip, rect);
  return box
    ? {
        position: 'absolute',
        right: 'auto',
        bottom: 'auto',
        objectFit: 'fill',
        maxWidth: 'none',
        ...rectStyle(box, stage),
        ...cropStyle(clip, rect!),
        ...lookStyle(clip),
        ...(clip.shape ? { mask: shapeMaskUrl(clip.id) } : {}),
      }
    : lookStyle(clip);
}

/** The mask a clip's picture is seen through, or with a number, one of its covered areas. */
export const shapeMaskId = (clipId: string, area?: number) =>
  `kator-shape-${clipId}${area === undefined ? '' : `-${String(area)}`}`;
export const shapeMaskUrl = (clipId: string, area?: number) =>
  `url("#${shapeMaskId(clipId, area)}")`;

/** What is left of each covered area once the picture is cropped, in stage pixels. */
export function coveredRects(
  clip: TimelineClipView,
  media: MediaItemView | undefined,
  stage: StageSize,
): (PixelRect | null)[] {
  const source = shownSize(clip, media);
  const rect = pictureRect(clip, media, stage);
  if (!source || !rect || !clip.masks?.length) return [];
  const scaleX = rect.width / source.width;
  const scaleY = rect.height / source.height;
  const { crop } = shownPicture(clip.framing ?? null, rect);
  const kept = crop ? { ...crop, x: rect.x + crop.x, y: rect.y + crop.y } : { ...rect };
  return clip.masks.map((mask) => {
    const inSource = maskPixelRect(mask, source);
    const x = Math.max(kept.x, rect.x + inSource.x * scaleX);
    const y = Math.max(kept.y, rect.y + inSource.y * scaleY);
    const right = Math.min(kept.x + kept.width, rect.x + (inSource.x + inSource.width) * scaleX);
    const bottom = Math.min(kept.y + kept.height, rect.y + (inSource.y + inSource.height) * scaleY);
    return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
  });
}

/** The edges a crop hides, on the element as recorded: before its flips and quarter turns. */
function cropStyle(clip: TimelineClipView, rect: PixelRect): CSSProperties {
  const { crop } = shownPicture(clip.framing ?? null, rect, isMoving(clip));
  if (!crop) return {};
  let top = crop.y / rect.height;
  let right = 1 - (crop.x + crop.width) / rect.width;
  let bottom = 1 - (crop.y + crop.height) / rect.height;
  let left = crop.x / rect.width;
  if (clip.look?.flipX) [left, right] = [right, left];
  if (clip.look?.flipY) [top, bottom] = [bottom, top];
  for (let turned = clip.look?.rotate ?? 0; turned > 0; turned -= 90) {
    [top, right, bottom, left] = [right, bottom, left, top];
  }
  return {
    clipPath: `inset(${[top, right, bottom, left].map((part) => pct(part, 1)).join(' ')})`,
  };
}

/** Whether a stage point is on what the crop, angle and mask leave of a picture. */
export function isOnPicture(
  clip: TimelineClipView,
  rect: PixelRect,
  point: { readonly x: number; readonly y: number },
  /** What its mask is measured on, when that is not the picture itself. */
  masked = rect,
): boolean {
  const { crop, angle } = shownPicture(clip.framing ?? null, rect);
  const from = turnVector(
    { x: point.x - rect.x - rect.width / 2, y: point.y - rect.y - rect.height / 2 },
    -angle,
  );
  const x = from.x + rect.width / 2;
  const y = from.y + rect.height / 2;
  const box = crop ?? { x: 0, y: 0, width: rect.width, height: rect.height };
  return (
    x >= box.x &&
    x < box.x + box.width &&
    y >= box.y &&
    y < box.y + box.height &&
    (!clip.shape ||
      isInShape(clip.shape, masked, { x: x + rect.x - masked.x, y: y + rect.y - masked.y }))
  );
}

/** Turns a vector clockwise, in degrees. */
export function turnVector(
  { x, y }: { readonly x: number; readonly y: number },
  degrees: number,
): { readonly x: number; readonly y: number } {
  if (!degrees) return { x, y };
  const turn = (degrees * Math.PI) / 180;
  return {
    x: x * Math.cos(turn) - y * Math.sin(turn),
    y: x * Math.sin(turn) + y * Math.cos(turn),
  };
}

/** Blur radius of a covered area in stage-width units, so it scales with the monitor. */
export function maskBlur(rect: PixelRect, source: StageSize, stage: StageSize): string {
  const stagePx = maskBlurSigma(source) * (rect.width / source.width);
  return `blur(${String((stagePx / stage.width) * 100)}cqw)`;
}

/** Where a point of the stage is on the stage a title or group was made on, before it was placed. */
export function ontoSheet(
  clip: TimelineClipView,
  stage: StageSize,
  point: { readonly x: number; readonly y: number },
): { readonly x: number; readonly y: number; readonly zoom: number } {
  const { zoom = 1, x = 0, y = 0, angle = 0 } = clip.framing ?? {};
  const middle = homeMiddle(clip, stage);
  const upright = turnVector(
    { x: point.x - middle.x - x * stage.width, y: point.y - middle.y - y * stage.height },
    -angle,
  );
  return { x: middle.x + upright.x / zoom, y: middle.y + upright.y / zoom, zoom };
}

/** Where a clip is seen when its group is moved, enlarged or turned; without a group, where it is. */
export function throughGroup(
  group: TimelineClipView | undefined,
  stage: StageSize,
  /** Both turn around the middle of `rect`. */
  own: { readonly rect: PixelRect; readonly masked: PixelRect; readonly angle: number },
): {
  readonly rect: PixelRect;
  readonly masked: PixelRect;
  readonly angle: number;
  /** The group's own part of it. */
  readonly zoom: number;
  readonly turned: number;
} {
  const { zoom = 1, x = 0, y = 0, angle: turned = 0 } = group?.framing ?? {};
  const { rect, masked, angle } = own;
  if (!group) return { ...own, zoom, turned };
  const middle = homeMiddle(group, stage);
  const from = turnVector(
    { x: rect.x + rect.width / 2 - middle.x, y: rect.y + rect.height / 2 - middle.y },
    turned,
  );
  const [width, height] = [rect.width * zoom, rect.height * zoom];
  const left = middle.x + x * stage.width + from.x * zoom - width / 2;
  const top = middle.y + y * stage.height + from.y * zoom - height / 2;
  return {
    rect: { x: left, y: top, width, height },
    masked: {
      x: left + (masked.x - rect.x) * zoom,
      y: top + (masked.y - rect.y) * zoom,
      width: masked.width * zoom,
      height: masked.height * zoom,
    },
    angle: angle + turned,
    zoom,
    turned,
  };
}

/** One full turn has many names; the saved one is from -180 to 180. */
export function tidyAngle(degrees: number): number {
  const rest = ((degrees % 360) + 360) % 360;
  return Math.round((rest > 180 ? rest - 360 : rest) * 10) / 10;
}
