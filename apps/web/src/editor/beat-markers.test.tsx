// @vitest-environment jsdom
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaBeats } from '@kator/contracts';
import { invertEditCommands, parseFilmComposition } from '@kator/core';
import { I18nProvider } from '../i18n/index.js';
import { BeatMarkersDialog } from './BeatMarkersDialog.js';
import {
  beatFrames,
  beatMarkersIn,
  clipBeatsUrl,
  planBeatMarkers,
  planRemoveBeatMarkers,
} from './beat-markers.js';
import { toFrames, type EditPlan } from './edit-planning.js';
import { FILM, Film } from './film-fixture.test-support.js';
import { markerAt, planAddMarker, planRenameMarker } from './marker-planning.js';
import { flaggedMarkers } from './TimelineMarkers.js';
import type { WorkspaceProjectView } from './workspace-store.js';

// jsdom has no layout, so the open dialog counts as hidden.
configure({ defaultHidden: true });

const markerFrames = (film: Film) =>
  (film.view.markers ?? []).map((marker) => toFrames(marker.at, film.view));

/** Every half second of the source: 12 frames at 24 fps. */
const BEATS = Array.from({ length: 10 }, (_, i) => i * 0.5);

describe('beat planning', () => {
  it('marks only the part of the source the clip plays, where it plays it', () => {
    const { view } = new Film();
    const p2 = new Film().clip('p2');
    // p2 plays 1–3 s of its source from frame 96 to 144.
    expect(beatFrames(view, p2, BEATS, '1', 0)).toEqual([96, 108, 120, 132]);
    expect(beatFrames(view, p2, BEATS, '2', 0)).toEqual([96, 120]);
    expect(beatFrames(view, p2, BEATS, '2', 1)).toEqual([108, 132]);
    expect(beatFrames(view, p2, BEATS, '4', 3)).toEqual([132]);
    expect(beatFrames(view, p2, BEATS, 'half', 0)).toEqual([96, 102, 108, 114, 120, 126, 132, 138]);
  });

  it('follows the speed of the clip', () => {
    const film = new Film(FILM.replace('#t=1,3" at="4"', '#t=1,3" at="4" data-kator-speed="2"'));
    expect(beatFrames(film.view, film.clip('p2'), BEATS, '1', 0)).toEqual([96, 102, 108, 114]);
  });

  it('replaces its own earlier markers, keeps yours, and undoes in one step', () => {
    const film = new Film();
    film.run(planAddMarker(film.view, 108));
    const add = (spacing: '1' | '2') => {
      const frames = beatFrames(film.view, film.clip('p2'), BEATS, spacing, 0);
      return planBeatMarkers(film.view, film.clip('p2'), frames);
    };
    film.run(add('1'));
    expect(markerFrames(film)).toEqual([96, 108, 120, 132]);
    film.run(planRenameMarker(markerAt(film.view, 132)!, 'Drop'));
    expect(beatMarkersIn(film.view, film.clip('p2'))).toHaveLength(2);

    const before = film.html;
    const plan = add('2');
    film.run(plan);
    expect(markerFrames(film)).toEqual([96, 108, 120, 132]);
    const timebase = { rateNumerator: 24, rateDenominator: 1 };
    const undo = invertEditCommands(
      parseFilmComposition(before, timebase),
      plan.ok ? plan.commands : [],
    )!;
    film.run({ ok: true, commands: undo, preview: { start: 0, length: 0 }, summary: '' });
    expect(film.html).toBe(before);

    film.run(planRemoveBeatMarkers(film.view, film.clip('p2')));
    expect(markerFrames(film)).toEqual([108, 132]);
    expect(planRemoveBeatMarkers(film.view, film.clip('p2')).ok).toBe(false);
  });

  it('is offered only for a clip that plays sound from the server', () => {
    const { view } = new Film();
    const served: WorkspaceProjectView = {
      ...view,
      media: view.media.map((item) => ({
        ...item,
        previewUrl: `http://localhost/api/projects/p/media/${item.id}?grant=g`,
      })),
    };
    const url = (id: string, project = served) =>
      clipBeatsUrl(
        project,
        project.clips.find((clip) => clip.id === id)!,
      );
    expect(url('music')).toBe('http://localhost/api/projects/p/media/two/beats?grant=g');
    expect(url('s1')).not.toBeNull();
    // p1's own sound is off: it plays from the linked s1.
    expect(url('p1')).toBeNull();
    expect(url('music', view)).toBeNull();
  });
});

describe('crowded markers', () => {
  it('become ticks until there is room, except named and open ones', () => {
    const film = new Film();
    for (const frame of [0, 12, 24, 36, 48]) film.run(planAddMarker(film.view, frame));
    film.run(planRenameMarker(markerAt(film.view, 36)!, 'Drop'));
    const markers = film.view.markers!;
    const shown = (zoom: number, open: string | null = null) => {
      const flagged = flaggedMarkers(markers, zoom, open);
      return markers.flatMap((m) => (flagged.has(m.markerId) ? [toFrames(m.at, film.view)] : []));
    };
    expect(shown(100)).toEqual([0, 12, 24, 36, 48]);
    expect(shown(20)).toEqual([0, 36]);
    expect(shown(20, markers[1]!.markerId)).toEqual([12, 36]);
  });
});

describe('beat dialog', () => {
  const film = new Film();
  const project: WorkspaceProjectView = {
    ...film.view,
    media: film.view.media.map((item) => ({
      ...item,
      previewUrl: `http://localhost/api/projects/p/media/${item.id}?grant=g`,
    })),
  };
  const clip = project.clips.find((item) => item.id === 'p2')!;
  const answer = (body: object, status = 200) =>
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
  const show = () => {
    const onSubmit = vi.fn((_plan: EditPlan) => undefined);
    const onClose = vi.fn();
    render(
      <I18nProvider locale="en">
        <BeatMarkersDialog
          project={project}
          clip={clip}
          disabled={false}
          onSubmit={onSubmit}
          onClose={onClose}
        />
      </I18nProvider>,
    );
    return { onSubmit, onClose };
  };
  const add = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Add markers' });

  beforeEach(() => {
    Element.prototype.getAnimations = vi.fn(() => []);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('waits, then adds the markers as one edit', async () => {
    const found: MediaBeats = { beats: BEATS, bpm: 120.2, certainty: 'clear' };
    vi.stubGlobal('fetch', answer(found));
    const { onSubmit, onClose } = show();
    expect(screen.getByRole('progressbar', { name: 'Finding the beat' })).toBeTruthy();
    expect(add().disabled).toBe(true);
    await waitFor(() => expect(add().disabled).toBe(false));
    expect(screen.getByRole('status').textContent).toBe('About 120 BPM. 4 markers.');
    expect(add().hasAttribute('data-agent-confirm')).toBe(true);
    fireEvent.click(add());
    expect(onClose).toHaveBeenCalled();
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({
      ok: true,
      commands: [{ kind: 'setMarkers' }],
    });
  });

  it('warns when the beat is not clear', async () => {
    vi.stubGlobal('fetch', answer({ beats: BEATS, bpm: 120, certainty: 'none' }));
    show();
    expect(await screen.findByText(/No clear beat here/)).toBeTruthy();
    expect(add().disabled).toBe(false);
  });

  it('refuses more markers than fit', async () => {
    const beats = Array.from({ length: 700 }, (_, i) => 1 + i * 0.0416);
    vi.stubGlobal('fetch', answer({ beats, bpm: 120, certainty: 'clear' }));
    const long = { ...clip, durationTime: { ...clip.durationTime, ticks: '2400' } };
    render(
      <I18nProvider locale="en">
        <BeatMarkersDialog
          project={project}
          clip={long}
          disabled={false}
          onSubmit={vi.fn()}
          onClose={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(await screen.findByText(/Only 500 more markers fit/)).toBeTruthy();
    expect(add().disabled).toBe(true);
  });

  it('says why it failed and tries again', async () => {
    vi.stubGlobal('fetch', answer({ error: 'AUDIO_UNREADABLE' }, 422));
    show();
    expect(await screen.findByText('Kator could not read this sound.')).toBeTruthy();
    vi.stubGlobal('fetch', answer({ beats: BEATS, bpm: 120, certainty: 'clear' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(add().disabled).toBe(false));
  });
});
