import type { EditCommand, ProjectMetadata, SafeScalar } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import {
  clipFades,
  createRationalTime,
  everyClip,
  filmGroups,
  groupMiddle,
  lintEdit,
  parseFilmComposition,
  propsFrom,
  validateAndCompileEditBatch,
  type CompiledEditResult,
} from './index.js';

const metadata: ProjectMetadata = {
  schemaVersion: 1,
  projectId: 'p',
  name: 'P',
  defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
  activeRevision: 'rev',
  locks: [],
  assets: [],
};
const sec = (seconds: number) => createRationalTime(Math.round(seconds * 30), 30, 1);
const EMPTY = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1000, height=1000"></head><body>
<section id="v1"></section>
<section id="t1"></section>
<section id="t2"></section>
</body></html>`;

/** An agent's edit of a project that holds the film and shot files of `from`. */
function edit(
  commands: readonly EditCommand[],
  from: Pick<CompiledEditResult, 'nextHtml' | 'shotFiles'> = { nextHtml: EMPTY, shotFiles: {} },
) {
  const next = validateAndCompileEditBatch({
    html: from.nextHtml,
    metadata,
    currentRevision: 'rev',
    request: { projectId: 'p', baseRevision: 'rev', requestId: 'r', actor: 'agent', commands },
    readShot: (path) => from.shotFiles[path],
  });
  return { ...next, shotFiles: { ...from.shotFiles, ...next.shotFiles } };
}
const parse = (html: string) => parseFilmComposition(html, metadata.defaultTimebase);
const put = (
  clipId: string,
  trackId: string,
  templateId: 'shape' | 'free_text',
  props: Readonly<Record<string, SafeScalar>>,
  at = 0,
): EditCommand => ({
  kind: 'applyTemplate',
  clipId,
  trackId,
  at: sec(at),
  duration: sec(4),
  templateId,
  version: 1,
  props,
});
const box = (clipId: string, props: Readonly<Record<string, SafeScalar>>, at = 0) =>
  put(clipId, 't1', 'shape', { shape: 'rectangle', ...props }, at);
const words = (clipId: string, props: Readonly<Record<string, SafeScalar>> = {}, at = 0) =>
  put(clipId, 't2', 'free_text', { text: 'Buy', size: 5, ...props }, at);
const group = (groupId: string, clipIds: readonly string[]): EditCommand => ({
  kind: 'makeGroup',
  groupId,
  clipIds,
  name: groupId,
});
const middleOf = (html: string, id: string) => groupMiddle(filmGroups(parse(html)).get(id)!.clip);

describe('a group an agent makes', () => {
  // The card covers 10 to 40% across and 60 to 80% down, and its words are inside.
  const card = [
    box('card', { x: 25, y: 70, width: 30, height: 20 }),
    words('label', { x: 25, y: 70, align: 'center' }),
  ];

  it('turns around the middle of pieces made in the same edit', () => {
    const { nextHtml } = edit([...card, group('g', ['card', 'label'])]);
    expect(middleOf(nextHtml, 'g')).toEqual({ x: 0.25, y: 0.7 });
  });

  it('turns around the middle of pieces that were there, by the project’s shot files', () => {
    const before = edit(card);
    const make = [group('g', ['card', 'label'])];
    expect(middleOf(edit(make, before).nextHtml, 'g')).toEqual({ x: 0.25, y: 0.7 });
    // A design that cannot be read may cover the whole stage.
    const unread = { ...before, shotFiles: {} };
    expect(middleOf(edit(make, unread).nextHtml, 'g')).toEqual({ x: 0.5, y: 0.5 });
  });

  it('counts where the framing of a piece puts it', () => {
    const moved: EditCommand = {
      kind: 'setFraming',
      clipId: 'card',
      framing: { mode: 'fit', zoom: 1, x: 0.5, y: -0.2 },
    };
    const { nextHtml } = edit([card[0]!, moved, group('g', ['card'])]);
    expect(middleOf(nextHtml, 'g')).toEqual({ x: 0.75, y: 0.5 });
  });

  it('can be placed, given a transition and added to in the same edit', () => {
    const { nextHtml } = edit([
      ...card,
      box('card2', {}, 4),
      group('one', ['card', 'label']),
      group('two', ['card2']),
      { kind: 'setTransition', clipId: 'two', transition: { type: 'push', durationMs: 500 } },
      { kind: 'addTrack', trackId: 't9', trackKind: 'overlay', groupId: 'two' },
      put('late', 't9', 'free_text', { text: 'New' }, 4),
    ]);
    const { tracks } = filmGroups(parse(nextHtml)).get('two')!;
    expect(tracks.flatMap((track) => track.clips.map((clip) => clip.id))).toEqual([
      'card2',
      'late',
    ]);
  });

  it('leaves the tracks that later commands of the same edit use', () => {
    const { document } = edit([
      box('card', {}),
      group('one', ['card']),
      // The group took the only clip of this track, and needs IDs for tracks of its own.
      box('next', {}, 4),
      { kind: 'addTrack', trackId: 't3', trackKind: 'overlay' },
      put('more', 't3', 'free_text', { text: 'New' }, 4),
    ]);
    const on = (id: string) =>
      document.tracks.find((track) => track.clips.some((clip) => clip.id === id))?.id;
    expect([on('next'), on('more')]).toEqual(['t1', 't3']);
    const both = edit([
      box('card', {}),
      group('one', ['card']),
      { kind: 'ungroup', groupId: 'one' },
      box('next', {}, 4),
    ]);
    expect(both.document.tracks.flatMap((track) => track.clips)).toHaveLength(2);
  });

  it('is known to fill the frame by its box, so that a dissolve does not get darker', () => {
    const scene = (id: string, at: number, width: number): EditCommand[] => [
      box(id, { x: 50, y: 50, width, height: 1000 }, at),
      {
        kind: 'setKeyframes',
        clipId: id,
        fromClipStart: true,
        keyframes: [{ atMs: 0, opacity: 100 }],
      },
      group(`${id}-scene`, [id]),
    ];
    const dissolve: EditCommand = {
      kind: 'setTransition',
      clipId: 'b-scene',
      transition: { type: 'dissolve', durationMs: 500 },
    };
    const fades = (width: number) => {
      const before = edit([...scene('a', 0, width), ...scene('b', 4, width)]);
      const after = everyClip(parse(edit([dissolve], before).nextHtml));
      return ['a-scene', 'b-scene'].map((id) =>
        Boolean(clipFades(after.find((clip) => clip.id === id)!)),
      );
    };
    // Only the upper one fades over a full one; both do where the footage below could show.
    expect(fades(1000)).toEqual([false, true]);
    expect(fades(50)).toEqual([true, true]);
  });
});

describe('words too small to read', () => {
  const lint = (
    before: ReturnType<typeof edit>,
    after: ReturnType<typeof edit>,
  ): (string | undefined)[] =>
    lintEdit(parse(before.nextHtml), parse(after.nextHtml), metadata, {
      before: propsFrom((path) => before.shotFiles[path]),
      after: propsFrom((path) => after.shotFiles[path]),
    }).flatMap(({ code, clipId, message }) => (code === 'TEXT_TOO_SMALL' ? [clipId, message] : []));
  const none = edit([{ kind: 'setTrack', trackId: 't1', muted: false }]);
  const zoom = (clipId: string, value: number): EditCommand => ({
    kind: 'setFraming',
    clipId,
    framing: { mode: 'fit', zoom: value, x: 0, y: 0 },
  });

  it('are named once, with how many there are', () => {
    const after = edit([
      words('ok', { size: 3 }),
      words('small', { size: 2.5 }, 4),
      words('smaller', { size: 2 }, 8),
    ]);
    expect(lint(none, after)).toEqual([
      'small',
      'The text at 4.00s and 1 more is too small to read on a phone: 2.5% of the short side, where 3% is the least',
    ]);
    expect(lint(after, after)).toEqual([]);
  });

  it('are judged as large as they get, in a group too', () => {
    const label = words('label', { size: 5 });
    const shrunk = [label, group('g', ['label']), zoom('g', 0.5)];
    expect(lint(none, edit(shrunk))[0]).toBe('label');
    expect(lint(edit([label]), edit(shrunk.slice(1), edit([label])))[0]).toBe('label');
    expect(lint(none, edit([...shrunk, zoom('label', 1.4)]))).toEqual([]);
    const grows: EditCommand = {
      kind: 'setKeyframes',
      clipId: 'g',
      fromClipStart: true,
      keyframes: [
        { atMs: 0, zoom: 0.2 },
        { atMs: 500, zoom: 1 },
      ],
    };
    expect(lint(none, edit([...shrunk, grows]))).toEqual([]);
  });
});

describe('blending with nothing below', () => {
  it('is judged among the pieces of a group, and for the group in the film', () => {
    const multiply = (clipId: string): EditCommand => ({
      kind: 'setClipBlend',
      clipId,
      blend: 'multiply',
    });
    const before = edit([box('card', {}, 2), words('label', {}, 2), group('g', ['card', 'label'])]);
    const found = (clipId: string) =>
      lintEdit(parse(before.nextHtml), parse(edit([multiply(clipId)], before).nextHtml), metadata)
        .filter(({ code }) => code === 'BLENDS_WITH_NOTHING')
        .map(({ message }) => message);
    expect(found('label')).toEqual([]);
    expect(found('card')).toEqual([
      'The clip at 2.00s blends (multiply) with what lies below it, but nothing does in its group, so it looks as if it did not blend',
    ]);
    expect(found('g')).toEqual([
      'The clip at 2.00s blends (multiply) with what lies below it, but nothing does, so it is black',
    ]);
  });
});
