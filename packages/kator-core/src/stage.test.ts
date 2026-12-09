import type { EditCommand, ProjectMetadata } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import {
  CoreValidationError,
  createRationalTime,
  invertEditCommands,
  parseFilmComposition,
  serializeFilmComposition,
  toStageSide,
  validateAndCompileEditBatch,
  validateEditCommand,
} from './index.js';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);

const META: ProjectMetadata = {
  schemaVersion: 1,
  projectId: 'proj-1',
  name: 'Stage fixture',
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
</body>
</html>
`;

function apply(html: string, commands: readonly EditCommand[]): string {
  return validateAndCompileEditBatch({
    html,
    metadata: META,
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

describe('stage size', () => {
  it('keeps width and height through save and reload', () => {
    // Saving used to drop "width=", so a custom width fell back to 1920 on the next read.
    const custom = serializeFilmComposition({ ...doc(FILM), width: 1080, height: 1920 });
    expect(custom).toContain('content="width=1080, height=1920"');
    expect(doc(custom)).toMatchObject({ width: 1080, height: 1920 });
    const again = apply(custom, [{ kind: 'move', clipId: 'clip-01', trackId: 'v1', at: f(0) }]);
    expect(doc(again)).toMatchObject({ width: 1080, height: 1920 });
  });

  it('sets the stage and leaves clips alone', () => {
    const next = apply(FILM, [{ kind: 'setStage', width: 1080, height: 1350 }]);
    const parsed = doc(next);
    expect(parsed).toMatchObject({ width: 1080, height: 1350 });
    expect(parsed.tracks[0]?.clips.map((c) => c.id)).toEqual(['clip-01']);
  });

  it('refuses odd, out-of-range and non-integer sides', () => {
    const bad: unknown[] = [
      { kind: 'setStage', width: 1081, height: 1080 },
      { kind: 'setStage', width: 8, height: 1080 },
      { kind: 'setStage', width: 1920, height: 8000 },
      { kind: 'setStage', width: 1920.5, height: 1080 },
      { kind: 'setStage', width: '1920', height: 1080 },
      { kind: 'setStage', width: 1920, height: 1080, extra: true },
    ];
    for (const raw of bad) {
      expect(() => validateEditCommand(raw)).toThrow(CoreValidationError);
    }
    expect(() => apply(FILM, [{ kind: 'setStage', width: 1081, height: 1080 }])).toThrow(/even/);
  });

  it('is undone by setting the previous size back', () => {
    const edit: EditCommand[] = [
      { kind: 'setStage', width: 1080, height: 1920 },
      { kind: 'setStage', width: 1080, height: 1080 },
    ];
    const inverse = invertEditCommands(doc(FILM), edit);
    expect(inverse).toEqual([
      { kind: 'setStage', width: 1080, height: 1920 },
      { kind: 'setStage', width: 1920, height: 1080 },
    ]);
    const restored = apply(apply(FILM, edit), inverse ?? []);
    expect(doc(restored)).toMatchObject({ width: 1920, height: 1080 });
  });

  it('rounds footage sizes to sides the server accepts', () => {
    expect(toStageSide(1081)).toBe(1082);
    expect(toStageSide(719)).toBe(720);
    expect(toStageSide(4)).toBe(16);
    expect(toStageSide(10000)).toBe(7680);
  });
});
