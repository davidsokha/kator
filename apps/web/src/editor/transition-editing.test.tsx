// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditCommand } from '@kator/contracts';
import { Film, t } from './film-fixture.test-support.js';
import {
  cutTransition,
  planCutTransition,
  planTransitionType,
  selectedCut,
} from './transition-planning.js';
import { TransitionLibrary } from './TransitionLibrary.js';
import { TransitionSection } from './TransitionSection.js';

afterEach(cleanup);

const plan = (...commands: EditCommand[]) => ({
  ok: true as const,
  commands,
  preview: { start: 0, length: 0 },
  summary: 'test',
});
/** Both clips use all of their footage at the cut. */
const tight = () =>
  new Film().run(
    plan(
      { kind: 'trim', clipId: 'p1', sourceIn: t(24), sourceOut: t(120) },
      { kind: 'trim', clipId: 'p2', sourceIn: t(0), sourceOut: t(48) },
    ),
  );

describe('transitions in the editor', () => {
  it('dissolve over unused footage without moving a cut', () => {
    const film = new Film();
    const edit = planTransitionType(film.view, 'p2', 'dissolve');
    expect(edit).toMatchObject({ ok: true, shorterMs: 0 });
    film.run(edit);
    expect(film.spans()).toMatchObject({
      p1: 'v1 0-108',
      s1: 'a1 0-108',
      p2: 'v2 96-144',
      music: 'a2 168-192',
    });
    expect(cutTransition(film.view, 'p2')).toMatchObject({
      beforeId: 'p1',
      transition: { type: 'dissolve', durationMs: 500 },
    });
  });

  it('overlap the clips when there is none, and take what follows along', () => {
    const film = tight();
    const edit = planTransitionType(film.view, 'p2', 'dissolve');
    expect(edit).toMatchObject({ ok: true, shorterMs: 500 });
    film.run(edit);
    expect(film.spans()).toMatchObject({ p1: 'v1 0-96', p2: 'v2 84-132', music: 'a2 156-180' });
  });

  it('keep their length when the kind changes, and leave a plain cut when removed', () => {
    const film = new Film();
    film.run(planCutTransition(film.view, 'p2', { type: 'dissolve', durationMs: 1000 }));
    film.run(planTransitionType(film.view, 'p2', 'fade_black'));
    expect(cutTransition(film.view, 'p2')?.transition).toEqual({
      type: 'fade_black',
      durationMs: 1000,
    });
    expect(film.spans()).toMatchObject({ p1: 'v1 0-96', p2: 'v2 96-144' });
    film.run(planTransitionType(film.view, 'p2', null));
    expect(film.clip('p1').fades).toBeFalsy();
    expect(film.clip('p2').fades).toBeFalsy();
  });

  it('go back down to the first track for the next clip', () => {
    const film = new Film();
    film.run(planTransitionType(film.view, 'p2', 'dissolve'));
    film.run(
      plan({
        kind: 'insertClip',
        clipId: 'p3',
        mediaId: 'one',
        trackId: 'v1',
        at: t(144),
        sourceIn: t(0),
        sourceOut: t(48),
      }),
    );
    film.run(planTransitionType(film.view, 'p3', 'dissolve'));
    // The upper clip fades out over the lower one, so no third track is needed.
    expect(film.spans()).toMatchObject({ p2: 'v2 96-156', p3: 'v1 144-192' });
    expect(film.clip('p2').fades).toEqual({ inMs: 500, outMs: 500 });
  });

  it('say why they cannot', () => {
    const { view } = new Film();
    for (const id of ['p1', 's1']) {
      expect(planTransitionType(view, id, 'dissolve')).toMatchObject({ ok: false });
    }
    const locked = new Film(undefined, [
      { clipId: 'p2', property: '*', lockedBy: 'human' } as never,
    ]);
    expect(planTransitionType(locked.view, 'p2', 'dissolve')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('locked'),
    });
  });
});

describe('Transition section', () => {
  const show = (film: Film, id: string) => {
    const onSend = vi.fn();
    render(
      <TransitionSection
        project={film.view}
        clip={film.clip(id)}
        disabled={false}
        onSend={onSend}
      />,
    );
    return onSend;
  };

  it('says that the film gets shorter before a dissolve is chosen', () => {
    show(tight(), 'p2');
    expect(screen.getByRole('combobox', { name: 'Transition' }).textContent).toContain('None');
    expect(screen.getByText(/makes the film 0\.50 s shorter/)).toBeDefined();
    cleanup();
    show(new Film(), 'p2');
    expect(screen.queryByText(/shorter/)).toBeNull();
  });

  it('offers the side only where there is one, and keeps it for the next kind', () => {
    const film = new Film();
    film.run(planTransitionType(film.view, 'p2', 'circle'));
    show(film, 'p2');
    const sides = () => screen.queryByRole('group', { name: 'Side the next picture comes from' });
    expect(sides()).toBeNull();
    cleanup();
    film.run(planTransitionType(film.view, 'p2', 'push'));
    const onSend = show(film, 'p2');
    fireEvent.click(within(sides()!).getByRole('button', { name: 'Top' }));
    film.run(onSend.mock.calls[0]![0]);
    film.run(planTransitionType(film.view, 'p2', 'wipe'));
    expect(cutTransition(film.view, 'p2')?.transition).toEqual({
      type: 'wipe',
      durationMs: 500,
      from: 'top',
    });
  });

  it('changes the length in seconds', () => {
    const film = new Film();
    film.run(planTransitionType(film.view, 'p2', 'dissolve'));
    const onSend = show(film, 'p2');
    const field = screen.getByRole('textbox', { name: 'Transition length, seconds' });
    fireEvent.change(field, { target: { value: '1' } });
    fireEvent.blur(field);
    film.run(onSend.mock.calls[0]![0]);
    expect(cutTransition(film.view, 'p2')?.transition?.durationMs).toBe(1000);
  });

  it('says what is needed when no clip ends where this one starts', () => {
    show(new Film(), 'p1');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByText(/right before this one/i)).toBeDefined();
  });
});

describe('Transitions in the library', () => {
  const show = (film: Film, selection: readonly string[], query = '') => {
    const onSubmitEdit = vi.fn(async () => undefined);
    render(
      <TransitionLibrary
        project={film.view}
        selection={selection}
        query={query}
        onSubmitEdit={onSubmitEdit}
      />,
    );
    return onSubmitEdit;
  };
  const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

  it('goes to the cut of the selected clip, on either side of it', () => {
    const { view } = new Film();
    expect(selectedCut(view, ['p2'])).toBe('p2');
    expect(selectedCut(view, ['p1'])).toBe('p2');
    expect(selectedCut(view, ['music'])).toBeNull();
    expect(selectedCut(view, [])).toBeNull();
  });

  it('puts one there, shows which it is and takes it away', () => {
    const film = new Film();
    const add = show(film, ['p2']);
    expect(button('None').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button('Slide'));
    film.run((add.mock.calls as unknown[][])[0]![0] as never);
    cleanup();
    const remove = show(film, ['p2']);
    expect(button('Slide').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button('None'));
    film.run((remove.mock.calls as unknown[][])[0]![0] as never);
    expect(cutTransition(film.view, 'p2')?.transition).toBeNull();
    expect(film.clip('p2').keyframes ?? []).toEqual([]);
  });

  it('asks for a clip first, says why it cannot, and warns of a shorter film', () => {
    show(new Film(), []);
    expect(button('Push').disabled).toBe(true);
    expect(screen.getByText(/Select a clip on the timeline/)).toBeDefined();
    cleanup();
    show(tight(), ['p2']);
    expect(screen.getByText(/makes the film 0\.50 s shorter/)).toBeDefined();
    cleanup();
    const masked = new Film().run(
      plan({
        kind: 'setShape',
        clipId: 'p2',
        shape: { kind: 'ellipse', x: 0.5, y: 0.5, width: 0.3 },
      }),
    );
    const send = show(masked, ['p2']);
    fireEvent.click(button('Wipe'));
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/already has a mask/);
  });

  it('is searched by name', () => {
    show(new Film(), ['p2'], 'circ');
    expect(screen.getAllByRole('button').map((item) => item.getAttribute('aria-label'))).toEqual([
      'Circle',
    ]);
  });
});
