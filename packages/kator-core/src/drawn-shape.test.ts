import type { SafeScalar } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import {
  DRAWN_SHAPES,
  DRAWN_SHAPE_DEFAULTS,
  drawnShapeKeys,
  isOnDrawnShape,
  shapeEntrance,
  shapeMotionsFor,
  type ShapeContours,
} from './drawn-shape.js';
import {
  layoutTemplate,
  normalizeTemplateProps,
  parseTemplateShot,
  renderTemplateShot,
  templateOpacity,
  templateSlide,
  titleBox,
  titleDetail,
  titleWindow,
} from './templates.js';

const STAGE = { width: 1920, height: 1080 };
const draw = (props: Record<string, SafeScalar>, stage = STAGE) =>
  layoutTemplate('shape', normalizeTemplateProps('shape', 1, props), stage);

/** Area by the shoelace rule: a hole, which runs the other way, takes some off. */
const area = (contours: ShapeContours) =>
  Math.abs(
    contours.reduce(
      (sum, points) =>
        sum +
        points.reduce((part, [x, y], i) => {
          const [bx, by] = points[(i + 1) % points.length]!;
          return part + x * by - bx * y;
        }, 0) /
          2,
      0,
    ),
  );

describe('shape props', () => {
  it('stores every setting of its kind and none of the others', () => {
    for (const shape of DRAWN_SHAPES) {
      const props = normalizeTemplateProps('shape', 1, { shape });
      expect(Object.keys(props).sort()).toEqual([...drawnShapeKeys(shape)].sort());
      expect(props).toMatchObject({ shape, x: DRAWN_SHAPE_DEFAULTS[shape].x });
      expect(normalizeTemplateProps('shape', 1, { ...props } as never)).toEqual(props);
    }
  });

  it('refuses what a shape cannot have, with a reason', () => {
    const refusals: [Record<string, SafeScalar>, RegExp][] = [
      [{}, /must be one of rectangle, ellipse, line, arrow/],
      [{ shape: 'star' }, /must be one of/],
      [{ shape: 'line', width: 20 }, /"line" has no prop "width"/],
      [{ shape: 'ellipse', round: 20 }, /"ellipse" has no prop "round"/],
      [{ shape: 'rectangle', text: 'Hi' }, /has no prop "text"/],
      [{ shape: 'rectangle', color: 'red' }, /six hexadecimal digits/],
      [{ shape: 'rectangle', width: 0 }, /from 0.5 to 1000/],
      [{ shape: 'rectangle', filled: 'no' }, /true or false/],
      [{ shape: 'rectangle', filled: false }, /needs an "outline"/],
      [{ shape: 'line', motion: 'typewriter' }, /"motion" must be one of/],
    ];
    for (const [props, reason] of refusals) {
      expect(() => normalizeTemplateProps('shape', 1, props)).toThrow(reason);
    }
    expect(() => draw({ shape: 'line', x: 50, y: 50, toX: 50, toY: 50 })).toThrow(/same place/);
  });

  it('survives its shot file', () => {
    for (const props of [
      { shape: 'rectangle', round: 40, filled: false, outline: 1.5, outlineColor: '#d3ef8d' },
      { shape: 'arrow', x: 10, y: 90, toX: 40.5, toY: 55, shadow: true, motion: 'slide_up' },
    ]) {
      const normalized = normalizeTemplateProps('shape', 1, props);
      const html = renderTemplateShot('shape', 1, normalized);
      expect(html).not.toContain('headline');
      expect(parseTemplateShot(html)).toEqual({
        templateId: 'shape',
        version: 1,
        props: normalized,
      });
    }
  });
});

describe('shape layout', () => {
  it('measures by the short side, so equal sides are round and square on any stage', () => {
    for (const stage of [STAGE, { width: 1080, height: 1920 }]) {
      const box = titleBox(draw({ shape: 'ellipse', width: 40, height: 40 }, stage));
      expect(box).toEqual({
        x: stage.width / 2 - 216,
        y: stage.height / 2 - 216,
        width: 432,
        height: 432,
      });
    }
  });

  it('fills the picture when it is larger, and moves in at an edge', () => {
    expect(titleBox(draw({ shape: 'rectangle', width: 1000, height: 10, y: 100 }))).toEqual({
      x: 0,
      y: 972,
      width: 1920,
      height: 108,
    });
    const line = titleBox(draw({ shape: 'line', x: 0, y: 0, toX: 100, toY: 0, thickness: 2 }));
    expect(line).toEqual({ x: 0, y: 0, width: 1920, height: 22 });
  });

  it('keeps the outline inside the edge and leaves no gap to the inside', () => {
    const { shape } = draw({ shape: 'rectangle', width: 50, height: 50, outline: 5 });
    const [inside, ring] = shape!.parts;
    expect(ring!.color).toBe('000000');
    expect(area(ring!.contours)).toBeCloseTo(540 ** 2 - 432 ** 2, 3);
    expect(area(inside!.contours)).toBeCloseTo(486 ** 2, 3);
    // An outline as thick as the shape leaves no inside.
    const thick = draw({ shape: 'rectangle', width: 50, height: 10, outline: 5 }).shape!;
    expect(thick.parts.map(({ contours }) => contours.length)).toEqual([1]);
  });

  it('draws circles and round corners closely enough to be enlarged', () => {
    const circle = draw({ shape: 'ellipse', width: 100, height: 100 }).shape!;
    expect(area(circle.silhouette) / (Math.PI * 540 ** 2)).toBeCloseTo(1, 4);
    const pill = draw({ shape: 'rectangle', width: 100, height: 20, round: 100 }).shape!;
    expect(area(pill.silhouette) / (864 * 216 + Math.PI * 108 ** 2)).toBeCloseTo(1, 4);
  });

  it('points an arrow at its end', () => {
    const { shape } = draw({ shape: 'arrow', x: 25, y: 50, toX: 75, toY: 50, thickness: 2 });
    const points = shape!.silhouette[0]!;
    const tip = points.reduce((a, b) => (b[0] > a[0] ? b : a));
    expect(tip).toEqual([1440, 540]);
    expect(shape!.box).toEqual({ x: 480, y: 496, w: 960, h: 88 });
    // A short one is all head.
    const short = draw({ shape: 'arrow', x: 50, y: 50, toX: 51, toY: 50, thickness: 5 }).shape!;
    expect(short.silhouette[0]).toHaveLength(3);
  });

  it('is the same drawing when a part of the stage is drawn larger', () => {
    const layout = draw({ shape: 'ellipse', width: 30, height: 20, outline: 2, shadow: true });
    const window = titleWindow(layout);
    const large = titleDetail(layout, window, 3);
    expect([large.width, large.height]).toEqual([window.width * 3, window.height * 3]);
    expect(area(large.shape!.silhouette)).toBeCloseTo(9 * area(layout.shape!.silhouette), 2);
    expect(large.shape!.shadow!.blur).toBeCloseTo(3 * layout.shape!.shadow!.blur);
    // The shadow has room below and beside the shape.
    expect(window.y + window.height).toBeGreaterThan(540 + 108 + 3 * layout.shape!.shadow!.blur);
  });

  it('is clicked on where it is drawn', () => {
    const frame = draw({ shape: 'rectangle', width: 1000, height: 100, filled: false, outline: 2 });
    expect(isOnDrawnShape(frame.shape!, { x: 960, y: 540 }, 11)).toBe(false);
    expect(isOnDrawnShape(frame.shape!, { x: 10, y: 540 }, 0)).toBe(true);
    expect(isOnDrawnShape(frame.shape!, { x: 30, y: 540 }, 11)).toBe(true);
    const line = draw({ shape: 'line', x: 0, y: 0, toX: 100, toY: 100, thickness: 0.2 }).shape!;
    expect(isOnDrawnShape(line, { x: 960, y: 548 }, 11)).toBe(true);
    expect(isOnDrawnShape(line, { x: 1500, y: 200 }, 11)).toBe(false);
  });
});

describe('entrances of shapes', () => {
  const enter = (props: Record<string, SafeScalar>, durationSeconds = 3) => {
    const p = normalizeTemplateProps('shape', 1, props);
    const entrance = shapeEntrance({ ...p, shape: p.shape! }, p.motion, STAGE, {
      durationSeconds,
      fps: 30,
    })!;
    const frames = Array.from({ length: entrance.frames }, (_, i) => entrance.at(i));
    return { frames, done: draw(props).shape! };
  };
  const covers = (layout: { silhouette: ShapeContours }, x: number, y: number) =>
    isOnDrawnShape(layout as never, { x, y }, 0);

  it('are offered and accepted only where they can be drawn', () => {
    expect(shapeMotionsFor({ shape: 'arrow', outline: 0 })).toEqual(['draw']);
    expect(shapeMotionsFor({ shape: 'ellipse', outline: 0 })).toEqual(['open']);
    expect(shapeMotionsFor({ shape: 'rectangle', outline: 1 })).toHaveLength(6);
    const refused = (props: Record<string, SafeScalar>) => () =>
      normalizeTemplateProps('shape', 1, props);
    expect(refused({ shape: 'rectangle', motion: 'draw' })).toThrow('needs an "outline"');
    expect(refused({ shape: 'line', motion: 'open' })).toThrow('it can have draw');
    expect(refused({ shape: 'ellipse', motion: 'open_left' })).toThrow('it can have open');
    expect(() => normalizeTemplateProps('free_text', 1, { text: 'A', motion: 'draw' })).toThrow();
    const kept = normalizeTemplateProps('shape', 1, { shape: 'arrow', motion: 'draw' });
    expect(parseTemplateShot(renderTemplateShot('shape', 1, kept)).props).toEqual(kept);
  });

  it('replace the fade in, but not the fade out, and do not slide', () => {
    expect(templateOpacity(0, 3, 'draw')).toBe(1);
    expect(templateOpacity(2.9, 3, 'open')).toBeLessThan(1);
    expect(templateSlide('open_left', 3, STAGE)).toBeNull();
  });

  it('draw an arrow from its start, with its head in front', () => {
    const { frames, done } = enter({ shape: 'arrow', x: 25, toX: 75, motion: 'draw' });
    expect(frames).toHaveLength(24);
    const tips = frames.map(({ silhouette }) => Math.max(...silhouette[0]!.map(([x]) => x)));
    expect(tips).toEqual([...tips].sort((a, b) => a - b));
    expect(tips[0]).toBeGreaterThan(480);
    expect(tips.at(-1)).toBeGreaterThan(1430);
    for (const frame of frames) {
      expect(Math.min(...frame.silhouette[0]!.map(([x]) => x))).toBeCloseTo(480);
      expect(frame.box).toEqual(done.box);
    }
    // A short clip has half its time for it.
    expect(enter({ shape: 'line', motion: 'draw' }, 1).frames).toHaveLength(15);
  });

  it.each([{ shape: 'ellipse' }, { shape: 'rectangle' }, { shape: 'rectangle', round: 60 }])(
    'draw an outline clockwise from the top: %o',
    (kind) => {
      const { frames, done } = enter({
        ...{ ...kind, width: 50, height: 50, filled: false, outline: 4, motion: 'draw' },
      });
      const whole = area(done.silhouette);
      const shares = frames.map(({ silhouette }) => area(silhouette) / whole);
      expect(shares).toEqual([...shares].sort((a, b) => a - b));
      const grown = (i: number) => 1 - (1 - (i + 1) / 25) ** 3;
      shares.forEach((share, i) => expect(Math.abs(share - grown(i))).toBeLessThan(0.02));
      // Nearly a third of the way: past the top, and not yet at the left.
      const early = frames[2]!;
      expect(covers(early, 960 + 100, 540 - 258)).toBe(kind.shape === 'rectangle');
      expect(covers(early, 960 - 265, 540)).toBe(false);
      expect(covers(done, 960 - 265, 540)).toBe(true);
    },
  );

  it('fade the inside and the shadow in while the outline is drawn', () => {
    const { frames, done } = enter({
      shape: 'rectangle',
      outline: 2,
      shadow: true,
      motion: 'draw',
    });
    expect(frames[0]!.parts[0]!.opacity).toBeCloseTo(0.04);
    expect(frames.at(-1)!.parts[0]!.opacity).toBeCloseTo(0.96);
    expect(frames.at(-1)!.shadow!.strength).toBeCloseTo(0.96);
    expect(done.parts[0]!.opacity).toBeUndefined();
  });

  it('open a box from its middle or from one side', () => {
    const extent = (motion: string) => {
      const { frames } = enter({ shape: 'rectangle', width: 40, height: 40, round: 50, motion });
      expect(frames).toHaveLength(15);
      const points = frames[2]!.silhouette[0]!;
      const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
      return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].map(Math.round);
    };
    const [left, right, top, bottom] = [744, 1176, 324, 756];
    const [x0, x1, y0, y1] = extent('open');
    expect([x0! + x1!, y0! + y1!]).toEqual([1920, 1080]);
    expect(x1! - x0!).toBeLessThan(300);
    expect(extent('open_right')).toEqual([left, left! + (x1! - x0!), top, bottom]);
    expect(extent('open_left')).toEqual([right! - (x1! - x0!), right, top, bottom]);
    expect(extent('open_down')).toEqual([left, right, top, top! + (y1! - y0!)]);
    expect(extent('open_up')).toEqual([left, right, bottom! - (y1! - y0!), bottom]);
  });
});
