import { describe, expect, it } from 'vitest';
import type { ClipKeyframe, EditCommand, ProjectMetadata, ProposalRecord } from '@kator/contracts';
import { validateAndCompileEditBatch } from './commands.js';
import { parseFilmComposition } from './film.js';
import { invertEditCommands } from './inverse.js';
import { lintEdit } from './edit-lint.js';
import {
  clipKeyframes,
  keyframeValueAt,
  keyframeValuesAt,
  keyframesToClipStart,
  validateKeyframes,
} from './keyframes.js';
import { buildProposalComparison } from './proposal-diff.js';
import { createRationalTime } from './timing.js';

const t = (frames: number) => createRationalTime(frames, 30, 1);
const asset = (assetId: string, file: string, codec: string) => ({
  assetId,
  aliasPath: `assets/originals/${file}`,
  locator: `/media/${file}`,
  sha256: 'a'.repeat(64),
  duration: t(600),
  codec,
  width: 1920,
  height: 1080,
  readOnly: true as const,
});
const metadata = {
  schemaVersion: 1,
  projectId: 'p',
  name: 'P',
  defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
  activeRevision: 'rev',
  locks: [],
  assets: [
    asset('a', 'a.mp4', 'h264'),
    asset('i', 'i.png', 'png'),
    asset('m', 'm.wav', 'pcm_s16le'),
  ],
} as ProjectMetadata;
const html = `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1"><video id="c1" src="assets/originals/a.mp4#t=2,6" at="1"></video><img id="i1" src="assets/originals/i.png#t=0,3" at="5"></section>
<section id="a1"><audio id="m1" src="assets/originals/m.wav#t=0,8" at="0"></audio></section>
</body></html>`;

function run(commands: readonly EditCommand[], from = html, actor: 'human' | 'agent' = 'human') {
  return validateAndCompileEditBatch({
    html: from,
    metadata,
    currentRevision: 'rev',
    request: { projectId: 'p', baseRevision: 'rev', requestId: 'r', actor, commands },
  }).nextHtml;
}
const keysOf = (film: string, id: string) =>
  clipKeyframes(
    parseFilmComposition(film, metadata.defaultTimebase)
      .tracks.flatMap((track) => track.clips)
      .find((clip) => clip.id === id)!,
  );
const push: ClipKeyframe[] = [
  { atMs: 2000, zoom: 1, ease: 'linear' },
  { atMs: 6000, zoom: 1.2 },
];

describe('keyframes', () => {
  it('goes from one value to the next, and holds the first and last', () => {
    const keys: ClipKeyframe[] = [
      { atMs: 1000, zoom: 1, x: 0, ease: 'linear' },
      { atMs: 2000, x: 0.5, ease: 'hold' },
      { atMs: 3000, zoom: 2, x: 1 },
    ];
    expect(keyframeValuesAt(keys, 0)).toEqual({ zoom: 1, x: 0 });
    expect(keyframeValuesAt(keys, 1500)).toEqual({ zoom: 1.25, x: 0.25 });
    // The zoom passes the keyframe that does not name it; the position waits, then jumps.
    expect(keyframeValuesAt(keys, 2999)).toEqual({ zoom: expect.closeTo(1.9995), x: 0.5 });
    expect(keyframeValuesAt(keys, 3000)).toEqual({ zoom: 2, x: 1 });
    expect(keyframeValuesAt(keys, 9000)).toEqual({ zoom: 2, x: 1 });
    expect(keyframeValueAt(keys, 'angle', 1500)).toBeUndefined();
  });

  it('eases as named', () => {
    const at = (ease: ClipKeyframe['ease'], ms: number) =>
      keyframeValueAt(
        [
          { atMs: 0, opacity: 0, ease },
          { atMs: 1000, opacity: 100 },
        ],
        'opacity',
        ms,
      );
    expect([at('in', 500), at('out', 500), at('smooth', 500), at(undefined, 250)]).toEqual([
      12.5, 87.5, 50, 6.25,
    ]);
    // A frame time that was rounded up to a whole millisecond still jumps on its own frame.
    expect(
      keyframeValueAt(
        [
          { atMs: 0, zoom: 1, ease: 'hold' },
          { atMs: 67, zoom: 2 },
        ],
        'zoom',
        66.667,
      ),
    ).toBe(2);
  });

  it('refuses what it cannot keep', () => {
    expect(() => validateKeyframes([{ atMs: 0 }])).toThrow('at least one');
    expect(() => validateKeyframes([{ atMs: 0, zoom: 0 }])).toThrow('keyframe.zoom');
    expect(() => validateKeyframes([{ atMs: 0, zoom: 1, blur: 3 }])).toThrow('blur');
    expect(() => validateKeyframes([{ atMs: 0, zoom: 1, ease: 'bounce' }])).toThrow('ease');
    expect(() => validateKeyframes([{ atMs: -5, zoom: 1 }])).toThrow('atMs');
    expect(() =>
      validateKeyframes([
        { atMs: 5, zoom: 1 },
        { atMs: 5.2, x: 1 },
      ]),
    ).toThrow('Two keyframes');
    const set = (clipId: string, keyframe: ClipKeyframe) =>
      run([{ kind: 'setKeyframes', clipId, keyframes: [keyframe] }]);
    expect(() => set('m1', { atMs: 0, zoom: 1 })).toThrow('no picture');
    expect(() => set('i1', { atMs: 0, volume: 50 })).toThrow('no sound');
    expect(keysOf(set('m1', { atMs: 0, volume: 50 }), 'm1')).toEqual([{ atMs: 0, volume: 50 }]);
  });

  it('stays on the footage through a cut, a trim and a change of speed', () => {
    const film = run([
      { kind: 'setKeyframes', clipId: 'c1', keyframes: push },
      { kind: 'split', clipId: 'c1', at: t(90), newClipId: 'c2' },
      { kind: 'trim', clipId: 'c2', sourceIn: t(150), sourceOut: t(180) },
      { kind: 'setSpeed', clipId: 'c1', speed: 2 },
    ]);
    expect(keysOf(film, 'c1')).toEqual(push);
    expect(keysOf(film, 'c2')).toEqual(push);
    const c1 = parseFilmComposition(film, metadata.defaultTimebase).tracks[0]!.clips[0]!;
    expect(keyframesToClipStart(push, c1).map((k) => k.atMs)).toEqual([0, 2000]);
    // Undoing the cut still finds two halves that belong together.
    const cut = run([
      { kind: 'setKeyframes', clipId: 'c1', keyframes: push },
      { kind: 'split', clipId: 'c1', at: t(90), newClipId: 'c2' },
    ]);
    expect(keysOf(run([{ kind: 'join', clipId: 'c1', nextClipId: 'c2' }], cut), 'c1')).toEqual(
      push,
    );
  });

  it("takes an agent's times from the clip's start, and can be undone", () => {
    const commands: EditCommand[] = [
      { kind: 'setSpeed', clipId: 'c1', speed: 2 },
      {
        kind: 'setKeyframes',
        clipId: 'c1',
        fromClipStart: true,
        keyframes: [
          { atMs: 0, zoom: 1, ease: 'linear' },
          { atMs: 2000, zoom: 1.2 },
        ],
      },
      { kind: 'setKeyframes', clipId: 'c1', keyframes: [] },
    ];
    expect(keysOf(run(commands.slice(0, 2), html, 'agent'), 'c1')).toEqual(push);
    const before = parseFilmComposition(html, metadata.defaultTimebase);
    expect(invertEditCommands(before, commands)).toEqual([
      { kind: 'setKeyframes', clipId: 'c1', keyframes: push },
      { kind: 'setKeyframes', clipId: 'c1', keyframes: [] },
      { kind: 'setSpeed', clipId: 'c1', speed: 1 },
    ]);
  });

  it('is described for review, and a moving picture is not called unfilled', () => {
    const commands: EditCommand[] = [
      {
        kind: 'setFraming',
        clipId: 'c1',
        framing: { mode: 'fill', zoom: 0.5, x: 0, y: 0 },
      },
      { kind: 'setKeyframes', clipId: 'c1', keyframes: push },
    ];
    const parse = (film: string) => parseFilmComposition(film, metadata.defaultTimebase);
    expect(lintEdit(parse(html), parse(run(commands.slice(0, 1))), metadata)).toHaveLength(1);
    expect(lintEdit(parse(html), parse(run(commands)), metadata)).toEqual([]);
    const { comparison } = buildProposalComparison({
      baseHtml: html,
      metadata,
      currentRevision: 'rev',
      proposal: {
        proposalId: 'prop',
        requestId: 'r',
        baseRevision: 'rev',
        status: 'reviewable',
        commands: commands.slice(1),
        diff: { afterDuration: t(240), deltaSeconds: 0, diagnostics: [] },
      } as unknown as ProposalRecord,
    });
    expect(comparison.settingChanges).toEqual([
      { clipId: 'c1', setting: 'keyframes', before: 'None', after: 'zoom 100% → 120%' },
    ]);
  });
});
