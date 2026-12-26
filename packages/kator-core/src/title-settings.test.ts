import { describe, expect, it } from 'vitest';
import type { ClipShape, EditCommand, ProjectMetadata } from '@kator/contracts';
import { validateAndCompileEditBatch } from './commands.js';
import { parseFilmComposition } from './film.js';
import { invertEditCommands } from './inverse.js';
import { clipKeyframes } from './keyframes.js';
import { clipFraming, clipLook, DEFAULT_LOOK } from './reel.js';
import { clipShape, isInShape } from './shape.js';
import {
  layoutTemplate,
  normalizeTemplateProps,
  placedTitleBox,
  titleBox,
  titleDetail,
  titleDrawScale,
  titleWindow,
} from './templates.js';
import { createRationalTime } from './timing.js';

const t = (frames: number) => createRationalTime(frames, 30, 1);
const metadata = {
  schemaVersion: 1,
  projectId: 'p',
  name: 'P',
  defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
  activeRevision: 'rev',
  locks: [],
  assets: [],
} as unknown as ProjectMetadata;
const page = `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1"></section></body></html>`;

function run(commands: readonly EditCommand[], from: string) {
  return validateAndCompileEditBatch({
    html: from,
    metadata,
    currentRevision: 'rev',
    request: { projectId: 'p', baseRevision: 'rev', requestId: 'r', actor: 'human', commands },
  }).nextHtml;
}
const title = (text: string, clipId = 'cut'): EditCommand => ({
  kind: 'applyTemplate',
  clipId,
  trackId: 'v1',
  at: t(0),
  duration: t(60),
  templateId: 'free_text',
  version: 1,
  props: { text, size: 24, weight: 'heavy' },
});
const read = (html: string) => {
  const document = parseFilmComposition(html, metadata.defaultTimebase);
  const clip = document.tracks[0]!.clips.find(({ id }) => id === 'cut')!;
  return {
    document,
    framing: clipFraming(clip),
    look: clipLook(clip),
    shape: clipShape(clip),
    keyframes: clipKeyframes(clip),
  };
};

const shape: ClipShape = { kind: 'rectangle', x: 0.5, y: -0.5, width: 4, height: 2, invert: true };
const settings: EditCommand[] = [
  {
    kind: 'setFraming',
    clipId: 'cut',
    framing: { mode: 'fit', zoom: 1.5, x: 0.1, y: 0, angle: 8 },
  },
  { kind: 'setClipLook', clipId: 'cut', look: { ...DEFAULT_LOOK, opacity: 80 } },
  { kind: 'setShape', clipId: 'cut', shape },
  {
    kind: 'setKeyframes',
    clipId: 'cut',
    keyframes: [
      { atMs: 0, x: 0, opacity: 100 },
      { atMs: 500, x: 0.2 },
    ],
  },
];
const plain = run([title('Cut.')], page);

describe('settings of a title', () => {
  it('takes a place, an opacity, a mask and keyframes, and keeps them when its words change', () => {
    const placed = run(settings, plain);
    const wanted = read(placed);
    expect(wanted.framing).toMatchObject({ zoom: 1.5, x: 0.1, angle: 8 });
    expect(wanted.look?.opacity).toBe(80);
    expect(wanted.shape).toEqual(shape);
    expect(wanted.keyframes).toHaveLength(2);
    const changed = read(run([title('Slice.')], placed));
    for (const key of ['framing', 'look', 'shape', 'keyframes'] as const) {
      expect(changed[key], key).toEqual(wanted[key]);
    }
  });

  it('can be undone', () => {
    const inverse = invertEditCommands(read(plain).document, settings)!;
    expect(run(inverse, run(settings, plain))).toBe(plain);
  });

  it('refuses what a title does not have', () => {
    const crop = { top: 0.1, right: 0, bottom: 0, left: 0 };
    const refusals: [EditCommand, RegExp][] = [
      [
        { kind: 'setFraming', clipId: 'cut', framing: { mode: 'fit', zoom: 1, x: 0, y: 0, crop } },
        /is a title, which has no crop; use setShape/,
      ],
      [
        { kind: 'setClipLook', clipId: 'cut', look: { ...DEFAULT_LOOK, flipX: true } },
        /only change the opacity/,
      ],
      [
        { kind: 'setKeyframes', clipId: 'cut', keyframes: [{ atMs: 0, volume: 50 }] },
        /has no sound/,
      ],
      [{ kind: 'setMasks', clipId: 'cut', masks: [] }, /does not apply to clip "cut"/],
    ];
    for (const [command, pattern] of refusals) expect(() => run([command], plain)).toThrow(pattern);
  });

  it('is not taken by subtitles', () => {
    const subtitles = run(
      [
        { kind: 'addTrack', trackId: 't1', trackKind: 'captions' },
        {
          kind: 'setCaption',
          trackId: 't1',
          cue: { clipId: 'cap', startMs: 0, endMs: 1000, text: 'Hello' },
        },
      ],
      plain,
    );
    expect(() => run([{ kind: 'setShape', clipId: 'cap', shape }], subtitles)).toThrow(
      /does not apply to clip "cap"/,
    );
  });
});

describe('the place of a title', () => {
  const stage = { width: 1920, height: 1080 };
  const layoutOf = (props: Record<string, string | number>) =>
    layoutTemplate('free_text', normalizeTemplateProps('free_text', 1, props), stage);

  it('grows a title around the middle of its capital letters', () => {
    const layout = layoutOf({ text: 'CUT', size: 24 });
    const box = titleBox(layout);
    expect(box.x + box.width / 2).toBeCloseTo(960, 0);
    expect(box.y + box.height / 2).toBeCloseTo(540, 0);
    const large = placedTitleBox(box, { zoom: 2, x: 0.1, y: -0.1 }, stage);
    expect(large.width).toBeCloseTo(2 * box.width);
    expect(large.x + large.width / 2).toBeCloseTo(box.x + box.width / 2 + 192);
    expect(large.y + large.height / 2).toBeCloseTo(box.y + box.height / 2 - 108);
  });

  it('draws only the part of the stage a title needs, and larger when it grows', () => {
    const layout = layoutOf({ text: 'Cut.', size: 12, x: 30, y: 70 });
    const window = titleWindow(layout);
    const box = titleBox(layout);
    expect(window.x).toBeLessThanOrEqual(box.x);
    expect(window.y + window.height).toBeGreaterThanOrEqual(box.y + box.height);
    expect(Object.values(window).every((value) => value % 2 === 0)).toBe(true);
    expect(titleDrawScale(window, 1)).toBe(1);
    expect(titleDrawScale(window, 1.05)).toBe(1);
    expect(titleDrawScale(window, 1.3)).toBe(2);
    expect(titleDrawScale(window, 2.4)).toBe(3);
    expect(titleDrawScale(window, 8)).toBe(4);
    expect(titleDrawScale({ x: 0, y: 0, ...stage }, 8)).toBe(1);
    const detail = titleDetail(layout, window, 3);
    expect([detail.width, detail.height]).toEqual([window.width * 3, window.height * 3]);
    expect(detail.free!.size).toBeCloseTo(layout.free!.size * 3);
    expect(detail.free!.x).toBeCloseTo((layout.free!.x - window.x) * 3);
  });
});

it('cuts in two along a line by the rule agents are told', () => {
  const stage = { width: 1920, height: 1080 };
  for (const degrees of [-20, 0, 8, 90]) {
    const angle = (degrees * Math.PI) / 180;
    const point = { x: 0.4, y: 0.55 };
    const half: ClipShape = {
      kind: 'rectangle',
      width: 4,
      height: 2,
      angle: degrees,
      x: point.x + (Math.sin(angle) * stage.height) / stage.width,
      y: point.y - Math.cos(angle),
    };
    for (const along of [-300, 0, 300]) {
      for (const [across, wanted] of [
        [-3, true],
        [3, false],
      ] as const) {
        const at = {
          x: point.x * stage.width + along * Math.cos(angle) - across * Math.sin(angle),
          y: point.y * stage.height + along * Math.sin(angle) + across * Math.cos(angle),
        };
        const label = `${String(degrees)}°, ${String(along)}, ${String(across)}`;
        expect(isInShape(half, stage, at), label).toBe(wanted);
        expect(isInShape({ ...half, height: 1.996, invert: true }, stage, at), label).toBe(!wanted);
      }
      // The two overlap, so that no line shows between them.
      const seam = {
        x: point.x * stage.width + along * Math.cos(angle) + Math.sin(angle),
        y: point.y * stage.height + along * Math.sin(angle) - Math.cos(angle),
      };
      for (const part of [half, { ...half, height: 1.996, invert: true }]) {
        expect(isInShape(part, stage, seam)).toBe(true);
      }
    }
  }
});
