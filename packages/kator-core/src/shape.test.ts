import { describe, expect, it } from 'vitest';
import type { ClipShape, EditCommand, ProjectMetadata, ProposalRecord } from '@kator/contracts';
import { validateAndCompileEditBatch } from './commands.js';
import { lintEdit } from './edit-lint.js';
import { parseFilmComposition } from './film.js';
import { invertEditCommands } from './inverse.js';
import { buildProposalComparison } from './proposal-diff.js';
import {
  clipShape,
  freeTextWidth,
  isInShape,
  shapeGeometry,
  shapeTextLayout,
  shapeTextPreviewLayout,
  shapeWith,
  validateShape,
} from './shape.js';
import { createRationalTime } from './timing.js';

const metadata = {
  schemaVersion: 1,
  projectId: 'p',
  name: 'P',
  defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
  activeRevision: 'rev',
  locks: [],
  assets: [
    {
      assetId: 'a',
      aliasPath: 'assets/originals/a.mp4',
      locator: '/media/a.mp4',
      sha256: 'a'.repeat(64),
      duration: createRationalTime(600, 30, 1),
      codec: 'h264',
      width: 1920,
      height: 1080,
      readOnly: true,
    },
  ],
} as ProjectMetadata;
const html = `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1"><video id="c1" src="assets/originals/a.mp4#t=0,4" at="0"></video></section>
<section id="a1"><audio id="s1" src="assets/originals/a.mp4#t=0,4" at="0"></audio></section>
</body></html>`;
const circle: ClipShape = { kind: 'ellipse', x: 0.5, y: 0.5, width: 0.25 };
const setShape = (shape: ClipShape | null, clipId = 'c1'): EditCommand => ({
  kind: 'setShape',
  clipId,
  shape,
});
const run = (commands: readonly EditCommand[], from = html) =>
  validateAndCompileEditBatch({
    html: from,
    metadata,
    currentRevision: 'rev',
    request: { projectId: 'p', baseRevision: 'rev', requestId: 'r', actor: 'agent', commands },
  }).nextHtml;
const parse = (film: string) => parseFilmComposition(film, metadata.defaultTimebase);
const shapeOf = (film: string) => clipShape(parse(film).tracks[0]!.clips[0]!);

describe('a clip mask', () => {
  it('is saved on the clip, without parts that change nothing, and undone', () => {
    const film = run([setShape({ ...circle, angle: 0, feather: 0, invert: false, open: 0 })]);
    expect(shapeOf(film)).toEqual(circle);
    expect(shapeOf(run([setShape(null)], film))).toBeNull();
    const inverse = invertEditCommands(parse(film), [
      setShape({ ...circle, width: 0.5 }),
      setShape(null),
    ])!;
    const removed = run([setShape(null)], film);
    expect(shapeOf(run(inverse, removed))).toEqual(circle);
  });

  it('refuses what cannot be drawn', () => {
    const bad = (change: object, message: RegExp) =>
      expect(() => validateShape({ ...circle, ...change })).toThrow(message);
    bad({ kind: 'star' }, /kind must be one of/);
    bad({ round: 10 }, /ellipse shape has no "round"/);
    bad({ text: 'Hi' }, /ellipse shape has no "text"/);
    bad({ width: 11 }, /width/);
    bad({ open: 101 }, /shape.open/);
    bad({ x: Number.NaN }, /shape.x/);
    bad({ kind: 'text' }, /needs a "text"/);
    bad({ kind: 'text', text: 'Hi', height: 1 }, /text shape has no "height"/);
    bad({ kind: 'text', text: '{\\an8}' }, /cannot contain/);
    bad({ kind: 'text', text: '你好' }, /cannot draw/);
    bad({ kind: 'text', text: 'a\nb\nc\nd\ne\nf' }, /at most 5 lines/);
    expect(() => run([setShape(circle, 's1')])).toThrow();
  });

  it('fills in the font of a text', () => {
    const text = { kind: 'text', x: 0.5, y: 0.5, width: 0.8, text: ' KATOR ' };
    expect(validateShape(text)).toMatchObject({ text: 'KATOR', font: 'sans', weight: 'heavy' });
    expect(validateShape({ ...text, font: 'serif' })).toMatchObject({ weight: 'bold' });
  });

  it('makes a circle or a square when the height is left out', () => {
    const picture = { width: 1920, height: 1080 };
    expect(shapeGeometry(circle, picture)).toMatchObject({
      cx: 960,
      cy: 540,
      width: 480,
      height: 480,
    });
    expect(shapeGeometry({ ...circle, height: 0.5 }, picture)).toMatchObject({ height: 540 });
    expect(
      shapeGeometry({ ...circle, kind: 'rectangle', round: 50, feather: 100 }, picture),
    ).toMatchObject({ radius: 120, softness: 108 });
  });

  it('makes a text as wide as asked, in Latin and Khmer', () => {
    for (const text of ['KATOR', 'សួស្តី\nKator']) {
      const shape: ClipShape = { kind: 'text', x: 0.5, y: 0.5, width: 0.5, text };
      const { size } = shapeGeometry(shape, { width: 1000, height: 1000 });
      expect(freeTextWidth(shapeTextLayout(shape, size))).toBeCloseTo(500, 3);
      const preview = shapeTextPreviewLayout(shape).box;
      expect(Math.max(preview.w, preview.h)).toBeLessThanOrEqual(2410);
    }
  });

  it('knows which points it leaves', () => {
    const picture = { width: 100, height: 100 };
    const bar: ClipShape = { kind: 'rectangle', x: 0.5, y: 0.5, width: 0.8, height: 0.2 };
    expect(isInShape(bar, picture, { x: 85, y: 50 })).toBe(true);
    expect(isInShape({ ...bar, angle: 90 }, picture, { x: 85, y: 50 })).toBe(false);
    expect(isInShape({ ...bar, angle: 90 }, picture, { x: 50, y: 85 })).toBe(true);
    expect(isInShape({ ...bar, invert: true }, picture, { x: 50, y: 50 })).toBe(false);
    expect(isInShape({ ...bar, kind: 'ellipse' }, picture, { x: 15, y: 42 })).toBe(false);
    expect(isInShape({ ...bar, open: 30 }, picture, { x: 5, y: 5 })).toBe(false);
    expect(isInShape({ ...bar, open: 80 }, picture, { x: 5, y: 5 })).toBe(true);
  });

  it('is moved by keyframes, which a clip without a mask is warned about', () => {
    expect(
      shapeWith(circle, { shapeX: 0.1, shapeWidth: 0.4, shapeAngle: 720, shapeOpen: 40 }),
    ).toEqual({
      ...circle,
      open: 40,
      x: 0.1,
      width: 0.4,
      angle: 720,
    });
    const keyframes: EditCommand = {
      kind: 'setKeyframes',
      clipId: 'c1',
      fromClipStart: true,
      keyframes: [
        { atMs: 0, shapeWidth: 0 },
        { atMs: 1000, shapeWidth: 1.2, ease: 'out' },
      ],
    };
    const lint = (commands: readonly EditCommand[]) =>
      lintEdit(parse(html), parse(run(commands)), metadata).map((item) => item.code);
    expect(lint([keyframes])).toEqual(['SHAPE_MISSING']);
    expect(lint([setShape(circle), keyframes])).toEqual([]);
  });

  it('is described in words for review', () => {
    const { comparison } = buildProposalComparison({
      baseHtml: html,
      metadata,
      currentRevision: 'rev',
      proposal: {
        proposalId: 'x',
        requestId: 'r',
        baseRevision: 'rev',
        status: 'reviewable',
        commands: [
          setShape({ ...circle, kind: 'text', text: 'HELLO', feather: 20 }),
          { kind: 'setKeyframes', clipId: 'c1', keyframes: [{ atMs: 0, shapeWidth: 0.5 }] },
        ],
        diff: {
          afterDuration: createRationalTime(120, 30, 1),
          deltaSeconds: 0,
          diagnostics: [],
        },
      } as unknown as ProposalRecord,
    });
    expect(comparison.settingChanges.map(({ setting, after }) => [setting, after])).toEqual([
      ['keyframes', 'mask width 50%'],
      ['shape', 'Text “HELLO”, 25% wide, at 50% × 50%, soft 20%'],
    ]);
  });
});
