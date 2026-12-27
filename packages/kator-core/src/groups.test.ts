import { describe, expect, it } from 'vitest';
import type { EditCommand, ProjectMetadata, ProposalRecord } from '@kator/contracts';
import { validateAndCompileEditBatch } from './commands.js';
import {
  computeCompositionDuration,
  parseFilmComposition,
  type ParsedClip,
  type ParsedFilmDocument,
} from './film.js';
import { filmGroups, flattenGroups, groupDrawScale, groupMiddle, middleOfBoxes } from './groups.js';
import { invertEditCommands } from './inverse.js';
import { buildProposalComparison } from './proposal-diff.js';
import { clipFades, duckSpans } from './reel.js';
import { createRationalTime, rationalTimeToSeconds } from './timing.js';

const metadata = {
  schemaVersion: 1,
  projectId: 'p',
  name: 'P',
  defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
  activeRevision: 'rev',
  locks: [],
  assets: ['a', 'b'].map((id) => ({
    assetId: id,
    aliasPath: `assets/originals/${id}.mp4`,
    locator: `/media/${id}.mp4`,
    sha256: id.repeat(64),
    duration: createRationalTime(600, 30, 1),
    codec: 'h264',
    width: 1920,
    height: 1080,
    readOnly: true,
  })),
} as ProjectMetadata;
const sec = (seconds: number) => createRationalTime(Math.round(seconds * 30), 30, 1);
const video = (id: string, at: number, length: number, extra = '') =>
  `<video id="${id}" src="assets/originals/a.mp4#t=0,${String(length)}" at="${String(at)}"${extra}></video>`;
const title = (id: string, at: number, length: number) =>
  `<iframe id="${id}" src="shots/${id}.html#t=0,${String(length)}" at="${String(at)}" data-kator-template="free_text" data-kator-template-version="1" data-kator-template-duration="${String(length)}"></iframe>`;
const film = (...sections: string[]) =>
  `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>\n${sections.join('\n')}\n</body></html>`;
/** Footage under a picture and two titles, with a sound; the picture's card starts at 2 s. */
const html = film(
  `<section id="v1">${video('base', 0, 10)}</section>`,
  `<section id="v2">${video('photo', 2, 3)}</section>`,
  `<section id="t1">${title('words', 2.5, 2)}${title('later', 8, 1)}</section>`,
  `<section id="t2">${title('button', 3, 3)}</section>`,
  `<section id="a1"><audio id="tick" src="assets/originals/b.mp4#t=1,2" at="3" data-kator-duck="40"></audio></section>`,
);
const run = (
  commands: readonly EditCommand[],
  from = html,
  { actor = 'human', data = metadata }: { actor?: 'human' | 'agent'; data?: ProjectMetadata } = {},
) =>
  validateAndCompileEditBatch({
    html: from,
    metadata: data,
    currentRevision: 'rev',
    request: { projectId: 'p', baseRevision: 'rev', requestId: 'r', actor, commands },
  }).nextHtml;
const parse = (from: string) => parseFilmComposition(from, metadata.defaultTimebase);
const make: EditCommand = {
  kind: 'makeGroup',
  groupId: 'card',
  clipIds: ['photo', 'words', 'button', 'tick'],
  name: 'Card',
  middle: { x: 0.25, y: 0.5 },
};
const grouped = run([make]);
/** Every clip's place on the film, as `track id@from-to`. */
const places = (from: string) => {
  const doc = parse(from);
  return Object.fromEntries(
    flattenGroups(doc).tracks.flatMap((track) =>
      track.clips.map((clip) => [clip.id, place(track.id, clip)]),
    ),
  );
};
const place = (trackId: string, clip: ParsedClip) => {
  const at = rationalTimeToSeconds(clip.at);
  const length = rationalTimeToSeconds(clip.sourceOut) - rationalTimeToSeconds(clip.sourceIn);
  const show = (value: number) => String(Number(value.toFixed(3)));
  return `${trackId}@${show(at)}-${show(at + length)}`;
};
const groupOf = (doc: ParsedFilmDocument, id = 'card') => filmGroups(doc).get(id)!;

describe('making a group', () => {
  it('puts the pieces inside one clip and leaves every one where it was on the film', () => {
    const doc = parse(grouped);
    const { clip, track, tracks } = groupOf(doc);
    expect(place(track.id, clip)).toBe('t2@2-6');
    expect(clip.attrs['data-label']).toBe('Card');
    expect(groupMiddle(clip)).toEqual({ x: 0.25, y: 0.5 });
    expect(tracks.map((item) => item.clips.map(({ id }) => id))).toEqual([
      ['photo'],
      ['words'],
      ['button'],
      ['tick'],
    ]);
    const [before, after] = [places(html), places(grouped)];
    for (const id of ['base', 'photo', 'words', 'button', 'tick', 'later']) {
      expect(after[id]!.split('@')[1]).toBe(before[id]!.split('@')[1]);
    }
    expect(rationalTimeToSeconds(computeCompositionDuration(doc))).toBe(10);
    // Track v2 was emptied; the last sound track stays.
    expect(doc.tracks.map(({ id }) => id)).toEqual(['v1', 't1', 't2', 'a1']);
  });

  it('is refused by a Kator that does not know groups', () => {
    // Its parser asks every section for an `id`.
    const sections = [...grouped.matchAll(/<section([^>]*)>/g)].map((match) => match[1]!);
    const inside = sections.filter((attrs) => attrs.includes('data-kator-group="card"'));
    expect(inside).toHaveLength(4);
    for (const attrs of inside) expect(attrs).not.toMatch(/\sid=/);
  });

  it('goes on a new track where its topmost piece leaves no room', () => {
    const doc = parse(run([{ ...make, clipIds: ['photo', 'words'] }]));
    expect(doc.tracks.map(({ id }) => id)).toEqual(['v1', 't1', 't2', 'a1']);
    expect(groupOf(doc).track.id).toBe('t1');
    // Right above the track it leaves, so everything that covered it still does.
    const footage = parse(run([{ kind: 'makeGroup', groupId: 'g', clipIds: ['base'] }]));
    expect(footage.tracks.map(({ id }) => id)).toEqual(['t3', 'v2', 't1', 't2', 'a1']);
  });

  it('goes on the title track it is given, when that is free', () => {
    const make = (trackId: string): EditCommand => ({
      kind: 'makeGroup',
      groupId: 'card',
      clipIds: ['photo', 'words'],
      trackId,
    });
    expect(() => run([make('t2')])).toThrow('is not free');
    expect(() => run([make('v1')])).toThrow('not a title track');
    const after = parseFilmComposition(
      run([{ kind: 'addTrack', trackId: 't9', trackKind: 'overlay' }, make('t9')]),
      metadata.defaultTimebase,
    );
    expect(after.tracks.find(({ id }) => id === 't9')?.clips.map(({ id }) => id)).toEqual(['card']);
  });

  it('takes linked clips along', () => {
    const link = ' data-kator-link="l1"';
    const linked = film(
      `<section id="v1">${video('one', 0, 2, link)}</section>`,
      `<section id="a1"><audio id="sound" src="assets/originals/a.mp4#t=0,2" at="0"${link}></audio></section>`,
    );
    const doc = parse(run([{ kind: 'makeGroup', groupId: 'g', clipIds: ['one'] }], linked));
    expect(groupOf(doc, 'g').tracks).toHaveLength(2);
  });

  it('refuses what cannot be one clip', () => {
    const refuse = (clipIds: string[], message: RegExp, from = html) =>
      expect(() => run([{ kind: 'makeGroup', groupId: 'g', clipIds }], from)).toThrow(message);
    refuse(['photo', 'button'], /"words" lies between/);
    refuse(['tick'], /at least one clip that can be seen/);
    refuse(['nope'], /Unknown clip "nope"/);
    refuse(['card', 'later'], /cannot hold another/, grouped);
    refuse(['photo', 'later'], /already in a group/, grouped);
    refuse(['photo'], /locked/, html.replace('id="v2"', 'id="v2" locked'));
    expect(() => run([{ ...make, groupId: 'later' }])).toThrow(/already used/);
    expect(() => run([make], html, { actor: 'agent' })).toThrow(/not available to agents/);
  });
});

describe('the pieces of a group', () => {
  it('are edited by their own IDs, with times on the film', () => {
    const inner = groupOf(parse(grouped)).tracks.find((track) => track.clips[0]?.id === 'words')!;
    const next = run(
      [
        { kind: 'move', clipId: 'words', trackId: inner.id, at: sec(4) },
        { kind: 'split', clipId: 'photo', at: sec(3), newClipId: 'photo-2' },
        { kind: 'setFraming', clipId: 'button', framing: { mode: 'fit', zoom: 2, x: 0, y: 0 } },
      ],
      grouped,
    );
    expect(places(next)).toMatchObject({
      words: `${inner.id}@4-6`,
      photo: expect.stringMatching(/@2-3$/),
      'photo-2': expect.stringMatching(/@3-5$/),
    });
    expect(place('t2', groupOf(parse(next)).clip)).toBe('t2@2-6');
  });

  it('change the length of a group that shows all of them, up to the next clip', () => {
    const trim = (seconds: number): EditCommand => ({
      kind: 'trim',
      clipId: 'photo',
      sourceIn: sec(0),
      sourceOut: sec(seconds),
    });
    const longer = run([trim(7)], grouped);
    expect(places(longer)['card']).toBe('t2@2-9');
    expect(places(run([trim(3)], longer))['card']).toBe('t2@2-6');
    const crowded = run(
      [{ kind: 'move', clipId: 'later', trackId: 't2', at: sec(8) }, trim(7)],
      grouped,
    );
    expect(places(crowded)['card']).toBe('t2@2-8');
    // One that was made shorter keeps its length.
    const short = run(
      [{ kind: 'trim', clipId: 'card', sourceIn: sec(0), sourceOut: sec(2) }],
      grouped,
    );
    expect(places(run([trim(7)], short))['card']).toBe('t2@2-4');
  });

  it('move with the group and go away with it', () => {
    const moved = run([{ kind: 'move', clipId: 'card', trackId: 't2', at: sec(5) }], grouped);
    expect(places(moved)['photo']).toMatch(/@5-8$/);
    const removed = parse(run([{ kind: 'removeClip', clipId: 'card' }], grouped));
    expect(removed.groups).toBeUndefined();
    const emptied = run(
      ['photo', 'words', 'button', 'tick'].map(
        (clipId) => ({ kind: 'removeClip', clipId }) as const,
      ),
      grouped,
    );
    expect(emptied).not.toContain('kator:group');
  });

  it('are kept apart from the rest of the film', () => {
    const inner = groupOf(parse(grouped)).tracks[0]!.id;
    const refuse = (command: EditCommand, message: RegExp, from = grouped) =>
      expect(() => run([command], from)).toThrow(message);
    refuse({ kind: 'move', clipId: 'base', trackId: inner, at: sec(3) }, /not in the same group/);
    refuse(
      { kind: 'move', clipId: 'photo', trackId: inner, at: sec(1) },
      /before the start of its/,
    );
    refuse({ kind: 'addTrack', trackId: inner, trackKind: 'video' }, /already used/);
    refuse({ kind: 'split', clipId: 'base', at: sec(1), newClipId: 'photo' }, /already used/);
    refuse({ kind: 'split', clipId: 'card', at: sec(3), newClipId: 'x' }, /cannot be cut in two/);
    refuse({ kind: 'trim', clipId: 'card', sourceIn: sec(0), sourceOut: sec(9) }, /cannot extend/);
    refuse({ kind: 'setSpeed', clipId: 'card', speed: 2 }, /does not apply/);
    refuse({ kind: 'setMasks', clipId: 'card', masks: [] }, /does not apply/);
    refuse(
      { kind: 'removeClip', clipId: 'photo' },
      /locked/,
      grouped.replace('<section id="t2"', '<section id="t2" locked'),
    );
    const locked = {
      ...metadata,
      locks: [{ clipId: 'photo', property: '*' }],
    } as unknown as ProjectMetadata;
    expect(() => run([{ kind: 'removeClip', clipId: 'card' }], grouped, { data: locked })).toThrow(
      /locked/,
    );
  });

  it('can have a transition, which only moves what is in the group', () => {
    const two = film(
      `<section id="v1">${video('one', 1, 2)}${video('two', 3, 2)}${video('next', 5, 2)}</section>`,
      `<section id="t1">${title('words', 6, 1)}</section>`,
    );
    const next = run(
      [
        { kind: 'makeGroup', groupId: 'g', clipIds: ['one', 'two'] },
        { kind: 'setTransition', clipId: 'two', transition: { type: 'slide', durationMs: 1000 } },
      ],
      two,
    );
    const { words, next: after, g } = places(next);
    expect([words, after!.split('@')[1]]).toEqual(['t1@6-7', '5-7']);
    expect(g).toMatch(/@1-5$/);
  });

  it('take a track of their own', () => {
    const next = run(
      [
        { kind: 'addTrack', trackId: 'v7', trackKind: 'video', groupId: 'card' },
        {
          kind: 'insertClip',
          clipId: 'more',
          mediaId: 'b',
          trackId: 'v7',
          at: sec(2),
          sourceIn: sec(0),
          sourceOut: sec(1),
        },
      ],
      grouped,
    );
    expect(places(next)['more']).toBe('v7@2-3');
    expect(parse(next).tracks.some((track) => track.id === 'v7')).toBe(false);
  });
});

describe('ungrouping', () => {
  it('puts the pieces back where they were', () => {
    const doc = parse(run([{ kind: 'ungroup', groupId: 'card' }], grouped));
    expect(doc.groups).toBeUndefined();
    const order = doc.tracks.flatMap((track) => track.clips.map(({ id }) => id));
    expect(order.filter((id) => id !== 'later')).toEqual([
      'base',
      'photo',
      'words',
      'button',
      'tick',
    ]);
    expect(
      place(
        '',
        doc.tracks.flatMap((t) => t.clips).find((c) => c.id === 'words')!,
      ),
    ).toBe('@2.5-4.5');
    // The sound goes back to the free track.
    expect(doc.tracks.filter((track) => track.id.startsWith('a'))).toHaveLength(1);
  });

  it('cuts the pieces to what a shortened group showed', () => {
    const faded = run(
      [
        { kind: 'setClipFades', clipId: 'photo', fades: { inMs: 200, outMs: 300 } },
        { kind: 'trim', clipId: 'card', sourceIn: sec(1), sourceOut: sec(2) },
        { kind: 'move', clipId: 'card', trackId: 't2', at: sec(3) },
        { kind: 'ungroup', groupId: 'card' },
      ],
      grouped,
    );
    const clips = parse(faded).tracks.flatMap((track) => track.clips);
    const photo = clips.find(({ id }) => id === 'photo')!;
    expect(place('', photo)).toBe('@3-4');
    expect(rationalTimeToSeconds(photo.sourceIn)).toBe(1);
    expect(clipFades(photo)).toBeNull();
    expect(
      place(
        '',
        clips.find(({ id }) => id === 'tick')!,
      ),
    ).toBe('@3-4');
  });
});

describe('what is around groups', () => {
  it('undoes an edit of a piece, and leaves the rest to the checkpoint', () => {
    const trim: EditCommand = {
      kind: 'trim',
      clipId: 'button',
      sourceIn: sec(0),
      sourceOut: sec(1),
    };
    const inner = groupOf(parse(grouped)).tracks.find((track) => track.clips[0]?.id === 'words')!;
    const edits: EditCommand[] = [
      trim,
      { kind: 'move', clipId: 'words', trackId: inner.id, at: sec(2) },
    ];
    const inverse = invertEditCommands(parse(grouped), edits)!;
    expect(places(run(inverse, run(edits, grouped)))).toEqual(places(grouped));
    expect(invertEditCommands(parse(html), [make])).toBeNull();
    expect(
      invertEditCommands(parse(grouped), [
        trim,
        { kind: 'move', clipId: 'card', trackId: 't2', at: sec(0) },
      ]),
    ).toBeNull();
  });

  it('lowers other sounds while a piece plays', () => {
    const [span] = duckSpans(parse(grouped));
    expect(span).toMatchObject({ startSec: 3, endSec: 4, level: 0.4 });
    const short = run(
      [{ kind: 'trim', clipId: 'card', sourceIn: sec(0), sourceOut: sec(1.5) }],
      grouped,
    );
    expect(duckSpans(parse(short))).toMatchObject([{ startSec: 3, endSec: 3.5 }]);
  });

  it('shows in review which piece an agent changed, and not that a moved group moved them', () => {
    const inner = groupOf(parse(grouped)).tracks.find((track) => track.clips[0]?.id === 'words')!;
    const compare = (commands: readonly EditCommand[]) =>
      buildProposalComparison({
        baseHtml: grouped,
        metadata,
        currentRevision: 'rev',
        proposal: {
          proposalId: 'x',
          requestId: 'r',
          baseRevision: 'rev',
          status: 'reviewable',
          commands,
          diff: { diagnostics: [], afterDuration: sec(0), deltaSeconds: 0 },
        } as unknown as ProposalRecord,
      }).comparison;
    const { movedClips } = compare([
      { kind: 'move', clipId: 'words', trackId: inner.id, at: sec(4) },
    ]);
    expect(movedClips.map((clip) => [clip.clipId, rationalTimeToSeconds(clip.afterAt)])).toEqual([
      ['words', 4],
    ]);
    const { movedClips: whole } = compare([
      { kind: 'move', clipId: 'card', trackId: 't2', at: sec(4) },
    ]);
    expect(whole.map((clip) => clip.clipId)).toEqual(['card']);
  });

  it('turns around the middle of what its pieces cover', () => {
    const stage = { width: 1000, height: 500 };
    expect(
      middleOfBoxes(
        [
          { x: 100, y: 0, width: 200, height: 100 },
          { x: -50, y: 50, width: 100, height: 100 },
        ],
        stage,
      ),
    ).toEqual({ x: 0.15, y: 0.15 });
    expect(middleOfBoxes([], stage)).toEqual({ x: 0.5, y: 0.5 });
  });

  it('is drawn larger when it grows', () => {
    const hd = { width: 1920, height: 1080 };
    expect([1, 1.1, 1.5, 3].map((zoom) => groupDrawScale(hd, zoom))).toEqual([1, 1, 2, 2]);
  });

  it('refuses a film whose groups do not fit together', () => {
    expect(() =>
      parse(grouped.replaceAll('data-kator-group="card"', 'data-kator-group="x"')),
    ).toThrow(/must have its clip/);
  });
});
