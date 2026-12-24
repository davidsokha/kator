// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditCommand } from '@kator/contracts';
import { invertEditCommands, parseFilmComposition } from '@kator/core';
import { I18nProvider } from '../i18n/index.js';
import { snapDelta, toFrames, type EditPlan } from './edit-planning.js';
import { FILM, Film } from './film-fixture.test-support.js';
import {
  markerAt,
  nextMarkerFrame,
  planAddMarker,
  planRemoveMarker,
  planRenameMarker,
} from './marker-planning.js';
import { chooseFreezeFrame, planFreezeFrame, planRippleRemove } from './ripple-planning.js';
import {
  nextShuttleRate,
  resolveEditPointShortcut,
  resolveEditShortcut,
  resolveShuttleShortcut,
  type ShuttleKey,
} from './shortcuts.js';
import { TimelineMarkers } from './TimelineMarkers.js';

afterEach(cleanup);

const commandsOf = (plan: EditPlan): readonly EditCommand[] => {
  if (!plan.ok) throw new Error(plan.reason);
  return plan.commands;
};
const markerFrames = (film: Film) =>
  (film.view.markers ?? []).map((marker) => toFrames(marker.at, film.view));

describe('markers', () => {
  const marked = () => {
    const film = new Film();
    for (const frame of [120, 10, 60]) film.run(planAddMarker(film.view, frame));
    return film;
  };

  it('are added, named and removed as edits', () => {
    const film = marked();
    expect(markerFrames(film)).toEqual([10, 60, 120]);
    film.run(planRenameMarker(markerAt(film.view, 60)!, '  Verse  '));
    expect(markerAt(film.view, 60)?.name).toBe('Verse');
    expect(planRenameMarker(markerAt(film.view, 60)!, 'Verse').ok).toBe(false);
    film.run(planRemoveMarker(markerAt(film.view, 10)!.markerId));
    expect(markerFrames(film)).toEqual([60, 120]);
  });

  it('can be stepped through and snapped to', () => {
    const { view } = marked();
    expect([0, 10, 60, 120].map((at) => nextMarkerFrame(view, at, 1))).toEqual([10, 60, 120, null]);
    expect([200, 60, 10].map((at) => nextMarkerFrame(view, at, -1))).toEqual([120, 10, null]);
    // p2 (96-144) dragged so its start comes near 120.
    expect(snapDelta(view, 'p2', 'move', 23, 3, 9999)).toBe(24);
  });

  it('stay with the picture when a ripple closes a gap', () => {
    const film = marked();
    // p1 (0-96) goes: markers in it end up at the cut, the one in p2 moves along.
    film.run(planRippleRemove(film.view, ['p1']));
    expect(markerFrames(film)).toEqual([0, 0, 24]);
  });

  it('go to the marker and rename it from the ruler', async () => {
    const film = marked();
    const onSeek = vi.fn();
    const onSubmitEdit = vi.fn((_plan: EditPlan) => Promise.resolve());
    const onOpenMarkerChange = vi.fn();
    const show = (openMarkerId: string | null) => (
      <I18nProvider locale="en">
        <TimelineMarkers
          markers={film.view.markers!}
          zoomPxPerSecond={24}
          leadPx={12}
          formatTime={() => '00:02'}
          openMarkerId={openMarkerId}
          onOpenMarkerChange={onOpenMarkerChange}
          onSeek={onSeek}
          onSubmitEdit={onSubmitEdit}
          disabled={false}
        />
      </I18nProvider>
    );
    const { rerender } = render(show(null));
    const flags = screen.getAllByRole('button', { name: 'Marker at 00:02' });
    expect(flags).toHaveLength(3);
    fireEvent.click(flags[1]!);
    const second = markerAt(film.view, 60)!;
    expect(onSeek).toHaveBeenCalledWith(second);
    expect(onOpenMarkerChange).toHaveBeenCalledWith(second.markerId);

    rerender(show(second.markerId));
    const field = screen.getByRole('textbox', { name: 'Marker name' });
    expect(document.activeElement).toBe(field);
    fireEvent.input(field, { target: { value: 'Chorus' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    film.run(onSubmitEdit.mock.calls[0]![0]);
    expect(markerAt(film.view, 60)?.name).toBe('Chorus');
    expect(onOpenMarkerChange).toHaveBeenLastCalledWith(null);
  });
});

describe('freeze frame', () => {
  const freeze = (film: Film, frame: number, selected: string[] = []) => {
    const chosen = chooseFreezeFrame(film.view, frame, selected);
    if (!chosen.ok) throw new Error(chosen.reason);
    const request = { ...chosen.request, newClipId: 'still' };
    return { request, plan: planFreezeFrame(film.view, request, 'one') };
  };

  it('cuts picture and linked sound, holds two seconds and moves the film after it', () => {
    const film = new Film();
    for (const frame of [24, 40, 100]) film.run(planAddMarker(film.view, frame));
    const { request, plan } = freeze(film, 40);
    expect(request).toMatchObject({ clipId: 'p1', mediaId: 'one', atSeconds: 40 / 24 });
    const before = film.html;
    const commands = commandsOf(plan);
    film.run(plan);
    const spans = film.spans();
    const [p1b, s1b] = ['v1', 'a1'].map(
      (track) => Object.entries(spans).find(([, span]) => span === `${track} 88-144`)![0],
    );
    expect(spans).toMatchObject({
      p1: 'v1 0-40',
      still: 'v1 40-88',
      s1: 'a1 0-40',
      p2: 'v1 144-192',
      music: 'a2 216-240',
    });
    expect(film.clip(p1b!).linkId).toBe(film.clip(s1b!).linkId);
    expect(film.clip(p1b!).linkId).not.toBe(film.clip('p1').linkId);
    // The marker on the frozen frame stays on it.
    expect(markerFrames(film)).toEqual([24, 40, 148]);

    // One undo puts everything back.
    const timebase = { rateNumerator: 24, rateDenominator: 1 };
    const undo = invertEditCommands(parseFilmComposition(before, timebase), commands)!;
    film.run({ ok: true, commands: undo, preview: { start: 0, length: 0 }, summary: '' });
    const parsed = (html: string) =>
      parseFilmComposition(html, timebase).tracks.map((track) =>
        track.clips.map(({ rawElement: _raw, ...clip }) => clip),
      );
    expect(parsed(film.html)).toEqual(parsed(before));
  });

  it('takes the frame a sped-up, framed clip shows and keeps its look', () => {
    const film = new Film(
      FILM.replace(
        '#t=1,3" at="4"',
        `#t=1,3" at="4" data-kator-speed="2" data-kator-framing="${'{"mode":"fill","zoom":1,"x":0,"y":0}'.replaceAll('"', '&quot;')}"`,
      ),
    );
    const { request, plan } = freeze(film, 108);
    // Half a second into the clip at twice the speed: one second into its part of the source.
    expect(request).toMatchObject({ clipId: 'p2', atSeconds: 2 });
    film.run(plan);
    expect(film.clip('still').framing?.mode).toBe('fill');
  });

  it('does not cut at the first frame, and refuses where there is no video', () => {
    const film = new Film();
    const { plan } = freeze(film, 96);
    film.run(plan);
    expect(film.spans()).toMatchObject({ still: 'v1 96-144', p2: 'v1 144-192' });
    expect(film.view.clips).toHaveLength(5);
    expect(chooseFreezeFrame(new Film().view, 144, [])).toMatchObject({ ok: false });
    const locked = new Film(FILM, [{ clipId: 'p1', property: 'move' }]);
    expect(chooseFreezeFrame(locked.view, 40, [])).toMatchObject({ ok: false });
  });
});

describe('playback and marker keys', () => {
  const key = (init: object) => ({ key: '', ...init });

  it('J, K and L choose direction and speed', () => {
    const press = (keys: string, from = 0) =>
      [...keys].reduce(
        (rate, k) =>
          nextShuttleRate(
            rate,
            ({ j: 'reverse', k: 'stop', l: 'forward' } as const)[k] as ShuttleKey,
          ),
        from,
      );
    expect(
      ['l', 'll', 'lll', 'llll', 'llj', 'jj', 'jjl', 'llk'].map((keys) => press(keys)),
    ).toEqual([1, 2, 4, 4, -1, -2, 1, 0]);
    expect(resolveShuttleShortcut(key({ key: 'ល', code: 'KeyL' }))).toBe('forward');
    expect(resolveShuttleShortcut(key({ key: 'L', shiftKey: true }))).toBeNull();
    expect(resolveShuttleShortcut(key({ key: 'l', repeat: true }))).toBeNull();
    const field = document.createElement('input');
    expect(resolveShuttleShortcut(key({ key: 'k', target: field }))).toBeNull();
  });

  it('M marks, Shift+F freezes, Shift+L links and Shift+Up goes to a marker', () => {
    const edit = (init: object) => resolveEditShortcut(key(init), 24, 1);
    expect(edit({ key: 'm' })).toEqual({ kind: 'add_marker' });
    expect(edit({ key: 'F', shiftKey: true })).toEqual({ kind: 'freeze_frame' });
    expect(edit({ key: 'L', shiftKey: true })).toEqual({ kind: 'toggle_link' });
    expect(edit({ key: 'l' })).toBeNull();
    expect(resolveEditPointShortcut(key({ key: 'ArrowUp', shiftKey: true }))).toEqual({
      to: 'marker',
      direction: -1,
    });
  });
});
