import type { EditCommand, ProjectMetadata } from '@kator/contracts';
import { createRationalTime, parseFilmComposition, validateAndCompileEditBatch } from '@kator/core';
import { describe, expect, it } from 'vitest';
import { predictEdit, replayPendingEdits } from './optimistic-edit.js';

const TB = { rateNumerator: 30, rateDenominator: 1 };
const f = (frames: number) => createRationalTime(String(frames), 30, 1);

const FILM = `<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body>
<section id="v1">
<video id="clip-01" src="assets/originals/a.mp4#t=0,4" at="0"></video>
<video id="clip-02" src="assets/originals/a.mp4#t=4,6" at="4"></video>
</section>
</body></html>`;

const META: ProjectMetadata = {
  schemaVersion: 1,
  projectId: 'proj-1',
  name: 'Prediction fixture',
  defaultTimebase: TB,
  activeRevision: 'rev-0003',
  locks: [{ clipId: 'clip-02', property: 'move' }],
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
const DOC = parseFilmComposition(FILM, TB);

/** What the server compiles from its own film.html for the same edit. */
function serverResult(commands: readonly EditCommand[]) {
  return validateAndCompileEditBatch({
    html: FILM,
    metadata: META,
    currentRevision: 'rev-0003',
    request: {
      projectId: 'proj-1',
      baseRevision: 'rev-0003',
      requestId: 'r',
      actor: 'human',
      commands,
    },
  }).document;
}

describe('predictEdit', () => {
  it('predicts the same timeline the server produces', () => {
    const split: EditCommand[] = [
      { kind: 'split', clipId: 'clip-01', at: f(45), newClipId: 'clip-03' },
    ];
    const prediction = predictEdit(META, DOC, split);
    expect(prediction).toEqual({ ok: true, document: serverResult(split) });
  });

  it('refuses locally with the server error format, so the same notice applies', () => {
    const prediction = predictEdit(META, DOC, [
      { kind: 'move', clipId: 'clip-02', trackId: 'v1', at: f(200) },
    ]);
    expect(prediction.ok).toBe(false);
    expect(!prediction.ok && prediction.message).toMatch(/^LOCKED_PROPERTY: /);
  });
});

describe('replayPendingEdits', () => {
  it('replays edits still waiting on top of the newly confirmed state, in order', () => {
    const pending: EditCommand[][] = [
      [{ kind: 'split', clipId: 'clip-01', at: f(30), newClipId: 'clip-03' }],
      [{ kind: 'trim', clipId: 'clip-03', sourceIn: f(30), sourceOut: f(90) }],
    ];
    const replayed = replayPendingEdits(META, DOC, pending);
    const clip3 = replayed?.tracks[0]?.clips.find((c) => c.id === 'clip-03');
    expect(clip3?.sourceOut).toEqual(f(90));
  });

  it('returns null when a waiting edit no longer applies', () => {
    expect(
      replayPendingEdits(META, DOC, [[{ kind: 'join', clipId: 'clip-01', nextClipId: 'clip-09' }]]),
    ).toBeNull();
  });
});
