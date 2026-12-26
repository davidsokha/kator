import { describe, expect, it } from 'vitest';
import type { EditActor, EditCommand, ProjectMetadata } from '@kator/contracts';
import {
  clipLinkId,
  clipPlaysEmbeddedAudio,
  clipSpeed,
  clipTimelineDuration,
  computeCompositionDuration,
  createRationalTime,
  foldLinkedAudio,
  invertEditCommands,
  parseFilmComposition,
  planTranscriptCandidates,
  rationalTimeToSeconds,
  validateAndCompileEditBatch,
  type ParsedClip,
} from './index.js';
import { linkedCommands } from './links.js';

const f = (frames: number) => createRationalTime(frames, 30, 1);
const asset = (assetId: string, name: string, codec: string, frames: number) => ({
  assetId,
  aliasPath: `assets/originals/${name}`,
  locator: `/media/${name}`,
  sha256: 'a'.repeat(64),
  duration: f(frames),
  codec,
  width: 1280,
  height: 720,
  readOnly: true as const,
});

const metadata: ProjectMetadata = {
  schemaVersion: 1,
  projectId: 'project-1',
  name: 'Test',
  defaultTimebase: { rateNumerator: 30, rateDenominator: 1 },
  activeRevision: 'rev',
  locks: [],
  assets: [asset('asset-01', 'talk.mp4', 'h264', 300), asset('asset-02', 'song.mp3', 'mp3', 900)],
} as ProjectMetadata;

const EMPTY = `<!doctype html><html><head><meta name="viewport" content="width=1280, height=720"></head><body>
<section id="v1"></section>
<section id="a1"></section>
<section id="a2"></section>
</body></html>`;

function run(html: string, commands: EditCommand[], actor: EditActor = 'human', meta = metadata) {
  const { nextHtml } = validateAndCompileEditBatch({
    html,
    metadata: meta,
    currentRevision: 'rev',
    request: { projectId: 'project-1', baseRevision: 'rev', requestId: 'r', actor, commands },
  });
  return nextHtml;
}
const doc = (html: string) => parseFilmComposition(html, metadata.defaultTimebase);
const clip = (html: string, id: string): ParsedClip => {
  const found = doc(html)
    .tracks.flatMap((t) => t.clips)
    .find((c) => c.id === id);
  if (!found) throw new Error(`no clip ${id}`);
  return found;
};
const frames = (time: Parameters<typeof rationalTimeToSeconds>[0]) =>
  Number((rationalTimeToSeconds(time) * 30).toFixed(4));
const span = (html: string, id: string) => {
  const c = clip(html, id);
  return [frames(c.at), frames(c.at) + frames(clipTimelineDuration(c))];
};

const place = (
  id: string,
  trackId: string,
  at: number,
  extra: Partial<Extract<EditCommand, { kind: 'insertClip' }>> = {},
): EditCommand => ({
  kind: 'insertClip',
  clipId: id,
  mediaId: 'asset-01',
  trackId,
  at: f(at),
  sourceIn: f(0),
  sourceOut: f(90),
  ...extra,
});
const linkedPair = () =>
  run(EMPTY, [
    place('v', 'v1', 0, { linkId: 'link-1', embeddedAudio: false }),
    place('a', 'a1', 0, { linkId: 'link-1' }),
  ]);

/** The inverse restores exactly the document the edit started from. */
function expectUndo(html: string, commands: EditCommand[]) {
  const after = run(html, commands);
  const inverse = invertEditCommands(doc(html), commands);
  expect(inverse).not.toBeNull();
  const strip = (value: string) =>
    doc(value).tracks.map((t) => [
      t.id,
      t.clips
        .map(({ rawElement: _raw, attrs, ...rest }) => ({
          ...rest,
          attrs: Object.fromEntries(Object.entries(attrs).sort()),
        }))
        .sort((x, y) => x.id.localeCompare(y.id)),
    ]);
  expect(strip(run(after, inverse!))).toEqual(strip(html));
}

describe('separated and linked sound', () => {
  it('plays a video asset as sound only on an audio track', () => {
    const html = linkedPair();
    expect(clip(html, 'v').tag).toBe('video');
    expect(clipPlaysEmbeddedAudio(clip(html, 'v'))).toBe(false);
    expect(clip(html, 'a').tag).toBe('audio');
    expect(clip(html, 'a').sourcePath).toBe('assets/originals/talk.mp4');
    expect(clipLinkId(clip(html, 'a'))).toBe('link-1');
  });

  it('still refuses audio on a video track and silencing something that is not video', () => {
    expect(() => run(EMPTY, [place('x', 'v1', 0, { mediaId: 'asset-02' })])).toThrow(
      /incompatible/,
    );
    expect(() => run(EMPTY, [place('x', 'a1', 0, { embeddedAudio: false })])).toThrow(/own sound/);
  });

  it('folds a pair only while it plays the same source at the same time', () => {
    const html = linkedPair();
    expect(foldLinkedAudio(doc(html)).get('v')?.clip.id).toBe('a');
    const moved = run(html, [{ kind: 'move', clipId: 'a', trackId: 'a1', at: f(5) }]);
    expect(foldLinkedAudio(doc(moved)).size).toBe(0);
    const unlinked = run(html, [{ kind: 'setLink', clipIds: ['v', 'a'], linkId: null }]);
    expect(foldLinkedAudio(doc(unlinked)).size).toBe(0);
    expect(clipPlaysEmbeddedAudio(clip(unlinked, 'v'))).toBe(false);
  });

  it('reverses linking, unlinking and turning sound off', () => {
    const html = linkedPair();
    expectUndo(html, [{ kind: 'setLink', clipIds: ['v', 'a'], linkId: null }]);
    expectUndo(html, [{ kind: 'setEmbeddedAudio', clipId: 'v', enabled: true }]);
    expectUndo(html, [
      { kind: 'split', clipId: 'v', at: f(30), newClipId: 'v-2' },
      { kind: 'split', clipId: 'a', at: f(30), newClipId: 'a-2' },
      { kind: 'setLink', clipIds: ['v-2', 'a-2'], linkId: 'link-2' },
    ]);
  });

  it('keeps linked sound with the picture when an agent edits only the picture', () => {
    const html = linkedPair();
    const moved = run(html, [{ kind: 'move', clipId: 'v', trackId: 'v1', at: f(30) }], 'agent');
    expect(span(moved, 'a')).toEqual([30, 120]);

    const trimmed = run(
      html,
      [{ kind: 'trim', clipId: 'v', sourceIn: f(10), sourceOut: f(60) }],
      'agent',
    );
    expect(frames(clip(trimmed, 'a').sourceIn)).toBe(10);
    expect(foldLinkedAudio(doc(trimmed)).size).toBe(1);

    const split = run(html, [{ kind: 'split', clipId: 'v', at: f(30), newClipId: 'v-2' }], 'agent');
    expect(doc(split).tracks[1]!.clips).toHaveLength(2);
    expect(foldLinkedAudio(doc(split)).size).toBe(2);

    const removed = run(html, [{ kind: 'removeClip', clipId: 'v' }], 'agent');
    expect(doc(removed).tracks.flatMap((t) => t.clips)).toHaveLength(0);
  });

  it('does not repeat an edit the agent already made to both clips', () => {
    const html = run(
      linkedPair(),
      [
        { kind: 'move', clipId: 'v', trackId: 'v1', at: f(30) },
        { kind: 'move', clipId: 'a', trackId: 'a1', at: f(30) },
      ],
      'agent',
    );
    expect(span(html, 'a')).toEqual([30, 120]);
  });

  it('refuses an agent edit that would leave locked linked sound behind', () => {
    const locked = run(linkedPair(), [{ kind: 'setTrack', trackId: 'a1', locked: true }]);
    expect(() =>
      run(locked, [{ kind: 'move', clipId: 'v', trackId: 'v1', at: f(30) }], 'agent'),
    ).toThrow(/locked/);
  });
});

describe('clip speed', () => {
  it('changes the timeline length in whole frames and leaves the source range alone', () => {
    const html = run(linkedPair(), [{ kind: 'setSpeed', clipId: 'v', speed: 1.7 }]);
    expect(clipSpeed(clip(html, 'v'))).toBe(1.7);
    expect(span(html, 'v')).toEqual([0, 53]);
    expect(frames(clip(html, 'v').sourceOut)).toBe(90);
    const back = run(html, [{ kind: 'setSpeed', clipId: 'v', speed: 1 }]);
    expect(span(back, 'v')).toEqual([0, 90]);
    expect(back).not.toContain('data-kator-duration');
  });

  it('counts toward the composition length', () => {
    const slow = run(linkedPair(), [{ kind: 'setSpeed', clipId: 'v', speed: 0.5 }]);
    expect(frames(computeCompositionDuration(doc(slow)))).toBe(180);
  });

  it('splits and rejoins without a gap or an overlap at any speed', () => {
    for (const speed of [0.1, 0.37, 0.5, 1.3, 1.7, 3.3, 10]) {
      const html = run(linkedPair(), [{ kind: 'setSpeed', clipId: 'v', speed }]);
      const [, end] = span(html, 'v');
      for (const at of [1, 4, 8]) {
        const commands: EditCommand[] = [
          { kind: 'split', clipId: 'v', at: f(at), newClipId: 'v-2' },
        ];
        const split = run(html, commands);
        expect(span(split, 'v')).toEqual([0, at]);
        expect(span(split, 'v-2')).toEqual([at, end]);
        expectUndo(html, commands);
      }
    }
  });

  it('reverses a speed change and a trim of a split piece exactly', () => {
    const html = run(linkedPair(), [
      { kind: 'setSpeed', clipId: 'v', speed: 1.7 },
      { kind: 'split', clipId: 'v', at: f(20), newClipId: 'v-2' },
    ]);
    expectUndo(html, [{ kind: 'setSpeed', clipId: 'v-2', speed: 0.8 }]);
    expectUndo(html, [{ kind: 'trim', clipId: 'v', sourceIn: f(6), sourceOut: f(20) }]);
  });

  it('refuses speeds out of range, a mismatched duration and clips without a speed', () => {
    const html = run(EMPTY, [place('v', 'v1', 0)]);
    for (const speed of [0, 0.09, 10.1, Number.NaN]) {
      expect(() => run(html, [{ kind: 'setSpeed', clipId: 'v', speed }])).toThrow(/speed/);
    }
    expect(() => run(html, [{ kind: 'setSpeed', clipId: 'v', speed: 2, duration: f(80) }])).toThrow(
      /does not match/,
    );
  });

  it('places transcript lines at the clip speed', () => {
    const { candidates } = planTranscriptCandidates({
      transcriptId: 't',
      cues: [{ cueId: 'c', start: f(30), end: f(90), text: 'Hello', speaker: null }],
      placements: [{ clipId: 'v', sourceIn: f(0), sourceOut: f(300), at: f(10), speed: 2 }],
      timebase: metadata.defaultTimebase,
    });
    expect([candidates[0]!.startFrame, candidates[0]!.endFrame]).toEqual([25, 55]);
  });
});

describe('shiftClips', () => {
  const html = run(EMPTY, [place('v', 'v1', 90), place('w', 'v1', 180), place('a', 'a1', 100)]);

  it('moves only the named clips and can be reversed', () => {
    const commands: EditCommand[] = [{ kind: 'shiftClips', clipIds: ['v', 'a'], delta: f(-90) }];
    const after = run(html, commands);
    expect(span(after, 'v')).toEqual([0, 90]);
    expect(span(after, 'a')).toEqual([10, 100]);
    expect(span(after, 'w')).toEqual([180, 270]);
    expectUndo(html, commands);
  });

  it('brings subtitles back to the same millisecond', () => {
    const cue = { clipId: 'cap', startMs: 3292, endMs: 4000, text: 'Hi' };
    const captioned = run(html, [
      { kind: 'addTrack', trackId: 't-captions', trackKind: 'captions' },
      ...[3291, 3292, 3299].map((startMs, i) => ({
        kind: 'setCaption' as const,
        trackId: 't-captions',
        cue: { ...cue, clipId: `cap${String(i)}`, startMs },
      })),
    ]);
    const starts = (text: string) =>
      [0, 1, 2].map((i) =>
        Math.round(rationalTimeToSeconds(clip(text, `cap${String(i)}`).at) * 1000),
      );
    for (const frames of [1, 7, 8, 40]) {
      const shift = (by: number): EditCommand[] => [
        { kind: 'shiftClips', clipIds: ['cap0', 'cap1', 'cap2'], delta: f(by) },
      ];
      expect(starts(run(run(captioned, shift(frames)), shift(-frames)))).toEqual([
        3291, 3292, 3299,
      ]);
    }
  });

  it('refuses the whole batch for a negative start, a locked track or an unknown clip', () => {
    const shift = (clipIds: string[], delta: number): EditCommand[] => [
      { kind: 'shiftClips', clipIds, delta: f(delta) },
    ];
    expect(() => run(html, shift(['v'], -91))).toThrow(/before the timeline/);
    expect(() => run(html, shift(['nope'], -1))).toThrow(/Unknown clip/);
    expect(() => run(html, shift(['v', 'v'], -1))).toThrow(/twice/);
    const locked = run(html, [{ kind: 'setTrack', trackId: 'v1', locked: true }]);
    expect(() => run(locked, shift(['v'], -1))).toThrow(/locked/);
    const propertyLock = {
      ...metadata,
      locks: [{ clipId: 'v', property: 'move' }],
    } as ProjectMetadata;
    expect(() => run(html, shift(['v'], -1), 'human', propertyLock)).toThrow(/locked/);
  });

  describe('from an agent, with linked sound', () => {
    const pair = run(linkedPair(), [
      { kind: 'move', clipId: 'v', trackId: 'v1', at: f(30) },
      { kind: 'move', clipId: 'a', trackId: 'a1', at: f(30) },
    ]);
    const shift = (clipIds: string[], delta: number): EditCommand => ({
      kind: 'shiftClips',
      clipIds,
      delta: f(delta),
    });
    const added = (cmd: EditCommand, ...explicit: string[]) =>
      linkedCommands(doc(pair).tracks, cmd, new Set(explicit), new Set());

    it('takes the sound along by the same amount', () => {
      const command = shift(['v'], -30);
      expect(added(command, 'shiftClips:v')).toEqual([shift(['a'], -30)]);
      const after = run(pair, [command, ...added(command)]);
      expect(span(after, 'v')).toEqual([0, 90]);
      expect(span(after, 'a')).toEqual([0, 90]);
      expect(foldLinkedAudio(doc(after)).size).toBe(1);
    });

    it('needs only the picture named, and fails closed on a lock', () => {
      const after = run(pair, [shift(['v'], -30)], 'agent');
      expect(span(after, 'v')).toEqual([0, 90]);
      expect(span(after, 'a')).toEqual([0, 90]);
      const locked = run(pair, [{ kind: 'setTrack', trackId: 'a1', locked: true }]);
      expect(() => run(locked, [shift(['v'], -30)], 'agent')).toThrow(/Track "a1" is locked/);
    });

    it('moves nothing twice', () => {
      const both = shift(['v', 'a'], -30);
      expect(added(both, 'shiftClips:v', 'shiftClips:a')).toEqual([]);
      // Named in another command of the same edit, as a shift or as a move.
      expect(added(shift(['v'], -30), 'shiftClips:v', 'shiftClips:a')).toEqual([]);
      expect(added(shift(['v'], -30), 'shiftClips:v', 'move:a')).toEqual([]);
      const move: EditCommand = { kind: 'move', clipId: 'v', trackId: 'v1', at: f(0) };
      expect(added(move, 'move:v', 'shiftClips:a')).toEqual([]);
    });

    it('refuses the edit when the sound or its track is locked', () => {
      const command = shift(['v'], -30);
      const commands = [command, ...added(command)];
      const lockedTrack = run(pair, [{ kind: 'setTrack', trackId: 'a1', locked: true }]);
      expect(() => run(lockedTrack, commands)).toThrow(/Track "a1" is locked/);
      const lockedClip = {
        ...metadata,
        locks: [{ clipId: 'a', property: 'move' }],
      } as ProjectMetadata;
      expect(() => run(pair, commands, 'human', lockedClip)).toThrow(/clip "a" is manually locked/);
    });
  });
});
