import { useEffect, useMemo, useRef, useState } from 'react';
import type { ClipLook, ClipShape } from '@kator/contracts';
import { shapeGeometry, shapeTextPreviewLayout, type PixelRect } from '@kator/core';
import { useI18n } from '../i18n/index.js';
import { AlertTriangleIcon } from '../ui/icons.js';
import { StatusBadge } from '../ui/primitives.js';
import { coveredRects, isSheet, pictureRect, shapeMaskId } from './picture-layout.js';
import type { MediaItemView, StageSize, TimelineClipView } from './workspace-store.js';

export interface ShapeTextInput {
  readonly text: string;
  readonly font: NonNullable<ClipShape['font']>;
  readonly weight: 'regular' | 'bold' | 'heavy';
}

/** Draws the letters a clip is seen through with the export's renderer, in a box of their size. */
export type ShapeTextLoader = (input: ShapeTextInput, signal: AbortSignal) => Promise<Blob>;

/** A clip as it is at one moment. */
export interface ShapedPicture {
  readonly clip: TimelineClipView;
  readonly media: MediaItemView | undefined;
}

const MAX_TEXTS = 24;

type TextPicture = { readonly url: string } | { readonly error: string };

const textKey = (shape: ClipShape) =>
  JSON.stringify({ text: shape.text ?? '', font: shape.font, weight: shape.weight });

/** The pictures of mask texts, kept by what they show. Those named first are drawn first. */
function useShapeTexts(
  shapes: readonly ClipShape[],
  loadText: ShapeTextLoader | undefined,
): ReadonlyMap<string, TextPicture> {
  const wanted = [
    ...new Set(shapes.filter((shape) => shape.kind === 'text').map((shape) => textKey(shape))),
  ]
    .slice(0, MAX_TEXTS)
    .join('\n');
  const [pictures, setPictures] = useState<ReadonlyMap<string, TextPicture>>(() => new Map());
  const cacheRef = useRef(new Map<string, TextPicture>());
  useEffect(() => {
    const cache = cacheRef.current;
    const keys = wanted ? wanted.split('\n') : [];
    const controller = new AbortController();
    void (async () => {
      for (const key of keys) {
        const known = cache.get(key);
        if (!loadText || (known && 'url' in known)) continue;
        try {
          const image = await loadText(JSON.parse(key) as ShapeTextInput, controller.signal);
          if (controller.signal.aborted) return;
          cache.set(key, { url: URL.createObjectURL(image) });
        } catch (err) {
          if (controller.signal.aborted) return;
          cache.set(key, { error: err instanceof Error ? err.message : String(err) });
        }
        for (const [old, entry] of cache) {
          if (cache.size <= MAX_TEXTS) break;
          if (keys.includes(old)) continue;
          if ('url' in entry) URL.revokeObjectURL(entry.url);
          cache.delete(old);
        }
        setPictures(new Map(cache));
      }
    })();
    return () => controller.abort();
  }, [wanted, loadText]);
  useEffect(
    () => () => {
      for (const entry of cacheRef.current.values()) {
        if ('url' in entry) URL.revokeObjectURL(entry.url);
      }
      cacheRef.current.clear();
    },
    [],
  );
  return pictures;
}

/** From the picture as it is shown to the element, which holds it as recorded. */
function toElement({ width, height }: PixelRect, look: ClipLook | null | undefined): string {
  const quarter = look ? look.rotate % 180 !== 0 : false;
  const [w, h] = quarter ? [height, width] : [width, height];
  return [
    `scale(${String(1 / w)} ${String(1 / h)})`,
    ...(look
      ? [
          `translate(${String(w / 2)} ${String(h / 2)})`,
          `rotate(${String(-look.rotate)})`,
          `scale(${look.flipX ? '-1' : '1'} ${look.flipY ? '-1' : '1'})`,
          `translate(${String(-width / 2)} ${String(-height / 2)})`,
        ]
      : []),
  ].join(' ');
}

/** One mask. `transform` takes pixels of the shown picture to the box of the masked element. */
function ShapeMask({
  id,
  shape,
  picture,
  transform,
  textUrl,
}: {
  readonly id: string;
  readonly shape: ClipShape;
  readonly picture: PixelRect;
  readonly transform: string;
  readonly textUrl: string | undefined;
}) {
  const { cx, cy, width, height, angle, radius, softness, size } = shapeGeometry(shape, picture);
  const fill = shape.invert ? 'black' : 'white';
  const place = `translate(${String(cx)} ${String(cy)}) rotate(${String(angle)})`;
  let drawn = null;
  if (width > 0 && height > 0) {
    if (shape.kind === 'text') {
      const { box, size: drawnSize } = shapeTextPreviewLayout(shape);
      const scale = size / drawnSize;
      drawn = textUrl ? (
        <image
          href={textUrl}
          x={(-box.w * scale) / 2}
          y={(-box.h * scale) / 2}
          width={box.w * scale}
          height={box.h * scale}
          preserveAspectRatio="none"
          transform={place}
          style={shape.invert ? { filter: 'brightness(0)' } : undefined}
        />
      ) : null;
    } else if (shape.kind === 'ellipse') {
      drawn = <ellipse rx={width / 2} ry={height / 2} transform={place} fill={fill} />;
    } else {
      drawn = (
        <rect
          x={-width / 2}
          y={-height / 2}
          width={width}
          height={height}
          rx={radius}
          transform={place}
          fill={fill}
        />
      );
    }
  }
  // Room for a soft edge that starts outside the picture.
  const reach = softness * 4;
  const area = {
    x: -reach,
    y: -reach,
    width: picture.width + 2 * reach,
    height: picture.height + 2 * reach,
  };
  return (
    <mask
      id={id}
      maskUnits="objectBoundingBox"
      maskContentUnits="objectBoundingBox"
      x="0"
      y="0"
      width="1"
      height="1"
      data-shape-kind={shape.kind}
    >
      {softness > 0 ? (
        <filter
          id={`${id}-soft`}
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
          {...area}
        >
          <feGaussianBlur stdDeviation={softness} />
        </filter>
      ) : null}
      <g transform={transform}>
        {shape.invert ? <rect {...area} fill="white" /> : null}
        <g filter={softness > 0 ? `url("#${id}-soft")` : undefined}>{drawn}</g>
        {shape.open ? <rect {...area} fill="white" opacity={shape.open / 100} /> : null}
      </g>
    </mask>
  );
}

/**
 * The masks of the clips on screen, which their pictures and covered areas name by id. They are
 * drawn from the same geometry as the export's, on every render, so they follow the playhead.
 */
export function ShapeMasks({
  pictures,
  clips,
  stage,
  loadText,
}: {
  /** Clips that are shown or about to be, as they are now. */
  readonly pictures: readonly ShapedPicture[];
  /** All clips, whose texts are drawn ahead. */
  readonly clips: readonly TimelineClipView[];
  readonly stage: StageSize;
  readonly loadText?: ShapeTextLoader | undefined;
}) {
  const { t } = useI18n();
  const ahead = useMemo(() => clips.flatMap((clip) => clip.shape ?? []), [clips]);
  const shown = new Map<string, ShapedPicture>();
  for (const picture of pictures) {
    if (picture.clip.shape && !shown.has(picture.clip.id)) shown.set(picture.clip.id, picture);
  }
  const texts = useShapeTexts(
    [...[...shown.values()].map(({ clip }) => clip.shape!), ...ahead],
    loadText,
  );
  if (!shown.size) return null;
  let problem: string | null = null;
  const masks = [...shown.values()].flatMap(({ clip, media }) => {
    const shape = clip.shape!;
    // The mask of a title or group is part of its picture, which is as large as the stage and is
    // moved afterwards.
    const rect = isSheet(clip) ? { x: 0, y: 0, ...stage } : pictureRect(clip, media, stage);
    if (!rect) return [];
    const text = shape.kind === 'text' ? texts.get(textKey(shape)) : undefined;
    if (text && 'error' in text) problem = text.error;
    const common = {
      shape,
      picture: rect,
      textUrl: text && 'url' in text ? text.url : undefined,
    };
    return [
      <ShapeMask
        key={clip.id}
        id={shapeMaskId(clip.id)}
        transform={toElement(rect, clip.look)}
        {...common}
      />,
      ...coveredRects(clip, media, stage).map((area, index) =>
        area ? (
          <ShapeMask
            key={`${clip.id}:${String(index)}`}
            id={shapeMaskId(clip.id, index)}
            transform={`scale(${String(1 / area.width)} ${String(1 / area.height)}) translate(${String(rect.x - area.x)} ${String(rect.y - area.y)})`}
            {...common}
          />
        ) : null,
      ),
    ];
  });
  return (
    <>
      <svg className="kator-preview-shapes" aria-hidden="true" width="0" height="0">
        <defs>{masks}</defs>
      </svg>
      {problem ? (
        <div className="kator-preview-template-status" role="status" title={problem}>
          <StatusBadge
            tone="danger"
            icon={<AlertTriangleIcon size={12} />}
            label={t('mask.textUnavailable')}
          />
        </div>
      ) : null}
    </>
  );
}
