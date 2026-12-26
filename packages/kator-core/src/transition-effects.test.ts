import { describe, expect, it } from 'vitest';
import type {
  ClipFraming,
  ClipTransition,
  EditCommand,
  ProjectMetadata,
  TransitionSide,
  TransitionType,
} from '@kator/contracts';
import {
  clipFades,
  clipFraming,
  clipKeyframes,
  clipShape,
  clipSpeed,
  clipTimelineDuration,
  createRationalTime,
  fadeGainAt,
  framingRect,
  framingWith,
  invertEditCommands,
  isInShape,
  keyframeValuesAt,
  parseFilmComposition,
  planTransition,
  rationalTimeToSeconds,
  shapeWith,
  transitionAt,
  transitionFilm,
  validateAndCompileEditBatch,
} from './index.js';

const FPS = 30;
const timebase = { rateNumerator: FPS, rateDenominator: 1 };
const stage = { width: 1280, height: 720 };
const f = (frames: number) => createRationalTime(frames, FPS, 1);
const sizes = { wide: [1280, 720], tall: [720, 1280] } as const;
const metadata: ProjectMetadata = {
  schemaVersion: 1,
  projectId: 'p',
  name: 'Test',
  defaultTimebase: timebase,
  activeRevision: 'rev',
  locks: [],
  assets: Object.entries(sizes).map(([name, [width, height]]) => ({
    assetId: name,
    aliasPath: `assets/originals/${name}.mp4`,
    locator: `/media/${name}.mp4`,
    sha256: 'a'.repeat(64),
    duration: f(20 * FPS),
    codec: 'h264',
    ...{ width, height, readOnly: true as const },
  })),
};
type Source = keyof typeof sizes;
const video = (id: string, source: Source, at: number, framing?: Partial<ClipFraming>) =>
  `<video id="${id}" src="assets/originals/${source}.mp4#t=5,9" at="${String(at)}"${
    framing
      ? ` data-kator-framing="${JSON.stringify({ mode: 'fit', zoom: 1, x: 0, y: 0, ...framing }).replaceAll('"', '&quot;')}"`
      : ''
  }></video>`;
const film = (...tracks: readonly string[]) =>
  `<!doctype html><html><head><meta name="viewport" content="width=1280, height=720"></head><body>
${tracks.map((clips, i) => `<section id="v${String(i + 1)}">${clips}</section>`).join('\n')}</body></html>`;
const parse = (html: string) => parseFilmComposition(html, timebase);
const run = (html: string, commands: readonly EditCommand[]) =>
  validateAndCompileEditBatch({
    html,
    metadata,
    currentRevision: 'rev',
    request: {
      ...{ projectId: 'p', baseRevision: 'rev', requestId: 'r' },
      ...{ actor: 'agent' as const, commands },
    },
  }).nextHtml;
const set = (clipId: string, transition: ClipTransition | null): EditCommand => ({
  kind: 'setTransition',
  clipId,
  transition,
});
const at = (html: string, clipId: string) =>
  transitionAt(transitionFilm(parse(html), metadata), clipId)?.transition;

/** What is seen at a stage point of a frame: which clip, and where in its picture. */
function seen(html: string, frame: number, point: { readonly x: number; readonly y: number }) {
  for (const track of [...parse(html).tracks].reverse()) {
    for (const clip of track.clips) {
      const start = Math.round(rationalTimeToSeconds(clip.at) * FPS);
      const length = Math.round(rationalTimeToSeconds(clipTimelineDuration(clip)) * FPS);
      if (frame < start || frame >= start + length) continue;
      const sourceMs =
        rationalTimeToSeconds(clip.sourceIn) * 1000 +
        ((frame - start) * 1000 * clipSpeed(clip)) / FPS;
      const values = keyframeValuesAt(clipKeyframes(clip), sourceMs);
      const framing = framingWith(clipFraming(clip), values);
      const source = clip.sourcePath.includes('tall') ? sizes.tall : sizes.wide;
      const rect = framingRect(framing, { width: source[0], height: source[1] }, stage, true);
      const turn = (-(framing.angle ?? 0) * Math.PI) / 180;
      const dx = point.x - rect.x - rect.width / 2;
      const dy = point.y - rect.y - rect.height / 2;
      const inside = {
        x: dx * Math.cos(turn) - dy * Math.sin(turn) + rect.width / 2,
        y: dx * Math.sin(turn) + dy * Math.cos(turn) + rect.height / 2,
      };
      if (inside.x < 0 || inside.y < 0 || inside.x > rect.width || inside.y > rect.height) continue;
      const shape = clipShape(clip);
      if (shape && !isInShape(shapeWith(shape, values), rect, inside)) continue;
      const gain = fadeGainAt(clipFades(clip), frame / FPS - start / FPS, length / FPS);
      if (gain < 0.5) continue;
      const middle = {
        x: (rect.x + rect.width / 2) / stage.width,
        y: (rect.y + rect.height / 2) / stage.height,
      };
      return { id: clip.id, middle, width: rect.width };
    }
  }
  return null;
}

const LENGTH = 30;
const CUT = 120;
const POINTS = [0.03, 0.2, 0.4, 0.6, 0.8, 0.97].flatMap((x) =>
  [0.03, 0.25, 0.5, 0.75, 0.97].map((y) => ({ x: x * stage.width, y: y * stage.height })),
);
const smooth = (u: number) => (u < 0.5 ? 4 * u ** 3 : 1 - 4 * (1 - u) ** 3);
const vector: Readonly<Record<TransitionSide, readonly [number, number]>> = {
  right: [1, 0],
  left: [-1, 0],
  bottom: [0, 1],
  top: [0, -1],
};
/** Where in a sided transition the second picture already is. */
const reached = (from: TransitionSide, part: number, point: { x: number; y: number }) => {
  const [x, y] = [point.x / stage.width, point.y / stage.height];
  return { right: x > 1 - part, left: x < part, bottom: y > 1 - part, top: y < part }[from];
};

const PICTURES: readonly {
  readonly looks: string;
  readonly source: Source;
  readonly framing?: Partial<ClipFraming>;
}[] = [
  { looks: 'fills the stage', source: 'wide' },
  { looks: 'sticks out of the stage', source: 'tall', framing: { mode: 'fill', y: 0.1 } },
  {
    looks: 'is turned and zoomed',
    source: 'wide',
    framing: { zoom: 1.8, angle: 10, x: 0.03 },
  },
];
const SIDED = (['slide', 'push', 'wipe'] as const).flatMap((type) =>
  (['right', 'left', 'bottom', 'top'] as const).map((from) => ({ type, from })),
);
const at4 = (upperFirst: boolean, source: Source, framing?: Partial<ClipFraming>) => {
  const [a, b] = [video('a', source, 0, framing), video('b', source, 4, framing)];
  // The second clip on the same track goes above the first; on a lower one it stays there.
  return upperFirst ? film(b, a) : film(a + b);
};

describe.each(PICTURES)('a picture that $looks', ({ source, framing }) => {
  describe.each([
    ['above', false],
    ['below', true],
  ] as const)('coming in %s the first', (_where, below) => {
    it.each(SIDED)('$type from the $from', ({ type, from }) => {
      const html = run(at4(below, source, framing), [set('b', { type, from, durationMs: 1000 })]);
      expect(at(html, 'b')).toEqual({ type, from, durationMs: 1000 });
      expect(parse(html).tracks).toHaveLength(2);
      const rest = seen(html, 10, POINTS[12]!)!.middle;
      for (const frame of [0, 8, 13, 17, 22, 29]) {
        const part = smooth(frame / LENGTH);
        for (const point of POINTS) {
          const now = seen(html, CUT + frame, point);
          const second = reached(from, part, point);
          const where = `frame ${String(frame)} at ${JSON.stringify(point)}`;
          expect(now?.id, where).toBe(second ? 'b' : 'a');
          const [x, y] = vector[from];
          const by =
            type === 'wipe' || (type === 'slide' && !second) ? 0 : second ? 1 - part : -part;
          expect(now!.middle.x - rest.x, where).toBeCloseTo(x * by, 1);
          expect(now!.middle.y - rest.y, where).toBeCloseTo(y * by, 1);
        }
      }
      // Before and after it, each picture is whole and at rest.
      for (const point of POINTS) {
        expect(seen(html, CUT - 1, point)).toMatchObject({ id: 'a', middle: rest });
        expect(seen(html, CUT + LENGTH, point)).toMatchObject({ id: 'b', middle: rest });
      }
    });

    it('opens a circle from the middle of the stage', () => {
      const html = run(at4(below, source, framing), [
        set('b', { type: 'circle', durationMs: 1000 }),
      ]);
      expect(at(html, 'b')).toEqual({ type: 'circle', durationMs: 1000 });
      const radius = (Math.hypot(stage.width, stage.height) * 1.01) / 2;
      for (const frame of [0, 9, 13, 17, 22, 29]) {
        for (const point of POINTS) {
          const away = Math.hypot(point.x - stage.width / 2, point.y - stage.height / 2);
          const second = away < smooth(frame / LENGTH) * radius;
          expect(seen(html, CUT + frame, point)?.id).toBe(second ? 'b' : 'a');
        }
      }
      for (const point of POINTS) {
        expect(seen(html, CUT - 1, point)?.id).toBe('a');
        expect(seen(html, CUT + LENGTH, point)?.id).toBe('b');
      }
    });

    it('grows and fades the first picture into it', () => {
      const html = run(at4(below, source, framing), [set('b', { type: 'zoom', durationMs: 1000 })]);
      expect(at(html, 'b')).toEqual({ type: 'zoom', durationMs: 1000 });
      const middle = POINTS[12]!;
      const [rest, grown] = [seen(html, 10, middle)!, seen(html, CUT + 13, middle)!];
      expect(grown.id).toBe('a');
      expect(grown.width / rest.width).toBeCloseTo(1 + 0.6 * (13 / LENGTH) ** 3, 2);
      expect(seen(html, CUT + 17, middle)).toMatchObject({ id: 'b', width: rest.width });
    });
  });
});

const TYPES: readonly ClipTransition[] = [
  ...(['dissolve', 'fade_black', 'circle', 'zoom'] as const).map((type) => ({
    type,
    durationMs: 800,
  })),
  ...(['slide', 'push', 'wipe'] as const).map((type) => ({
    ...{ type, durationMs: 800, from: 'left' as const },
  })),
];

describe('changing between kinds', () => {
  const BARE = film(video('a', 'tall', 0, { mode: 'fill' }) + video('b', 'wide', 4));
  it.each(TYPES)('$type gives way to every other kind, and to a plain cut', (first) => {
    const html = run(BARE, [set('b', first)]);
    for (const next of TYPES) {
      if (next.type === first.type) continue;
      const changed = run(html, [set('b', next)]);
      expect(at(changed, 'b')).toEqual(next);
    }
    const plain = parse(run(html, [set('b', null)]));
    for (const clip of plain.tracks.flatMap((track) => track.clips)) {
      expect(clipShape(clip)).toBeNull();
      expect(clipKeyframes(clip)).toEqual([]);
      expect(clipFades(clip)).toBeNull();
      expect(rationalTimeToSeconds(clipTimelineDuration(clip))).toBeCloseTo(4, 3);
    }
  });

  it('changes the length and the side of the one that is there', () => {
    let html = run(BARE, [set('b', { type: 'wipe', durationMs: 500 })]);
    expect(at(html, 'b')).toEqual({ type: 'wipe', durationMs: 500, from: 'right' });
    html = run(html, [set('b', { type: 'wipe', durationMs: 1500, from: 'top' })]);
    expect(at(html, 'b')).toEqual({ type: 'wipe', durationMs: 1500, from: 'top' });
    // Two for the mask, one more for where it starts, and one for the sound.
    expect(clipKeyframes(parse(html).tracks[1]!.clips[0]!)).toHaveLength(4);
  });

  it('is undone exactly, from the commands the editor sends', () => {
    for (const transition of TYPES) {
      const before = parse(BARE);
      const plan = planTransition(transitionFilm(before, metadata), 'b', transition);
      if (!plan.ok) throw new Error(plan.reason);
      const inverse = invertEditCommands(before, plan.commands);
      expect(inverse, transition.type).not.toBeNull();
      const undone = parse(run(run(BARE, plan.commands), inverse!));
      expect(undone.tracks.flatMap((track) => track.clips)).toEqual(
        before.tracks.flatMap((track) => track.clips),
      );
    }
  });
});

describe('several transitions in a row', () => {
  const row = (count: number) =>
    film(Array.from({ length: count }, (_, i) => video(`c${String(i)}`, 'wide', i * 4)).join(''));
  const chain = (type: TransitionType, from?: TransitionSide) => {
    const one = { type, durationMs: 1000, ...(from ? { from } : {}) };
    const html = run(
      row(5),
      [1, 2, 3, 4].map((i) => set(`c${String(i)}`, one)),
    );
    for (const i of [1, 2, 3, 4]) expect(at(html, `c${String(i)}`), `c${String(i)}`).toEqual(one);
    return parse(html).tracks.length;
  };

  it('use two tracks, also where one mask serves both ends of a clip', () => {
    expect(chain('slide', 'right')).toBe(2);
    expect(chain('push', 'left')).toBe(2);
    expect(chain('wipe', 'top')).toBe(2);
    expect(chain('zoom')).toBe(2);
  });

  it('take another track where a clip would need two masks', () => {
    expect(chain('circle')).toBeGreaterThan(2);
  });

  it('keeps the one at the other end when one is removed', () => {
    const wipe = { type: 'wipe' as const, durationMs: 1000, from: 'right' as const };
    let html = run(row(3), [set('c1', wipe), set('c2', wipe)]);
    html = run(html, [set('c1', null)]);
    expect(at(html, 'c1')).toBeNull();
    expect(at(html, 'c2')).toEqual(wipe);
    html = run(html, [set('c2', null)]);
    const clips = parse(html).tracks.flatMap((track) => track.clips);
    expect(clips.map((clip) => clipShape(clip))).toEqual([null, null, null]);
  });
});

describe('clips with settings of their own', () => {
  const two = film(video('a', 'wide', 0) + video('b', 'wide', 4));

  it('keep a movement that starts after the transition', () => {
    const zoom = [
      { atMs: 1500, zoom: 1.2, x: 0.1 },
      { atMs: 3000, zoom: 2, x: 0 },
    ];
    const moving = run(two, [
      { kind: 'setKeyframes', clipId: 'b', keyframes: zoom, fromClipStart: true },
    ]);
    const html = run(moving, [set('b', { type: 'slide', durationMs: 500 })]);
    expect(seen(html, CUT + 15, POINTS[12]!)!.middle.x).toBeCloseTo(0.6, 3);
    expect(at(html, 'b')).toMatchObject({ type: 'slide' });
    const back = run(html, [set('b', null)]);
    const clip = parse(back)
      .tracks.flatMap((track) => track.clips)
      .find(({ id }) => id === 'b')!;
    expect(clipKeyframes(clip)).toHaveLength(2);
  });

  it('refuse a transition that would fight with their movement or mask', () => {
    const refusal = (commands: readonly EditCommand[], type: TransitionType) => {
      try {
        run(two, [...commands, set('b', { type, durationMs: 500 })]);
      } catch (error) {
        return (error as Error).message;
      }
      return 'done';
    };
    const moves: EditCommand = {
      ...{ kind: 'setKeyframes', clipId: 'b', fromClipStart: true },
      keyframes: [
        { atMs: 0, x: 0 },
        { atMs: 3000, x: 0.2 },
      ],
    };
    const masked: EditCommand = {
      ...{ kind: 'setShape', clipId: 'b' },
      shape: { kind: 'ellipse', x: 0.5, y: 0.5, width: 0.4 },
    };
    expect(refusal([moves], 'slide')).toMatch(/keyframes at this cut/);
    expect(refusal([moves], 'wipe')).toBe('done');
    expect(refusal([masked], 'wipe')).toMatch(/already has a mask/);
    expect(refusal([masked], 'circle')).toMatch(/already has a mask/);
    expect(refusal([masked], 'slide')).toBe('done');
  });

  it('takes a side only for what comes from one', () => {
    expect(() => run(two, [set('b', { type: 'circle', durationMs: 500, from: 'left' })])).toThrow(
      /has no "from"/,
    );
  });
});
