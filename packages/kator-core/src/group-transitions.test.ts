import { describe, expect, it } from 'vitest';
import type { ClipBlend, ClipTransition, EditCommand, ProjectMetadata } from '@kator/contracts';
import {
  TRANSITION_TYPES,
  clipBlend,
  clipFades,
  clipFraming,
  clipKeyframes,
  clipShape,
  createRationalTime,
  everyClip,
  fadeGainAt,
  filmGroups,
  framingWith,
  groupFills,
  groupMiddle,
  isInShape,
  invertEditCommands,
  keyframeValuesAt,
  parseFilmComposition,
  planBlending,
  planTransition,
  rationalTimeToSeconds,
  shapeWith,
  transitionAt,
  transitionFilm,
  transitionHasSide,
  validateAndCompileEditBatch,
  type ParsedClip,
} from './index.js';

const FPS = 30;
const stage = { width: 1280, height: 720 };
const timebase = { rateNumerator: FPS, rateDenominator: 1 };
const metadata = {
  ...{ schemaVersion: 1, projectId: 'p', name: 'P', defaultTimebase: timebase },
  ...{ activeRevision: 'rev', locks: [] },
  assets: ['footage.mp4', 'logo.png'].map((name) => ({
    assetId: name,
    aliasPath: `assets/originals/${name}`,
    locator: `/media/${name}`,
    sha256: 'a'.repeat(64),
    duration: createRationalTime(20 * FPS, FPS, 1),
    codec: name.endsWith('png') ? 'png' : 'h264',
    ...{ width: 1280, height: 720, readOnly: true },
  })),
} as ProjectMetadata;
const video = (id: string, at: number, from: number, to: number) =>
  `<video id="${id}" src="assets/originals/footage.mp4#t=${String(from)},${String(to)}" at="${String(at)}"></video>`;
const title = (id: string, at: number, length: number) =>
  `<iframe id="${id}" src="shots/${id}.html#t=0,${String(length)}" at="${String(at)}" data-kator-template="free_text" data-kator-template-version="1" data-kator-template-duration="${String(length)}"></iframe>`;
const film = (tracks: Readonly<Record<string, string>>) =>
  `<!doctype html><html><head><meta name="viewport" content="width=1280, height=720"></head><body>
${Object.entries(tracks)
  .map(([id, clips]) => `<section id="${id}">${clips}</section>`)
  .join('\n')}</body></html>`;
const parse = (html: string) => parseFilmComposition(html, timebase);
const run = (
  html: string,
  commands: readonly EditCommand[],
  actor: 'human' | 'agent' = 'human',
): string =>
  validateAndCompileEditBatch({
    html,
    metadata,
    currentRevision: 'rev',
    request: { projectId: 'p', baseRevision: 'rev', requestId: 'r', actor, commands },
  }).nextHtml;
const group = (groupId: string, clipIds: readonly string[], x = 0.5): EditCommand => ({
  ...{ kind: 'makeGroup', groupId, clipIds, middle: { x, y: 0.5 } },
});
const set = (clipId: string, transition: ClipTransition | null): EditCommand => ({
  ...{ kind: 'setTransition', clipId, transition },
});
const at = (html: string, clipId: string) =>
  transitionAt(transitionFilm(parse(html), metadata), clipId);
const frames = (value: Parameters<typeof rationalTimeToSeconds>[0]) =>
  Math.round(rationalTimeToSeconds(value) * FPS);
const clipOf = (html: string, id: string) => everyClip(parse(html)).find((c) => c.id === id)!;
/** `track start-end` of the clips on the film's own tracks, in frames and drawing order. */
const spans = (html: string) =>
  parse(html).tracks.flatMap((track) =>
    track.clips.map((clip) => {
      const length = frames(clip.sourceOut) - frames(clip.sourceIn);
      return `${clip.id}: ${track.id} ${String(frames(clip.at))}-${String(frames(clip.at) + length)}`;
    }),
  );

/** Two groups of words that meet at 4 s. */
const words = run(film({ t1: `${title('one', 0, 4)}${title('two', 4, 4)}` }), [
  group('a', ['one'], 0.25),
  group('b', ['two'], 0.7),
]);
/** The same with footage that fills the frame in each. */
const scenes = run(
  film({
    v1: `${video('p', 0, 0, 4)}${video('q', 4, 0, 4)}`,
    t1: `${title('one', 0, 4)}${title('two', 4, 4)}`,
  }),
  [group('a', ['p', 'one'], 0.25), group('b', ['q', 'two'], 0.7)],
);

/** How much of a clip is seen at a stage point of a frame, and where in its picture that is. */
function look(html: string, id: string, frame: number, point: { x: number; y: number }) {
  const clip = clipOf(html, id);
  const local = (frame - frames(clip.at)) / FPS;
  const length = rationalTimeToSeconds(clip.sourceOut) - rationalTimeToSeconds(clip.sourceIn);
  if (local < 0 || local >= length) return 0;
  const values = keyframeValuesAt(
    clipKeyframes(clip),
    (rationalTimeToSeconds(clip.sourceIn) + local) * 1000,
  );
  const { zoom, x, y, angle = 0 } = framingWith(clipFraming(clip), values);
  const isGroup = clip.tag === 'iframe';
  const home = isGroup ? groupMiddle(clip) : { x: 0.5, y: 0.5 };
  const turn = (-angle * Math.PI) / 180;
  const dx = point.x - (home.x + x) * stage.width;
  const dy = point.y - (home.y + y) * stage.height;
  // Back to where this point was before the picture was turned, enlarged and moved.
  const on = {
    x: home.x + (dx * Math.cos(turn) - dy * Math.sin(turn)) / zoom / stage.width,
    y: home.y + (dx * Math.sin(turn) + dy * Math.cos(turn)) / zoom / stage.height,
  };
  if (on.x < 0 || on.x > 1 || on.y < 0 || on.y > 1) return 0;
  const own = clipShape(clip);
  const shape = own && shapeWith(own, values);
  const spot = { x: on.x * stage.width, y: on.y * stage.height };
  if (shape && !isInShape(shape, stage, spot)) return 0;
  return fadeGainAt(clipFades(clip), local, length);
}

const every = TRANSITION_TYPES.map((type): ClipTransition => ({
  ...{ type, durationMs: 1000 },
  ...(transitionHasSide(type) ? { from: 'right' as const } : {}),
}));

describe('a transition between two groups', () => {
  it.each(every)('can be a $type, is recognised and can be taken away', (transition) => {
    for (const html of [words, scenes]) {
      const next = run(html, [set('b', transition)]);
      expect(at(next, 'b')).toMatchObject({ beforeId: 'a', transition });
      const moved = transition.type !== 'fade_black';
      expect(spans(next)).toEqual(
        moved ? ['a: t1 0-120', 'b: t4 90-210'] : ['a: t1 0-120', 'b: t1 120-240'],
      );
      // Taking it away leaves a plain cut, and nothing of it on either group.
      const plain = run(next, [set('b', null)]);
      expect(at(plain, 'b')).toMatchObject({ transition: null });
      for (const id of ['a', 'b']) {
        const clip = clipOf(plain, id);
        expect([clipFades(clip), clipShape(clip), clipKeyframes(clip)]).toEqual([null, null, []]);
      }
      // Every other kind can follow it.
      for (const other of every) {
        if (other.type === transition.type) continue;
        expect(at(run(next, [set('b', other)]), 'b')?.transition?.type).toBe(other.type);
      }
    }
  });

  it('brings along what follows it, also when an agent asks for it', () => {
    const html = run(
      film({
        v1: video('base', 0, 0, 10),
        t1: `${title('one', 0, 4)}${title('two', 4, 4)}${title('later', 8, 1)}`,
      }),
      [group('a', ['one']), group('b', ['two'])],
    );
    const command = set('b', { type: 'push', durationMs: 500, from: 'left' });
    const next = run(html, [command], 'agent');
    expect(spans(next)).toEqual([
      'base: v1 0-300',
      'later: t1 225-255',
      'a: t1 0-120',
      'b: t4 105-225',
    ]);
  });

  it('leaves footage that plays below, with its sound and subtitles, where it is', () => {
    const html = run(
      film({
        v1: `${video('base', 0, 0, 9)}${video('after', 9, 0, 3)}`,
        t1: `${title('one', 0, 4)}${title('two', 4, 4)}${title('three', 8, 2)}${title('late', 11, 1)}`,
        t2: title('label', 5, 1),
        a1: '<audio id="voice" src="assets/originals/footage.mp4#t=5,8" at="5"></audio>',
      }),
      [group('a', ['one']), group('b', ['two'])],
    );
    const next = run(html, [set('b', { type: 'dissolve', durationMs: 1000 })]);
    const now: Readonly<Record<string, string>> = Object.fromEntries(
      spans(next).map((line) => line.split(': ') as [string, string]),
    );
    expect(now).toMatchObject({ base: 'v1 0-270', after: 'v1 270-360', voice: 'a1 150-240' });
    // What is on the second group or right after it stays with it.
    expect(now).toMatchObject({ label: 't2 120-150', three: 't1 210-270', late: 't1 330-360' });
    expect(now['b']).toMatch(/ 90-210$/);
    const input = transitionFilm(parse(html), metadata);
    expect(planTransition(input, 'b', { type: 'dissolve', durationMs: 1000 })).toMatchObject({
      ...{ ok: true, shorterMs: 0 },
    });
  });

  it('uses what was trimmed off a group before it moves anything', () => {
    const html = run(words, [
      {
        ...{ kind: 'trim', clipId: 'a' },
        ...{ sourceIn: createRationalTime(0, FPS, 1), sourceOut: createRationalTime(100, FPS, 1) },
      },
      { kind: 'move', clipId: 'b', trackId: 't1', at: createRationalTime(100, FPS, 1) },
    ]);
    const next = run(html, [set('b', { type: 'dissolve', durationMs: 500 })]);
    expect(spans(next)).toEqual(['a: t1 0-115', 'b: t4 100-220']);
  });

  it('fades both where the upper one is see-through, and only that one where it is not', () => {
    const fades = (html: string) => ['a', 'b'].map((id) => clipFades(clipOf(html, id)));
    const dissolve = set('b', { type: 'dissolve', durationMs: 1000 });
    expect(fades(run(words, [dissolve]))).toEqual([
      { inMs: 0, outMs: 500 },
      { inMs: 1000, outMs: 0 },
    ]);
    expect(fades(run(scenes, [dissolve]))).toEqual([null, { inMs: 1000, outMs: 0 }]);
    // Made smaller, it no longer hides what is below.
    const smaller = run(scenes, [
      { kind: 'setFraming', clipId: 'b', framing: { mode: 'fit', zoom: 0.8, x: 0, y: 0 } },
      dissolve,
    ]);
    expect(fades(smaller)[0]).toEqual({ inMs: 0, outMs: 500 });
  });

  it('shows one of the two at each place of a wipe, a slide and a circle', () => {
    const settings: EditCommand[] = [
      {
        kind: 'setFraming',
        clipId: 'a',
        framing: { mode: 'fit', zoom: 1.7, x: 0.1, y: 0, angle: 12 },
      },
      {
        kind: 'setFraming',
        clipId: 'b',
        framing: { mode: 'fit', zoom: 2, x: -0.1, y: 0.1, angle: -20 },
      },
    ];
    const pick = (html: string, x: number, y = 360) =>
      ['a', 'b'].filter((id) => look(html, id, 105, { x, y }) > 0).join('+');
    for (const type of ['wipe', 'slide'] as const) {
      for (const setup of [[], settings]) {
        const next = run(words, [...setup, set('b', { type, durationMs: 1000, from: 'right' })]);
        // Halfway, the edge is in the middle of the stage.
        for (const y of [200, 360, 520]) {
          expect(
            [600, 680].map((x) => pick(next, x, y)),
            `${type} at ${String(y)}`,
          ).toEqual(['a', 'b']);
        }
      }
    }
    const circle = run(words, [...settings, set('b', { type: 'circle', durationMs: 1000 })]);
    const reach = (Math.hypot(1280, 720) * 1.01) / 4;
    expect([640, 640 + reach - 12, 640 + reach + 12].map((x) => pick(circle, x))).toEqual([
      'b',
      'b',
      'a',
    ]);
  });

  it('puts the second group right above the first, not above what covers both', () => {
    const html = run(
      film({
        t1: `${title('one', 0, 4)}${title('two', 4, 4)}`,
        t2: title('corner', 1, 6),
      }),
      [group('a', ['one']), group('b', ['two'])],
    );
    const next = run(html, [set('b', { type: 'slide', durationMs: 500, from: 'right' })]);
    expect(parse(next).tracks.map(({ id }) => id)).toEqual(['t1', 't5', 't2']);
    // The same for footage, as with a logo over a cut.
    const logo = film({
      v1: `${video('p', 0, 0, 4)}${video('q', 4, 4, 8)}`,
      v2: '<img id="logo" src="assets/originals/logo.png#t=0,8" at="0">',
    });
    const over = run(logo, [set('q', { type: 'dissolve', durationMs: 500 })]);
    expect(parse(over).tracks.map(({ id }) => id)).toEqual(['v1', 'v3', 'v2']);
  });
});

describe('a transition between a group and footage', () => {
  const intoGroup = run(film({ v1: video('p', 0, 0, 4), t1: title('two', 4, 4) }), [
    group('b', ['two']),
  ]);
  const outOfGroup = run(film({ v1: video('q', 4, 4, 8), t1: title('one', 0, 4) }), [
    group('a', ['one']),
  ]);

  it.each(every)('can be a $type, both ways', (transition) => {
    for (const [html, second, first] of [
      [intoGroup, 'b', 'p'],
      [outOfGroup, 'q', 'a'],
    ] as const) {
      const next = run(html, [set(second, transition)]);
      expect(at(next, second)).toMatchObject({ beforeId: first, transition });
      // Neither leaves its layer: footage stays below titles.
      expect(
        parse(next)
          .tracks.map(({ id }) => id)
          .sort(),
      ).toEqual(['t1', 'v1']);
      const plain = run(next, [set(second, null)]);
      for (const id of [first, second]) {
        const clip = clipOf(plain, id);
        expect([clipFades(clip), clipShape(clip), clipKeyframes(clip)]).toEqual([null, null, []]);
      }
    }
  });

  it('does not show the footage at once behind a group that leaves', () => {
    const next = run(outOfGroup, [set('q', { type: 'dissolve', durationMs: 1000 })]);
    const middle = { x: 640, y: 360 };
    const start = frames(clipOf(next, 'q').at);
    expect(look(next, 'q', start, middle)).toBe(0);
    expect(look(next, 'a', start, middle)).toBe(1);
    const last = start + 29;
    expect(look(next, 'q', last, middle)).toBe(1);
    expect(look(next, 'a', last, middle)).toBeLessThan(0.05);
  });

  it('still has none for a title that is not in a group', () => {
    const html = film({ v1: video('p', 0, 0, 4), t1: title('two', 4, 4) });
    expect(() => run(html, [set('two', { type: 'dissolve', durationMs: 500 })])).toThrow(
      /between two videos, photos or groups/,
    );
  });
});

describe('a transition with blended pictures', () => {
  /** Two lights over footage that goes on below them. */
  const lights = film({
    v1: video('base', 0, 0, 10),
    v2: `${video('p', 0, 0, 4)}${video('q', 4, 4, 8)}`,
  });
  const blend = (clipId: string, value: ClipBlend | null): EditCommand => ({
    ...{ kind: 'setClipBlend', clipId, blend: value },
  });
  const middle = { x: 640, y: 360 };
  const settings = (html: string, ids: readonly string[]) =>
    ids.map((id) => {
      const clip = clipOf(html, id);
      return [clipFades(clip), clipShape(clip), clipKeyframes(clip)];
    });
  const dissolve = set('q', { type: 'dissolve', durationMs: 1000 });
  const both = [blend('p', 'screen'), blend('q', 'screen')];

  it.each(every.filter(({ type }) => type !== 'fade_black'))(
    'can be a $type, is recognised and can be taken away',
    (transition) => {
      const groups = run(words, [blend('a', 'screen'), blend('b', 'multiply')]);
      for (const [html, first, second] of [
        [run(lights, both), 'p', 'q'],
        [run(lights, [blend('q', 'multiply')]), 'p', 'q'],
        [groups, 'a', 'b'],
      ] as const) {
        const next = run(html, [set(second, transition)]);
        expect(at(next, second)).toMatchObject({ beforeId: first, transition });
        // The first one is gone when it ends, so that nothing changes at once.
        const last = frames(clipOf(next, second).at) + 29;
        expect(look(next, first, last, middle)).toBeLessThan(0.05);
        const plain = run(next, [set(second, null)]);
        const none = [null, null, []];
        expect(settings(plain, [first, second])).toEqual([none, none]);
      }
    },
  );

  it('keeps two lights together as bright as one', () => {
    const next = run(lights, [...both, dissolve]);
    const start = frames(clipOf(next, 'q').at);
    for (const frame of [0, 7, 15, 22, 29]) {
      const seen = ['p', 'q'].map((id) => look(next, id, start + frame, middle));
      expect(seen[0]! + seen[1]!).toBeCloseTo(1, 1);
    }
  });

  it('does not fade what an ordinary picture hides', () => {
    const next = run(lights, [blend('p', 'screen'), dissolve]);
    expect(clipFades(clipOf(next, 'p'))).toBeNull();
  });

  it('changes with the blending, and back again', () => {
    const plans = (html: string, clipId: string, value: ClipBlend | null) =>
      planBlending(transitionFilm(parse(html), metadata), clipId, value);
    const start = run(lights, [dissolve]);
    expect(clipFades(clipOf(start, 'p'))).toBeNull();
    // The lower one hides behind the upper one, so nothing else changes for it.
    expect(plans(start, 'p', 'screen')).toEqual([blend('p', 'screen')]);
    const commands = plans(start, 'q', 'screen');
    const next = run(start, commands);
    expect(clipBlend(clipOf(next, 'q'))).toBe('screen');
    expect(clipFades(clipOf(next, 'p'))).toEqual({ inMs: 0, outMs: 1000 });
    expect(run(next, plans(next, 'q', null))).toBe(run(start, [blend('q', null)]));
    expect(run(next, invertEditCommands(parse(start), commands)!)).toBe(
      run(start, [blend('q', null)]),
    );
    // Another way to blend leaves the transition alone, and what someone made of it.
    const shorter: EditCommand = {
      ...{ kind: 'setClipFades', clipId: 'p', fades: { inMs: 0, outMs: 200 } },
    };
    expect(plans(run(next, [shorter]), 'q', 'darken')).toEqual([blend('q', 'darken')]);
    expect(plans(run(start, [shorter]), 'p', 'darken')).toEqual([blend('p', 'darken')]);
  });

  it('puts both transitions of a clip in the middle right at once', () => {
    const three = run(
      film({ v1: `${video('p', 0, 0, 4)}${video('q', 4, 4, 8)}${video('r', 8, 4, 8)}` }),
      [
        { kind: 'addTrack', trackId: 'v2', trackKind: 'video' },
        { kind: 'move', clipId: 'q', trackId: 'v2', at: createRationalTime(4 * FPS, FPS, 1) },
        dissolve,
        set('r', { type: 'slide', durationMs: 1000, from: 'left' }),
      ],
    );
    const next = run(three, planBlending(transitionFilm(parse(three), metadata), 'q', 'screen'));
    expect(at(next, 'q')?.transition).toMatchObject({ type: 'dissolve', durationMs: 1000 });
    expect(at(next, 'r')?.transition).toMatchObject({ type: 'slide', from: 'left' });
    for (const [first, second] of [
      ['p', 'q'],
      ['q', 'r'],
    ] as const) {
      const last = frames(clipOf(next, second).at) + 29;
      expect(look(next, first, last, middle)).toBeLessThan(0.05);
      expect(look(next, second, last, middle)).toBeGreaterThan(0.95);
    }
  });
});

describe('a group that fills the frame', () => {
  const fills = (html: string, props?: Readonly<Record<string, string | number | boolean>>) =>
    groupFills(
      [...filmGroups(parse(html)).values()][0]!,
      stage,
      (piece: ParsedClip) => metadata.assets.find((item) => item.aliasPath === piece.sourcePath),
      () => props,
    );
  const box = (more: readonly EditCommand[] = []) =>
    run(film({ t1: title('back', 0, 4) }), [
      { kind: 'setKeyframes', clipId: 'back', keyframes: [{ atMs: 0, opacity: 100 }] },
      ...more,
      group('g', ['back']),
    ]);

  it('is known by its footage or by a box without fades', () => {
    expect(fills(scenes)).toBe(true);
    const full = { shape: 'rectangle', width: 1000, height: 1000 };
    expect(fills(box(), full)).toBe(true);
    expect(fills(box())).toBe(false);
    expect(fills(box(), { ...full, width: 90 })).toBe(false);
    expect(fills(box(), { ...full, filled: false, outline: 2 })).toBe(false);
    expect(fills(box(), { ...full, shape: 'ellipse' })).toBe(false);
    // One with its own fades is not there at the start.
    expect(fills(run(film({ t1: title('back', 0, 4) }), [group('g', ['back'])]), full)).toBe(false);
  });

  it('is not taken for full where the footage is smaller, see-through or ends early', () => {
    const of = (
      tracks: Readonly<Record<string, string>>,
      ids: string[],
      more: EditCommand[] = [],
    ) => fills(run(film(tracks), [...more, group('g', ids)]));
    expect(of({ v1: video('p', 0, 0, 4) }, ['p'])).toBe(true);
    expect(of({ v1: video('p', 0, 0, 3), t1: title('x', 0, 4) }, ['p', 'x'])).toBe(false);
    expect(of({ v1: '<img id="p" src="assets/originals/logo.png#t=0,4" at="0">' }, ['p'])).toBe(
      false,
    );
    expect(
      of(
        { v1: video('p', 0, 0, 4) },
        ['p'],
        [{ kind: 'setFraming', clipId: 'p', framing: { mode: 'fit', zoom: 0.9, x: 0, y: 0 } }],
      ),
    ).toBe(false);
  });
});
