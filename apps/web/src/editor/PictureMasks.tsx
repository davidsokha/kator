import { maskPixelRect, shownPicture } from '@kator/core';
import { maskBlur, pictureRect, rectStyle, shownSize } from './picture-layout.js';
import type { MediaItemView, StageSize, TimelineClipView } from './workspace-store.js';

/** Draws a clip's covered areas over its picture, in the picture's own place in the stack. */
export function PictureMasks({
  clip,
  media,
  stage,
  zIndex,
}: {
  readonly clip: TimelineClipView;
  readonly media: MediaItemView | undefined;
  readonly stage: StageSize;
  readonly zIndex: number;
}) {
  const source = shownSize(clip, media);
  const rect = pictureRect(clip, media, stage);
  if (!source || !rect || !clip.masks?.length) return null;
  const scaleX = rect.width / source.width;
  const scaleY = rect.height / source.height;
  const { crop, angle } = shownPicture(clip.framing ?? null, rect);
  const kept = crop ? { ...crop, x: rect.x + crop.x, y: rect.y + crop.y } : { ...rect };
  return (
    <>
      {clip.masks.map((mask, index) => {
        const inSource = maskPixelRect(mask, source);
        const x = Math.max(kept.x, rect.x + inSource.x * scaleX);
        const y = Math.max(kept.y, rect.y + inSource.y * scaleY);
        const area = {
          x,
          y,
          width: Math.min(kept.x + kept.width, rect.x + (inSource.x + inSource.width) * scaleX) - x,
          height:
            Math.min(kept.y + kept.height, rect.y + (inSource.y + inSource.height) * scaleY) - y,
        };
        if (area.width <= 0 || area.height <= 0) return null;
        const centre = {
          x: ((rect.x + rect.width / 2 - x) / area.width) * 100,
          y: ((rect.y + rect.height / 2 - y) / area.height) * 100,
        };
        return (
          <div
            key={index}
            className={`kator-preview-mask kator-preview-mask--${mask.mode}`}
            data-mask-clip={clip.id}
            aria-hidden="true"
            style={{
              zIndex,
              ...rectStyle(area, stage),
              ...(angle
                ? {
                    transform: `rotate(${String(angle)}deg)`,
                    transformOrigin: `${String(centre.x)}% ${String(centre.y)}%`,
                  }
                : {}),
              ...(mask.mode === 'blur' ? { backdropFilter: maskBlur(rect, source, stage) } : {}),
            }}
          />
        );
      })}
    </>
  );
}
