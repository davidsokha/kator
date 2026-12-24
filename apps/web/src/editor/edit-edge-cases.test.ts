import { describe, expect, it } from 'vitest';
import { rationalTimeToSeconds } from '@kator/core';
import { copyClips, planPaste } from './clipboard-planning.js';
import {
  planMove,
  planMoveClips,
  planSetCaption,
  planSlip,
  planTrimEdge,
  type EditPlan,
} from './edit-planning.js';
import { FILM, Film } from './film-fixture.test-support.js';
import { planFreezeFrame } from './ripple-planning.js';

const reason = (plan: EditPlan) => (plan.ok ? null : plan.reason);
const freeze = (film: Film, clipId: string, frame: number) =>
  planFreezeFrame(
    film.view,
    { clipId, newClipId: 'still', frame, mediaId: 'one', atSeconds: 0 },
    'silent',
  );
/** The film with one subtitle, timed in milliseconds. */
const captioned = (startMs: number, endMs: number) => {
  const film = new Film();
  return film.run(planSetCaption(film.view, { clipId: 'cap', startMs, endMs, text: 'Hi' }));
};
const link = (film: Film, ...clipIds: string[]) =>
  film.run({
    ok: true,
    commands: [{ kind: 'setLink', clipIds, linkId: 'k9' }],
    preview: { start: 0, length: 0 },
    summary: 'link',
  });

describe('linked clips that get in each other’s way', () => {
  it('does not put a clip on top of its linked partner on another track', () => {
    const film = new Film(FILM.replace('at="7"', 'at="1"'));
    link(film, 'music', 's1');
    expect(reason(planMove(film.view, 'music', 0, 'a1'))).toMatch(/linked clip is in the way/);
    film.run(planMove(film.view, 'music', 12));
    expect(film.spans()).toMatchObject({ music: 'a2 36-60', s1: 'a1 12-108' });
  });

  it('moves the later of two linked pictures away for a freeze frame', () => {
    const film = link(new Film(), 'p1', 'p2');
    film.run(freeze(film, 'p2', 96));
    expect(film.spans()).toMatchObject({ p1: 'v1 0-96', still: 'v1 96-144', p2: 'v1 144-192' });
  });

  it('refuses a freeze frame that would cover a clip which has to stay', () => {
    const film = new Film(
      FILM.replace(
        '<section id="a1"',
        '<section id="v2"><video id="o1" src="assets/originals/two.mp4#t=0,2" at="0" data-kator-link="k2"></video></section><section id="a1"',
      ).replace('id="music"', 'id="music" data-kator-link="k2"'),
    );
    film.run({
      ok: true,
      commands: [{ kind: 'setTrack', trackId: 'a2', locked: true }],
      preview: { start: 0, length: 0 },
      summary: 'lock',
    });
    // o1 cannot leave its sound, which is on a locked track.
    expect(reason(freeze(film, 'o1', 0))).toMatch(/cover a later clip that cannot move/);
  });
});

describe('clips that start or end between frames', () => {
  it('slips only by the whole frames there are', () => {
    const film = new Film(FILM.replace('two.mp4#t=1,3', 'two.mp4#t=0.03,2.03'));
    expect(planSlip(film.view, 'p2', -5).ok).toBe(false);
    film.run(planSlip(film.view, 'p2', 999));
    expect(rationalTimeToSeconds(film.clip('p2').durationTime)).toBe(2);
    expect(rationalTimeToSeconds(film.clip('p2').sourceOut!)).toBeLessThanOrEqual(4);
  });

  it('keeps subtitles on the timeline when a group moves, one is pasted or one is trimmed', () => {
    const film = captioned(30, 1000);
    const plan = planMoveClips(film.view, 'music', ['music', 'cap'], -5);
    expect(plan.ok).toBe(false);
    film.run(planPaste(film.view, copyClips(film.view, ['cap', 'p2'])!, 200));

    const pasted = captioned(30, 135);
    const copied = copyClips(pasted.view, ['cap'])!;
    pasted.run({
      ok: true,
      commands: [{ kind: 'removeClip', clipId: 'cap' }],
      preview: { start: 0, length: 0 },
      summary: 'remove',
    });
    pasted.run(planPaste(pasted.view, copied, 0));
    const cue = pasted.view.clips.find((clip) => clip.caption)!.caption!;
    expect(cue.startMs).toBeGreaterThanOrEqual(0);
    expect(cue.endMs - cue.startMs).toBe(105);

    const short = captioned(0, 110);
    expect(planTrimEdge(short.view, 'cap', 'start', 1).ok).toBe(false);
    short.run(planTrimEdge(short.view, 'cap', 'end', 1));
    expect(short.clip('cap').caption?.startMs).toBe(0);
  });

  it('moves a subtitle of the shortest length without making it shorter', () => {
    const film = captioned(1000, 1100);
    film.run(planMove(film.view, 'cap', 1));
    const { startMs, endMs } = film.clip('cap').caption!;
    expect(endMs - startMs).toBeGreaterThanOrEqual(100);
  });
});
