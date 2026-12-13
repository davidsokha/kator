import type { CSSProperties } from 'react';
import { framingRect, maskBlurSigma, type PixelRect } from '@kator/core';
import type { MediaItemView, StageSize, TimelineClipView } from './workspace-store.js';

/** The picture's size in pixels, or null when it is not known (older fixtures). */
export function pictureSize(media: MediaItemView | undefined): StageSize | null {
  return media?.width && media.height ? { width: media.width, height: media.height } : null;
}

/** Where a clip's picture lies on the stage, by the same rule export uses. */
export function pictureRect(
  clip: TimelineClipView,
  media: MediaItemView | undefined,
  stage: StageSize,
): PixelRect | null {
  const size = pictureSize(media);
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

/** Extra style for a reframed picture; null keeps the plain fitted picture. */
export function framedPictureStyle(
  clip: TimelineClipView,
  media: MediaItemView | undefined,
  stage: StageSize,
): CSSProperties | null {
  if (!clip.framing) return null;
  const rect = pictureRect(clip, media, stage);
  return rect
    ? {
        position: 'absolute',
        right: 'auto',
        bottom: 'auto',
        objectFit: 'fill',
        maxWidth: 'none',
        ...rectStyle(rect, stage),
      }
    : null;
}

/** Blur radius of a covered area in stage-width units, so it scales with the monitor. */
export function maskBlur(rect: PixelRect, source: StageSize, stage: StageSize): string {
  const stagePx = maskBlurSigma(source) * (rect.width / source.width);
  return `blur(${String((stagePx / stage.width) * 100)}cqw)`;
}
