import { describe, expect, it } from 'vitest';
import { copyClips, planPaste, type ClipClipboard } from './clipboard-planning.js';
import {
  planEditIntent,
  planInsertMedia,
  planMoveClips,
  planPlaceMedia,
  planTrimEdge,
  snapDelta,
  type EditPlan,
} from './edit-planning.js';
import { FILM, Film, t } from './film-fixture.test-support.js';
import { planRippleTrim } from './ripple-planning.js';

const reason = (plan: EditPlan) => (plan.ok ? null : plan.reason);
/** The film with a caption track; cues are given in milliseconds. */
const captioned = (...cues: readonly (readonly [string, number, number])[]) => {
  const film = new Film();
  return film.run({
    ok: true,
    commands: [
      { kind: 'addTrack', trackId: 't-captions', trackKind: 'captions' },
      ...cues.map(([clipId, startMs, endMs]) => ({
        kind: 'setCaption' as const,
        trackId: 't-captions',
        cue: { clipId, startMs, endMs, text: clipId },
      })),
    ],
    preview: { start: 0, length: 0 },
    summary: 'captions',
  });
};

describe('placing a marked part of a source', () => {
  it('uses only the marked frames, for the picture and its sound', () => {
    const film = new Film();
    film.run(planPlaceMedia(film.view, 'one', 200, 'both', { start: 24, end: 60 }));
    const added = film.view.clips.filter((clip) => film.spans()[clip.id]?.endsWith('200-236'));
    expect(added).toHaveLength(2);
    for (const clip of added) {
      expect(clip.sourceIn).toEqual(t(24));
      expect(clip.sourceOut).toEqual(t(60));
    }
  });

  it('checks for free space with the marked length, not the whole length', () => {
    // Free on v1 from 144; the 4 s source only fits on a2 or v1 for its marked part elsewhere.
    const film = new Film(FILM.replace('at="4"', 'at="5"'));
    film.run(planPlaceMedia(film.view, 'two', 96, 'video', { start: 0, end: 24 }));
    expect(Object.values(film.spans())).toContain('v1 96-120');
  });

  it('refuses an empty part and stops at the end of the source', () => {
    const film = new Film();
    expect(
      planInsertMedia(film.view, 'one', 'v1', 200, false, 'video', { start: 30, end: 30 }).ok,
    ).toBe(false);
    film.run(planInsertMedia(film.view, 'one', 'v1', 200, false, 'video', { start: 96, end: 999 }));
    expect(Object.values(film.spans())).toContain('v1 200-224');
  });
});

describe('moving several clips', () => {
  it('moves the group with everything linked to it, keeping distances', () => {
    const film = new Film();
    film.run(planMoveClips(film.view, 'p2', ['p1', 'p2'], 10));
    expect(film.spans()).toMatchObject({
      p1: 'v1 10-106',
      s1: 'a1 10-106',
      p2: 'v1 106-154',
      music: 'a2 168-192',
    });
  });

  it('stops the whole group at the start of the timeline and at other clips', () => {
    const film = new Film();
    film.run(planMoveClips(film.view, 'p2', ['p1', 'p2'], 20));
    film.run(planMoveClips(film.view, 'p2', ['p1', 'p2'], -500));
    expect(film.spans()).toMatchObject({ p1: 'v1 0-96', p2: 'v1 96-144' });
    // p2 and the music cannot go left of p1's end.
    expect(reason(planMoveClips(film.view, 'p2', ['p2', 'music'], -5))).toMatch(/no free space/);
  });

  it("changes track only for clips on the dragged clip's track", () => {
    const film = new Film();
    film.run({
      ok: true,
      commands: [{ kind: 'addTrack', trackId: 'v2', trackKind: 'video' }],
      preview: { start: 0, length: 0 },
      summary: 'track',
    });
    film.run(planMoveClips(film.view, 'p1', ['p1', 'p2'], 5, 'v2'));
    expect(film.spans()).toMatchObject({ p1: 'v2 5-101', p2: 'v2 101-149', s1: 'a1 5-101' });
  });

  it('moves subtitles along and refuses when one clip is locked', () => {
    const film = captioned(['cap-a', 500, 1500]);
    film.run(planMoveClips(film.view, 'p1', ['p1', 'p2', 'cap-a'], 24));
    expect(film.clip('cap-a').caption).toMatchObject({ startMs: 1500, endMs: 2500 });

    const locked = new Film(FILM, [{ clipId: 'p2', property: 'move' }]);
    expect(reason(planMoveClips(locked.view, 'p1', ['p1', 'p2'], 5))).toMatch(/locked/);
  });

  it('nudges every selected clip and does not snap to clips that move along', () => {
    const film = new Film();
    film.run(planEditIntent(film.view, { kind: 'nudge', frames: 1 }, t(0), ['p1', 'p2']));
    expect(film.spans()).toMatchObject({ p1: 'v1 1-97', p2: 'v1 97-145' });
    const moving = new Set(['p1', 's1', 'p2']);
    expect(snapDelta(film.view, 'p2', 'move', 2, 3, 9999, moving)).toBe(2);
  });
});

describe('copy and paste', () => {
  const copy = (film: Film, ...ids: string[]): ClipClipboard => copyClips(film.view, ids)!;

  it('pastes a linked pair with its settings and a link of its own', () => {
    const film = new Film();
    film.run({
      ok: true,
      commands: [
        { kind: 'setSpeed', clipId: 'p1', speed: 2 },
        { kind: 'setSpeed', clipId: 's1', speed: 2 },
        { kind: 'setClipAudio', clipId: 's1', volume: 40, duckOthers: null },
      ],
      preview: { start: 0, length: 0 },
      summary: 'settings',
    });
    const plan = planPaste(film.view, copy(film, 'p1'), 300);
    if (!plan.ok) throw new Error(plan.reason);
    film.run(plan);
    const [picture, sound] = plan.pastedClipIds.map((id) => film.clip(id));
    expect(film.spans()[picture!.id]).toBe('v1 300-348');
    expect(film.spans()[sound!.id]).toBe('a1 300-348');
    expect(picture).toMatchObject({ speed: 2, embeddedAudio: false });
    expect(sound).toMatchObject({ speed: 2, volume: 40 });
    expect(picture!.linkId).toBe(sound!.linkId);
    expect(picture!.linkId).not.toBe('k1');
  });

  it('keeps distances and never covers a clip: an occupied place goes to a new track', () => {
    const film = new Film();
    const plan = planPaste(film.view, copy(film, 'p2', 'music'), 100);
    if (!plan.ok) throw new Error(plan.reason);
    film.run(plan);
    const spans = plan.pastedClipIds.map((id) => film.spans()[id]);
    expect(spans).toContain('v2 100-148');
    // The music starts 72 frames after p2; its own track is taken there.
    expect(spans.some((span) => /^a[13] 172-196$/.test(span ?? ''))).toBe(true);
    expect(film.spans()).toMatchObject({ p1: 'v1 0-96', p2: 'v1 96-144', music: 'a2 168-192' });
  });

  it('pastes subtitles in a free place and refuses an occupied one', () => {
    const film = captioned(['cap-a', 0, 1000]);
    const copied = copy(film, 'cap-a');
    expect(reason(planPaste(film.view, copied, 12))).toMatch(/already subtitles/);
    film.run(planPaste(film.view, copied, 48));
    expect(
      film.view.clips.filter((clip) => clip.caption).map((clip) => clip.caption!.startMs),
    ).toEqual([0, 2000]);
  });

  it('refuses clips of another project and media that is gone', () => {
    const film = new Film();
    const copied = copy(film, 'p2');
    expect(reason(planPaste(film.view, { ...copied, projectId: 'other' }, 0))).toMatch(/project/);
    const gone = { ...film.view, media: film.view.media.filter((item) => item.id !== 'two') };
    expect(reason(planPaste(gone, copied, 300))).toMatch(/unavailable/);
    expect(copyClips(film.view, [])).toBeNull();
  });

  it('puts a clip back after it was cut', () => {
    const film = new Film();
    const copied = copy(film, 'p2');
    film.run(planEditIntent(film.view, { kind: 'remove' }, t(0), ['p2']));
    film.run(planPaste(film.view, copied, 96));
    expect(Object.values(film.spans())).toContain('v1 96-144');
  });
});

describe('ripple trim', () => {
  it('shortens the end and pulls the film along, sound and subtitles included', () => {
    const film = captioned(['cap-b', 4500, 5500]);
    film.run(planRippleTrim(film.view, 'p1', 'end', -24));
    expect(film.spans()).toMatchObject({
      p1: 'v1 0-72',
      s1: 'a1 0-72',
      p2: 'v1 72-120',
      music: 'a2 144-168',
    });
    expect(film.clip('cap-b').caption).toMatchObject({ startMs: 3500, endMs: 4500 });
  });

  it('keeps the clip start when its start is trimmed', () => {
    const film = new Film();
    film.run(planRippleTrim(film.view, 'p1', 'start', 24));
    expect(film.spans()).toMatchObject({ p1: 'v1 0-72', s1: 'a1 0-72', p2: 'v1 72-120' });
    expect(film.clip('p1').sourceIn).toEqual(t(24));
    expect(film.clip('s1').sourceIn).toEqual(t(24));
  });

  it('extends past a neighbour, as far as the source goes, by pushing it', () => {
    const film = new Film();
    expect(planTrimEdge(film.view, 'p1', 'end', 48).ok).toBe(false);
    film.run(planRippleTrim(film.view, 'p1', 'end', 48));
    // 24 frames of source are left.
    expect(film.spans()).toMatchObject({ p1: 'v1 0-120', s1: 'a1 0-120', p2: 'v1 120-168' });
  });

  it('uncovers frames at the start by pushing what follows', () => {
    const film = new Film();
    film.run(planRippleTrim(film.view, 'p2', 'start', -12));
    expect(film.spans()).toMatchObject({ p1: 'v1 0-96', p2: 'v1 96-156', music: 'a2 180-204' });
    expect(film.clip('p2').sourceIn).toEqual(t(12));
  });

  it('moves only its own track when the clip is not on the main picture track', () => {
    const film = new Film();
    film.run(planInsertMedia(film.view, 'two', 'a2', 192, false, 'audio'));
    film.run(planRippleTrim(film.view, 'music', 'end', -12));
    expect(film.spans()).toMatchObject({ p1: 'v1 0-96', p2: 'v1 96-144', music: 'a2 168-180' });
    expect(Object.values(film.spans())).toContain('a2 180-276');
  });

  it('refuses when a clip behind it is locked', () => {
    const film = new Film(FILM, [{ clipId: 'p2', property: 'move' }]);
    expect(reason(planRippleTrim(film.view, 'p1', 'end', -24))).toMatch(/locked against moving/);
  });

  it('trims to the playhead', () => {
    const film = new Film();
    film.run(
      planEditIntent(film.view, { kind: 'trim_to_playhead', edge: 'start', ripple: true }, t(30), [
        'p1',
      ]),
    );
    expect(film.spans()).toMatchObject({ p1: 'v1 0-66', p2: 'v1 66-114' });
  });
});
