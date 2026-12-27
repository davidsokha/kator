import { describe, expect, it } from 'vitest';
import type { ClipTransition, EditCommand, ProjectMetadata } from '@kator/contracts';
import {
  buildProposalComparison,
  clipFades,
  clipKeyframes,
  clipTimelineDuration,
  createRationalTime,
  fadeGainAt,
  foldLinkedAudio,
  invertEditCommands,
  parseFilmComposition,
  planTransition,
  rationalTimeToSeconds,
  transitionAt,
  transitionFilm,
  validateAndCompileEditBatch,
} from './index.js';

const FPS = 30;
const timebase = { rateNumerator: FPS, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(frames, FPS, 1);
const asset = (name: string, seconds: number, codec = 'h264') => ({
  assetId: name,
  aliasPath: `assets/originals/${name}`,
  locator: `/media/${name}`,
  sha256: 'a'.repeat(64),
  duration: f(seconds * FPS),
  codec,
  width: 1280,
  height: 720,
  readOnly: true as const,
});
const metadata: ProjectMetadata = {
  schemaVersion: 1,
  projectId: 'p',
  name: 'Test',
  defaultTimebase: timebase,
  activeRevision: 'rev',
  locks: [],
  assets: [asset('one.mp4', 4), asset('long.mp4', 20), asset('photo.png', 1, 'png')],
};

const video = (id: string, src: string, at: number, from: number, to: number, more = '') =>
  `<video id="${id}" src="assets/originals/${src}#t=${String(from)},${String(to)}" at="${String(at)}" ${more}></video>`;
const audio = (id: string, src: string, at: number, from: number, to: number, more = '') =>
  `<audio id="${id}" src="assets/originals/${src}#t=${String(from)},${String(to)}" at="${String(at)}" ${more}></audio>`;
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
  meta = metadata,
) =>
  validateAndCompileEditBatch({
    html,
    metadata: meta,
    currentRevision: 'rev',
    request: { projectId: 'p', baseRevision: 'rev', requestId: 'r', actor, commands },
  });
const set = (clipId: string, transition: ClipTransition | null): EditCommand => ({
  kind: 'setTransition',
  clipId,
  transition,
});
const dissolve = (durationMs = 1000): ClipTransition => ({ type: 'dissolve', durationMs });
const black = (durationMs = 1000): ClipTransition => ({ type: 'fade_black', durationMs });

/** `id: track start-end`, in frames, with the fades. */
const spans = (html: string) =>
  Object.fromEntries(
    parse(html).tracks.flatMap((track) =>
      track.clips.map((clip) => {
        const start = Math.round(rationalTimeToSeconds(clip.at) * FPS);
        const end = start + Math.round(rationalTimeToSeconds(clipTimelineDuration(clip)) * FPS);
        const fades = clip.tag === 'iframe' ? null : clipFades(clip);
        return [
          clip.id,
          `${track.id} ${String(start)}-${String(end)}${fades ? ` fades ${String(fades.inMs)}/${String(fades.outMs)}` : ''}`,
        ];
      }),
    ),
  );
const at = (html: string, clipId: string) =>
  transitionAt(transitionFilm(parse(html), metadata), clipId);

/** Two clips that meet at 4 s; the first uses all of its source, the second starts at zero. */
const BARE = film({
  v1: `${video('a', 'one.mp4', 0, 0, 4)}${video('b', 'long.mp4', 4, 0, 4)}`,
});
/** The same with a second of footage after the first clip. */
const SPARE = film({
  v1: `${video('a', 'long.mp4', 0, 0, 4)}${video('b', 'long.mp4', 4, 10, 14)}`,
});

describe('a dissolve', () => {
  it('uses footage that was trimmed off, and moves nothing', () => {
    const { nextHtml, diff } = run(SPARE, [set('b', dissolve())], 'agent');
    expect(spans(nextHtml)).toEqual({ a: 'v1 0-150', b: 'v2 120-240 fades 1000/0' });
    expect(diff.deltaSeconds).toBe(0);
    expect(at(nextHtml, 'b')).toEqual({ beforeId: 'a', transition: dissolve(), maxMs: 2000 });
  });

  it('lays the clips over each other where there is none, and shortens the film by that', () => {
    const { nextHtml, diff } = run(BARE, [set('b', dissolve(500))]);
    expect(spans(nextHtml)).toEqual({ a: 'v1 0-120', b: 'v2 105-225 fades 500/0' });
    expect(diff.deltaSeconds).toBe(-0.5);
    const plan = planTransition(transitionFilm(parse(BARE), metadata), 'b', dissolve(500));
    expect(plan).toMatchObject({ ok: true, shorterMs: 500 });
  });

  it('takes from both sides of the cut before it moves anything', () => {
    const html = film({
      // Ten frames after the first clip and ten before the second.
      v1: `${video('a', 'one.mp4', 0, 0, 3.6666666)}${video('b', 'long.mp4', 3.6666666, 0.3333333, 4)}`,
    });
    const { nextHtml, diff } = run(html, [set('b', dissolve())]);
    expect(spans(nextHtml)).toEqual({ a: 'v1 0-120', b: 'v2 90-210 fades 1000/0' });
    expect(diff.deltaSeconds).toBeCloseTo(-10 / FPS, 2);
  });

  it('brings everything after the cut along and keeps what started before it', () => {
    const html = film({
      v1: `${video('a', 'one.mp4', 0, 0, 4, 'data-kator-link="k1" data-kator-audio="off"')}${video('b', 'long.mp4', 4, 0, 4, 'data-kator-link="k2" data-kator-audio="off"')}${video('c', 'long.mp4', 8, 0, 2)}`,
      // The sound of the second clip starts half a second early.
      a1: audio('sa', 'one.mp4', 0, 0, 4, 'data-kator-link="k1"'),
      a2: audio('sb', 'long.mp4', 3.5, 0, 4.5, 'data-kator-link="k2"'),
      a3: `${audio('music', 'long.mp4', 0, 0, 10)}`,
      a4: `${audio('hit', 'one.mp4', 2, 0, 2)}${audio('hit2', 'one.mp4', 4, 0, 1)}`,
    });
    const markers = [
      { markerId: 'm1', at: f(60), name: 'One' },
      { markerId: 'm2', at: f(240), name: 'Two' },
    ];
    const marked = run(html, [{ kind: 'setMarkers', markers }]).nextHtml;
    const { nextHtml } = run(marked, [set('b', dissolve(500))], 'agent');
    expect(spans(nextHtml)).toEqual({
      a: 'v1 0-120',
      b: 'v2 105-225 fades 500/0',
      c: 'v1 225-285',
      sa: 'a1 0-120 fades 0/500',
      // It was cut at another place on purpose, so it only moves.
      sb: 'a2 90-225',
      music: 'a3 0-300',
      // Ends where the next sound on its track now begins.
      hit: 'a4 60-105',
      hit2: 'a4 105-135',
    });
    expect(parse(nextHtml).markers!.map((m) => rationalTimeToSeconds(m.at))).toEqual([2, 7.5]);
  });

  it('ends a subtitle where the next one now begins, and refuses to swallow one', () => {
    const cues = (first: number) => ({
      kind: 'setCaptions' as const,
      trackId: 't-captions',
      style: { preset: 'outline' as const, size: 6, bottom: 20, color: 'FFFFFF' },
      cues: [
        { clipId: 'c1', startMs: first, endMs: 4000, text: 'One' },
        { clipId: 'c2', startMs: 4000, endMs: 5000, text: 'Two' },
      ],
    });
    const { document } = run(BARE, [cues(3000), set('b', dissolve(500))], 'agent');
    const captions = document.tracks.find((track) => track.id === 't-captions')!.clips;
    expect(
      captions.map((clip) => {
        const start = rationalTimeToSeconds(clip.at);
        return [start, start + rationalTimeToSeconds(clipTimelineDuration(clip))];
      }),
    ).toEqual([
      [3, 3.5],
      [3.5, 4.5],
    ]);
    expect(() => run(BARE, [cues(3550), set('b', dissolve(500))])).toThrow(/in the way/);
  });

  it('works with photos and other speeds, on whole frames', () => {
    const photo = `<img id="a" src="assets/originals/photo.png#t=0,3" at="0">`;
    const fast = 'data-kator-speed="1.3" data-kator-duration="3"';
    const html = film({ v1: `${photo}${video('b', 'long.mp4', 3, 2, 5.9, fast)}` });
    const { nextHtml, diff } = run(html, [set('b', dissolve(400))]);
    expect(spans(nextHtml)).toEqual({ a: 'v1 0-102', b: 'v2 90-180 fades 400/0' });
    expect(diff.deltaSeconds).toBe(0);

    const start = film({
      v1: `${video('a', 'one.mp4', 0, 0, 4)}${video('b', 'long.mp4', 4, 2, 5.9, fast)}`,
    });
    expect(spans(run(start, [set('b', dissolve(700))]).nextHtml)).toEqual({
      a: 'v1 0-120',
      b: 'v2 99-210 fades 700/0',
    });
  });
});

describe('sound across a transition', () => {
  const linked = (id: string, src: string, at: number, from: number, to: number) => {
    const link = `data-kator-link="k-${id}"`;
    return {
      picture: video(id, src, at, from, to, `${link} data-kator-audio="off"`),
      sound: audio(`s${id}`, src, at, from, to, link),
    };
  };
  const pairs = (...clips: readonly ReturnType<typeof linked>[]) => ({
    v1: clips.map(({ picture }) => picture).join(''),
    a1: clips.map(({ sound }) => sound).join(''),
  });
  const spare = pairs(linked('a', 'long.mp4', 0, 0, 4), linked('b', 'long.mp4', 4, 10, 14));
  /** Pictures whose sound still plays along with them as one clip. */
  const together = (html: string) => [...foldLinkedAudio(parse(html)).keys()].sort();

  it('overlaps linked sounds like their pictures, on two tracks, and fades them', () => {
    const { nextHtml } = run(film(spare), [set('b', dissolve())]);
    expect(spans(nextHtml)).toEqual({
      a: 'v1 0-150',
      b: 'v2 120-240 fades 1000/0',
      sa: 'a1 0-150 fades 0/1000',
      sb: 'a2 120-240 fades 1000/0',
    });
    expect(together(nextHtml)).toEqual(['a', 'b']);
  });

  it('does so when the clips move over each other, and past music', () => {
    const bare = pairs(linked('a', 'one.mp4', 0, 0, 4), linked('b', 'long.mp4', 4, 0, 4));
    const html = film({ ...bare, a2: audio('music', 'long.mp4', 0, 0, 10) });
    const { nextHtml } = run(html, [set('b', { type: 'push', durationMs: 500 })], 'agent');
    expect(spans(nextHtml)).toEqual({
      a: 'v1 0-120',
      b: 'v2 105-225',
      sa: 'a1 0-120 fades 0/500',
      sb: 'a3 105-225 fades 500/0',
      music: 'a2 0-300',
    });
    expect(together(nextHtml)).toEqual(['a', 'b']);
  });

  it('takes from the start of the second clip where only that has footage', () => {
    const clips = pairs(linked('a', 'one.mp4', 0, 0, 4), linked('b', 'long.mp4', 4, 10, 14));
    const { nextHtml } = run(film(clips), [set('b', dissolve(500))]);
    expect(spans(nextHtml)).toMatchObject({
      b: 'v2 105-240 fades 500/0',
      sb: 'a2 105-240 fades 500/0',
    });
    expect(together(nextHtml)).toEqual(['a', 'b']);
  });

  it('keeps to two sound tracks for any number of clips', () => {
    const clips = [0, 1, 2, 3, 4].map((i) => linked(`c${String(i)}`, 'long.mp4', i * 4, 5, 9));
    const { nextHtml } = run(
      film(pairs(...clips)),
      [1, 2, 3, 4].map((i) => set(`c${String(i)}`, dissolve(500))),
      'agent',
    );
    expect(
      parse(nextHtml)
        .tracks.map(({ id }) => id)
        .sort(),
    ).toEqual(['a1', 'a2', 'v1', 'v2']);
    expect(together(nextHtml)).toHaveLength(5);
  });

  it('follows a change of the transition, and is whole again without it', () => {
    let html = run(film(spare), [set('b', dissolve(1000))]).nextHtml;
    html = run(html, [set('b', { type: 'wipe', durationMs: 500 })]).nextHtml;
    expect(spans(html)).toMatchObject({ sa: 'a1 0-135 fades 0/500', sb: 'a2 120-240 fades 500/0' });
    html = run(html, [set('b', black(1000))]).nextHtml;
    expect(spans(html)).toMatchObject({ sa: 'a1 0-120 fades 0/500', sb: 'a2 120-240 fades 500/0' });
    html = run(html, [set('b', null)]).nextHtml;
    expect(spans(html)).toMatchObject({ sa: 'a1 0-120', sb: 'a2 120-240' });
    expect(together(html)).toEqual(['a', 'b']);
  });

  it("fades a clip's own sound with its volume where its picture does not fade", () => {
    const levels = (html: string) =>
      Object.fromEntries(
        parse(html).tracks.flatMap((track) =>
          track.clips.map((clip) => [
            clip.id,
            clipKeyframes(clip).flatMap((item) => (item.volume === undefined ? [] : [item.volume])),
          ]),
        ),
      );
    const louder: EditCommand = {
      ...{ kind: 'setClipAudio', clipId: 'b', volume: 60, duckOthers: null },
    };
    const slid = run(SPARE, [louder, set('b', { type: 'slide', durationMs: 500 })]).nextHtml;
    expect(levels(slid)).toEqual({ a: [100, 0], b: [0, 60] });
    // The upper picture of a dissolve takes its sound along.
    expect(levels(run(slid, [set('b', dissolve())]).nextHtml)).toEqual({ a: [100, 0], b: [] });
    expect(levels(run(slid, [set('b', null)]).nextHtml)).toEqual({ a: [], b: [] });
  });

  it('leaves locked sound and sound without room alone', () => {
    const locks = [{ clipId: 'sa', property: '*', lockedBy: 'human' }] as never;
    const { nextHtml } = run(film(spare), [set('b', dissolve())], 'agent', { ...metadata, locks });
    expect(spans(nextHtml)).toMatchObject({ sa: 'a1 0-120', b: 'v2 120-240 fades 1000/0' });
    const full = { ...spare, a1: `${spare.a1}${audio('hit', 'one.mp4', 8, 0, 1)}` };
    const beside = run(film(full), [set('b', dissolve())]).nextHtml;
    expect(spans(beside)).toMatchObject({ hit: 'a1 240-270', sb: 'a2 120-240 fades 1000/0' });
  });
});

describe('a chain of transitions', () => {
  it('uses two tracks for any number of clips, and leaves no dark frame', () => {
    const clips = ['a', 'b', 'c', 'd'].map((id, i) => video(id, 'long.mp4', i * 2, 6, 8));
    const html = film({ v1: clips.join('') });
    const { nextHtml } = run(
      html,
      ['b', 'c', 'd'].map((id) => set(id, dissolve(600))),
      'agent',
    );
    expect(spans(nextHtml)).toEqual({
      a: 'v1 0-78',
      b: 'v2 60-138 fades 600/600',
      c: 'v1 120-198',
      d: 'v2 180-240 fades 600/0',
    });
    for (const id of ['b', 'c', 'd']) {
      expect(at(nextHtml, id)?.transition).toEqual(dissolve(600));
    }
    // At each moment, what the stacked clips let through adds up to a full picture.
    const all = parse(nextHtml).tracks.flatMap((track) => track.clips);
    for (let frame = 0; frame < 240; frame += 1) {
      const clear = all.reduce((rest, clip) => {
        const local = frame / FPS - rationalTimeToSeconds(clip.at);
        const length = rationalTimeToSeconds(clipTimelineDuration(clip));
        const shown = local > -1e-6 && local < length - 1e-6;
        return rest * (shown ? 1 - fadeGainAt(clipFades(clip), local, length) : 1);
      }, 1);
      expect(clear, `frame ${String(frame)}`).toBeCloseTo(0);
    }
  });
});

describe('a transition in the review of an edit', () => {
  it('is named, before the settings it is made of', () => {
    const review = (html: string, transition: ClipTransition | null) =>
      buildProposalComparison({
        baseHtml: html,
        metadata,
        currentRevision: 'rev',
        proposal: {
          ...{ proposalId: 'prop', sessionId: 's', projectId: 'p', requestId: 'r' },
          ...{ baseRevision: 'rev', summary: 'x', commands: [set('b', transition)] },
        } as never,
      }).comparison.settingChanges.filter(({ setting }) => setting === 'transition');
    const slide = { type: 'slide', from: 'left', durationMs: 500 } as const;
    const change = (before: string, after: string) => [
      { clipId: 'b', setting: 'transition', before, after },
    ];
    expect(review(SPARE, slide)).toEqual(change('None', 'Slide from the left, 0.5 s'));
    const slid = run(SPARE, [set('b', slide)]).nextHtml;
    expect(review(slid, black(1000))).toEqual(
      change('Slide from the left, 0.5 s', 'Fade through black, 1 s'),
    );
    expect(review(slid, null)).toEqual(change('Slide from the left, 0.5 s', 'None'));
  });
});

describe('fade through black', () => {
  it('needs no footage and moves nothing', () => {
    const { nextHtml, diff } = run(BARE, [set('b', black())]);
    expect(spans(nextHtml)).toEqual({ a: 'v1 0-120 fades 0/500', b: 'v1 120-240 fades 500/0' });
    expect(diff.deltaSeconds).toBe(0);
    expect(at(nextHtml, 'b')?.transition).toEqual(black());
  });

  it('is refused where another picture would show instead', () => {
    const html = film({
      v1: video('under', 'long.mp4', 0, 0, 10),
      v2: `${video('a', 'one.mp4', 0, 0, 4)}${video('b', 'long.mp4', 4, 0, 4)}`,
    });
    expect(() => run(html, [set('b', black())])).toThrow(/would show instead of black/);
  });
});

describe('changing and removing a transition', () => {
  it('replaces the one that is there', () => {
    const first = run(SPARE, [set('b', dissolve())]).nextHtml;
    const longer = run(first, [set('b', dissolve(1500))]).nextHtml;
    expect(spans(longer)).toEqual({ a: 'v1 0-165', b: 'v2 120-240 fades 1500/0' });
    const dark = run(longer, [set('b', black())]).nextHtml;
    expect(spans(dark)).toEqual({ a: 'v1 0-120 fades 0/500', b: 'v2 120-240 fades 500/0' });
    const again = run(dark, [set('b', dissolve(400))]).nextHtml;
    expect(spans(again)).toEqual({ a: 'v1 0-132', b: 'v2 120-240 fades 400/0' });
    const none = run(again, [set('b', null)]).nextHtml;
    expect(spans(none)).toEqual({ a: 'v1 0-120', b: 'v2 120-240' });
    expect(at(none, 'b')?.transition).toBeNull();
  });

  it('keeps the fades at the other ends', () => {
    const html = run(SPARE, [
      { kind: 'setClipFades', clipId: 'a', fades: { inMs: 300, outMs: 0 } },
      { kind: 'setClipFades', clipId: 'b', fades: { inMs: 0, outMs: 200 } },
    ]).nextHtml;
    const both = run(html, [set('b', dissolve())]).nextHtml;
    expect(spans(both)).toEqual({
      a: 'v1 0-150 fades 300/0',
      b: 'v2 120-240 fades 1000/200',
    });
    expect(spans(run(both, [set('b', null)]).nextHtml)).toEqual({
      a: 'v1 0-120 fades 300/0',
      b: 'v2 120-240 fades 0/200',
    });
  });

  it('is undone exactly, from the commands the editor sends', () => {
    for (const [html, transition] of [
      [SPARE, dissolve()],
      [BARE, dissolve(500)],
      [BARE, black()],
    ] as const) {
      const plan = planTransition(transitionFilm(parse(html), metadata), 'b', transition);
      if (!plan.ok) throw new Error(plan.reason);
      const after = run(html, plan.commands).nextHtml;
      expect(after).toBe(run(html, [set('b', transition)]).nextHtml);
      const undone = run(after, invertEditCommands(parse(html), plan.commands)!).nextHtml;
      expect(spans(undone)).toEqual(spans(html));
      expect(parse(undone).tracks.map((track) => track.id)).toEqual(['v1']);
    }
  });
});

describe('what is refused', () => {
  const bad = (html: string, clipId: string, transition: unknown, why: RegExp, meta = metadata) =>
    expect(() => run(html, [set(clipId, transition as ClipTransition)], 'agent', meta)).toThrow(
      why,
    );

  it('says why', () => {
    bad(BARE, 'a', dissolve(), /No video, photo or group ends right where/);
    bad(BARE, 'nope', dissolve(), /between two videos, photos or groups/);
    bad(BARE, 'b', null, /no transition/);
    bad(BARE, 'b', dissolve(3000), /at most 2\.00 s/);
    bad(BARE, 'b', { type: 'spin', durationMs: 500 }, /must be one of dissolve, fade_black/);
    bad(BARE, 'b', { type: 'dissolve', durationMs: 0 }, /durationMs must be from 100/);
    bad(BARE, 'b', { type: 'dissolve' }, /durationMs/);
    const same = run(BARE, [set('b', black())]).nextHtml;
    bad(same, 'b', black(), /No change/);
  });

  it('respects locks, also of clips that would have to move', () => {
    const lock = (clipId: string, property: string) => ({
      ...metadata,
      locks: [{ clipId, property }],
    });
    bad(BARE, 'b', dissolve(), /locked/, lock('a', '*'));
    const html = film({
      v1: `${video('a', 'one.mp4', 0, 0, 4)}${video('b', 'long.mp4', 4, 0, 4)}${video('c', 'one.mp4', 8, 0, 4)}`,
    });
    bad(html, 'b', dissolve(), /"c" is locked against moving/, lock('c', 'move'));
    // With spare footage nothing has to move.
    expect(() => run(SPARE, [set('b', dissolve())], 'agent', lock('c', 'move'))).not.toThrow();
  });

  it('never lays one picture over another on the same track', () => {
    const html = film({
      v1: video('wide', 'long.mp4', 0, 0, 5) + video('next', 'long.mp4', 5, 0, 2),
      v2: `${video('a', 'one.mp4', 0, 0, 4)}${video('b', 'one.mp4', 4, 0, 4)}`,
    });
    bad(html, 'b', dissolve(500), /"wide" on track "v1" is in the way/);
  });
});
