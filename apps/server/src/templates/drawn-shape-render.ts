import { createHash } from 'node:crypto';
import {
  DRAWN_SHAPE_SHADOW_OPACITY,
  canonicalJson,
  type DrawnShapeLayout,
  type ShapeContours,
} from '@kator/core';
import { assScript, drawTime } from './free-title-render.js';

/**
 * Draws a box, circle, line or arrow with the subtitle filter, like free-text titles, because its
 * outlines are smooth at any size. The corners come from `@kator/core`, as the preview's do.
 */
export const DRAWN_SHAPE_RENDERER_VERSION = 'kator-drawn-shape-v1';

/** The filter blurs with this standard deviation for each unit of `\blur`. */
const BLUR_SIGMA = 2 / Math.sqrt(Math.log(256));

/** Drawing commands for outlines, moved down by `down` pixels. `\p4` counts in eighths of a pixel. */
export function assOutline(contours: ShapeContours, down = 0): string {
  const at = ([x, y]: readonly [number, number]) =>
    `${String(Math.round(x * 8))} ${String(Math.round((y + down) * 8))}`;
  const lines = contours.map(
    (points) => `m ${at(points[0]!)} l ${points.slice(1).map(at).join(' ')}`,
  );
  return `{\\p4}${lines.join(' ')}{\\p0}`;
}

const bgr = (color: string) => `${color.slice(4, 6)}${color.slice(2, 4)}${color.slice(0, 2)}`;

/** The ASS script of one frame. */
export function drawnShapeAss(
  { parts, silhouette, shadow }: DrawnShapeLayout,
  stage: { readonly width: number; readonly height: number },
): string {
  const time = `${drawTime(0)},${drawTime(1)}`;
  const line = (layer: number, tags: string, outline: string) =>
    `Dialogue: ${String(layer)},${time},S,,0,0,0,,{\\an7\\pos(0,0)${tags}}${outline}`;
  const clear = Math.round(255 * (1 - DRAWN_SHAPE_SHADOW_OPACITY))
    .toString(16)
    .toUpperCase()
    .padStart(2, '0');
  return assScript(
    stage,
    'Style: S,Inter,20,&H00FFFFFF,&H00FFFFFF,&HFF000000,&HFF000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1',
    [
      ...(shadow
        ? [
            line(
              0,
              `\\1c&H000000&\\1a&H${clear}&\\blur${(shadow.blur / BLUR_SIGMA).toFixed(2)}`,
              assOutline(silhouette, shadow.down),
            ),
          ]
        : []),
      ...parts.map(({ color, contours }, index) =>
        line(index + 1, `\\1c&H${bgr(color)}&`, assOutline(contours)),
      ),
    ],
  );
}

/** Names what a drawing depends on, for the cache. */
export function drawnShapeFingerprint(
  layout: DrawnShapeLayout,
  stage: { readonly width: number; readonly height: number },
): string {
  return createHash('sha256')
    .update(
      canonicalJson({
        renderer: DRAWN_SHAPE_RENDERER_VERSION,
        layout,
        stage: [stage.width, stage.height],
      }),
    )
    .digest('hex');
}
