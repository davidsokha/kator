import { maskPixelRect } from '@kator/core';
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
  return (
    <>
      {clip.masks.map((mask, index) => {
        const inSource = maskPixelRect(mask, source);
        return (
          <div
            key={index}
            className={`kator-preview-mask kator-preview-mask--${mask.mode}`}
            data-mask-clip={clip.id}
            aria-hidden="true"
            style={{
              zIndex,
              ...rectStyle(
                {
                  x: rect.x + inSource.x * scaleX,
                  y: rect.y + inSource.y * scaleY,
                  width: inSource.width * scaleX,
                  height: inSource.height * scaleY,
                },
                stage,
              ),
              ...(mask.mode === 'blur' ? { backdropFilter: maskBlur(rect, source, stage) } : {}),
            }}
          />
        );
      })}
    </>
  );
}
