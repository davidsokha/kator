import type { EditCommand, ProjectMetadata } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import {
  CoreValidationError,
  createRationalTime,
  invertEditCommands,
  parseFilmComposition,
  validateAndCompileEditBatch,
  validateEditCommand,
} from './index.js';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);

const META: ProjectMetadata = {
  schemaVersion: 1,
  projectId: 'proj-1',
  name: 'Track fixture',
  defaultTimebase: TB,
  activeRevision: 'rev-1',
  locks: [],
  assets: [
    {
      assetId: 'asset-a',
      aliasPath: 'assets/originals/a.mp4',
      locator: '/readonly/a.mp4',
      sha256: 'a'.repeat(64),
      duration: f(300),
      codec: 'h264',
      width: 1920,
      height: 1080,
      readOnly: true,
    },
  ],
};

const FILM = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1920, height=1080">
</head>
<body>
<section id="v1">
  <video id="clip-01" src="assets/originals/a.mp4#t=0,4" at="0"></video>
</section>
<section id="a1">
</section>
</body>
</html>
`;

function apply(
  html: string,
  commands: readonly EditCommand[],
  actor: 'human' | 'agent' = 'human',
): string {
  return validateAndCompileEditBatch({
    html,
    metadata: META,
    currentRevision: 'rev-1',
    request: { projectId: 'proj-1', baseRevision: 'rev-1', requestId: 'r', actor, commands },
  }).nextHtml;
}

const track = (html: string, id: string) =>
  parseFilmComposition(html, TB).tracks.find((t) => t.id === id)!;

describe('track state', () => {
  it('mutes, hides and locks a track and keeps it through reload', () => {
    const next = apply(FILM, [
      { kind: 'setTrack', trackId: 'v1', muted: true, hidden: true, locked: true },
    ]);
    expect(next).toContain('<section id="v1" locked muted hidden>');
    const v1 = track(next, 'v1');
    expect(v1.locked).toBe(true);
    expect(v1.attrs['muted']).toBe(true);
    expect(v1.attrs['hidden']).toBe(true);
    expect(track(next, 'v1').clips).toHaveLength(1);

    const cleared = apply(next, [
      { kind: 'setTrack', trackId: 'v1', muted: false, hidden: false, locked: false },
    ]);
    expect(cleared).toContain('<section id="v1">');
  });

  it('blocks clip edits on a locked track but still lets a person unlock it', () => {
    const locked = apply(FILM, [{ kind: 'setTrack', trackId: 'v1', locked: true }]);
    expect(() =>
      apply(locked, [{ kind: 'move', clipId: 'clip-01', trackId: 'v1', at: f(30) }]),
    ).toThrow(CoreValidationError);
    const unlocked = apply(locked, [{ kind: 'setTrack', trackId: 'v1', locked: false }]);
    expect(track(unlocked, 'v1').locked).toBe(false);
  });

  it('never lets an agent change a lock, but lets it mute', () => {
    expect(() => apply(FILM, [{ kind: 'setTrack', trackId: 'v1', locked: true }], 'agent')).toThrow(
      /Only a person/,
    );
    const muted = apply(FILM, [{ kind: 'setTrack', trackId: 'a1', muted: true }], 'agent');
    expect(track(muted, 'a1').attrs['muted']).toBe(true);
  });

  it('rejects unknown tracks, empty changes and non-boolean flags', () => {
    expect(() => apply(FILM, [{ kind: 'setTrack', trackId: 'v9', muted: true }])).toThrow(
      /Unknown track/,
    );
    expect(() => validateEditCommand({ kind: 'setTrack', trackId: 'v1' })).toThrow(/at least one/);
    expect(() => validateEditCommand({ kind: 'setTrack', trackId: 'v1', muted: 'yes' })).toThrow(
      /boolean/,
    );
    expect(() =>
      validateEditCommand({ kind: 'setTrack', trackId: 'v1', muted: true, solo: true }),
    ).toThrow(/Unexpected property "solo"/);
  });

  it('undo restores only the flags that changed', () => {
    const before = parseFilmComposition(
      apply(FILM, [{ kind: 'setTrack', trackId: 'v1', hidden: true }]),
      TB,
    );
    expect(
      invertEditCommands(before, [
        { kind: 'setTrack', trackId: 'v1', muted: true },
        { kind: 'setTrack', trackId: 'v1', muted: false, locked: true },
      ]),
    ).toEqual([
      { kind: 'setTrack', trackId: 'v1', muted: true, locked: false },
      { kind: 'setTrack', trackId: 'v1', muted: false },
    ]);
    expect(invertEditCommands(before, [{ kind: 'setTrack', trackId: 'zz', muted: true }])).toBe(
      null,
    );
  });
});
