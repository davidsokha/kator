import type { ClipFraming, ProjectMetadata, SafeScalar } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import {
  closeSlips,
  createRationalTime,
  DEFAULT_CAPTION_STYLE,
  lintEdit,
  parseFilmComposition,
  rationalTimeToSeconds,
} from './index.js';

const asset = (assetId: string, width: number, height: number) => ({
  assetId,
  aliasPath: `assets/originals/${assetId}.mp4`,
  locator: `/readonly/${assetId}.mp4`,
  sha256: 'a'.repeat(64),
  duration: createRationalTime('900', 30, 1),
  codec: 'h264',
  width,
  height,
  readOnly: true as const,
});
const META: ProjectMetadata = {
  schemaVersion: 1,
  projectId: 'proj-lint',
  name: 'Lint',
  defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
  activeRevision: 'rev-1',
  locks: [],
  assets: [asset('wide', 1920, 1080), asset('tall', 1080, 1920)],
};

const clip = (id: string, at: number, seconds: number, extra = '', media = 'wide') =>
  `<video id="${id}" src="assets/originals/${media}.mp4#t=0,${String(seconds)}" at="${String(at)}"${extra}></video>`;
const framed = (framing: ClipFraming) =>
  ` data-kator-framing="${JSON.stringify(framing).replaceAll('"', '&quot;')}"`;
const film = (v1: string, rest = '') =>
  parseFilmComposition(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body><section id="v1">${v1}</section>${rest}</body></html>`,
    META.defaultTimebase,
  );
const lint = (before: ReturnType<typeof film>, after: ReturnType<typeof film>) =>
  lintEdit(before, after, META).map(({ code, clipId, severity }) => ({ code, clipId, severity }));

describe('gaps an edit leaves', () => {
  const before = film(clip('a', 0, 4) + clip('b', 4, 4) + clip('c', 9, 2));

  it('names a new gap and not the one that was there', () => {
    expect(lint(before, before)).toEqual([]);
    expect(lint(before, film(clip('a', 0, 3) + clip('b', 4, 4) + clip('c', 9, 2)))).toEqual([
      { code: 'TIMELINE_GAP', clipId: 'b', severity: 'warning' },
    ]);
  });

  it('accepts a known gap that moved along with a shorter clip', () => {
    expect(lint(before, film(clip('a', 0, 3) + clip('b', 3, 4) + clip('c', 8, 2)))).toEqual([]);
  });

  it('names an empty start, and a gap that got longer', () => {
    const whole = film(clip('a', 0, 4) + clip('b', 4, 4));
    expect(lint(whole, film(clip('b', 4, 4)))).toMatchObject([{ clipId: 'b' }]);
    expect(lint(before, film(clip('a', 0, 4) + clip('b', 4, 4) + clip('c', 12, 2)))).toMatchObject([
      { code: 'TIMELINE_GAP', clipId: 'c' },
    ]);
  });

  const title = (id: string, at: number, seconds: number, template = 'free_text') =>
    `<iframe id="${id}" src="shots/${id}.html#t=0,${String(seconds)}" at="${String(at)}" data-kator-template="${template}"></iframe>`;
  const over = (...clips: string[]) => `<section id="t1">${clips.join('')}</section>`;

  it('names a hole in the footage behind a title, but not one a shape fills', () => {
    const whole = film(clip('a', 0, 4) + clip('b', 4, 4));
    const hole = clip('a', 0, 3) + clip('b', 4, 4);
    const [found] = lintEdit(whole, film(hole, over(title('t', 2, 3))), META);
    expect(found).toMatchObject({ code: 'TIMELINE_GAP', clipId: 'b' });
    expect(found?.message).toContain('Only text on black');
    expect(lint(whole, film(hole, over(title('s', 3, 1, 'shape'))))).toEqual([]);
    // One warning when the title fills only a part of it.
    expect(lint(whole, film(hole, over(title('t', 3.5, 1))))).toHaveLength(1);
  });

  it('leaves titles before and after the footage alone, and a film of titles', () => {
    const whole = film(clip('a', 2, 4), over(title('t', 0, 2)));
    expect(lint(film(''), whole)).toEqual([]);
    expect(lint(film(''), film(clip('a', 0, 4), over(title('t', 4, 3))))).toEqual([]);
    expect(lint(film(''), film('', over(title('t', 0, 2), title('u', 2, 2))))).toEqual([]);
  });

  it('names a single empty frame, but not a cut between two frames', () => {
    const whole = film(clip('a', 0, 4) + clip('b', 4, 4));
    expect(lint(whole, film(clip('a', 0, 119 / 30) + clip('b', 4, 4)))).toHaveLength(1);
    expect(lint(whole, film(clip('a', 0, 3.99) + clip('b', 4, 4)))).toEqual([]);
  });

  it('closes a gap of a frame or two with the clip before it, when its source goes on', () => {
    const whole = film(clip('a', 0, 4) + clip('b', 4, 4));
    const trims = (html: string) => closeSlips(whole, film(html), META);
    const [trim] = trims(clip('a', 0, 119 / 30) + clip('b', 4, 4));
    expect(trim).toMatchObject({ kind: 'trim', clipId: 'a' });
    expect(trim?.kind === 'trim' && rationalTimeToSeconds(trim.sourceOut)).toBeCloseTo(4, 3);
    expect(trims(clip('a', 0, 3.8) + clip('b', 4, 4))).toEqual([]);
    expect(trims(clip('a', 0, 30) + clip('b', 30 + 1 / 30, 4))).toEqual([]);
    expect(closeSlips(film(clip('a', 0, 119 / 30) + clip('b', 4, 4)), whole, META)).toEqual([]);
  });

  it('counts every visible picture track, but not hidden tracks, sound or the end', () => {
    const whole = film(clip('a', 0, 4) + clip('b', 4, 4));
    const short = clip('a', 0, 3) + clip('b', 4, 4);
    const over = clip('o', 2, 3);
    expect(lint(whole, film(short, `<section id="v2">${over}</section>`))).toEqual([]);
    expect(lint(whole, film(short, `<section id="v2" hidden>${over}</section>`))).toHaveLength(1);
    const sound = '<audio id="s" src="assets/originals/wide.mp4#t=0,20" at="0"></audio>';
    expect(lint(whole, film(short, `<section id="a1">${sound}</section>`))).toHaveLength(1);
    expect(lint(whole, film(clip('a', 0, 4), `<section id="a1">${sound}</section>`))).toEqual([]);
  });
});

describe('pictures that should fill the frame', () => {
  const plain = film(clip('a', 0, 4));
  const fill = (part: Partial<ClipFraming> = {}): ClipFraming => ({
    mode: 'fill',
    zoom: 1,
    x: 0,
    y: 0,
    ...part,
  });

  it('names one that is pushed or zoomed away from an edge', () => {
    expect(lint(plain, film(clip('a', 0, 4, framed(fill()))))).toEqual([]);
    expect(lint(plain, film(clip('a', 0, 4, framed(fill({ zoom: 1.5, x: 0.2 })))))).toEqual([]);
    for (const framing of [fill({ x: 0.1 }), fill({ zoom: 0.8 })]) {
      expect(lint(plain, film(clip('a', 0, 4, framed(framing))))).toEqual([
        { code: 'FRAME_NOT_FILLED', clipId: 'a', severity: 'warning' },
      ]);
    }
    // A tall picture has room to move up and down, not sideways.
    expect(lint(plain, film(clip('a', 0, 4, framed(fill({ y: 0.3 })), 'tall')))).toEqual([]);
  });

  it('leaves layouts alone', () => {
    const alone = (framing: ClipFraming) => lint(plain, film(clip('a', 0, 4, framed(framing))));
    expect(alone({ mode: 'fit', zoom: 0.5, x: 0, y: 0 })).toEqual([]);
    expect(alone(fill({ zoom: 0.3, x: 0.3, y: 0.3 }))).toEqual([]);
    const half = (x: number) => framed(fill({ x }));
    expect(
      lint(
        plain,
        film(
          clip('a', 0, 4, half(-0.5)),
          `<section id="v2">${clip('b', 0, 4, half(0.5))}</section>`,
        ),
      ),
    ).toEqual([]);
  });

  it('does not repeat what was already so, also after a cut', () => {
    const off = framed(fill({ x: 0.1 }));
    const before = film(clip('a', 0, 4, off));
    expect(lint(before, film(clip('a', 0, 2, off) + clip('a2', 2, 2, off)))).toEqual([]);
  });
});

describe('blended clips with nothing below them', () => {
  const blend = (mode: string) => ` data-kator-blend="${mode}"`;
  const plain = film(clip('a', 0, 4));
  const messages = (after: ReturnType<typeof film>, before = plain) =>
    lintEdit(before, after, META)
      .filter(({ code }) => code === 'BLENDS_WITH_NOTHING')
      .map(({ clipId, message }) => `${String(clipId)}: ${message}`);
  const over = (extra: string, at = 0, seconds = 4, id = 'o') =>
    film(clip('a', 0, 4), `<section id="v2">${clip(id, at, seconds, extra)}</section>`);

  it('are named, with what comes of it', () => {
    expect(messages(film(clip('a', 0, 4, blend('screen'))))).toEqual([
      'a: The clip at 0.00s blends (screen) with what lies below it, but nothing does, so it looks as if it did not blend',
    ]);
    expect(messages(film(clip('a', 0, 4, blend('multiply'))))[0]).toMatch(/so it is black$/);
    expect(messages(over(blend('multiply'), 4, 2))[0]).toMatch(/nothing does, so it is black$/);
  });

  it('are named for a part of their time only where they turn black', () => {
    expect(messages(over(blend('darken')))).toEqual([]);
    expect(messages(over(blend('darken'), 1, 5))).toEqual([
      'o: The clip at 1.00s blends (darken) with what lies below it and is black for 2.00s from 4.00s, where nothing does',
    ]);
    expect(messages(over(blend('screen'), 1, 5))).toEqual([]);
  });

  it('do not count what is hidden, or lies above them', () => {
    const below = (attrs: string) =>
      film(
        clip('a', 0, 4, blend('screen')),
        `<section id="v2"${attrs}>${clip('b', 0, 4)}</section>`,
      );
    expect(messages(below(''))).toHaveLength(1);
    const hidden = parseFilmComposition(
      `<!doctype html><html><body><section id="v1" hidden>${clip('a', 0, 4)}</section><section id="v2">${clip('b', 0, 4, blend('screen'))}</section></body></html>`,
      META.defaultTimebase,
    );
    expect(messages(hidden)).toHaveLength(1);
  });

  it('are not named again, also after a cut', () => {
    const before = film(clip('a', 0, 4, blend('multiply')));
    const cut = film(clip('a', 0, 2, blend('multiply')) + clip('a2', 2, 2, blend('multiply')));
    expect(messages(cut, before)).toEqual([]);
  });
});

describe('speech an agent cannot hear', () => {
  const source = (letter: string) => `assets/originals/generated-${letter.repeat(64)}.wav`;
  const spoken: ProjectMetadata = {
    ...META,
    assets: [
      ...META.assets,
      ...['a', 'b', 'c'].map((letter) => ({
        ...asset(`speech-${letter}`, 0, 0),
        aliasPath: source(letter),
        duration: createRationalTime('60', 30, 1),
      })),
    ],
  };
  const say = (id: string, letter: string, at: number, from = 0, to = 2, extra = '') =>
    `<audio id="${id}" src="${source(letter)}#t=${String(from)},${String(to)}" at="${String(at)}"${extra}></audio>`;
  const voice = (first: string, second = '', attrs = '', track = 'voice') =>
    film(
      clip('v', 0, 9),
      `<section id="${track}"${attrs}>${first}</section><section id="voice-2">${second}</section>`,
    );
  const problems = (after: ReturnType<typeof film>, before = film(clip('v', 0, 9))) =>
    lintEdit(before, after, spoken).map(({ code, clipId, message }) => [code, clipId, message]);

  it('is named when it is cut off, but not when its pieces play all of it', () => {
    const cut = [
      ['SPEECH_CUT_OFF', 's', 'The speech at 1.00s does not play whole: 0.50s of it is cut off'],
    ];
    expect(problems(voice(say('s', 'a', 1, 0, 1.5)))).toEqual(cut);
    expect(problems(voice(say('s', 'a', 1, 0.5, 2)))).toEqual(cut);
    // The silence at its end may go.
    expect(problems(voice(say('s', 'a', 1, 0, 1.9)))).toEqual([]);
    expect(problems(voice(say('s', 'a', 1, 0, 1) + say('s2', 'a', 3, 1, 2)))).toEqual([]);
    const before = voice(say('s', 'a', 1, 0, 1.5));
    expect(problems(voice(say('s', 'a', 2, 0, 1.5)), before)).toEqual([]);
  });

  it('is named when it is heard over other speech', () => {
    expect(problems(voice(say('s', 'a', 1), say('t', 'b', 2)))).toEqual([
      ['SPEECH_OVERLAPS', 't', 'The speech at 2.00s starts 1.00s before the speech before it ends'],
    ]);
    expect(problems(voice(say('s', 'a', 1), say('t', 'b', 3)))).toEqual([]);
    expect(problems(voice(say('s', 'a', 1), say('t', 'b', 2), ' muted'))).toEqual([]);
    const silent = ' data-kator-volume="0"';
    expect(problems(voice(say('s', 'a', 1), say('t', 'b', 2, 0, 2, silent)))).toEqual([]);
    // The dub of a clip is one recording with the pauses of the film.
    expect(problems(voice(say('s', 'a', 1), say('t', 'b', 2), '', 'audio-dub-km'))).toEqual([]);
  });

  it('is named when a narration has no captions', () => {
    const lines = say('s', 'a', 0) + say('t', 'b', 3) + say('u', 'c', 6);
    const told = (sub = '', track = lines) =>
      film(clip('v', 0, 9), `<section id="voice">${track}</section>${sub}`);
    const captions = (attrs = '', cue = true) =>
      `<section id="sub" data-kator-caption-style="${JSON.stringify(DEFAULT_CAPTION_STYLE).replaceAll('"', '&quot;')}"${attrs}>${cue ? '<iframe id="c" src="kator:caption#t=0,2" at="0" data-kator-caption="Hello"></iframe>' : ''}</section>`;
    const named = (after: ReturnType<typeof film>, before?: ReturnType<typeof film>) =>
      problems(after, before).map(([code, clipId]) => [code, clipId]);
    const missing = [['NARRATION_WITHOUT_CAPTIONS', 's']];
    expect(named(told())).toEqual(missing);
    expect(named(told(captions(' hidden')))).toEqual(missing);
    expect(named(told(captions()))).toEqual([]);
    // Known before the edit, and only now because the captions went.
    expect(named(told(), told())).toEqual([]);
    expect(named(told(), told(captions()))).toEqual(missing);
    // Two lines, one of them in two pieces, are not a narration.
    const few = say('s', 'a', 0, 0, 1) + say('s2', 'a', 2, 1, 2) + say('t', 'b', 4);
    expect(named(told('', few))).toEqual([]);
  });
});

describe('title and caption quality checks', () => {
  const stageFilm = (width: number, height: number, body: string) =>
    parseFilmComposition(
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=${String(width)}, height=${String(height)}"></head><body>${body}</body></html>`,
      META.defaultTimebase,
    );

  const titleClip = (id: string, at: number, seconds: number) =>
    `<iframe id="${id}" src="assets/templates/${id}.html#t=0,${String(seconds)}" at="${String(at)}" data-kator-template="free_text"></iframe>`;

  const captionTrack = (cuesHtml: string, bottom = 14) =>
    `<section id="sub" data-kator-caption-style="${JSON.stringify({ ...DEFAULT_CAPTION_STYLE, bottom }).replaceAll('"', '&quot;')}">${cuesHtml}</section>`;

  const captionCue = (id: string, at: number, seconds: number, text: string) =>
    `<iframe id="${id}" src="kator:caption#t=0,${String(seconds)}" at="${String(at)}" data-kator-caption="${text}"></iframe>`;

  const codes = (
    before: ReturnType<typeof stageFilm>,
    after: ReturnType<typeof stageFilm>,
    propsAfter: Record<string, Record<string, SafeScalar>>,
    propsBefore: Record<string, Record<string, SafeScalar>> = {},
  ) =>
    lintEdit(before, after, META, {
      before: (c) => propsBefore[c.id],
      after: (c) => propsAfter[c.id],
    }).map(({ code, clipId }) => [code, clipId]);

  it('warns when a title and caption share the same vertical zone at the same time', () => {
    const before = stageFilm(
      1080,
      1920,
      `<section id="v1">${clip('v', 0, 5, '', 'tall')}</section>`,
    );
    const body =
      `<section id="v1">${clip('v', 0, 5, '', 'tall')}</section>` +
      `<section id="t1">${titleClip('t1', 0, 3)}</section>` +
      captionTrack(captionCue('c1', 0, 3, 'Spoken line here'), 14); // caption center y = 86%
    const after = stageFilm(1080, 1920, body);

    expect(
      codes(before, after, { t1: { text: 'Big headline', x: 50, y: 84, size: 6, font: 'sans' } }),
    ).toContainEqual(['TITLE_CAPTION_OVERLAP', 't1']);

    expect(
      codes(before, after, { t1: { text: 'Big headline', x: 50, y: 25, size: 6, font: 'sans' } }),
    ).not.toContainEqual(['TITLE_CAPTION_OVERLAP', 't1']);
  });

  it('warns when the headlines of three shots or more sit in one place', () => {
    const shots = [0, 5, 10, 15].map((at) => clip(`v${String(at)}`, at, 5, '', 'tall')).join('');
    const footage = `<section id="v1">${shots}</section>`;
    const before = stageFilm(1080, 1920, footage);
    const put = (...starts: number[]) =>
      stageFilm(
        1080,
        1920,
        `${footage}<section id="t1">${starts.map((at, n) => titleClip(`t${String(n)}`, at, 1)).join('')}</section>`,
      );
    const at = (...places: [x: number, y: number, size?: number][]) =>
      Object.fromEntries(
        places.map(([x, y, size = 15], n) => [
          `t${String(n)}`,
          { text: 'Words', x, y, size, font: 'sans' },
        ]),
      );
    const named = (
      after: ReturnType<typeof stageFilm>,
      props: ReturnType<typeof at>,
      old = before,
    ) => codes(old, after, props, props).filter(([code]) => code === 'TITLES_IN_ONE_PLACE');
    const all = put(1, 6, 11, 16);
    // The places of a real film, whose guide had asked for different ones.
    const corner = at([8, 15.8], [8, 16], [7.5, 15.2], [8, 16.3]);
    expect(named(all, corner)).toEqual([['TITLES_IN_ONE_PLACE', 't0']]);
    expect(named(all, corner, all)).toEqual([]);

    expect(named(all, at([8, 16], [8, 70], [8, 16], [50, 40]))).toEqual([]);
    expect(named(put(1, 6), at([8, 16], [8, 16]))).toEqual([]);
    // Labels may keep their place, and so may words that follow each other over one shot.
    expect(named(all, at([8, 82, 6], [8, 82, 6], [8, 82, 6], [8, 82, 6]))).toEqual([]);
    expect(named(put(0, 1, 2, 3), corner)).toEqual([]);
    // Two headlines and the only label of a real film, all top left.
    const three = put(1, 6, 11);
    expect(named(three, at([8, 21, 13.5], [8, 14, 4.6], [8, 21, 14]))).toEqual([
      ['TITLES_IN_ONE_PLACE', 't0'],
    ]);
    expect(named(three, at([8, 21, 13.5], [8, 82, 4.6], [8, 21, 14]))).toEqual([]);
    expect(named(three, at([8, 21, 13.5], [8, 14, 4.6], [60, 21, 14]))).toEqual([]);
  });

  it('warns when text is placed outside vertical 9:16 or horizontal 16:9 safe zones', () => {
    const beforeTall = stageFilm(
      1080,
      1920,
      `<section id="v1">${clip('v', 0, 5, '', 'tall')}</section>`,
    );
    const afterTall = stageFilm(
      1080,
      1920,
      `<section id="v1">${clip('v', 0, 5, '', 'tall')}</section>` +
        `<section id="t1">${titleClip('t1', 0, 3)}</section>`,
    );
    expect(
      codes(beforeTall, afterTall, { t1: { text: 'Bottom edge text', x: 50, y: 92, size: 6 } }),
    ).toContainEqual(['TEXT_OUTSIDE_SAFE_ZONE', 't1']);

    expect(
      codes(beforeTall, afterTall, { t1: { text: 'Safe middle text', x: 50, y: 35, size: 6 } }),
    ).not.toContainEqual(['TEXT_OUTSIDE_SAFE_ZONE', 't1']);

    const beforeWide = stageFilm(
      1920,
      1080,
      `<section id="v1">${clip('v', 0, 5, '', 'wide')}</section>`,
    );
    const afterWide = stageFilm(
      1920,
      1080,
      `<section id="v1">${clip('v', 0, 5, '', 'wide')}</section>` +
        `<section id="t1">${titleClip('t1', 0, 3)}</section>`,
    );
    expect(
      codes(beforeWide, afterWide, { t1: { text: 'Top edge text', x: 50, y: 3, size: 6 } }),
    ).toContainEqual(['TEXT_OUTSIDE_SAFE_ZONE', 't1']);
  });

  it('warns when a multi-word title is on screen too briefly to read', () => {
    const before = stageFilm(
      1920,
      1080,
      `<section id="v1">${clip('v', 0, 5, '', 'wide')}</section>`,
    );
    const tooFast = stageFilm(
      1920,
      1080,
      `<section id="v1">${clip('v', 0, 5, '', 'wide')}</section>` +
        `<section id="t1">${titleClip('t1', 0, 0.5)}</section>`,
    );
    expect(
      codes(before, tooFast, {
        t1: { text: 'Seven words that nobody can read fast', x: 50, y: 50, size: 6 },
      }),
    ).toContainEqual(['TITLE_TOO_BRIEF', 't1']);

    const readable = stageFilm(
      1920,
      1080,
      `<section id="v1">${clip('v', 0, 5, '', 'wide')}</section>` +
        `<section id="t1">${titleClip('t1', 0, 3.0)}</section>`,
    );
    expect(
      codes(before, readable, {
        t1: { text: 'Seven words that nobody can read fast', x: 50, y: 50, size: 6 },
      }),
    ).not.toContainEqual(['TITLE_TOO_BRIEF', 't1']);
  });

  it('warns when titles mix sans and serif font families', () => {
    const before = stageFilm(
      1920,
      1080,
      `<section id="v1">${clip('v', 0, 6, '', 'wide')}</section>`,
    );
    const after = stageFilm(
      1920,
      1080,
      `<section id="v1">${clip('v', 0, 6, '', 'wide')}</section>` +
        `<section id="t1">${titleClip('t1', 0, 2)}${titleClip('t2', 2, 2)}</section>`,
    );
    expect(
      codes(before, after, {
        t1: { text: 'One', x: 50, y: 50, size: 6, font: 'sans' },
        t2: { text: 'Two', x: 50, y: 50, size: 6, font: 'serif' },
      }),
    ).toContainEqual(['MIXED_FONT_FAMILIES', 't2']);

    expect(
      codes(before, after, {
        t1: { text: 'One', x: 50, y: 50, size: 6, font: 'sans' },
        t2: { text: 'Two', x: 50, y: 50, size: 6, font: 'sans' },
      }),
    ).not.toContainEqual(['MIXED_FONT_FAMILIES', 't2']);

    const mixed = (one: string, two: string) =>
      codes(before, after, {
        t1: { text: 'One', x: 50, y: 50, size: 6, font: one },
        t2: { text: 'Two', x: 50, y: 50, size: 6, font: two },
      }).some(([code]) => code === 'MIXED_FONT_FAMILIES');
    // A headline font goes with a text font, but not with the other headline font.
    expect(mixed('editorial', 'sans')).toBe(false);
    expect(mixed('sans', 'display')).toBe(false);
    expect(mixed('display', 'editorial')).toBe(true);
  });
});
