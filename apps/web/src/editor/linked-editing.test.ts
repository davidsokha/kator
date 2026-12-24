import { describe, expect, it } from 'vitest';
import type { EditCommand, ProjectMetadata } from '@kator/contracts';
import { createRationalTime, parseFilmComposition, validateAndCompileEditBatch } from '@kator/core';
import {
  linkedPartners,
  planEditIntent,
  planInsertMedia,
  planLink,
  planMove,
  planPlaceMedia,
  planRestoreAudio,
  planSeparateAudio,
  planSplit,
  planTrimEdge,
  planUnlink,
  snapDelta,
  toFrames,
  type EditPlan,
} from './edit-planning.js';
import { FILM, Film, t } from './film-fixture.test-support.js';
import { playbackView } from './playback-view.js';
import { clipAtPreviewPoint } from './preview-hit-test.js';
import { planRippleRemove, planSpeed, speedForDuration } from './ripple-planning.js';
import { projectSnapshotToWorkspaceView, type WorkspaceProjectView } from './workspace-store.js';

const reason = (plan: EditPlan) => (plan.ok ? null : plan.reason);

describe('linked clips', () => {
  it('moves, trims and splits with its sound', () => {
    const film = new Film();
    film.run(planTrimEdge(film.view, 'p1', 'end', -24));
    expect(film.spans()).toMatchObject({ p1: 'v1 0-72', s1: 'a1 0-72' });
    film.run(planMove(film.view, 's1', 12));
    expect(film.spans()).toMatchObject({ p1: 'v1 12-84', s1: 'a1 12-84' });
    film.run(planSplit(film.view, 'p1', 40));
    const halves = film.view.clips.filter((clip) => clip.mediaId === 'one');
    expect(halves).toHaveLength(4);
    // Each half keeps its own sound: moving the second leaves the first where it is.
    const second = halves.find((clip) => clip.trackId === 'v1' && clip.id !== 'p1')!;
    expect(linkedPartners(film.view, second).map((clip) => clip.trackId)).toEqual(['a1']);
    expect(linkedPartners(film.view, film.clip('p1')).map((clip) => clip.id)).toEqual(['s1']);
  });

  it('removes the sound with the picture, and one alone after unlinking', () => {
    const film = new Film();
    const both = planEditIntent(film.view, { kind: 'remove' }, t(0), ['p1']);
    expect(both.ok && both.commands).toHaveLength(2);
    film.run(planEditIntent(film.view, { kind: 'toggle_link' }, t(0), ['p1']));
    expect(film.clip('p1').linkId).toBeUndefined();
    film.run(planEditIntent(film.view, { kind: 'remove' }, t(0), ['s1']));
    expect(Object.keys(film.spans())).toEqual(['p1', 'p2', 'music']);
    film.run(planRestoreAudio(film.view, 'p1'));
    expect(film.clip('p1').embeddedAudio).toBeUndefined();
  });

  it('links a chosen picture and sound, and says what is missing otherwise', () => {
    const film = new Film();
    expect(reason(planLink(film.view, ['p1', 'p2']))).toMatch(/video clip and an audio clip/);
    expect(reason(planUnlink(film.view, ['p2']))).toMatch(/not linked/);
    film.run(planLink(film.view, ['p2', 'music']));
    expect(film.clip('p2').linkId).toBe(film.clip('music').linkId);
    // Linking clips from different files does not silence the picture.
    expect(film.clip('p2').embeddedAudio).toBeUndefined();
  });

  it('refuses to move a picture whose linked sound is locked', () => {
    const film = new Film(FILM, [{ clipId: 's1', property: 'move' }]);
    expect(planMove(film.view, 'p1', 200).ok).toBe(false);
  });

  it('does not snap a dragged clip to its own sound', () => {
    const { view } = new Film();
    // p1 starts at 0, so only the sound's end at 96 is near its own end after a small move.
    expect(snapDelta(view, 'p1', 'end', 300, 4, 1000)).toBe(300);
    const film = new Film().run(planMove(view, 'p1', 300));
    expect(snapDelta(film.view, 'p1', 'move', 3, 4, 1000)).toBe(3);
  });
});

describe('placing a video', () => {
  const inserted = (film: Film, before: ReadonlySet<string>) =>
    film.view.clips.filter((clip) => !before.has(clip.id));

  it('makes a linked picture and sound by default, or only the part asked for', () => {
    const film = new Film();
    const ids = new Set(film.view.clips.map((clip) => clip.id));
    film.run(planInsertMedia(film.view, 'one', 'v1', 240));
    const [picture, sound] = inserted(film, ids);
    expect([picture?.trackId, sound?.trackId]).toEqual(['v1', 'a1']);
    expect(picture?.embeddedAudio).toBe(false);
    expect(picture?.linkId).toBeTruthy();
    expect(sound?.linkId).toBe(picture?.linkId);

    const videoOnly = new Film();
    videoOnly.run(planPlaceMedia(videoOnly.view, 'one', 240, 'video'));
    const only = inserted(videoOnly, ids);
    expect(only.map((clip) => [clip.trackId, clip.embeddedAudio, clip.linkId])).toEqual([
      ['v1', false, undefined],
    ]);

    const audioOnly = new Film();
    audioOnly.run(planPlaceMedia(audioOnly.view, 'one', 0, 'audio'));
    const heard = inserted(audioOnly, ids);
    // a1 is taken at the playhead; a2 is free there until the music starts.
    expect(heard.map((clip) => [clip.trackId, toFrames(clip.startTime, film.view)])).toEqual([
      ['a2', 0],
    ]);
    expect(heard[0]?.linkId).toBeUndefined();
  });

  it('keeps a silent video in one clip and has no sound of it to add', () => {
    const film = new Film();
    const plan = planPlaceMedia(film.view, 'silent', 240);
    expect(plan.ok && plan.commands).toHaveLength(1);
    expect(reason(planPlaceMedia(film.view, 'silent', 240, 'audio'))).toMatch(/no sound/);
    const videoOnly = planPlaceMedia(film.view, 'silent', 240, 'video');
    expect(videoOnly.ok && 'embeddedAudio' in videoOnly.commands[0]!).toBe(false);
  });

  it('puts only the sound on an audio track', () => {
    const film = new Film();
    expect(planInsertMedia(film.view, 'one', 'a1', 240).ok).toBe(false);
    const plan = planInsertMedia(film.view, 'one', 'a1', 240, true, 'audio');
    expect(plan.ok && plan.commands).toHaveLength(1);
    film.run(plan);
  });

  it('separates the sound of a clip already on the timeline', () => {
    const film = new Film().run(planSeparateAudio(new Film().view, 'p2'));
    const [sound] = linkedPartners(film.view, film.clip('p2'));
    expect(film.clip('p2').embeddedAudio).toBe(false);
    expect(film.spans()[sound!.id]).toBe('a1 96-144');
  });
});

describe('ripple delete', () => {
  it('closes the gap on every track when a picture on the main track goes', () => {
    const film = new Film().run(planRippleRemove(new Film().view, ['p1']));
    expect(film.spans()).toEqual({ p2: 'v1 0-48', music: 'a2 72-96' });
  });

  it('closes only its own track for a clip elsewhere', () => {
    const film = new Film();
    film.run(planInsertMedia(film.view, 'one', 'a2', 240, false, 'audio'));
    const added = film.view.clips.at(-1)!.id;
    film.run(planRippleRemove(film.view, ['music']));
    expect(film.spans()).toMatchObject({ p1: 'v1 0-96', p2: 'v1 96-144', [added]: 'a2 216-336' });
  });

  it('leaves the project alone when locked clips are in the way', () => {
    const film = new Film(FILM, [{ clipId: 'p1', property: 'move' }]);
    expect(planRippleRemove(film.view, ['p1']).ok).toBe(false);
  });
});

describe('speed and duration', () => {
  it('changes the picture and its sound together and moves what follows', () => {
    const film = new Film().run(planSpeed(new Film().view, 'p1', { speed: 2, ripple: true }));
    expect(film.spans()).toEqual({
      p1: 'v1 0-48',
      s1: 'a1 0-48',
      p2: 'v1 48-96',
      music: 'a2 120-144',
    });
    expect([film.clip('p1').speed, film.clip('s1').speed]).toEqual([2, 2]);
    film.run(planSpeed(film.view, 'p1', { speed: 1, ripple: true }));
    expect(film.spans()).toEqual(new Film().spans());
  });

  it('does not cover the next clip unless asked to move it', () => {
    const { view } = new Film();
    expect(reason(planSpeed(view, 'p1', { speed: 0.5, ripple: false }))).toMatch(/cover the next/);
    expect(planSpeed(view, 'p1', { speed: 0.5, ripple: true }).ok).toBe(true);
    expect(planSpeed(view, 'p1', { speed: 20, ripple: true }).ok).toBe(false);
  });

  it('finds the speed for a wanted length', () => {
    const film = new Film();
    const speed = speedForDuration(film.view, film.clip('p1'), 70);
    film.run(planSpeed(film.view, 'p1', { speed, ripple: true }));
    expect(film.spans()['p1']).toBe('v1 0-70');
    expect(speedForDuration(film.view, film.clip('p1'), 96)).toBe(1);
  });
});

describe('preview of linked clips', () => {
  it('plays a matching pair as one clip and an edited pair as two', () => {
    const film = new Film();
    expect(playbackView(film.view).project?.clips.map((clip) => clip.id)).toEqual([
      'p1',
      'p2',
      'music',
    ]);
    expect(playbackView(film.view).sounds.get('p1')).toEqual({ trackId: 'a1', muted: false });
    film.run(planUnlink(film.view, ['p1']));
    expect(playbackView(film.view).project?.clips).toHaveLength(4);
    expect(playbackView(film.view).sounds.get('p1')?.muted).toBe(true);
  });

  it('finds the picture under a click, and nothing beside it or on a hidden track', () => {
    const { view } = new Film();
    const center = { x: 960, y: 540 };
    expect(clipAtPreviewPoint(view, t(10), center)?.id).toBe('p1');
    expect(clipAtPreviewPoint(view, t(100), center)?.id).toBe('p2');
    expect(clipAtPreviewPoint(view, t(160), center)).toBeNull();
    const small = {
      ...view,
      clips: view.clips.map((clip) =>
        clip.id === 'p1'
          ? { ...clip, framing: { mode: 'fit' as const, zoom: 0.5, x: 0, y: 0 } }
          : clip,
      ),
    };
    expect(clipAtPreviewPoint(small, t(10), { x: 20, y: 20 })).toBeNull();
    const hidden = { ...view, tracks: view.tracks.map((track) => ({ ...track, hidden: true })) };
    expect(clipAtPreviewPoint(hidden, t(10), center)).toBeNull();
  });
});
