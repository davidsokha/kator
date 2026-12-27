import { DRAWN_SHAPE_SHADOW_OPACITY, type DrawnShapeLayout, type ShapeContours } from '@kator/core';
import type { CSSProperties } from 'react';
import type { StageSize } from './workspace-store.js';

const path = (contours: ShapeContours) =>
  contours
    .map((points) => `M${points.map(([x, y]) => `${x.toFixed(3)} ${y.toFixed(3)}`).join('L')}Z`)
    .join('');

/**
 * A box, circle, line or arrow on a sheet as large as the stage. The export draws the same corners
 * and the same shadow, so this needs no picture from the server and follows a slider at once.
 */
export function DrawnShape({
  clipId,
  layout,
  stage,
  style,
}: {
  readonly clipId: string;
  readonly layout: DrawnShapeLayout;
  readonly stage: StageSize;
  readonly style: CSSProperties;
}) {
  const { shadow } = layout;
  const blurId = `kator-drawn-shadow-${clipId}`;
  return (
    <svg
      aria-hidden="true"
      className="kator-preview-template"
      data-template-clip={clipId}
      viewBox={`0 0 ${String(stage.width)} ${String(stage.height)}`}
      preserveAspectRatio="none"
      style={style}
    >
      {shadow ? (
        <>
          <filter
            id={blurId}
            filterUnits="userSpaceOnUse"
            colorInterpolationFilters="sRGB"
            x={-3 * shadow.blur}
            y={-3 * shadow.blur}
            width={stage.width + 6 * shadow.blur}
            height={stage.height + 6 * shadow.blur}
          >
            <feGaussianBlur stdDeviation={shadow.blur} />
          </filter>
          <path
            d={path(layout.silhouette)}
            transform={`translate(0 ${String(shadow.down)})`}
            fill="black"
            opacity={DRAWN_SHAPE_SHADOW_OPACITY * (shadow.strength ?? 1)}
            filter={`url("#${blurId}")`}
          />
        </>
      ) : null}
      {layout.parts.map(({ color, contours, opacity }, index) => (
        <path key={index} d={path(contours)} fill={`#${color}`} opacity={opacity} />
      ))}
    </svg>
  );
}
