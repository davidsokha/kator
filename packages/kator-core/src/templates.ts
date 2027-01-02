import type { ClipFraming, SafeScalar, TemplateId } from '@kator/contracts';
import {
  DRAWN_SHAPE_DEFAULTS,
  DRAWN_SHAPE_KEYS,
  SHAPE_MOTIONS,
  drawnShapeRoom,
  isShapeMotion,
  layoutDrawnShape,
  normalizeDrawnShape,
  scaleDrawnShape,
  type DrawnShapeLayout,
  type DrawnShapeProps,
  type ShapeMotion,
} from './drawn-shape.js';
import {
  FREE_TITLE_DEFAULTS,
  TITLE_TEXT_MOTIONS,
  isTitleTextMotion,
  layoutFreeTitle,
  normalizeFreeTitleStyle,
  normalizeFreeTitleText,
  titleEntrance,
  titleEntranceSheet,
  type FreeTitleLayout,
  type FreeTitleProps,
  type TitleEntrance,
  type TitleEntranceSheet,
  type TitleTextMotion,
} from './free-title.js';
import { DEFAULT_FRAMING, type PixelRect } from './reel.js';
import { TEMPLATE_FONT } from './template-font.js';
import { CoreValidationError } from './timing.js';

export const TEMPLATE_IDS = [
  'editorial_title',
  'lower_third',
  'callout',
  'free_text',
  'shape',
] as const satisfies readonly TemplateId[];
/** The designs that show words. */
export const TITLE_TEMPLATE_IDS = [
  'editorial_title',
  'lower_third',
  'callout',
  'free_text',
] as const satisfies readonly TemplateId[];
export type TitleTemplateId = (typeof TITLE_TEMPLATE_IDS)[number];

export function isTemplateId(value: unknown): value is TemplateId {
  return (TEMPLATE_IDS as readonly unknown[]).includes(value);
}

/**
 * The three Phase 0 templates (D12), and free text (`free-title.ts`) and drawn shapes
 * (`drawn-shape.ts`), which share their clips, shot files, slides and fades. For the three: one schema, one layout and one fade per template. Core
 * owns the authoritative layout: every box and text line, in stage pixels, is computed here
 * from the stage size and the pinned font's metrics. The server only rasterizes that layout
 * (FFmpeg `drawbox`/`drawtext` into a transparent PNG), and preview and export both show that
 * PNG. Nothing here runs a browser, a script or a system font.
 */
export const TEMPLATE_RENDERER_VERSION = 'kator-templates-v1';

/** Longest fade, in seconds, at the start and end of a template. */
export const TEMPLATE_FADE_SECONDS = 0.25;

/** Templates need room for legible text: the stage's short side must be at least this. */
export const TEMPLATE_MIN_STAGE_SIDE = 144;

export const TEMPLATE_ANCHORS = [
  'top_left',
  'top_right',
  'bottom_left',
  'bottom_right',
  'center',
] as const;
export type TemplateAnchor = (typeof TEMPLATE_ANCHORS)[number];

/** How a template enters, besides the fade every template has. Absent: the fade alone. */
const SLIDES = ['slide_up', 'slide_down', 'slide_left', 'slide_right'] as const;
type SlideMotion = (typeof SLIDES)[number];
export type TemplateMotion = SlideMotion | TitleTextMotion | ShapeMotion;
export const TEMPLATE_MOTIONS: readonly TemplateMotion[] = [
  ...SLIDES,
  ...TITLE_TEXT_MOTIONS,
  ...SHAPE_MOTIONS,
];

/**
 * Motions a template accepts. The full-screen title's band spans the stage, so sliding it sideways
 * would uncover one edge. Only free text comes in word by word, and only a shape draws itself;
 * which of those a shape has depends on its kind (`shapeMotionsFor`).
 */
export function templateMotionsFor(templateId: TemplateId): readonly TemplateMotion[] {
  if (templateId === 'free_text') return [...SLIDES, ...TITLE_TEXT_MOTIONS];
  if (templateId === 'shape') return [...SLIDES, ...SHAPE_MOTIONS];
  return templateId === 'editorial_title' ? ['slide_up', 'slide_down'] : SLIDES;
}

/** Whether an entrance brings the picture in by itself, so that it has no fade in. */
export function hasOwnEntrance(motion: TemplateMotion | undefined): boolean {
  return isTitleTextMotion(motion) || isShapeMotion(motion);
}

/** Longest slide, in seconds, at the start of a template. */
export const TEMPLATE_SLIDE_SECONDS = 0.4;

export interface TemplateProps extends Partial<FreeTitleProps>, Partial<DrawnShapeProps> {
  /** All but drawn shapes. */
  readonly text?: string;
  readonly subtitle?: string;
  /** Callout only. */
  readonly anchor?: TemplateAnchor;
  readonly motion?: TemplateMotion;
}

interface TemplateSchema {
  readonly textMaxChars: number;
  readonly subtitleMaxChars: number;
  readonly anchor: boolean;
}

/** v1 keeps the existing `text` and `subtitle` props; the callout adds an optional `anchor`. All take `motion`. */
const SCHEMAS: Readonly<Record<Exclude<TemplateId, 'free_text' | 'shape'>, TemplateSchema>> = {
  editorial_title: { textMaxChars: 80, subtitleMaxChars: 120, anchor: false },
  lower_third: { textMaxChars: 60, subtitleMaxChars: 80, anchor: false },
  callout: { textMaxChars: 60, subtitleMaxChars: 80, anchor: true },
};

export const DEFAULT_CALLOUT_ANCHOR: TemplateAnchor = 'top_right';

/** Style props of free text, as they are named in its shot file. */
const FREE_STYLE_KEYS = Object.keys(FREE_TITLE_DEFAULTS) as readonly (keyof FreeTitleProps)[];
/** Every prop that is an attribute of a shot file, with a value of the type it has. */
const STYLE_SAMPLES: Readonly<Record<string, SafeScalar>> = {
  ...FREE_TITLE_DEFAULTS,
  ...DRAWN_SHAPE_DEFAULTS.rectangle,
};
const STYLE_KEYS = [...new Set([...FREE_STYLE_KEYS, ...DRAWN_SHAPE_KEYS])];

// Kept from the first template implementation: these never reach a renderer, but a prop that
// looks like markup or script is refused rather than drawn as text.
const UNSAFE_TEMPLATE_VALUE_RE = /<script\b|javascript:|on[a-z]+\s*=|<iframe\b|<object\b/i;

const ADVANCES: ReadonlyMap<number, number> = (() => {
  const map = new Map<number, number>();
  const pairs = TEMPLATE_FONT.advances;
  for (let i = 0; i + 1 < pairs.length; i += 2) map.set(pairs[i]!, pairs[i + 1]!);
  return map;
})();

/** True when the pinned font draws this code point and templates accept it. */
export function templateFontCovers(codePoint: number): boolean {
  return ADVANCES.has(codePoint);
}

function invalid(message: string): never {
  throw new CoreValidationError('TEMPLATE_PROPS_INVALID', message);
}

function textProp(
  templateId: TemplateId,
  key: string,
  value: SafeScalar | undefined,
  maxChars: number,
  required: boolean,
): string | undefined {
  if (value === undefined) {
    if (required) invalid(`Template "${templateId}" requires non-empty string prop "${key}"`);
    return undefined;
  }
  if (typeof value !== 'string') invalid(`Template prop "${key}" must be a string`);
  if (UNSAFE_TEMPLATE_VALUE_RE.test(value)) {
    invalid(`Rejected unsafe markup or script expression in template prop "${key}"`);
  }
  // Whitespace runs become one space, as HTML displayed the first template version.
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) {
    if (required) invalid(`Template "${templateId}" requires non-empty string prop "${key}"`);
    return undefined;
  }
  const codePoints = [...text];
  if (codePoints.length > maxChars) {
    invalid(`Template prop "${key}" is longer than ${String(maxChars)} characters`);
  }
  for (const char of codePoints) {
    const codePoint = char.codePointAt(0)!;
    if (!templateFontCovers(codePoint)) {
      invalid(
        `Template prop "${key}" contains U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}, which the template font cannot draw`,
      );
    }
  }
  return text;
}

/**
 * Validates and normalizes template props. Unknown keys are refused, never dropped: the first
 * version accepted any scalar key and silently ignored all but `text` and `subtitle`.
 */
export function normalizeTemplateProps(
  templateId: TemplateId,
  version: number,
  props: Readonly<Record<string, SafeScalar>>,
): TemplateProps {
  const free = templateId === 'free_text';
  const schema: TemplateSchema | undefined =
    templateId === 'free_text' || templateId === 'shape' ? undefined : SCHEMAS[templateId];
  if (!schema && !free && templateId !== 'shape')
    invalid(`Unsupported templateId "${String(templateId)}"`);
  if (version !== 1) {
    invalid(`Unsupported version ${String(version)} for template "${templateId}"`);
  }
  const motion = props['motion'];
  const motions = templateMotionsFor(templateId);
  if (motion !== undefined && !(motions as readonly unknown[]).includes(motion)) {
    invalid(`Template "${templateId}" prop "motion" must be one of ${motions.join(', ')}`);
  }
  const entrance = motion !== undefined ? { motion: motion as TemplateMotion } : {};
  if (templateId === 'shape') return { ...normalizeDrawnShape(props), ...entrance };
  const allowed = schema
    ? ['text', 'subtitle', ...(schema.anchor ? ['anchor'] : []), 'motion']
    : ['text', ...FREE_STYLE_KEYS, 'motion'];
  for (const key of Object.keys(props)) {
    if (!allowed.includes(key)) {
      invalid(
        `Template "${templateId}" has no prop "${key}"; it accepts ${allowed.map((k) => `"${k}"`).join(', ')}`,
      );
    }
  }
  if (!schema) {
    const style = normalizeFreeTitleStyle(props);
    return {
      text: normalizeFreeTitleText(props['text'], style.font),
      ...style,
      ...entrance,
    };
  }
  const text = textProp(templateId, 'text', props['text'], schema.textMaxChars, true)!;
  const subtitle = textProp(
    templateId,
    'subtitle',
    props['subtitle'],
    schema.subtitleMaxChars,
    false,
  );
  let anchor: TemplateAnchor | undefined;
  if (schema.anchor) {
    const raw = props['anchor'];
    if (raw === undefined) {
      anchor = DEFAULT_CALLOUT_ANCHOR;
    } else if (typeof raw === 'string' && (TEMPLATE_ANCHORS as readonly string[]).includes(raw)) {
      anchor = raw as TemplateAnchor;
    } else {
      invalid(`Template prop "anchor" must be one of ${TEMPLATE_ANCHORS.join(', ')}`);
    }
  }
  return {
    text,
    ...(subtitle !== undefined ? { subtitle } : {}),
    ...(anchor !== undefined ? { anchor } : {}),
    ...entrance,
  };
}

// ---------------------------------------------------------------------------------------------
// Layout

/** Brand palette (BRAND.md). */
const CARBON = '171916';
const GRAPHITE = '292D28';
const LIME = 'D3EF8D';
const CHALK = 'F0F2E9';

export interface TemplateBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** RRGGBB */
  readonly color: string;
  readonly opacity: number;
}

export interface TemplateTextLine {
  readonly text: string;
  /** Left edge, or the centre line when `align` is `center`. */
  readonly x: number;
  readonly align: 'left' | 'center';
  readonly baseline: number;
  readonly size: number;
  /** RRGGBB */
  readonly color: string;
}

export interface TemplateLayout {
  readonly width: number;
  readonly height: number;
  readonly boxes: readonly TemplateBox[];
  readonly lines: readonly TemplateTextLine[];
  /** Free text only, which has no boxes or lines of the other kind. */
  readonly free?: FreeTitleLayout;
  /** Drawn shapes only, which have nothing else. */
  readonly shape?: DrawnShapeLayout;
}

/** Advance width of `text` at `size` px. Kerning is not applied; Inter's kerning only tightens. */
export function measureTemplateText(text: string, size: number): number {
  let units = 0;
  for (const char of text) units += ADVANCES.get(char.codePointAt(0)!) ?? TEMPLATE_FONT.unitsPerEm;
  return (units * size) / TEMPLATE_FONT.unitsPerEm;
}

/** Greedy word wrap; null when a word is wider than the line or more than `maxLines` result. */
function wrap(text: string, size: number, maxWidth: number, maxLines: number): string[] | null {
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(' ')) {
    if (measureTemplateText(word, size) > maxWidth) return null;
    const candidate = current ? `${current} ${word}` : word;
    if (measureTemplateText(candidate, size) <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.length <= maxLines ? lines : null;
}

interface FittedBlock {
  readonly lines: readonly string[];
  readonly size: number;
  readonly lineHeight: number;
  readonly width: number;
}

/**
 * Wraps text at its design size, shrinking in 5% steps to at most 75% of it before refusing.
 * The design size, not the text, sets the step, so equal input always gives equal output.
 */
function fit(
  key: string,
  text: string,
  designSize: number,
  lineHeightEm: number,
  maxWidth: number,
  maxLines: number,
): FittedBlock {
  for (let step = 0; step <= 5; step += 1) {
    const size = Math.max(1, Math.round(designSize * (1 - step * 0.05)));
    const lines = wrap(text, size, maxWidth, maxLines);
    if (lines) {
      return {
        lines,
        size,
        lineHeight: Math.round(size * lineHeightEm),
        width: Math.ceil(Math.max(...lines.map((line) => measureTemplateText(line, size)))),
      };
    }
  }
  return invalid(
    `Template prop "${key}" does not fit in ${String(maxLines)} line${maxLines === 1 ? '' : 's'} at this stage size`,
  );
}

/** Baseline that centres capital letters inside a line box starting at `top`. */
function baselineIn(top: number, lineHeight: number, size: number): number {
  const capHeight = (TEMPLATE_FONT.capHeight * size) / TEMPLATE_FONT.unitsPerEm;
  return Math.round(top + (lineHeight + capHeight) / 2);
}

function textLines(
  block: FittedBlock,
  x: number,
  top: number,
  align: 'left' | 'center',
  color: string,
): TemplateTextLine[] {
  return block.lines.map((text, index) => ({
    text,
    x,
    align,
    baseline: baselineIn(top + index * block.lineHeight, block.lineHeight, block.size),
    size: block.size,
    color,
  }));
}

/**
 * Computes the template's boxes and lines for a stage. Sizes scale with the stage's short
 * side; margins keep everything inside a 6% safe area. Refuses text that cannot fit.
 */
export function layoutTemplate(
  templateId: TemplateId,
  props: TemplateProps,
  stage: { readonly width: number; readonly height: number },
): TemplateLayout {
  const { width: W, height: H } = stage;
  if (Math.min(W, H) < TEMPLATE_MIN_STAGE_SIDE) {
    throw new CoreValidationError(
      'TEMPLATE_PROPS_INVALID',
      `Templates need a stage at least ${String(TEMPLATE_MIN_STAGE_SIDE)} px on its short side`,
    );
  }
  if (templateId === 'shape') {
    const shape = props.shape ?? invalid('Template "shape" requires prop "shape"');
    return {
      width: W,
      height: H,
      boxes: [],
      lines: [],
      shape: layoutDrawnShape({ ...props, shape }, stage),
    };
  }
  const { text = '' } = props;
  if (templateId === 'free_text') {
    const style = { ...FREE_TITLE_DEFAULTS, ...props };
    return {
      width: W,
      height: H,
      boxes: [],
      lines: [],
      free: layoutFreeTitle(text, style, stage),
    };
  }
  const unit = Math.min(W, H) / 1080;
  const px = (value: number) => Math.max(1, Math.round(value * unit));
  const mx = Math.round(W * 0.06);
  const my = Math.round(H * 0.06);
  const portrait = H > W;
  const boxes: TemplateBox[] = [];
  const lines: TemplateTextLine[] = [];

  if (templateId === 'editorial_title') {
    const maxWidth = Math.round(portrait ? W - 2 * mx : W * 0.76);
    const heading = fit('text', text, px(88), 1.12, maxWidth, 3);
    const sub = props.subtitle ? fit('subtitle', props.subtitle, px(40), 1.3, maxWidth, 2) : null;
    const rule = { w: px(96), h: Math.max(2, px(6)), gap: px(28) };
    const pad = px(56);
    const blockHeight =
      heading.lines.length * heading.lineHeight +
      (sub ? rule.gap * 2 + rule.h + sub.lines.length * sub.lineHeight : 0);
    const top = Math.round((H - blockHeight) / 2);
    const cx = Math.round(W / 2);
    boxes.push({ x: 0, y: top - pad, w: W, h: blockHeight + 2 * pad, color: CARBON, opacity: 0.6 });
    lines.push(...textLines(heading, cx, top, 'center', CHALK));
    if (sub) {
      const ruleTop = top + heading.lines.length * heading.lineHeight + rule.gap;
      boxes.push({
        x: cx - Math.round(rule.w / 2),
        y: ruleTop,
        w: rule.w,
        h: rule.h,
        color: LIME,
        opacity: 1,
      });
      lines.push(...textLines(sub, cx, ruleTop + rule.h + rule.gap, 'center', CHALK));
    }
  } else if (templateId === 'lower_third') {
    const padX = px(28);
    const maxWidth = Math.round(portrait ? W - 2 * mx - 2 * padX : W * 0.5);
    const name = fit('text', text, px(52), 1.2, maxWidth, 2);
    const role = props.subtitle ? fit('subtitle', props.subtitle, px(32), 1.25, maxWidth, 2) : null;
    const namePadY = px(16);
    const rolePadY = px(10);
    const nameHeight = name.lines.length * name.lineHeight + 2 * namePadY;
    const roleHeight = role ? role.lines.length * role.lineHeight + 2 * rolePadY : 0;
    const top = H - my - nameHeight - roleHeight;
    boxes.push({
      x: mx,
      y: top,
      w: name.width + 2 * padX,
      h: nameHeight,
      color: CARBON,
      opacity: 0.92,
    });
    lines.push(...textLines(name, mx + padX, top + namePadY, 'left', CHALK));
    if (role) {
      const roleTop = top + nameHeight;
      boxes.push({
        x: mx,
        y: roleTop,
        w: role.width + 2 * padX,
        h: roleHeight,
        color: LIME,
        opacity: 1,
      });
      lines.push(...textLines(role, mx + padX, roleTop + rolePadY, 'left', CARBON));
    }
  } else {
    const padX = px(24);
    const padY = px(18);
    const marker = px(14);
    const indent = marker + px(16);
    const maxWidth = Math.round(portrait ? W * 0.62 : W * 0.32);
    const label = fit('text', text, px(40), 1.2, maxWidth, 2);
    const sub = props.subtitle ? fit('subtitle', props.subtitle, px(28), 1.3, maxWidth, 2) : null;
    const gap = sub ? px(6) : 0;
    const contentHeight =
      label.lines.length * label.lineHeight + (sub ? gap + sub.lines.length * sub.lineHeight : 0);
    const w = indent + Math.max(label.width, sub?.width ?? 0) + 2 * padX;
    const h = contentHeight + 2 * padY;
    const anchor = props.anchor ?? DEFAULT_CALLOUT_ANCHOR;
    const x =
      anchor === 'center' ? Math.round((W - w) / 2) : anchor.endsWith('_left') ? mx : W - mx - w;
    const y =
      anchor === 'center' ? Math.round((H - h) / 2) : anchor.startsWith('top_') ? my : H - my - h;
    boxes.push({ x, y, w, h, color: GRAPHITE, opacity: 0.94 });
    const firstLineTop = y + padY;
    boxes.push({
      x: x + padX,
      y: Math.round(firstLineTop + (label.lineHeight - marker) / 2),
      w: marker,
      h: marker,
      color: LIME,
      opacity: 1,
    });
    lines.push(...textLines(label, x + padX + indent, firstLineTop, 'left', CHALK));
    if (sub) {
      const subTop = firstLineTop + label.lines.length * label.lineHeight + gap;
      lines.push(...textLines(sub, x + padX + indent, subTop, 'left', LIME));
    }
  }

  for (const box of boxes) {
    if (box.x < 0 || box.y < 0 || box.x + box.w > W || box.y + box.h > H) {
      invalid(`Template "${templateId}" does not fit this ${String(W)}x${String(H)} stage`);
    }
  }
  return { width: W, height: H, boxes, lines };
}

/**
 * How a title that comes in piece by piece is drawn at a frame rate: its layout, what each piece
 * does, and the image the preview steps through. Null for titles that move or fade as a whole.
 */
export function templateEntrance(input: {
  readonly templateId: TemplateId;
  readonly props: TemplateProps;
  readonly width: number;
  readonly height: number;
  readonly durationSeconds: number;
  readonly fps: number;
}): {
  readonly layout: FreeTitleLayout;
  readonly entrance: TitleEntrance;
  readonly sheet: TitleEntranceSheet;
} | null {
  const { motion } = input.props;
  if (!isTitleTextMotion(motion)) return null;
  const layout = layoutTemplate(input.templateId, input.props, input).free;
  if (!layout) return null;
  const entrance = titleEntrance(layout, motion, input.durationSeconds, input.fps);
  if (entrance.frames < 1) return null;
  return { layout, entrance, sheet: titleEntranceSheet(layout, entrance, input.fps, input) };
}

// ---------------------------------------------------------------------------------------------
// Placing. A title that is framed, keyframed or masked is a see-through picture as large as the
// stage, which moves, grows and turns around the title's own middle. Its mask is measured on that
// picture, before it is moved.

/**
 * The space a title takes up on the stage where its design puts it. Its middle is the middle of the
 * capital letters, which is where the design is placed by, so a centred title grows from the centre.
 */
export function titleBox({ free, shape, boxes }: TemplateLayout): PixelRect {
  if (shape) return { x: shape.box.x, y: shape.box.y, width: shape.box.w, height: shape.box.h };
  if (free) {
    const { x, y, w, h } = free.box;
    const middle = (free.lines[0]!.baseline + free.lines.at(-1)!.baseline) / 2 - free.size * 0.36;
    const half = Math.max(middle - y, y + h - middle);
    return {
      x: free.align === 'center' ? free.x - w / 2 : x,
      y: middle - half,
      width: w,
      height: 2 * half,
    };
  }
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((box) => box.x + box.w)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.h)) - y,
  };
}

/** Where a framing puts a title's box, before it is turned around its middle. */
export function placedTitleBox(
  box: PixelRect,
  framing: Pick<ClipFraming, 'zoom' | 'x' | 'y'> | null,
  stage: { readonly width: number; readonly height: number },
): PixelRect {
  const { zoom, x, y } = framing ?? DEFAULT_FRAMING;
  const width = box.width * zoom;
  const height = box.height * zoom;
  return {
    x: box.x + (box.width - width) / 2 + x * stage.width,
    y: box.y + (box.height - height) / 2 + y * stage.height,
    width,
    height,
  };
}

/** The part of the stage a title's drawing needs, in even pixels: its box with room around it. */
export function titleWindow(layout: TemplateLayout): PixelRect {
  const box = titleBox(layout);
  // For the shadow, and for widths the renderer sees differently.
  const pad = layout.shape ? drawnShapeRoom(layout.shape) : layout.free ? layout.free.size : 2;
  const x = Math.max(0, Math.floor((box.x - pad) / 2) * 2);
  const y = Math.max(0, Math.floor((box.y - pad) / 2) * 2);
  const even = (from: number, to: number, limit: number) =>
    Math.max(2, Math.floor((Math.min(limit, to) - from + 1) / 2) * 2);
  return {
    x,
    y,
    width: even(x, box.x + box.width + pad, layout.width),
    height: even(y, box.y + box.height + pad, layout.height),
  };
}

const MAX_TITLE_SCALE = 4;
const MAX_TITLE_PIXELS = 8_000_000;

/**
 * How many times larger to draw a title that grows to `zoom`, so that its letters stay sharp. A
 * tenth larger does not show, and twice the size takes four times as long.
 */
export function titleDrawScale(window: PixelRect, zoom: number): number {
  const room = Math.sqrt(MAX_TITLE_PIXELS / (window.width * window.height));
  return Math.max(1, Math.floor(Math.min(MAX_TITLE_SCALE, Math.ceil(zoom - 0.1), room)));
}

/** The same drawing, cut to a part of the stage and `scale` times larger. */
export function titleDetail(
  layout: TemplateLayout,
  window: PixelRect,
  scale: number,
): TemplateLayout {
  const { free, shape } = layout;
  const x = (value: number) => (value - window.x) * scale;
  const y = (value: number) => (value - window.y) * scale;
  return {
    width: window.width * scale,
    height: window.height * scale,
    ...(shape ? { shape: scaleDrawnShape(shape, window, scale) } : {}),
    boxes: layout.boxes.map((box) => ({
      ...box,
      x: x(box.x),
      y: y(box.y),
      w: box.w * scale,
      h: box.h * scale,
    })),
    lines: layout.lines.map((line) => ({
      ...line,
      x: x(line.x),
      baseline: y(line.baseline),
      size: line.size * scale,
    })),
    ...(free
      ? {
          free: {
            ...free,
            size: free.size * scale,
            x: x(free.x),
            spacing: free.spacing * scale,
            lines: free.lines.map((line) => ({
              ...line,
              baseline: y(line.baseline),
              width: line.width * scale,
              trailing: line.trailing * scale,
            })),
            box: {
              x: x(free.box.x),
              y: y(free.box.y),
              w: free.box.w * scale,
              h: free.box.h * scale,
            },
          },
        }
      : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Timing

/**
 * Opacity of a template `localSeconds` into its own duration: a linear fade in over the first
 * `TEMPLATE_FADE_SECONDS` (at most half the duration) and out over the last, zero outside
 * [0, duration). A title that comes in word by word, or a shape that draws itself, has no fade in.
 * Preview and export
 * both use this; export implements it with FFmpeg `fade`.
 */
export function templateOpacity(
  localSeconds: number,
  durationSeconds: number,
  motion?: TemplateMotion,
): number {
  if (!(durationSeconds > 0) || localSeconds < 0 || localSeconds >= durationSeconds) return 0;
  const fade = templateFadeSeconds(durationSeconds);
  const fadeIn = hasOwnEntrance(motion) ? 1 : localSeconds / fade;
  return Math.min(1, fadeIn, (durationSeconds - localSeconds) / fade);
}

export function templateFadeSeconds(durationSeconds: number): number {
  return Math.min(TEMPLATE_FADE_SECONDS, durationSeconds / 2);
}

export interface TemplateSlide {
  /** Where the template starts, in even stage pixels right of (`x`) and below (`y`) its place. */
  readonly x: number;
  readonly y: number;
  readonly seconds: number;
}

/** Side a motion starts from: right of and below the template's place. */
const SLIDE_FROM: Readonly<Record<SlideMotion, readonly [x: number, y: number]>> = {
  slide_up: [0, 1],
  slide_down: [0, -1],
  slide_left: [1, 0],
  slide_right: [-1, 0],
};

const isSlide = (motion: TemplateMotion): motion is SlideMotion =>
  (SLIDES as readonly TemplateMotion[]).includes(motion);

/** The slide of a template on a stage, or null when it fades or comes in piece by piece. */
export function templateSlide(
  motion: TemplateMotion | undefined,
  durationSeconds: number,
  stage: { readonly width: number; readonly height: number },
): TemplateSlide | null {
  if (!motion || !isSlide(motion) || !(durationSeconds > 0)) return null;
  const distance = 2 * Math.round(Math.min(stage.width, stage.height) * 0.025);
  const [x, y] = SLIDE_FROM[motion];
  return {
    x: x * distance,
    y: y * distance,
    seconds: Math.min(TEMPLATE_SLIDE_SECONDS, durationSeconds / 2),
  };
}

/**
 * Stage pixels a template is drawn away from its place, `localSeconds` into its own duration: it
 * slows down as it arrives. Always even, because FFmpeg places overlays on 4:2:0 video at even
 * pixels; export evaluates this same formula for each frame.
 */
export function templateOffset(
  slide: TemplateSlide | null,
  localSeconds: number,
): { readonly x: number; readonly y: number } {
  if (!slide) return { x: 0, y: 0 };
  const left = Math.min(1, Math.max(0, 1 - localSeconds / slide.seconds));
  // Rounded by size, so opposite directions mirror each other.
  const along = (start: number) => {
    const size = 2 * Math.round((Math.abs(start) / 2) * left ** 3);
    return start < 0 && size ? -size : size;
  };
  return { x: along(slide.x), y: along(slide.y) };
}

/** Clip attribute recording the template's own duration, so split parts fade as one. */
export const TEMPLATE_DURATION_ATTR = 'data-kator-template-duration';

/**
 * The duration recorded on a template clip, or null for clips made by the first template
 * version, which did not record it. The clip's own source range is no substitute: those clips
 * could already be split or trimmed. Their duration is in their shot file instead.
 */
export function templateDurationSeconds(
  attrs: Readonly<Record<string, string | true>>,
): number | null {
  const raw = attrs[TEMPLATE_DURATION_ATTR];
  const parsed = typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * A template clip's own duration: the recorded attribute, else the duration a first-version
 * shot file stated (to the millisecond). With neither, the template is refused rather than
 * given an invented timing.
 */
export function resolveTemplateDurationSeconds(
  attrs: Readonly<Record<string, string | true>>,
  shot: TemplateShot,
): number {
  const recorded = templateDurationSeconds(attrs);
  if (recorded !== null) return recorded;
  if (shot.legacyDurationSeconds !== undefined) return shot.legacyDurationSeconds;
  return invalid('Template clip has no recorded duration; apply the template again');
}

// ---------------------------------------------------------------------------------------------
// Shot file

function escapeText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function unescapeText(value: string): string {
  return value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');
}

/** `letterSpacing` is `data-letter-spacing`, because attribute names have no capitals. */
function styleAttr(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/**
 * The persisted form of a template clip (`shots/<clipId>.html`): declarative data, no styles
 * or script. Element IDs `headline` and `subtitle` are those of the first version.
 */
export function renderTemplateShot(
  templateId: TemplateId,
  version: number,
  props: TemplateProps,
): string {
  const anchor = props.anchor ? ` data-anchor="${props.anchor}"` : '';
  const motion = props.motion ? ` data-motion="${props.motion}"` : '';
  const style = STYLE_KEYS.map((key) =>
    props[key] === undefined ? '' : ` data-${styleAttr(key)}="${String(props[key])}"`,
  ).join('');
  const subtitle = props.subtitle
    ? `\n    <div id="subtitle" data-frame-id="subtitle">${escapeText(props.subtitle)}</div>`
    : '';
  const headline =
    props.text === undefined
      ? ''
      : `\n    <div id="headline" data-frame-id="headline">${escapeText(props.text)}</div>`;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
</head>
<body data-template-id="${templateId}" data-template-version="${String(version)}"${anchor}${style}${motion}>
  <div id="primary" data-frame-id="primary">${headline}${subtitle}
  </div>
</body>
</html>
`;
}

export interface TemplateShot {
  readonly templateId: TemplateId;
  readonly version: number;
  readonly props: TemplateProps;
  /** First-version shot files only: the duration their script stated. */
  readonly legacyDurationSeconds?: number;
}

/**
 * Reads a template shot file, current or first version (which also carried styles and an
 * unused script), and revalidates its props. Anything else is refused.
 */
export function parseTemplateShot(html: string): TemplateShot {
  const body = /<body\b([^>]*)>/i.exec(html)?.[1] ?? '';
  const attr = (name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(body)?.[1];
  const templateId = attr('data-template-id');
  const version = Number(attr('data-template-version'));
  if (!templateId || !isTemplateId(templateId)) invalid('Not a Kator template shot');
  const element = (id: string) => {
    const match = new RegExp(`<div id="${id}"[^>]*>([^<]*)</div>`).exec(html);
    return match ? unescapeText(match[1]!) : undefined;
  };
  const raw: Record<string, SafeScalar> = {};
  const text = element('headline');
  const subtitle = element('subtitle');
  const anchor = attr('data-anchor');
  if (text !== undefined) raw['text'] = text;
  if (subtitle !== undefined) raw['subtitle'] = subtitle;
  if (anchor !== undefined) raw['anchor'] = anchor;
  const motion = attr('data-motion');
  if (motion !== undefined) raw['motion'] = motion;
  const id = templateId;
  if (id === 'free_text' || id === 'shape') {
    for (const key of STYLE_KEYS) {
      const value = attr(`data-${styleAttr(key)}`);
      if (value === undefined) continue;
      const kind = typeof STYLE_SAMPLES[key];
      raw[key] = kind === 'number' ? Number(value) : kind === 'boolean' ? value === 'true' : value;
    }
  }
  // The first renderer wrote `duration: <seconds>,` into its unused script.
  const legacy = /<script>[\s\S]*?\bduration:\s*([0-9]+(?:\.[0-9]+)?),/.exec(html);
  const legacyDuration = legacy ? Number(legacy[1]) : NaN;
  return {
    templateId: id,
    version,
    props: normalizeTemplateProps(id, version, raw),
    ...(legacyDuration > 0 ? { legacyDurationSeconds: legacyDuration } : {}),
  };
}
