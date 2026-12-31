// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { RationalTime } from '@kator/contracts';
import { applyDraft } from './clip-draft.js';
import { copyClips, planPaste } from './clipboard-planning.js';
import { EditorShell } from './EditorShell.js';
import { planClipAudio, planFraming, planSeparateAudio, type EditPlan } from './edit-planning.js';
import { Film, t } from './film-fixture.test-support.js';
import {
  clipAtSource,
  keyframeParts,
  keyframedPlan,
  planClearKeyframes,
  planToggleKeyframe,
  projectAtTime,
  type KeyframeGroup,
} from './keyframe-view.js';
import { planLook, planPasteSettings } from './look-planning.js';
import { framedPictureStyle } from './picture-layout.js';
import { stageOf } from './workspace-store.js';

afterEach(cleanup);

/** Runs an edit as the Inspector does: made on what is shown at the playhead. */
const at = (
  film: Film,
  time: RationalTime,
  make: (clip: ReturnType<Film['clip']>) => EditPlan,
  id = 'p2',
) => {
  const shown = projectAtTime(film.view, [id], time)!;
  const plan = make(shown.clips.find((clip) => clip.id === id)!);
  if (!plan.ok) throw new Error(plan.reason);
  return film.run(keyframedPlan(film.view, plan, time));
};
const key = (film: Film, frame: number, group: KeyframeGroup = 'motion', id = 'p2') =>
  at(film, t(frame), (clip) => planToggleKeyframe(film.view, clip, group, t(frame)), id);
const zoomTo = (film: Film, frame: number, zoom: number) =>
  at(film, t(frame), (clip) =>
    planFraming(['p2'], { ...(clip.framing ?? { mode: 'fit', x: 0, y: 0 }), zoom }),
  );

// p2 plays seconds 1 to 3 of its source from frame 96, at 24 frames a second.
describe('keyframes on a clip', () => {
  it('records a change at the playhead once the setting has a keyframe', () => {
    const film = key(new Film(), 96);
    expect(film.clip('p2').keyframes).toEqual([{ atMs: 1000, zoom: 1, x: 0, y: 0, angle: 0 }]);
    zoomTo(film, 120, 2);
    expect(film.clip('p2').keyframes?.[1]).toEqual({ atMs: 2000, zoom: 2 });
    // The clip's own framing is left alone, and the same moment is changed, not doubled.
    expect(film.clip('p2').framing).toBeUndefined();
    zoomTo(film, 120, 1.5);
    expect(film.clip('p2').keyframes).toHaveLength(2);
    expect(projectAtTime(film.view, ['p2'], t(108))!.clips[1]!.framing?.zoom).toBe(1.25);
    // A setting without keyframes still changes the whole clip.
    at(film, t(108), () => planLook('p2', { ...film.clip('p2').look!, ...LOOK, opacity: 40 }));
    expect(film.clip('p2').look?.opacity).toBe(40);
    expect(film.clip('p2').keyframes).toHaveLength(2);
  });

  it('removes one keyframe, or all of a kind, and keeps what is shown', () => {
    const film = zoomTo(key(new Film(), 96), 120, 2);
    key(film, 120, 'opacity');
    expect(film.clip('p2').keyframes?.[1]).toEqual({ atMs: 2000, zoom: 2, opacity: 100 });
    key(film, 120);
    expect(film.clip('p2').keyframes?.[1]).toEqual({ atMs: 2000, opacity: 100 });
    zoomTo(film, 120, 2);
    at(film, t(108), (clip) => planClearKeyframes(clip, 'motion'));
    expect(film.clip('p2').keyframes).toEqual([{ atMs: 2000, opacity: 100 }]);
    expect(film.clip('p2').framing?.zoom).toBe(1.5);
  });

  it('draws a moving picture between pixels, and shows a drag at once', () => {
    const film = zoomTo(key(new Film(), 96), 143, 1.1);
    const clip = film.clip('p2');
    const media = film.view.media.find((item) => item.id === clip.mediaId);
    const stage = stageOf(film.view);
    const styleAt = (ms: number) => framedPictureStyle(clipAtSource(clip, ms), media, stage)!;
    const scaleAt = (ms: number) =>
      Number(/ scale\((.*?)\)/.exec(String(styleAt(ms).transform))?.[1]);
    expect(scaleAt(1100)).toBeGreaterThan(1);
    expect(scaleAt(1100)).toBeLessThan(1.0001);
    expect(scaleAt(1900)).toBeGreaterThan(scaleAt(1500));
    // The layout stays as it is: its edges go by whole pixels, which made a slow zoom wobble.
    const boxAt = (ms: number) => {
      const { left, top, width, height } = styleAt(ms);
      return { left, top, width, height };
    };
    expect(boxAt(1900)).toEqual(boxAt(1100));
    // An upright video goes by whole pixels even when it is moved; a turn nobody sees prevents it.
    const turnOf = (kind: 'video' | 'image') =>
      / rotate\((.*?)deg\)/.exec(
        String(framedPictureStyle(clipAtSource(clip, 1500), { ...media!, kind }, stage)!.transform),
      )?.[1];
    expect(Number(turnOf('video'))).toBeGreaterThan(0);
    expect(Number(turnOf('video'))).toBeLessThan(0.01);
    expect(turnOf('image')).toBeUndefined();
    const dragged = applyDraft(film.view, {
      kind: 'clip',
      clipId: 'p2',
      framing: { mode: 'fit', zoom: 3, x: 0, y: 0 },
    }).clips.find((item) => item.id === 'p2')!;
    expect(clipAtSource(dragged, 1100).framing?.zoom).toBe(3);
  });

  it('goes along with copies, pasted settings and separated sound', () => {
    const film = key(new Film(), 96, 'volume');
    at(film, t(120), () => planClipAudio('p2', 0, null));
    zoomTo(key(film, 96), 120, 2);
    const keyframes = film.clip('p2').keyframes!;
    const clipboard = copyClips(film.view, ['p2'])!;
    const copy = new Film(film.html);
    const pasted = planPaste(copy.view, clipboard, 480);
    copy.run(pasted);
    const twin = copy.view.clips.find(
      (clip) => clip.keyframes && !['p1', 'p2', 's1'].includes(clip.id),
    );
    expect(twin?.keyframes).toEqual(keyframes);

    const settings = new Film(film.html);
    settings.run(planPasteSettings(settings.view, clipboard, ['p1']));
    // p1 starts at 0 in its source and p2 at 1 s. Its sound is another clip, so it gets the volume.
    expect(settings.clip('p1').keyframes).toEqual([
      { atMs: 0, zoom: 1, x: 0, y: 0, angle: 0 },
      { atMs: 1000, zoom: 2 },
    ]);
    expect(settings.clip('s1').keyframes).toEqual([
      { atMs: 0, volume: 100 },
      { atMs: 1000, volume: 0 },
    ]);

    film.run(planSeparateAudio(film.view, 'p2'));
    const sound = film.view.clips.find(
      (clip) => clip.linkId && clip.linkId === film.clip('p2').linkId && clip.id !== 'p2',
    );
    expect(sound?.keyframes).toEqual([
      { atMs: 1000, volume: 100 },
      { atMs: 2000, volume: 0 },
    ]);
  });

  it('marks only what is left after a trim', () => {
    const film = zoomTo(key(new Film(), 96), 120, 2);
    expect(keyframeParts(film.clip('p2'))).toEqual([0, 0.5]);
    film.run({
      ok: true,
      commands: [{ kind: 'trim', clipId: 'p2', sourceIn: t(36), sourceOut: t(72) }],
      preview: { start: 0, length: 0 },
      summary: '',
    });
    expect(keyframeParts(film.clip('p2'))).toEqual([expect.closeTo(1 / 3)]);
  });
});

const LOOK = {
  rotate: 0,
  flipX: false,
  flipY: false,
  opacity: 100,
  brightness: 0,
  contrast: 0,
  saturation: 0,
} as const;

describe('keyframe buttons', () => {
  it('adds, steps to and eases keyframes from the Inspector', async () => {
    const film = new Film();
    const shell = () => (
      <EditorShell
        initialProject={film.view}
        onSubmitEdit={async (plan) => {
          film.run(plan);
          view.rerender(shell());
        }}
      />
    );
    const view = render(shell());
    fireEvent.click(view.container.querySelector('[data-clip-id="p1"]')!);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Add a keyframe: Position and size' }),
    );
    const buttons = await screen.findByRole('group', { name: 'Keyframes: Position and size' });
    expect(film.clip('p1').keyframes).toHaveLength(1);
    const here = within(buttons).getByRole('button', { name: /^Keyframe at the playhead/ });
    expect(here.getAttribute('aria-pressed')).toBe('true');

    // Step away, change the zoom, and there is a second one.
    const seek = screen.getByRole('slider', { name: /playhead|seek/i });
    fireEvent.change(seek, { target: { value: '2' } });
    await waitFor(() => expect(here.getAttribute('aria-pressed')).toBe('false'));
    const width = screen.getByRole('textbox', { name: 'Picture width, pixels' });
    fireEvent.change(width, { target: { value: '960' } });
    fireEvent.blur(width);
    await waitFor(() => expect(film.clip('p1').keyframes?.[1]).toEqual({ atMs: 2000, zoom: 0.5 }));
    expect(view.container.querySelectorAll('.kator-timeline-clip__keyframe')).toHaveLength(2);
    // The selected clip's are on the ruler too, and choosing one goes to it.
    const onRuler = screen.getAllByRole('button', { name: /^Keyframe at \d/ });
    expect(onRuler).toHaveLength(2);
    fireEvent.click(onRuler[0]!);
    await waitFor(() => expect(here.getAttribute('aria-pressed')).toBe('true'));
    fireEvent.click(onRuler[1]!);
    await waitFor(() => expect(here.getAttribute('aria-pressed')).toBe('true'));

    fireEvent.click(within(buttons).getByRole('button', { name: /^Previous keyframe/ }));
    await waitFor(() => expect(here.getAttribute('aria-pressed')).toBe('true'));
    expect(within(buttons).getByRole('combobox', { name: /^Movement/ })).toBeTruthy();
    fireEvent.click(within(buttons).getByRole('button', { name: /^Remove all/ }));
    await waitFor(() => expect(film.clip('p1').keyframes).toBeUndefined());
  });
});
