import { shownPicture } from '@kator/core';
import {
  coveredRects,
  maskBlur,
  pictureRect,
  rectStyle,
  shapeMaskUrl,
  shownSize,
} from './picture-layout.js';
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
  const { angle } = shownPicture(clip.framing ?? null, rect);
  const areas = coveredRects(clip, media, stage);
  return (
    <>
      {clip.masks.map((mask, index) => {
        const area = areas[index];
        if (!area) return null;
        const centre = {
          x: ((rect.x + rect.width / 2 - area.x) / area.width) * 100,
          y: ((rect.y + rect.height / 2 - area.y) / area.height) * 100,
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
              // Nothing is covered where the clip's own mask hides it.
              ...(clip.shape ? { mask: shapeMaskUrl(clip.id, index) } : {}),
            }}
          />
        );
      })}
    </>
  );
}
