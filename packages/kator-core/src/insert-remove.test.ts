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

const insert: EditCommand = {
  kind: 'insertClip',
  clipId: 'new-clip',
  mediaId: 'asset-a',
  trackId: 'v2',
  at: f(90),
  sourceIn: f(30),
  sourceOut: f(60),
};

describe('insert/remove contract', () => {
  it.each(['human', 'agent'] as const)('uses the same compiler for %s', (actor) => {
    const compiled = validateAndCompileEditBatch({
      html: FILM,
      metadata: metadata(),
      currentRevision: 'rev-1',
      request: {
        projectId: 'proj-1',
        baseRevision: 'rev-1',
        requestId: 'insert',
        actor,
        commands: [insert, { kind: 'removeClip', clipId: 'clip-01' }],
      },
    });
    const parsed = doc(compiled.nextHtml);
    expect(parsed.tracks[0]?.clips.map((c) => c.id)).toEqual(['clip-02']);
    expect(parsed.tracks[0]?.clips[0]?.at).toEqual(f(90));
    expect(parsed.tracks[1]?.clips[0]?.sourceIn).toEqual(f(30));
    expect(compiled.diff.affectedClipIds).toEqual(['new-clip', 'clip-01']);
  });
  it('reverses insertion without touching other clips', () => {
    const undo = invertEditCommands(doc(FILM), [insert])!;
    expect(doc(apply(apply(FILM, [insert]), undo))).toEqual(doc(FILM));
  });
  it.each([
    { ...insert, mediaId: 'unknown' },
    { ...insert, trackId: 'unknown' },
    { ...insert, clipId: 'clip-01' },
    { ...insert, sourceIn: f(-1) },
    { ...insert, sourceOut: f(301) },
    { ...insert, sourceOut: f(30) },
    { ...insert, at: f(-1) },
    // Audio cannot go on a video track. A video may go on an audio track, where it plays its sound.
    { ...insert, trackId: 'a1', embeddedAudio: false as const },
    { ...insert, trackId: 't1' },
  ])('rejects invalid insertion %# atomically', (command) => {
    const film = FILM.replace(
      '</body>',
      '<section id="a1"></section><section id="t1"></section></body>',
    );
    expect(() => apply(film, [{ kind: 'removeClip', clipId: 'clip-02' }, command])).toThrow(
      CoreValidationError,
    );
    expect(doc(film).tracks[0]?.clips).toHaveLength(2);
  });
  it('rejects source ranges that collapse or overrun during millisecond serialization', () => {
    const precise = (ticks: string) => createRationalTime(ticks, 10_000, 1);
    expect(() => apply(FILM, [{ ...insert, sourceIn: f(0), sourceOut: precise('1') }])).toThrow(
      /start < end/,
    );
    const meta = metadata();
    const duration = precise('1016');
    expect(() =>
      apply(FILM, [{ ...insert, sourceIn: f(0), sourceOut: duration }], {
        ...meta,
        assets: [{ ...meta.assets[0]!, duration }],
      }),
    ).toThrow(/sourceOut runs past the end/);
  });
  it('rejects unknown removal and every property/element lock', () => {
    expect(() => apply(FILM, [{ kind: 'removeClip', clipId: 'absent' }])).toThrow(
      CoreValidationError,
    );
    for (const lock of [
      { clipId: 'clip-01', property: 'trim' },
      { clipId: 'clip-01', elementId: 'headline', property: 'color' },
    ]) {
      expect(() =>
        apply(FILM, [{ kind: 'removeClip', clipId: 'clip-01' }], metadata({ locks: [lock] })),
      ).toThrow(/locks/);
    }
    const locked = FILM.replace('id="v2"', 'id="v2" locked');
    expect(() => apply(locked, [insert])).toThrow(/locked/);
    expect(() =>
      apply(FILM.replace('id="v1"', 'id="v1" locked'), [{ kind: 'removeClip', clipId: 'clip-01' }]),
    ).toThrow(/locked/);
  });
  it('supports registered audio and images only on compatible tracks', () => {
    const film = FILM.replace('</body>', '<section id="a1"></section></body>');
    for (const [codec, suffix, trackId, tag] of [
      ['alac', 'music.m4a', 'a1', 'audio'],
      ['h264', 'wave.mp4', 'v2', 'video'],
      ['png', 'still.png', 'v2', 'img'],
    ]) {
      const meta = metadata();
      const asset = meta.assets[0]!;
      const result = doc(
        apply(film, [{ ...insert, trackId: trackId! }], {
          ...meta,
          assets: [{ ...asset, codec: codec!, aliasPath: `assets/${suffix}` }],
        }),
      );
      expect(result.tracks.find((t) => t.id === trackId)?.clips[0]?.tag).toBe(tag);
    }
  });
});
