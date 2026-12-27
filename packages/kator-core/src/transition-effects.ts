import type {
  ClipBlend,
  ClipFraming,
  ClipKeyframe,
  ClipShape,
  KeyframeEase,
  TransitionSide,
  TransitionType,
} from '@kator/contracts';
import {
  MAX_KEYFRAMES,
  framingWith,
  keyframeValuesAt,
  validateKeyframes,
  type KeyframeProperty,
} from './keyframes.js';
import { DEFAULT_FRAMING, FRAMING_ZOOM_MAX, framingRect, shownPicture } from './reel.js';
import { SHAPE_POSITION_RANGE, SHAPE_SIZE_MAX, validateShape } from './shape.js';

/**
 * What a transition does to its two pictures besides overlapping and fading them: movement, a mask
 * and the level of their own sound, all as ordinary keyframes at the end of the first clip and the start of the second. A
 * mask is fully open outside the transition, so the picture can still be moved and cut freely.
 */
export type OverlapType = Exclude<TransitionType, 'fade_black'>;

interface Size {
  readonly width: number;
  readonly height: number;
}
interface Point {
  readonly x: number;
  readonly y: number;
}
export interface PictureSettings {
  readonly shape: ClipShape | null;
  readonly keyframes: readonly ClipKeyframe[];
}

/** The end of the first clip or the start of the second, with times in the clip's source. */
export interface PictureEdge extends PictureSettings {
  readonly name: string;
  readonly edge: 'start' | 'end';
  readonly startMs: number;
  readonly endMs: number;
  /** One project frame. */
  readonly frameMs: number;
  readonly framing: ClipFraming | null;
  /** The level of the clip's own sound, 0-200; null when it plays none. */
  readonly volume: number | null;
  /** Of the picture as it is shown, once turned; null when it is not known. */
  readonly size: Size | null;
  /** How it mixes with what lies below it, which then always shows through. */
  readonly blend?: ClipBlend | null | undefined;
  /** Set for a group, whose picture is as large as the stage and see-through where it is empty. */
  readonly group?: GroupPicture | undefined;
}

export interface GroupPicture {
  /** What it grows and turns around, as fractions of the stage. */
  readonly middle: Point;
  /** Whether it surely fills its whole picture, so that nothing below shows through. */
  readonly full: boolean;
}

export interface TransitionEffect {
  readonly type: OverlapType;
  readonly from?: TransitionSide | undefined;
}

export type EffectResult =
  | {
      readonly ok: true;
      readonly clip: PictureSettings;
      readonly before: PictureSettings;
      /** The parts of the transition over which the first clip fades out and the second in. */
      readonly fadeOut: number;
      readonly fadeIn: number;
    }
  | { readonly ok: false; readonly reason: string };

/**
 * Where the upper picture is see-through, the one below fades as well, or it would jump. It does so
 * while the upper one is at least half there, so that two full pictures hardly get darker. Below a
 * blended one it takes as long as that: both are seen at once, and two lights together would flash.
 */
export const lowerFade = (upper: Pick<PictureEdge, 'blend'>): number => (upper.blend ? 1 : 0.5);
/** How much the first picture grows in a zoom. */
const ZOOM_GROWTH = 1.6;
/** Where the second picture is before it comes in, in stages from the middle. */
const SIDES: Readonly<Record<TransitionSide, Point>> = {
  right: { x: 1, y: 0 },
  left: { x: -1, y: 0 },
  bottom: { x: 0, y: 1 },
  top: { x: 0, y: -1 },
};
const MOVES = ['x', 'y'] as const;
const MASK_MOVES = ['shapeX', 'shapeY', 'shapeWidth'] as const;

class Refusal extends Error {}

const turned = ({ x, y }: Point, degrees: number): Point => {
  const turn = (degrees * Math.PI) / 180;
  return {
    x: x * Math.cos(turn) - y * Math.sin(turn),
    y: x * Math.sin(turn) + y * Math.cos(turn),
  };
};

/** Where a picture lies on the stage before it is turned, and the point it turns around. */
function placedOn(edge: PictureEdge, framing: ClipFraming, size: Size, stage: Size) {
  if (!edge.group) {
    const rect = framingRect(framing, size, stage, true);
    return { rect, pivot: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } };
  }
  const middle = { x: edge.group.middle.x * stage.width, y: edge.group.middle.y * stage.height };
  const by = { x: framing.x * stage.width, y: framing.y * stage.height };
  return {
    rect: {
      x: middle.x * (1 - framing.zoom) + by.x,
      y: middle.y * (1 - framing.zoom) + by.y,
      width: stage.width * framing.zoom,
      height: stage.height * framing.zoom,
    },
    pivot: { x: middle.x + by.x, y: middle.y + by.y },
  };
}

/** Whether what lies below a picture can show through it. A plain one is taken to hide it. */
function showsThrough(edge: PictureEdge, stage: Size): boolean {
  if (edge.blend) return true;
  if (!edge.group) return false;
  return (
    !edge.group.full ||
    (edge.shape !== null && edge.shape.open !== 100) ||
    edge.keyframes.some((item) => item.opacity !== undefined) ||
    !stageOn(edge, stage).fillsStage
  );
}

/** The stage as seen from a picture, for a mask that lies on the stage. */
function stageOn(edge: PictureEdge, stage: Size) {
  if (!edge.size) throw new Refusal(`The picture size of "${edge.name}" is not known.`);
  const atRest = edge.edge === 'start' ? edge.endMs : edge.startMs;
  const framing = framingWith(edge.framing, keyframeValuesAt(edge.keyframes, atRest));
  const angle = framing.angle ?? 0;
  const { rect, pivot } = placedOn(edge, framing, edge.size, stage);
  /** A distance on the stage, in fractions of the picture. */
  const toPicture = (by: Point): Point => {
    const { x, y } = turned(by, -angle);
    return { x: x / rect.width, y: y / rect.height };
  };
  const middle = toPicture({
    x: stage.width / 2 - pivot.x,
    y: stage.height / 2 - pivot.y,
  });
  const upright = shownPicture(framing, rect, true).bounds;
  const off = { x: rect.x + rect.width / 2 - pivot.x, y: rect.y + rect.height / 2 - pivot.y };
  const swung = turned(off, angle);
  const bounds = { ...upright, x: upright.x + swung.x - off.x, y: upright.y + swung.y - off.y };
  return {
    framing,
    rect,
    toPicture,
    middle: {
      x: (pivot.x - rect.x) / rect.width + middle.x,
      y: (pivot.y - rect.y) / rect.height + middle.y,
    },
    fillsStage:
      !angle &&
      bounds.x <= 1 &&
      bounds.y <= 1 &&
      bounds.x + bounds.width >= stage.width - 1 &&
      bounds.y + bounds.height >= stage.height - 1,
    // The same way round, whatever the picture has turned.
    angle: Math.round((((((-angle + 180) % 360) + 360) % 360) - 180) * 10) / 10,
    /** Whether the picture sticks out of the stage to the left or right, or above or below it. */
    sticksOut: (side: Point) =>
      side.x
        ? bounds.x < -1 || bounds.x + bounds.width > stage.width + 1
        : bounds.y < -1 || bounds.y + bounds.height > stage.height + 1,
  };
}

/** The steps of a transition at one end of a clip, by the setting they change. */
function ownSteps(edge: PictureEdge): ReadonlyMap<KeyframeProperty, readonly [number, number]> {
  const found = new Map<KeyframeProperty, readonly [number, number]>();
  const pairOf = (property: KeyframeProperty, fromMs: number, toMs: number) => {
    const steps = edge.keyframes.filter((item) => item[property] !== undefined);
    const [a, b] = edge.edge === 'start' ? steps.slice(0, 2) : steps.slice(-2);
    // Trimmed since by a frame, it is still the same one.
    const near = (item: ClipKeyframe | undefined, ms: number) =>
      item !== undefined && Math.abs(item.atMs - ms) <= 1.5 * edge.frameMs + 1;
    if (!near(a, fromMs) || !near(b, toMs)) return null;
    return [a![property]!, b![property]!] as const;
  };
  for (const property of MOVES) {
    const pair = pairOf(property, edge.startMs, edge.endMs);
    if (pair && Math.abs(Math.abs(pair[1] - pair[0]) - 1) < 0.01) found.set(property, pair);
  }
  const volume = pairOf('volume', edge.startMs, edge.endMs);
  if (volume && volume[edge.edge === 'start' ? 0 : 1] === 0 && volume[0] !== volume[1]) {
    found.set('volume', volume);
  }
  if (edge.edge === 'end') {
    const zoom = pairOf('zoom', edge.startMs, edge.endMs);
    if (zoom && zoom[1] > zoom[0]) found.set('zoom', zoom);
  }
  const open =
    edge.edge === 'start'
      ? pairOf('shapeOpen', edge.startMs, edge.endMs)
      : pairOf('shapeOpen', edge.startMs - edge.frameMs, edge.startMs);
  if (edge.shape && open && Math.abs(open[1] - open[0]) === 100) {
    found.set('shapeOpen', open);
    for (const property of MASK_MOVES) {
      const pair = pairOf(property, edge.startMs, edge.endMs);
      if (pair) found.set(property, pair);
    }
  }
  return found;
}

const sideOf = ({ x, y }: Point): TransitionSide =>
  Math.abs(x) > Math.abs(y) ? (x > 0 ? 'right' : 'left') : y > 0 ? 'bottom' : 'top';

/** Which transition the two ends make, or null for none. */
export function readEffect(
  clip: PictureEdge,
  before: PictureEdge,
  clipOnTop: boolean,
  faded: boolean,
  stage: Size,
): TransitionEffect | null {
  const [into, out] = [ownSteps(clip), ownSteps(before)];
  const change = (steps: typeof into, property: KeyframeProperty) => {
    const pair = steps.get(property);
    return pair ? pair[0] - pair[1] : 0;
  };
  const moved = { x: change(into, 'x'), y: change(into, 'y') };
  if (moved.x || moved.y) {
    const pushed = out.has('x') || out.has('y');
    return { type: pushed ? 'push' : 'slide', from: sideOf(moved) };
  }
  const [upper, steps] = clipOnTop ? [clip, into] : [before, out];
  if (upper.shape && steps.has('shapeOpen')) {
    if (upper.shape.kind === 'ellipse') return { type: 'circle' };
    const slid = { x: change(steps, 'shapeX'), y: change(steps, 'shapeY') };
    if (upper.size && (slid.x || slid.y)) {
      const { rect, framing } = stageOn(upper, stage);
      const onStage = { x: slid.x * rect.width, y: slid.y * rect.height };
      return { type: 'wipe', from: sideOf(turned(onStage, framing.angle ?? 0)) };
    }
  }
  if (!faded) return null;
  return { type: out.has('zoom') ? 'zoom' : 'dissolve' };
}

/** The settings of a clip without what a transition at this end added to them. */
export function withoutEffect(edge: PictureEdge): PictureSettings {
  const own = ownSteps(edge);
  if (!own.size) return edge;
  const inside = (atMs: number) =>
    edge.edge === 'start'
      ? atMs <= edge.endMs + 1.5 * edge.frameMs + 1
      : atMs >= edge.startMs - 2.5 * edge.frameMs - 1;
  const keyframes = edge.keyframes.flatMap((item): ClipKeyframe[] => {
    if (!inside(item.atMs)) return [item];
    const { atMs, ease, ...values } = item;
    const kept = Object.entries(values).filter(([key]) => !own.has(key as KeyframeProperty));
    if (!kept.length) return [];
    return [{ atMs, ...Object.fromEntries(kept), ...(ease ? { ease } : {}) }];
  });
  // At its other end the same mask may serve another transition.
  const masked = keyframes.some((item) => item.shapeOpen !== undefined);
  return { keyframes, shape: own.has('shapeOpen') && !masked ? null : edge.shape };
}

/** Adds steps to one end of a clip. */
class EdgeEdit {
  private keyframes: ClipKeyframe[];
  private shape: ClipShape | null;

  constructor(
    readonly edge: PictureEdge,
    private readonly stage: Size,
  ) {
    this.keyframes = [...edge.keyframes];
    this.shape = edge.shape;
  }

  get view() {
    return stageOn(this.edge, this.stage);
  }

  private add(atMs: number, values: Partial<ClipKeyframe>, ease: KeyframeEase | null) {
    // One easing covers all settings of a keyframe, so another one goes a millisecond later.
    for (let at = Math.round(atMs); ; at += 1) {
      const index = this.keyframes.findIndex((item) => item.atMs === at);
      const there = this.keyframes[index];
      if (!there) {
        this.keyframes.push({ atMs: at, ...values, ...(ease ? { ease } : {}) });
        return;
      }
      if (ease === null || (there.ease ?? 'smooth') === ease) {
        this.keyframes[index] = { ...values, ...there };
        return;
      }
    }
  }

  private isBusy(properties: readonly KeyframeProperty[]): boolean {
    const { edge, startMs, endMs, frameMs } = this.edge;
    return this.edge.keyframes.some(
      (item) =>
        properties.some((key) => item[key] !== undefined) &&
        (edge === 'start' ? item.atMs < endMs - frameMs / 2 : item.atMs > startMs + frameMs / 2),
    );
  }

  private checkFree(properties: readonly KeyframeProperty[]) {
    if (this.isBusy(properties)) {
      throw new Refusal(
        `"${this.edge.name}" already has keyframes at this cut. Remove them there, or choose another transition.`,
      );
    }
  }

  change(from: Partial<ClipKeyframe>, to: Partial<ClipKeyframe>, ease: KeyframeEase = 'smooth') {
    this.checkFree(Object.keys(from) as KeyframeProperty[]);
    this.add(this.edge.startMs, from, ease);
    // Nothing changes after it, so any easing will do.
    this.add(this.edge.endMs, to, null);
  }

  move(axis: 'x' | 'y', from: number, to: number) {
    const rest = this.view.framing[axis];
    this.change({ [axis]: rest + from }, { [axis]: rest + to });
  }

  /** Puts a mask on the clip that hides only while the transition runs. */
  mask(raw: ClipShape) {
    const [min, max] = SHAPE_POSITION_RANGE;
    const inRange = (value: number) => value >= min && value <= max;
    if (
      !inRange(raw.x) ||
      !inRange(raw.y) ||
      Math.max(raw.width, raw.height ?? 0) > SHAPE_SIZE_MAX
    ) {
      throw new Refusal(`"${this.edge.name}" is too small on the screen for this transition.`);
    }
    const shape = validateShape({ ...raw, open: 100 })!;
    if (this.shape && !sameMask(this.shape, shape)) {
      throw new Refusal(
        `"${this.edge.name}" already has a mask, which this transition needs. Remove the mask, or choose another transition.`,
      );
    }
    this.checkFree(['shapeX', 'shapeY', 'shapeWidth', 'shapeOpen']);
    this.shape ??= shape;
    const { edge, startMs, endMs, frameMs } = this.edge;
    if (edge === 'start') {
      this.add(startMs, { shapeOpen: 0 }, 'hold');
      this.add(endMs, { shapeOpen: 100 }, null);
    } else {
      this.add(startMs - frameMs, { shapeOpen: 100 }, 'hold');
      this.add(startMs, { shapeOpen: 0 }, null);
    }
  }

  /** A mask as large as the stage, so that nothing beyond its edge comes into view. */
  window() {
    const { rect, middle, angle } = this.view;
    this.mask({
      kind: 'rectangle',
      ...middle,
      width: this.stage.width / rect.width,
      height: this.stage.height / rect.height,
      ...(angle ? { angle } : {}),
    });
  }

  /** Moves that mask over the stage: away to the other side, or in from this one. */
  wipe(side: Point) {
    const { middle, toPicture } = this.view;
    const by = toPicture({ x: side.x * this.stage.width, y: side.y * this.stage.height });
    const at = (part: number) => ({
      ...(Math.abs(by.x) > 1e-6 ? { shapeX: middle.x + part * by.x } : {}),
      ...(Math.abs(by.y) > 1e-6 ? { shapeY: middle.y + part * by.y } : {}),
    });
    const out = this.edge.edge === 'end';
    this.checkFree(['shapeX', 'shapeY']);
    this.window();
    const [from, to] = out ? [at(0), at(-1)] : [at(1), at(0)];
    this.add(this.edge.startMs, from, 'smooth');
    this.add(this.edge.endMs, to, null);
  }

  circle() {
    const { rect, middle } = this.view;
    const width = (Math.hypot(this.stage.width, this.stage.height) * 1.01) / rect.width;
    this.checkFree(['shapeWidth']);
    this.mask({
      kind: 'ellipse',
      ...middle,
      width,
      ...(this.edge.edge === 'end' ? { invert: true } : {}),
    });
    this.add(this.edge.startMs, { shapeWidth: 0 }, 'smooth');
    this.add(this.edge.endMs, { shapeWidth: width }, null);
  }

  /** Fades the clip's own sound in or out. Where its level already changes, it is left alone. */
  blendSound() {
    const { volume, edge, startMs, endMs, keyframes } = this.edge;
    if (volume === null || this.isBusy(['volume'])) return;
    const level = keyframeValuesAt(keyframes, edge === 'start' ? endMs : startMs).volume ?? volume;
    if (!level) return;
    const [from, to] = edge === 'start' ? [0, level] : [level, 0];
    this.change({ volume: from }, { volume: to }, 'linear');
  }

  result(): PictureSettings {
    if (this.keyframes.length > MAX_KEYFRAMES) {
      throw new Refusal(`"${this.edge.name}" has no room for more keyframes.`);
    }
    return { shape: this.shape, keyframes: validateKeyframes(this.keyframes) };
  }
}

/** Whether a mask is one a transition put there, on the same place. */
function sameMask(a: ClipShape, b: ClipShape): boolean {
  const near = (x = 0, y = 0) => Math.abs(x - y) < 0.01;
  return (
    a.kind === b.kind &&
    a.open === 100 &&
    Boolean(a.invert) === Boolean(b.invert) &&
    !a.feather &&
    !a.round &&
    near(a.x, b.x) &&
    near(a.y, b.y) &&
    near(a.width, b.width) &&
    near(a.height, b.height) &&
    near(a.angle, b.angle)
  );
}

/** What a transition makes of its two clips, neither of which has one there yet. */
export function applyEffect(
  { type, from = 'right' }: TransitionEffect,
  clip: PictureEdge,
  before: PictureEdge,
  clipOnTop: boolean,
  stage: Size,
): EffectResult {
  const [into, out] = [new EdgeEdit(clip, stage), new EdgeEdit(before, stage)];
  const [upper, lower] = clipOnTop ? [into, out] : [out, into];
  const side = SIDES[from];
  const axis = side.x ? 'x' : 'y';
  const distance = side.x || side.y;
  try {
    const seen = showsThrough(upper.edge, stage);
    if (type === 'slide' || type === 'push') {
      into.move(axis, distance, 0);
      if (type === 'push') out.move(axis, 0, -distance);
      // It comes in underneath or is see-through, so the first picture is cut away where it is.
      const cutAway = type === 'slide' && (seen || !clipOnTop);
      if (cutAway) out.wipe(side);
      for (const item of seen ? [upper, lower] : [upper]) {
        if (!(cutAway && item === out) && item.view.sticksOut(side)) item.window();
      }
    } else if (type === 'wipe') {
      upper.wipe(side);
      if (seen) lower.wipe(side);
    } else if (type === 'circle') {
      upper.circle();
      if (seen) lower.circle();
    } else if (type === 'zoom') {
      const { zoom } = before.size ? out.view.framing : (before.framing ?? DEFAULT_FRAMING);
      out.change({ zoom }, { zoom: Math.min(FRAMING_ZOOM_MAX, zoom * ZOOM_GROWTH) }, 'in');
    }
    const fades = type === 'dissolve' || type === 'zoom';
    const below = seen ? lowerFade(upper.edge) : 0;
    const fadeIn = fades ? (clipOnTop ? 1 : below) : 0;
    const fadeOut = fades ? (clipOnTop ? below : 1) : 0;
    // A picture that fades takes its own sound along.
    if (!fadeIn) into.blendSound();
    if (!fadeOut) out.blendSound();
    return { ok: true, clip: into.result(), before: out.result(), fadeIn, fadeOut };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.message };
    throw error;
  }
}
