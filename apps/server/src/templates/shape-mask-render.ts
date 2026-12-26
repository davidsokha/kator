import type { ClipKeyframe, ClipShape } from '@kator/contracts';
import {
  TITLE_FONTS,
  fontRuns,
  hasShapeMotion,
  keyframeValuesAt,
  shapeGeometry,
  shapeTextLayout,
  shapeWith,
  type PixelRect,
  type ShapeGeometry,
  type TitleFontKey,
} from '@kator/core';
import {
  DRAW_FPS,
  assScript,
  drawTime,
  titleFontTags,
  titleLineDescent,
} from './free-title-render.js';

/**
 * Draws a clip's mask for the exporter as a grey picture, white where the clip is seen. The shape
 * is drawn by the subtitle filter, whose outlines are smooth at any size and which shapes Khmer.
 * A mask that keyframes move is one drawing for each frame that differs.
 */
export const SHAPE_FONTS_DIRNAME = 'shape-fonts';

type Point = readonly [number, number];

/** Cuts a polygon at the canvas, because the renderer holds the whole of what it draws. */
function clipToCanvas(points: readonly Point[], width: number, height: number): Point[] {
  const edges = [
    [0, 0, 1],
    [0, width, -1],
    [1, 0, 1],
    [1, height, -1],
  ] as const;
  let shape = [...points];
  for (const [axis, limit, side] of edges) {
    const kept: Point[] = [];
    shape.forEach((to, i) => {
      const from = shape.at(i - 1)!;
      const fromIn = (from[axis] - limit) * side >= 0;
      const toIn = (to[axis] - limit) * side >= 0;
      if (fromIn !== toIn) {
        const part = (limit - from[axis]) / (to[axis] - from[axis]);
        kept.push([from[0] + part * (to[0] - from[0]), from[1] + part * (to[1] - from[1])]);
      }
      if (toIn) kept.push(to);
    });
    shape = kept;
  }
  return shape;
}

/** The edge of a rectangle or an ellipse, around its middle and not turned. */
function outline(kind: ClipShape['kind'], { width, height, radius }: ShapeGeometry): Point[] {
  const w = width / 2;
  const h = height / 2;
  const [rx, ry] = kind === 'ellipse' ? [w, h] : [radius, radius];
  if (rx <= 0 || ry <= 0) {
    return [
      [-w, -h],
      [w, -h],
      [w, h],
      [-w, h],
    ];
  }
  // Enough corners that the straight lines between them stay within a twentieth of a pixel.
  const steps = Math.min(400, Math.max(6, Math.ceil(Math.sqrt(Math.max(rx, ry)) * 2.5)));
  return [0, 1, 2, 3].flatMap((quarter) => {
    const x = (quarter === 0 || quarter === 3 ? 1 : -1) * (w - rx);
    const y = (quarter < 2 ? 1 : -1) * (h - ry);
    return Array.from({ length: steps + 1 }, (_, i): Point => {
      const turn = ((quarter + i / steps) * Math.PI) / 2;
      return [x + rx * Math.cos(turn), y + ry * Math.sin(turn)];
    });
  });
}

interface Canvas {
  readonly width: number;
  readonly height: number;
  /** Its corner on the picture, in pixels of the picture. */
  readonly left: number;
  readonly top: number;
  /** Pixels of the picture for one of the canvas: a soft edge needs no detail. */
  readonly step: number;
}

/** The drawing lines of one frame, without their times. */
function drawing(shape: ClipShape, geometry: ShapeGeometry, canvas: Canvas): string[] {
  const { step, left, top } = canvas;
  const { angle, width, height, size } = geometry;
  if (!(width > 0) || !(height > 0)) return [];
  const cx = (geometry.cx - left) / step;
  const cy = (geometry.cy - top) / step;
  if (shape.kind === 'text') {
    const layout = shapeTextLayout(shape, size / step);
    const tags = titleFontTags(layout.fonts, layout.size);
    return layout.lines.flatMap(({ text, baseline }) => {
      if (!text) return [];
      const y =
        cy - layout.box.h / 2 + baseline + titleLineDescent(layout.fonts, text) * layout.size;
      const words = fontRuns(text)
        .map(
          (run) => `{${run.khmer ? tags.khmer : tags.latin}}${run.text.replaceAll('\u200b', '')}`,
        )
        .join('');
      return [
        `{\\an2\\pos(${cx.toFixed(3)},${y.toFixed(3)})\\org(${cx.toFixed(3)},${cy.toFixed(3)})\\frz${(-angle).toFixed(3)}}${words}`,
      ];
    });
  }
  const turn = (angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn) / step, Math.sin(turn) / step];
  const points = clipToCanvas(
    outline(shape.kind, geometry).map(([x, y]): Point => [
      cx + x * cos - y * sin,
      cy + x * sin + y * cos,
    ]),
    canvas.width,
    canvas.height,
  );
  if (points.length < 3) return [];
  // `\p4` counts in eighths of a pixel.
  const at = ([x, y]: Point) => `${String(Math.round(x * 8))} ${String(Math.round(y * 8))}`;
  return [`{\\an7\\pos(0,0)\\p4}m ${at(points[0]!)} l ${points.slice(1).map(at).join(' ')}{\\p0}`];
}

/** A sheet over the whole canvas that lets what the shape hides through, or nothing. */
function opening({ open = 0, invert }: ClipShape, canvas: Canvas): string[] {
  const clear = Math.round(255 * (1 - open / 100));
  if (clear >= 255) return [];
  const alpha = clear.toString(16).toUpperCase().padStart(2, '0');
  const [w, h] = [String(canvas.width), String(canvas.height)];
  // An inverted mask is negated after it is drawn.
  const color = invert ? '000000' : 'FFFFFF';
  return [
    `{\\an7\\pos(0,0)\\1c&H${color}&\\1a&H${alpha}&\\p1}m 0 0 l ${w} 0 ${w} ${h} 0 ${h}{\\p0}`,
  ];
}

export interface ShapeMaskDrawing {
  /** The script the filter reads. */
  readonly ass: string;
  readonly fonts: readonly TitleFontKey[];
  /** Filters that make the mask, one frame for each frame of the project, without end. */
  readonly filter: string;
}

export function drawShapeMask(input: {
  readonly shape: ClipShape;
  readonly keyframes: readonly ClipKeyframe[];
  /** The size the picture has when the mask is put on it. */
  readonly picture: { readonly width: number; readonly height: number };
  /** The part of the picture that is drawn; absent for all of it. */
  readonly window?: PixelRect | undefined;
  /** Frames the mask is needed for, and the moment of the source each of them shows. */
  readonly frames: number;
  readonly sourceMsAt: (frame: number) => number;
  readonly fpsNumerator: number;
  readonly fpsDenominator: number;
  /** Name of the script in the folder FFmpeg runs in. */
  readonly fileName: string;
}): ShapeMaskDrawing {
  const { shape, picture } = input;
  // `picture` can carry its place on the stage, which is not a place on the picture.
  const window = input.window ?? { x: 0, y: 0, width: picture.width, height: picture.height };
  const { softness } = shapeGeometry(shape, picture);
  const step = softness >= 16 ? 4 : softness >= 8 ? 2 : 1;
  const pad = Math.ceil((3 * softness) / step) * step;
  // Room around it for a soft edge.
  const canvas: Canvas = {
    width: Math.ceil((window.width + 2 * pad) / step),
    height: Math.ceil((window.height + 2 * pad) / step),
    left: window.x - pad,
    top: window.y - pad,
    step,
  };

  /** Runs of frames that look the same. */
  const runs: {
    readonly from: number;
    readonly lines: readonly (readonly [number, string])[];
    readonly key: string;
  }[] = [];
  const count = hasShapeMotion(input.keyframes) ? Math.max(1, input.frames) : 1;
  for (let frame = 0; frame < count; frame += 1) {
    const now = shapeWith(shape, keyframeValuesAt(input.keyframes, input.sourceMsAt(frame)));
    // The sheet is on a layer of its own, above the shape.
    const lines = [
      ...drawing(now, shapeGeometry(now, picture), canvas).map((line) => [0, line] as const),
      ...opening(now, canvas).map((line) => [1, line] as const),
    ];
    const key = lines.map(([, line]) => line).join('\n');
    if (runs.at(-1)?.key !== key) runs.push({ from: frame, lines, key });
  }
  const drawn = runs.at(-1)!.from + 1;
  const events = runs.flatMap(({ from, lines }, i) => {
    const time = `${drawTime(from)},${drawTime(runs[i + 1]?.from ?? drawn)}`;
    return lines.map(([layer, line]) => `Dialogue: ${String(layer)},${time},M,,0,0,0,,${line}`);
  });
  const fonts =
    shape.kind === 'text' ? [...new Set(Object.values(shapeTextLayout(shape, 1).fonts))] : [];
  const family = fonts[0] ? TITLE_FONTS[fonts[0]].family : 'Inter';
  return {
    ass: assScript(
      canvas,
      `Style: M,${family},20,&H00FFFFFF,&H00FFFFFF,&HFF000000,&HFF000000,0,0,0,0,100,100,0,0,1,0,0,2,0,0,0,1`,
      events,
    ),
    fonts,
    filter: [
      `color=c=black:s=${String(canvas.width)}x${String(canvas.height)}:r=${String(DRAW_FPS)}`,
      'format=gray',
      `ass=filename=${input.fileName}:fontsdir=${SHAPE_FONTS_DIRNAME}`,
      `trim=end_frame=${String(drawn)}`,
      ...(softness > 0 ? [`gblur=sigma=${(softness / step).toFixed(3)}:steps=3`] : []),
      ...(step > 1
        ? [`scale=${String(canvas.width * step)}:${String(canvas.height * step)}:flags=bicubic`]
        : []),
      ...(pad > 0
        ? [`crop=${[window.width, window.height, pad, pad].map(String).join(':')}:exact=1`]
        : []),
      ...(shape.invert ? ['negate'] : []),
      // The last drawing stays for the rest of the clip.
      drawn > 1 ? 'tpad=stop_mode=clone:stop=-1' : 'loop=loop=-1:size=1:start=0',
      `settb=${String(input.fpsDenominator)}/${String(input.fpsNumerator)}`,
      'setpts=N',
    ].join(','),
  };
}
