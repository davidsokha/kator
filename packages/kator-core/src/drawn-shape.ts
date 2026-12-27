import type { SafeScalar } from '@kator/contracts';
import { CoreValidationError } from './timing.js';

/**
 * Shapes drawn on the stage: a box, a circle, a line or an arrow. They are one more design of the
 * titles, so they share their clips, shot files, slides, fades, placing, keyframes and masks. The
 * mask of a clip is something else, which the code calls a shape too (`shape.ts`).
 *
 * The outlines are worked out here. The preview draws them as SVG and the exporter with the
 * subtitle renderer, so both show the same corners.
 */
export const DRAWN_SHAPES = ['rectangle', 'ellipse', 'line', 'arrow'] as const;
export type DrawnShapeKind = (typeof DRAWN_SHAPES)[number];

/** Lengths are in percent of the stage's short side, places in percent of its width and height. */
export interface DrawnShapeProps {
  readonly shape: DrawnShapeKind;
  /** Middle of a box or circle, or where a line starts. */
  readonly x: number;
  readonly y: number;
  /** RRGGBB: the inside of a box or circle, or the line itself. */
  readonly color: string;
  readonly shadow: boolean;
  /** Box and circle. */
  readonly width: number;
  readonly height: number;
  readonly filled: boolean;
  /** Thickness of the outline, which lies inside the shape's edge. 0 for none. */
  readonly outline: number;
  /** RRGGBB */
  readonly outlineColor: string;
  /** Box only: 0 for square corners, 100 for half circles at its short sides. */
  readonly round: number;
  /** Line and arrow: where it ends. */
  readonly toX: number;
  readonly toY: number;
  readonly thickness: number;
}

const COMMON = ['shape', 'x', 'y', 'color', 'shadow'] as const;
const AREA = ['width', 'height', 'filled', 'outline', 'outlineColor'] as const;
const LINE = ['toX', 'toY', 'thickness'] as const;
const KEYS: Readonly<Record<DrawnShapeKind, readonly (keyof DrawnShapeProps)[]>> = {
  rectangle: [...COMMON, ...AREA, 'round'],
  ellipse: [...COMMON, ...AREA],
  line: [...COMMON, ...LINE],
  arrow: [...COMMON, ...LINE],
};
/** Every prop of a shape, as they are named in its shot file. */
export const DRAWN_SHAPE_KEYS: readonly (keyof DrawnShapeProps)[] = [
  ...COMMON,
  ...AREA,
  'round',
  ...LINE,
];

const BASE: DrawnShapeProps = {
  shape: 'rectangle',
  x: 50,
  y: 50,
  color: 'FFFFFF',
  shadow: false,
  width: 60,
  height: 30,
  filled: true,
  outline: 0,
  outlineColor: '000000',
  round: 0,
  toX: 75,
  toY: 50,
  thickness: 1,
};
/** What a shape gets for the props it is not given. Those of other shapes are never used. */
export const DRAWN_SHAPE_DEFAULTS: Readonly<Record<DrawnShapeKind, DrawnShapeProps>> = {
  rectangle: BASE,
  ellipse: { ...BASE, shape: 'ellipse', width: 40, height: 40 },
  line: { ...BASE, shape: 'line', x: 25 },
  arrow: { ...BASE, shape: 'arrow', x: 25, thickness: 2 },
};

export const DRAWN_SHAPE_LIMITS = {
  x: [0, 100],
  y: [0, 100],
  toX: [0, 100],
  toY: [0, 100],
  width: [0.5, 1000],
  height: [0.5, 1000],
  outline: [0, 50],
  round: [0, 100],
  thickness: [0.1, 50],
} as const;

/**
 * Entrances that change the drawing itself, instead of moving or fading all of it. `draw` brings a
 * line from its start to its end, and an outline around its shape while the inside fades in.
 * `open` grows from the middle, and the others from the opposite side: `open_right` from the left.
 */
const OPEN_FROM = {
  open: [0, 0],
  open_right: [-1, 0],
  open_left: [1, 0],
  open_down: [0, -1],
  open_up: [0, 1],
} as const;
export const SHAPE_MOTIONS = [
  'draw',
  'open',
  'open_right',
  'open_left',
  'open_down',
  'open_up',
] as const;
export type ShapeMotion = (typeof SHAPE_MOTIONS)[number];

export function isShapeMotion(motion: string | undefined): motion is ShapeMotion {
  return (SHAPE_MOTIONS as readonly (string | undefined)[]).includes(motion);
}

/** Those a shape can have: only an outline can be drawn around it, and a circle has no sides. */
export function shapeMotionsFor(
  shape: Pick<DrawnShapeProps, 'shape' | 'outline'>,
): readonly ShapeMotion[] {
  if (shape.shape === 'line' || shape.shape === 'arrow') return ['draw'];
  const open = SHAPE_MOTIONS.filter((motion) => motion !== 'draw');
  return [
    ...(shape.outline > 0 ? (['draw'] as const) : []),
    ...(shape.shape === 'rectangle' ? open : (['open'] as const)),
  ];
}

export function isDrawnShapeKind(value: unknown): value is DrawnShapeKind {
  return (DRAWN_SHAPES as readonly unknown[]).includes(value);
}

/** The props a kind of shape has. */
export function drawnShapeKeys(kind: DrawnShapeKind): readonly (keyof DrawnShapeProps)[] {
  return KEYS[kind];
}

function invalid(message: string): never {
  throw new CoreValidationError('TEMPLATE_PROPS_INVALID', message);
}

/** Reads a shape's props. What is left out gets its default, and is stored. */
export function normalizeDrawnShape(
  props: Readonly<Record<string, SafeScalar>>,
): Partial<DrawnShapeProps> & Pick<DrawnShapeProps, 'shape'> {
  const kind = props['shape'];
  if (!isDrawnShapeKind(kind)) {
    invalid(`Template "shape" prop "shape" must be one of ${DRAWN_SHAPES.join(', ')}`);
  }
  const keys = KEYS[kind];
  for (const key of Object.keys(props)) {
    if (key !== 'motion' && !(keys as readonly string[]).includes(key)) {
      invalid(
        `A shape of kind "${kind}" has no prop "${key}"; it accepts ${[...keys, 'motion'].map((k) => `"${k}"`).join(', ')}`,
      );
    }
  }
  const out: Record<string, SafeScalar> = {};
  for (const key of keys) {
    const value = props[key] ?? DRAWN_SHAPE_DEFAULTS[kind][key];
    if (Object.hasOwn(DRAWN_SHAPE_LIMITS, key)) {
      const [min, max] = DRAWN_SHAPE_LIMITS[key as keyof typeof DRAWN_SHAPE_LIMITS];
      if (typeof value !== 'number' || !(value >= min && value <= max)) {
        invalid(`Template prop "${key}" must be a number from ${String(min)} to ${String(max)}`);
      }
      out[key] = Math.round(value * 10) / 10;
    } else if (key === 'color' || key === 'outlineColor') {
      if (typeof value !== 'string' || !/^#?[0-9A-Fa-f]{6}$/.test(value)) {
        invalid(`Template prop "${key}" must be six hexadecimal digits`);
      }
      out[key] = value.replace('#', '').toUpperCase();
    } else {
      if (key !== 'shape' && typeof value !== 'boolean') {
        invalid(`Template prop "${key}" must be true or false`);
      }
      out[key] = value;
    }
  }
  if (out['filled'] === false && !out['outline']) {
    invalid('A shape that is not filled needs an "outline", or nothing of it shows');
  }
  const motion = props['motion'];
  if (typeof motion === 'string' && isShapeMotion(motion)) {
    const outline = typeof out['outline'] === 'number' ? out['outline'] : 0;
    const allowed = shapeMotionsFor({ shape: kind, outline });
    if (!allowed.includes(motion)) {
      invalid(
        motion === 'draw'
          ? 'Prop "motion" draw needs an "outline" to draw'
          : `A shape of kind "${kind}" has no "motion" ${motion}; it can have ${allowed.join(', ') || 'a slide'}`,
      );
    }
  }
  return out as unknown as Partial<DrawnShapeProps> & Pick<DrawnShapeProps, 'shape'>;
}

// ---------------------------------------------------------------------------------------------
// Layout

export type ShapePoint = readonly [x: number, y: number];
/** Closed outlines. One that runs the other way inside another is a hole. */
export type ShapeContours = readonly (readonly ShapePoint[])[];

export interface DrawnShapePart {
  readonly color: string;
  readonly contours: ShapeContours;
  /** Absent when it is opaque. */
  readonly opacity?: number;
}

export interface DrawnShapeShadow {
  readonly down: number;
  readonly blur: number;
  /** How much of its usual strength it has; absent for all of it. */
  readonly strength?: number;
}

export interface DrawnShapeLayout {
  /** The space it takes up, without its shadow, in stage pixels. */
  readonly box: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  /** What is drawn, from the bottom up. */
  readonly parts: readonly DrawnShapePart[];
  /** All of it as one outline, for its shadow and for clicking on it. */
  readonly silhouette: ShapeContours;
  /** How far down the shadow lies, and the standard deviation of its blur. */
  readonly shadow: DrawnShapeShadow | null;
}

export const DRAWN_SHAPE_SHADOW_OPACITY = 0.5;
/** A shape can be drawn this much larger, when it grows; its curves have corners enough for that. */
const DETAIL = 4;

/** The edge of a rectangle or an ellipse around its middle, not turned. */
export function areaOutline(
  kind: 'rectangle' | 'ellipse',
  size: { readonly width: number; readonly height: number; readonly radius: number },
  detail = 1,
): ShapePoint[] {
  const w = size.width / 2;
  const h = size.height / 2;
  const [rx, ry] = kind === 'ellipse' ? [w, h] : [size.radius, size.radius];
  if (rx <= 0 || ry <= 0) {
    return [
      [-w, -h],
      [w, -h],
      [w, h],
      [-w, h],
    ];
  }
  return areaPoints(kind, size, curveSteps(Math.max(rx, ry), detail));
}

/** Enough corners that the straight lines between them stay within a twentieth of a pixel. */
const curveSteps = (radius: number, detail: number) =>
  Math.min(400, Math.max(6, Math.ceil(Math.sqrt(radius * detail) * 2.5)));

/** The same edge with `steps` corners in each quarter, even where they lie on top of each other. */
function areaPoints(
  kind: 'rectangle' | 'ellipse',
  size: { readonly width: number; readonly height: number; readonly radius: number },
  steps: number,
): ShapePoint[] {
  const w = size.width / 2;
  const h = size.height / 2;
  const [rx, ry] = kind === 'ellipse' ? [w, h] : [size.radius, size.radius];
  return [0, 1, 2, 3].flatMap((quarter) => {
    const x = (quarter === 0 || quarter === 3 ? 1 : -1) * (w - rx);
    const y = (quarter < 2 ? 1 : -1) * (h - ry);
    return Array.from({ length: steps + 1 }, (_, i): ShapePoint => {
      const turn = ((quarter + i / steps) * Math.PI) / 2;
      return [x + rx * Math.cos(turn), y + ry * Math.sin(turn)];
    });
  });
}

/**
 * The part of an outline that is there once `progress` of its length is drawn, clockwise from the
 * top of a circle or the top left corner of a box. `outer` and `inner` are its two edges, whose
 * corners belong together.
 */
function partOfRing(
  outer: readonly ShapePoint[],
  inner: readonly ShapePoint[],
  progress: number,
): ShapePoint[] {
  const count = outer.length;
  // The last corner of the third quarter is where the top edge begins.
  const pairs = Array.from({ length: count + 1 }, (_, i) => {
    const index = ((count / 4) * 3 - 1 + i) % count;
    return [outer[index]!, inner[index]!] as const;
  });
  const between = (a: ShapePoint, b: ShapePoint, t: number): ShapePoint => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
  ];
  const lengths = pairs.slice(1).map((pair, i) => {
    const [a, b] = [between(...pairs[i]!, 0.5), between(...pair, 0.5)];
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
  });
  let left = progress * lengths.reduce((sum, length) => sum + length, 0);
  const shown = [pairs[0]!];
  for (const [i, length] of lengths.entries()) {
    const t = length > 0 ? Math.min(1, left / length) : 1;
    const [from, to] = [pairs[i]!, pairs[i + 1]!];
    shown.push([between(from[0], to[0], t), between(from[1], to[1], t)]);
    left -= length;
    if (left <= 0) break;
  }
  return [...shown.map(([edge]) => edge), ...shown.map(([, edge]) => edge).reverse()];
}

/** A line from one point to another, with a head at its end for an arrow. */
function lineOutline(from: ShapePoint, to: ShapePoint, thick: number, arrow: boolean) {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  if (length < 1) invalid('This line starts and ends at the same place');
  const [dx, dy] = [(to[0] - from[0]) / length, (to[1] - from[1]) / length];
  const at = (along: number, side: number): ShapePoint => [
    from[0] + dx * along - dy * side,
    from[1] + dy * along + dx * side,
  ];
  const half = thick / 2;
  if (!arrow) return [at(0, -half), at(length, -half), at(length, half), at(0, half)];
  // A short arrow is all head.
  const head = Math.min(length, thick * 4);
  const wing = head / 2;
  const neck = length - head;
  const shaft = Math.min(half, wing / 2);
  return [
    ...(neck > 0 ? [at(0, -shaft), at(neck, -shaft)] : []),
    at(neck, -wing),
    at(length, 0),
    at(neck, wing),
    ...(neck > 0 ? [at(neck, shaft), at(0, shaft)] : []),
  ];
}

function boundsOf(points: readonly ShapePoint[]) {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/**
 * Places a shape on a stage. One that is larger than the picture is made to fill it, and one that
 * would reach over an edge is moved in, like a title; a clip's own settings can move it out again.
 * With `entering` it is drawn as far as it has come in; its box is that of the finished shape.
 */
export function layoutDrawnShape(
  props: Partial<DrawnShapeProps> & Pick<DrawnShapeProps, 'shape'>,
  stage: { readonly width: number; readonly height: number },
  entering?: { readonly motion: ShapeMotion; readonly progress: number },
): DrawnShapeLayout {
  const { width: W, height: H } = stage;
  const p: DrawnShapeProps = { ...DRAWN_SHAPE_DEFAULTS[props.shape], ...props };
  const unit = Math.min(W, H) / 100;
  // Whole pixels, so that straight edges are sharp.
  const px = (value: number) => Math.max(1, Math.round(value * unit));
  const parts: DrawnShapePart[] = [];
  // Slows down as it arrives, like a slide.
  const grown = entering ? 1 - (1 - entering.progress) ** 3 : 1;
  let silhouette: ShapeContours;
  let bounds: ReturnType<typeof boundsOf>;
  let shadow: DrawnShapeShadow | null = p.shadow ? { down: unit * 0.8, blur: unit * 1.5 } : null;
  if (p.shape === 'rectangle' || p.shape === 'ellipse') {
    const kind = p.shape;
    const full = { width: Math.min(W, px(p.width)), height: Math.min(H, px(p.height)) };
    const middle = { x: (p.x / 100) * W, y: (p.y / 100) * H };
    bounds = {
      x: middle.x - full.width / 2,
      y: middle.y - full.height / 2,
      w: full.width,
      h: full.height,
    };
    const opening = entering && entering.motion !== 'draw' ? OPEN_FROM[entering.motion] : null;
    const width = opening && !opening[1] ? Math.max(1, full.width * grown) : full.width;
    const height = opening && !opening[0] ? Math.max(1, full.height * grown) : full.height;
    const cx = middle.x + ((opening?.[0] ?? 0) * (full.width - width)) / 2;
    const cy = middle.y + ((opening?.[1] ?? 0) * (full.height - height)) / 2;
    const short = Math.min(width, height);
    // The corners of the finished box, as soon as there is room for them.
    const radius = Math.min(short / 2, (p.round / 100) * (Math.min(full.width, full.height) / 2));
    const inside = (inset: number) => ({
      width: width - 2 * inset,
      height: height - 2 * inset,
      radius: Math.max(0, radius - inset),
    });
    const placed = (points: readonly ShapePoint[]) =>
      points.map(([x, y]): ShapePoint => [cx + x, cy + y]);
    const edge = (inset: number) => placed(areaOutline(kind, inside(inset), DETAIL));
    const outer = edge(0);
    const outline = p.outline > 0 ? px(p.outline) : 0;
    const solid = outline * 2 >= short;
    if (entering?.motion === 'draw') {
      const steps = curveSteps(Math.max(width, height) / 2, DETAIL);
      const [out, inner] = [0, Math.min(outline, short / 2)].map((inset) =>
        placed(areaPoints(kind, inside(inset), steps)),
      );
      const ring = [partOfRing(out!, inner!, grown)];
      const filled = p.filled && !solid;
      if (filled) {
        parts.push({
          color: p.color,
          contours: [edge(outline / 2)],
          opacity: entering.progress,
        });
      }
      parts.push({ color: p.outlineColor, contours: ring });
      silhouette = filled ? [outer] : ring;
      if (filled && shadow) shadow = { ...shadow, strength: entering.progress };
    } else if (solid) {
      parts.push({ color: p.outlineColor, contours: [outer] });
      silhouette = [outer];
    } else {
      const ring = [outer, edge(outline).reverse()];
      // The outline lies over the seam, so that nothing shows between the two.
      if (p.filled) parts.push({ color: p.color, contours: [edge(outline / 2)] });
      if (outline) parts.push({ color: p.outlineColor, contours: ring });
      silhouette = p.filled ? [outer] : ring;
    }
  } else {
    const point = (x: number, y: number): ShapePoint => [
      Math.round((x / 100) * W),
      Math.round((y / 100) * H),
    ];
    const line = (share: number) => {
      const [from, to] = [point(p.x, p.y), point(p.toX, p.toY)];
      // One pixel at least: a line has a direction.
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
      const t = length > 1 ? Math.max(1 / length, share) : 1;
      const end: ShapePoint = [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
      return lineOutline(from, end, px(p.thickness), p.shape === 'arrow');
    };
    bounds = boundsOf(line(1));
    silhouette = [line(grown)];
    parts.push({ color: p.color, contours: silhouette });
  }

  const into = (start: number, size: number, room: number) =>
    size >= room ? (room - size) / 2 : Math.min(room - size, Math.max(0, Math.round(start)));
  const dx = into(bounds.x, bounds.w, W) - bounds.x;
  const dy = into(bounds.y, bounds.h, H) - bounds.y;
  const moved = (contours: ShapeContours) =>
    contours.map((points) => points.map(([x, y]): ShapePoint => [x + dx, y + dy]));
  return {
    box: { ...bounds, x: bounds.x + dx, y: bounds.y + dy },
    parts: parts.map((part) => ({ ...part, contours: moved(part.contours) })),
    silhouette: moved(silhouette),
    shadow,
  };
}

const ENTRANCE_SECONDS = { draw: 0.8, open: 0.5 } as const;

/** How a shape that draws itself or opens looks in each frame before it is finished. */
export function shapeEntrance(
  props: Partial<DrawnShapeProps> & Pick<DrawnShapeProps, 'shape'>,
  motion: string | undefined,
  stage: { readonly width: number; readonly height: number },
  time: { readonly durationSeconds: number; readonly fps: number },
): { readonly frames: number; readonly at: (frame: number) => DrawnShapeLayout } | null {
  if (!isShapeMotion(motion)) return null;
  const wanted = motion === 'draw' ? ENTRANCE_SECONDS.draw : ENTRANCE_SECONDS.open;
  const frames = Math.ceil(Math.min(wanted, time.durationSeconds / 2) * time.fps - 1e-6);
  if (frames < 1) return null;
  return {
    frames,
    // Something of it shows in the first frame already, and the finished shape follows the last.
    at: (frame) => layoutDrawnShape(props, stage, { motion, progress: (frame + 1) / (frames + 1) }),
  };
}

/** The same shape on a part of the stage that starts at `x`, `y`, and `scale` times larger. */
export function scaleDrawnShape(
  layout: DrawnShapeLayout,
  from: { readonly x: number; readonly y: number },
  scale: number,
): DrawnShapeLayout {
  const { box, parts, silhouette, shadow } = layout;
  const scaled = (contours: ShapeContours) =>
    contours.map((points) =>
      points.map(([x, y]): ShapePoint => [(x - from.x) * scale, (y - from.y) * scale]),
    );
  return {
    box: {
      x: (box.x - from.x) * scale,
      y: (box.y - from.y) * scale,
      w: box.w * scale,
      h: box.h * scale,
    },
    parts: parts.map((part) => ({ ...part, contours: scaled(part.contours) })),
    silhouette: scaled(silhouette),
    shadow: shadow && { ...shadow, down: shadow.down * scale, blur: shadow.blur * scale },
  };
}

/** Room a shape needs around its box for its shadow and soft edges, in stage pixels. */
export function drawnShapeRoom({ shadow }: DrawnShapeLayout): number {
  return 2 + (shadow ? shadow.down + 3 * shadow.blur : 0);
}

/** Whether a point is on what is drawn, or within `slop` of it: not in the middle of a frame. */
export function isOnDrawnShape(
  { silhouette }: DrawnShapeLayout,
  point: { readonly x: number; readonly y: number },
  slop: number,
): boolean {
  let inside = false;
  for (const points of silhouette) {
    let [ax, ay] = points.at(-1)!;
    for (const [bx, by] of points) {
      if (
        ay > point.y !== by > point.y &&
        point.x < ((bx - ax) * (point.y - ay)) / (by - ay) + ax
      ) {
        inside = !inside;
      }
      const length = (bx - ax) ** 2 + (by - ay) ** 2;
      const along = length ? ((point.x - ax) * (bx - ax) + (point.y - ay) * (by - ay)) / length : 0;
      const t = Math.min(1, Math.max(0, along));
      if (Math.hypot(point.x - ax - t * (bx - ax), point.y - ay - t * (by - ay)) <= slop) {
        return true;
      }
      [ax, ay] = [bx, by];
    }
  }
  return inside;
}
