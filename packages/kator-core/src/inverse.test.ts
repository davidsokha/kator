import type { EditCommand, ProjectMetadata } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import {
  CoreValidationError,
  createRationalTime,
  invertEditCommands,
  parseFilmComposition,
  validateAndCompileEditBatch,
} from './index.js';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);

function metadata(overrides: Partial<ProjectMetadata> = {}): ProjectMetadata {
  return {
    schemaVersion: 1,
    projectId: 'proj-1',
    name: 'Inverse fixture',
    defaultTimebase: TB,
    activeRevision: 'rev-1',
    locks: [],
    assets: ['a', 'b'].map((name) => ({
      assetId: `asset-${name}`,
      aliasPath: `assets/originals/${name}.mp4`,
      locator: `/readonly/${name}.mp4`,
      sha256: name.repeat(64),
      duration: f(300),
      codec: 'h264',
      width: 1920,
      height: 1080,
      readOnly: true as const,
    })),
    ...overrides,
  };
}

const FILM = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1920, height=1080">
</head>
<body>
<section id="v1">
  <video id="clip-01" src="assets/originals/a.mp4#t=1,4" at="0" data-kator-slot="1"></video>
  <video id="clip-02" src="assets/originals/b.mp4#t=0,2" at="3" data-kator-slot="2"></video>
</section>
<section id="v2">
</section>
</body>
</html>
`;

function apply(html: string, commands: readonly EditCommand[], meta = metadata()): string {
  return validateAndCompileEditBatch({
    html,
    metadata: meta,
    currentRevision: 'rev-1',
    request: {
      projectId: 'proj-1',
      baseRevision: 'rev-1',
      requestId: 'r',
      actor: 'human',
      commands,
    },
  }).nextHtml;
}

const doc = (html: string) => parseFilmComposition(html, TB);

/** Applies `edit`, then its inverse, and returns both results. */
function roundTrip(html: string, edit: readonly EditCommand[]) {
  const inverse = invertEditCommands(doc(html), edit);
  if (!inverse) throw new Error('not invertible');
  const edited = apply(html, edit);
  return { edited, inverse, restored: apply(edited, inverse) };
}

describe('invertEditCommands', () => {
  // Normalise once so comparisons ignore any formatting difference from the hand-written fixture.
  const base = apply(FILM, [{ kind: 'move', clipId: 'clip-01', trackId: 'v1', at: f(0) }]);

  it('reverses a split with a join that restores the original clip exactly', () => {
    const { edited, inverse, restored } = roundTrip(base, [
      { kind: 'split', clipId: 'clip-01', at: f(30), newClipId: 'clip-03' },
    ]);
    expect(edited).toContain('id="clip-03"');
    expect(inverse).toEqual([{ kind: 'join', clipId: 'clip-01', nextClipId: 'clip-03' }]);
    expect(restored).toBe(base);
  });

  it('reverses a start trim (trim then move) in the opposite order', () => {
    const { inverse, restored } = roundTrip(base, [
      { kind: 'trim', clipId: 'clip-01', sourceIn: f(45), sourceOut: f(120) },
      { kind: 'move', clipId: 'clip-01', trackId: 'v1', at: f(15) },
    ]);
    expect(inverse.map((c) => c.kind)).toEqual(['move', 'trim']);
    expect(restored).toBe(base);
  });

  it('reverses a move to another track', () => {
    const { edited, restored } = roundTrip(base, [
      { kind: 'move', clipId: 'clip-02', trackId: 'v2', at: f(200) },
    ]);
    expect(doc(edited).tracks[1]?.clips.map((c) => c.id)).toEqual(['clip-02']);
    expect(restored).toBe(base);
  });

  it('keeps a change made to another clip between the edit and its undo', () => {
    const split: EditCommand[] = [
      { kind: 'split', clipId: 'clip-01', at: f(30), newClipId: 'clip-03' },
    ];
    const undo = invertEditCommands(doc(base), split)!;
    const afterSplit = apply(base, split);
    // Someone else (for example an agent) moves clip-02 before the undo.
    const afterAgent = apply(afterSplit, [
      { kind: 'move', clipId: 'clip-02', trackId: 'v1', at: f(150) },
    ]);
    const undone = doc(apply(afterAgent, undo));
    const clips = undone.tracks[0]!.clips;
    expect(clips.map((c) => c.id)).toEqual(['clip-01', 'clip-02']);
    expect(clips[0]!.sourceOut).toEqual(f(120));
    expect(clips[1]!.at).toEqual(f(150));
  });

  it('redoes an undone split by inverting the undo', () => {
    const split: EditCommand[] = [
      { kind: 'split', clipId: 'clip-01', at: f(30), newClipId: 'clip-03' },
    ];
    const afterSplit = apply(base, split);
    const undo = invertEditCommands(doc(base), split)!;
    const redo = invertEditCommands(doc(afterSplit), undo)!;
    expect(redo).toEqual(split);
    expect(apply(apply(afterSplit, undo), redo)).toBe(afterSplit);
  });

  it('cannot reverse templates or overrides', () => {
    expect(
      invertEditCommands(doc(base), [
        { kind: 'setOverride', clipId: 'clip-01', elementId: 'x', property: 'color', value: 'red' },
      ]),
    ).toBeNull();
    expect(
      invertEditCommands(doc(base), [{ kind: 'move', clipId: 'missing', trackId: 'v1', at: f(0) }]),
    ).toBeNull();
  });
});

describe('join command', () => {
  const base = apply(FILM, [{ kind: 'split', clipId: 'clip-01', at: f(30), newClipId: 'clip-03' }]);

  function joinError(html: string, meta = metadata()): CoreValidationError {
    try {
      apply(html, [{ kind: 'join', clipId: 'clip-01', nextClipId: 'clip-03' }], meta);
    } catch (err) {
      if (err instanceof CoreValidationError) return err;
      throw err;
    }
    throw new Error('join was accepted');
  }

  it('refuses pieces that no longer meet in time', () => {
    const moved = apply(base, [{ kind: 'move', clipId: 'clip-03', trackId: 'v1', at: f(40) }]);
    expect(joinError(moved).code).toBe('UNSUPPORTED_MUTATION');
  });

  it('refuses pieces whose source ranges no longer meet', () => {
    const trimmed = apply(base, [
      { kind: 'trim', clipId: 'clip-01', sourceIn: f(30), sourceOut: f(59) },
    ]);
    expect(joinError(trimmed).code).toBe('UNSUPPORTED_MUTATION');
  });

  it('refuses pieces with different overrides, so no setting is lost', () => {
    const overridden = apply(base, [
      {
        kind: 'setOverride',
        clipId: 'clip-03',
        elementId: 'title',
        property: 'color',
        value: 'red',
      },
    ]);
    expect(joinError(overridden).code).toBe('UNSUPPORTED_MUTATION');
  });

  it('refuses when either piece is locked against splitting, or the removed piece has locks', () => {
    expect(
      joinError(base, metadata({ locks: [{ clipId: 'clip-01', property: 'split' }] })).code,
    ).toBe('LOCKED_PROPERTY');
    expect(
      joinError(base, metadata({ locks: [{ clipId: 'clip-03', property: 'trim' }] })).code,
    ).toBe('LOCKED_PROPERTY');
  });

  it('rejects malformed join commands', () => {
    expect(() => apply(base, [{ kind: 'join', clipId: 'clip-01', nextClipId: 'clip-01' }])).toThrow(
      CoreValidationError,
    );
    expect(() => apply(base, [{ kind: 'join', clipId: 'clip-01', nextClipId: 'nope' }])).toThrow(
      /Unknown clip/,
    );
  });
});
