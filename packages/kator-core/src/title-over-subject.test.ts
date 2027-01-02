import { describe, expect, it } from 'vitest';
import { parseFilmComposition } from './film.js';
import { titlesOverSubjects, type SampledFootage } from './title-over-subject.js';

const WIDTH = 9;
const HEIGHT = 16;
const SECONDS = 4;
type Colour = readonly [number, number, number];
const TEAL: Colour = [80, 140, 110];
const CORAL: Colour = [82, 100, 180];

/** Footage of one colour, solid where `solid` says so. */
function footage(
  colour: Colour,
  solid?: (x: number, y: number, seconds: number) => boolean,
): SampledFootage {
  const size = WIDTH * HEIGHT * SECONDS * 4;
  const plane = (value: number) => new Uint8Array(size).fill(value);
  const alpha = Uint8Array.from({ length: size }, (_, i) => {
    const frame = Math.floor(i / (WIDTH * HEIGHT));
    const at = i % (WIDTH * HEIGHT);
    return solid?.(at % WIDTH, Math.floor(at / WIDTH), frame / 4) ? 255 : 0;
  });
  return {
    ...{ fps: 4, width: WIDTH, height: HEIGHT },
    planes: [plane(colour[0]), plane(colour[1]), plane(colour[2])],
    ...(solid ? { alpha } : {}),
  };
}

const clip = (id: string, src: string) =>
  `<video id="${id}" src="assets/originals/${src}.mp4#t=0,${String(SECONDS)}" data-at="0"></video>`;
const asset = (assetId: string) => ({
  ...{ assetId, aliasPath: `assets/originals/${assetId}.mp4`, width: 1080, height: 1920 },
});

function check(subject: SampledFootage, options: { ground?: Colour; seconds?: number } = {}) {
  const film = parseFilmComposition(
    `<!doctype html><html><head><meta name="viewport" content="width=1080, height=1920"></head><body>
<section id="v1">${clip('ground', 'ground')}</section>
<section id="v2">${clip('subject', 'subject')}</section>
</body></html>`,
    { rateNumerator: 30, rateDenominator: 1 },
  );
  const [v1, v2] = film.tracks;
  const [ground] = v1!.clips;
  const title = {
    ...ground!,
    ...{ id: 'title', tag: 'iframe' as const, sourcePath: 'shots/title.html' },
    attrs: { 'data-kator-template': 'free_text' },
    sourceOut: {
      ticks: String((options.seconds ?? 4) * 30),
      rateNumerator: 30,
      rateDenominator: 1,
    },
  };
  return titlesOverSubjects(
    { ...film, tracks: [v1!, v2!, { ...v2!, id: 't1', clips: [title] }] },
    { assets: [asset('ground'), asset('subject')] } as never,
    () => ({ text: 'Words that lie here', size: 8, align: 'center', x: 50, y: 50 }),
    (id) => (id === 'ground' ? footage(options.ground ?? TEAL) : subject),
  );
}

describe('a title over a subject', () => {
  it('is named when an edge runs through it, even in a colour as light as the background', () => {
    const arm = footage(CORAL, (x, y) => x === 4 && y < 12);
    expect(check(arm)).toMatchObject([{ clipId: 'title', clearY: 80 }]);
    expect(check(arm, { ground: CORAL })).toEqual([]);
  });

  it('is fine beside the subject, wholly on it, or when it passes quickly', () => {
    expect(check(footage(CORAL, (_x, y) => y > 12))).toEqual([]);
    expect(check(footage(CORAL, () => true))).toEqual([]);
    expect(check(footage(CORAL, (x, _y, seconds) => x === 4 && seconds < 0.25))).toEqual([]);
  });

  it('gives no height when none is free', () => {
    const [found] = check(footage(CORAL, (x) => x === 4));
    expect(found).toMatchObject({ clipId: 'title' });
    expect(found).not.toHaveProperty('clearY');
  });
});
