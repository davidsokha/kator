import type { EditRequest, ProjectMetadata } from '@kator/contracts';
import { describe, expect, it } from 'vitest';
import {
  MOTION_ATTR,
  createRationalTime,
  parseClipMotionSequence,
  parseFilmComposition,
  planMotionSequence,
  validateAndCompileEditBatch,
  validateEditCommand,
} from './index.js';

const f = (frames: number) => createRationalTime(String(frames), 30, 1);
const timebase = { rateNumerator: 30, rateDenominator: 1 };
const HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=1080, height=1920"></head>
<body>
<section id="v1"></section>
<section id="t1"></section>
<section id="a1"></section>
</body>
</html>`;
const META: ProjectMetadata = {
  schemaVersion: 1,
  projectId: 'proj-motion',
  name: 'Motion',
  defaultTimebase: timebase,
  activeRevision: 'rev-1',
  locks: [],
  assets: [
    {
      assetId: 'motion-abc',
      aliasPath: 'assets/originals/motion-abc.mp4',
      locator: '/readonly/motion-abc.mp4',
      sha256: 'a'.repeat(64),
      duration: f(132),
      codec: 'h264',
      width: 1080,
      height: 1920,
      readOnly: true,
    },
  ],
};
const motion = {
  sequenceId: 'combo-1',
  sequence: {
    packId: 'kator-mannequin@1' as const,
    moves: [{ moveId: 'jab' }, { moveId: 'cross', speed: 0.5, pauseAfterMs: 200 }],
  },
};
const insert = {
  kind: 'insertClip' as const,
  clipId: 'motion-combo-1-picture',
  mediaId: 'motion-abc',
  trackId: 'v1',
  at: f(0),
  sourceIn: f(0),
  sourceOut: f(132),
  motion,
};

function compile(commands: EditRequest['commands']) {
  return validateAndCompileEditBatch({
    html: HTML,
    metadata: META,
    currentRevision: 'rev-1',
    request: {
      projectId: META.projectId,
      baseRevision: 'rev-1',
      requestId: 'req-1',
      actor: 'agent',
      commands,
    },
  });
}

describe('motion sequence clip contract', () => {
  it('stores the normalized sequence on its picture clip in film.html', () => {
    const compiled = compile([insert]);
    expect(compiled.nextHtml).toContain(MOTION_ATTR);
    const parsed = parseFilmComposition(compiled.nextHtml, timebase);
    const clip = parsed.tracks[0]!.clips[0]!;
    const raw = clip.attrs[MOTION_ATTR];
    expect(typeof raw).toBe('string');
    expect(parseClipMotionSequence(raw as string)).toEqual({
      sequenceId: 'combo-1',
      sequence: {
        packId: 'kator-mannequin@1',
        background: 'studio_dark',
        moves: [
          { moveId: 'jab', speed: 1, pauseAfterMs: 0 },
          { moveId: 'cross', speed: 0.5, pauseAfterMs: 200 },
        ],
      },
    });
  });

  it('refuses malformed motion data and motion on an audio clip', () => {
    for (const bad of [
      { ...insert, motion: { ...motion, sequenceId: '../x' } },
      { ...insert, motion: { ...motion, extra: true } },
      { ...insert, motion: { ...motion, sequence: { ...motion.sequence, moves: [] } } },
      {
        ...insert,
        motion: { ...motion, sequence: { ...motion.sequence, moves: [{ moveId: 'kick' }] } },
      },
      { ...insert, motion: { sequenceId: 'x' } },
    ]) {
      expect(() => validateEditCommand(bad)).toThrow();
    }
    expect(() =>
      compile([
        {
          ...insert,
          clipId: 'motion-bad-audio',
          trackId: 'a1',
        },
      ]),
    ).toThrow(/video clip on a video track/);
    expect(() =>
      compile([
        {
          ...insert,
          clipId: 'motion-bad-track',
          trackId: 't1',
        },
      ]),
    ).toThrow(/video track/);
  });

  it('refuses a motion sequence whose timing exceeds the plan limits', () => {
    expect(() =>
      compile([
        {
          ...insert,
          motion: {
            sequenceId: 'too-long',
            sequence: {
              packId: 'kator-mannequin@1',
              moves: Array.from({ length: 10 }, () => ({
                moveId: 'cross',
                pauseAfterMs: 5000,
              })),
            },
          },
        },
      ]),
    ).toThrow(/longest is 30 s/);
  });

  it('refuses duplicate motion sequence IDs and malformed saved attributes', () => {
    expect(() =>
      compile([insert, { ...insert, clipId: 'motion-combo-1-other', trackId: 'v1' }]),
    ).toThrow(/Duplicate motion sequence id/);
    const badHtml = HTML.replace(
      '<section id="v1"></section>',
      `<section id="v1"><video id="a" src="assets/originals/motion-abc.mp4#t=0,4.4" at="0" data-kator-motion="not json"></video></section>`,
    );
    expect(() => parseFilmComposition(badHtml, timebase)).toThrow(/unreadable/i);
  });
});
