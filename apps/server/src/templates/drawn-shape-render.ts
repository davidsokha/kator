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

const alpha = (opacity: number) =>
  `\\1a&H${Math.round(255 * (1 - opacity))
    .toString(16)
    .toUpperCase()
    .padStart(2, '0')}&`;

/** The ASS script: the shape in each frame of the drawing job, which is one for a still shape. */
export function drawnShapeAss(
  frames: readonly DrawnShapeLayout[],
  stage: { readonly width: number; readonly height: number },
): string {
  return assScript(
    stage,
    'Style: S,Inter,20,&H00FFFFFF,&H00FFFFFF,&HFF000000,&HFF000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1',
    frames.flatMap(({ parts, silhouette, shadow }, frame) => {
      const time = `${drawTime(frame)},${drawTime(frame + 1)}`;
      const line = (layer: number, tags: string, outline: string) =>
        `Dialogue: ${String(layer)},${time},S,,0,0,0,,{\\an7\\pos(0,0)${tags}}${outline}`;
      return [
        ...(shadow
          ? [
              line(
                0,
                `\\1c&H000000&${alpha(DRAWN_SHAPE_SHADOW_OPACITY * (shadow.strength ?? 1))}\\blur${(shadow.blur / BLUR_SIGMA).toFixed(2)}`,
                assOutline(silhouette, shadow.down),
              ),
            ]
          : []),
        ...parts.map(({ color, contours, opacity = 1 }, index) =>
          line(index + 1, `\\1c&H${bgr(color)}&${alpha(opacity)}`, assOutline(contours)),
        ),
      ];
    }),
  );
}

/** Names what a drawing depends on, for the cache. */
export function drawnShapeFingerprint(
  frames: readonly DrawnShapeLayout[],
  stage: { readonly width: number; readonly height: number },
): string {
  return createHash('sha256')
    .update(
      canonicalJson({
        renderer: DRAWN_SHAPE_RENDERER_VERSION,
        frames,
        stage: [stage.width, stage.height],
      }),
    )
    .digest('hex');
}
