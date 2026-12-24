import type { CSSProperties } from 'react';
import { framingRect, lookColor, maskBlurSigma, turnedSize, type PixelRect } from '@kator/core';
import type { MediaItemView, StageSize, TimelineClipView } from './workspace-store.js';

/** The picture's size in pixels, or null when it is not known (older fixtures). */
export function pictureSize(media: MediaItemView | undefined): StageSize | null {
  return media?.width && media.height ? { width: media.width, height: media.height } : null;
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
  return Boolean(clip.framing || clip.look || clip.fades);
}

/** The turn and colours of a clip's picture, by the same rule export uses. */
export function lookStyle(clip: TimelineClipView): CSSProperties {
  const { look } = clip;
  if (!look) return {};
  const transform = [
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

/** Where a clip's picture lies on the stage, by the same rule export uses. */
export function pictureRect(
  clip: TimelineClipView,
  media: MediaItemView | undefined,
  stage: StageSize,
): PixelRect | null {
  const size = shownSize(clip, media);
  return size ? framingRect(clip.framing ?? null, size, stage) : null;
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

/** Extra style for a changed picture; null keeps the plain fitted picture. */
export function framedPictureStyle(
  clip: TimelineClipView,
  media: MediaItemView | undefined,
  stage: StageSize,
): CSSProperties | null {
  if (!isPlaced(clip)) return null;
  const rect = pictureRect(clip, media, stage);
  // The element is laid out as recorded, around the same centre, and then turned.
  const box =
    rect && clip.look && clip.look.rotate % 180 !== 0
      ? {
          x: rect.x + (rect.width - rect.height) / 2,
          y: rect.y + (rect.height - rect.width) / 2,
          width: rect.height,
          height: rect.width,
        }
      : rect;
  return box
    ? {
        position: 'absolute',
        right: 'auto',
        bottom: 'auto',
        objectFit: 'fill',
        maxWidth: 'none',
        ...rectStyle(box, stage),
        ...lookStyle(clip),
      }
    : lookStyle(clip);
}

/** Blur radius of a covered area in stage-width units, so it scales with the monitor. */
export function maskBlur(rect: PixelRect, source: StageSize, stage: StageSize): string {
  const stagePx = maskBlurSigma(source) * (rect.width / source.width);
  return `blur(${String((stagePx / stage.width) * 100)}cqw)`;
}
