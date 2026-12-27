import { describe, expect, it } from 'vitest';
import type { ClipLook, EditCommand, ProjectMetadata } from '@kator/contracts';
import {
  DEFAULT_LOOK,
  clipBlend,
  clipFades,
  clipLook,
  clipVolume,
  createRationalTime,
  fadeGainAt,
  invertEditCommands,
  parseFilmComposition,
  validateAndCompileEditBatch,
} from './index.js';

const timebase = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(frames, 30, 1);
const FILM = `<!doctype html><html><head><meta name="viewport" content="width=1280, height=720"></head><body>
<section id="v1"><video id="v" src="assets/originals/talk.mp4#t=0,4" at="0"></video></section>
<section id="a1"><audio id="a" src="assets/originals/talk.mp4#t=0,4" at="0"></audio></section>
</body></html>`;
const metadata = {
  schemaVersion: 1,
  projectId: 'p',
  name: 'Test',
  defaultTimebase: timebase,
  activeRevision: 'rev',
  locks: [],
  assets: [
    {
      assetId: 'asset-01',
      aliasPath: 'assets/originals/talk.mp4',
      locator: '/media/talk.mp4',
      sha256: 'a'.repeat(64),
      duration: f(300),
      codec: 'h264',
      width: 1280,
      height: 720,
      readOnly: true,
    },
  ],
} as unknown as ProjectMetadata;

const doc = (html: string) => parseFilmComposition(html, timebase);
const run = (html: string, ...commands: EditCommand[]) =>
  validateAndCompileEditBatch({
    html,
    metadata,
    currentRevision: 'rev',
    request: { projectId: 'p', baseRevision: 'rev', requestId: 'r', actor: 'human', commands },
  }).nextHtml;
const clip = (html: string, id: string) =>
  doc(html)
    .tracks.flatMap((track) => track.clips)
    .find((item) => item.id === id)!;

const look: ClipLook = { ...DEFAULT_LOOK, rotate: 90, opacity: 60, contrast: 20 };
const setLook: EditCommand = { kind: 'setClipLook', clipId: 'v', look };
const setFades = (clipId: string, inMs: number, outMs: number): EditCommand => ({
  kind: 'setClipFades',
  clipId,
  fades: { inMs, outMs },
});
const setVolume = (volume: number): EditCommand => ({
  kind: 'setClipAudio',
  clipId: 'a',
  volume,
  duckOthers: null,
});
const split: EditCommand = { kind: 'split', clipId: 'v', at: f(60), newClipId: 'v-2' };

describe('look and fades', () => {
  it('are stored, and removed again when they change nothing', () => {
    const changed = run(FILM, setLook, setFades('v', 500, 0), setFades('a', 0, 250));
    expect(clipLook(clip(changed, 'v'))).toEqual(look);
    expect(clipFades(clip(changed, 'v'))).toEqual({ inMs: 500, outMs: 0 });
    expect(clipFades(clip(changed, 'a'))).toEqual({ inMs: 0, outMs: 250 });
    const reset = run(
      changed,
      { ...setLook, look: DEFAULT_LOOK },
      setFades('v', 0, 0),
      setFades('a', 0, 0),
    );
    expect(reset).toBe(run(FILM, setLook, { ...setLook, look: null }));
  });

  it.each<[string, EditCommand]>([
    ['a turn between quarters', { ...setLook, look: { ...look, rotate: 45 as 90 } }],
    ['opacity above 100', { ...setLook, look: { ...look, opacity: 101 } }],
    ['an unknown setting', { ...setLook, look: { ...look, blur: 1 } as ClipLook }],
    ['a look on sound', { ...setLook, clipId: 'a' }],
    ['a fade over ten seconds', setFades('v', 10_001, 0)],
    ['a negative fade', setFades('v', 0, -1)],
    ['more than twice the volume', setVolume(201)],
  ])('refuse %s', (_name, command) => {
    expect(() => run(FILM, command)).toThrow();
  });

  it('allow twice the recorded volume', () => {
    expect(clipVolume(clip(run(FILM, setVolume(200)), 'a'))).toBe(200);
  });

  it('keep the fades at the outer ends of a split, and undo it exactly', () => {
    const whole = run(FILM, setLook, setFades('v', 500, 750));
    const cut = run(whole, split);
    expect(clipFades(clip(cut, 'v'))).toEqual({ inMs: 500, outMs: 0 });
    expect(clipFades(clip(cut, 'v-2'))).toEqual({ inMs: 0, outMs: 750 });
    expect(clipLook(clip(cut, 'v-2'))).toEqual(look);
    expect(run(cut, ...invertEditCommands(doc(whole), [split])!)).toBe(whole);
  });

  it('refuse to join pieces that fade at the cut', () => {
    const cut = run(FILM, split, setFades('v-2', 200, 0));
    expect(() => run(cut, { kind: 'join', clipId: 'v', nextClipId: 'v-2' })).toThrow();
  });

  it('undo in one batch, also after a split', () => {
    const batch = [setLook, setFades('v', 300, 300), split, setFades('v-2', 100, 0)];
    const undo = invertEditCommands(doc(FILM), batch)!;
    expect(run(run(FILM, ...batch), ...undo)).toBe(run(FILM, setLook, { ...setLook, look: null }));
  });

  it('blend a picture, which leaves no trace when it is taken away', () => {
    const setBlend = { kind: 'setClipBlend', clipId: 'v', blend: 'screen' } as const;
    const blended = run(FILM, setBlend);
    expect(blended).toContain('data-kator-blend="screen"');
    expect(clipBlend(clip(blended, 'v'))).toBe('screen');
    expect(run(blended, { ...setBlend, blend: null })).toBe(
      run(FILM, setLook, { ...setLook, look: null }),
    );
    // Both parts of a cut keep it, and one undo takes back the change and the cut.
    const batch = [setBlend, split, { ...setBlend, clipId: 'v-2', blend: 'darken' }] as const;
    const cut = run(FILM, ...batch.slice(0, 2));
    expect(clipBlend(clip(cut, 'v-2'))).toBe('screen');
    const undo = invertEditCommands(doc(FILM), batch)!;
    expect(run(run(FILM, ...batch), ...undo)).toBe(run(FILM, setLook, { ...setLook, look: null }));
    expect(() =>
      run(run(FILM, ...batch), { kind: 'join', clipId: 'v', nextClipId: 'v-2' }),
    ).toThrow();
  });

  it('blend a title and a group, and stay when the words change', () => {
    const title: EditCommand = {
      ...{ kind: 'applyTemplate', clipId: 'words', trackId: 't1' },
      ...{ at: f(0), duration: f(60), templateId: 'free_text', version: 1 },
      props: { text: 'One' },
    };
    const film = run(
      FILM,
      { kind: 'addTrack', trackId: 't1', trackKind: 'overlay' },
      title,
      { kind: 'setClipBlend', clipId: 'words', blend: 'overlay' },
      { ...title, props: { text: 'Two' } },
    );
    expect(clipBlend(clip(film, 'words'))).toBe('overlay');
    const grouped = run(
      film,
      { kind: 'makeGroup', groupId: 'g', clipIds: ['words'] },
      { kind: 'setClipBlend', clipId: 'g', blend: 'multiply' },
    );
    expect(clipBlend(clip(grouped, 'g'))).toBe('multiply');
    expect(run(grouped, { kind: 'setClipBlend', clipId: 'g', blend: null })).toBe(
      run(film, { kind: 'makeGroup', groupId: 'g', clipIds: ['words'] }),
    );
  });

  it('refuse to blend sound, or in a way that does not exist', () => {
    expect(() => run(FILM, { kind: 'setClipBlend', clipId: 'a', blend: 'screen' })).toThrow();
    expect(() =>
      run(FILM, { kind: 'setClipBlend', clipId: 'v', blend: 'dissolve' as 'screen' }),
    ).toThrow(/screen, multiply/);
  });

  it('ramp evenly, and never past the clip', () => {
    const fades = { inMs: 1000, outMs: 500 };
    expect([0, 0.5, 1, 1.5, 1.75, 2].map((at) => fadeGainAt(fades, at, 2))).toEqual([
      0, 0.5, 1, 1, 0.5, 0,
    ]);
    // Trimmed to less than its fade: it still reaches full strength at the end.
    expect(fadeGainAt({ inMs: 1000, outMs: 0 }, 0.25, 0.5)).toBe(0.5);
    expect(fadeGainAt(null, 0, 1)).toBe(1);
  });
});
