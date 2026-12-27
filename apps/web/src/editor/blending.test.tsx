// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EditCommand } from '@kator/contracts';
import { ClipInspector } from './ClipInspector.js';
import { copyClips, planPaste } from './clipboard-planning.js';
import type { EditPlan } from './edit-planning.js';
import { Film, t } from './film-fixture.test-support.js';
import { losesSettings, planMakeGroup } from './group-planning.js';
import { flatProject } from './group-view.js';
import { planBlend, planPasteSettings } from './look-planning.js';
import { framedPictureStyle } from './picture-layout.js';
import { planCutTransition } from './transition-planning.js';

beforeAll(() => {
  Element.prototype.getAnimations ??= () => [];
});
afterEach(cleanup);

const plan = (...commands: EditCommand[]): EditPlan => ({
  ok: true,
  commands,
  preview: { start: 0, length: 0 },
  summary: 'test',
});
/** The film with a light over its first clip, on a track of its own. */
const lit = () => {
  const film = new Film().run(
    plan(
      { kind: 'addTrack', trackId: 'v2', trackKind: 'video' },
      {
        ...{ kind: 'insertClip', clipId: 'light', mediaId: 'silent', trackId: 'v2' },
        ...{ at: t(24), sourceIn: t(0), sourceOut: t(48) },
      },
    ),
  );
  return film.run(planBlend(film.view, 'light', 'screen'));
};

const inspect = (film: Film, clipId: string) => {
  const onSubmitEdit = vi.fn();
  render(
    <ClipInspector
      project={film.view}
      clip={film.clip(clipId)}
      disabled={false}
      onDraft={vi.fn()}
      onSubmitEdit={onSubmitEdit}
    />,
  );
  return () => onSubmitEdit.mock.calls.flatMap(([sent]) => sent.commands ?? sent);
};

describe('blending', () => {
  it('is chosen by name in the Inspector, with what each choice is for', () => {
    const sent = inspect(lit(), 'light');
    const choice = screen.getByRole('combobox', { name: 'Blend with what is below' });
    expect(choice.textContent).toContain('Screen');
    expect(screen.getByText(/^Black disappears/)).toBeDefined();
    fireEvent.click(choice);
    const options = screen.getAllByRole('option', { hidden: true });
    expect(options.map((option) => option.textContent)).toEqual([
      ...['Normal', 'Screen', 'Multiply', 'Overlay', 'Lighten', 'Darken'],
    ]);
    fireEvent.click(options[2]!);
    expect(sent()).toEqual([{ kind: 'setClipBlend', clipId: 'light', blend: 'multiply' }]);
  });

  it('goes back to normal with the rest of the appearance', () => {
    const sent = inspect(lit(), 'light');
    const section = screen.getByText('Appearance').closest('section')!;
    fireEvent.click(within(section).getByRole('button', { name: 'Reset' }));
    expect(sent()).toEqual([
      { kind: 'setClipLook', clipId: 'light', look: null },
      { kind: 'setClipBlend', clipId: 'light', blend: null },
    ]);
  });

  it('is not offered for sound', () => {
    inspect(new Film(), 's1');
    expect(screen.queryByRole('combobox', { name: 'Blend with what is below' })).toBeNull();
  });

  it('places the picture exactly, so that black bars do not blend', () => {
    const film = lit();
    const media = film.view.media.find(({ id }) => id === 'silent');
    const stage = { width: 1080, height: 1920 };
    expect(framedPictureStyle(film.clip('light'), media, stage)).toMatchObject({
      objectFit: 'fill',
      width: '100%',
    });
    expect(framedPictureStyle(film.clip('p1'), media, stage)).toBeNull();
  });

  it('goes along when a clip or its settings are copied', () => {
    const film = lit();
    const copied = copyClips(film.view, ['light'])!;
    const pasted = planPaste(film.view, copied, 144);
    expect(pasted).toMatchObject({ ok: true });
    film.run(pasted);
    expect(film.view.clips.filter(({ blend }) => blend === 'screen')).toHaveLength(2);
    film.run(planPasteSettings(film.view, copied, ['p2']));
    expect(film.clip('p2').blend).toBe('screen');
    film.run(planPasteSettings(film.view, copyClips(film.view, ['p1'])!, ['p2']));
    expect(film.clip('p2').blend).toBeUndefined();
  });

  it('stays inside a group, and Kator says so before the picture would change', () => {
    const film = lit();
    expect(planMakeGroup(film.view, ['light'], 'Light')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('blends with one below it') as string,
    });
    const both = planMakeGroup(film.view, ['light', 'p1'], 'Both');
    film.run(both);
    if (!both.ok) throw new Error(both.reason);
    const group = film.clip(both.groupId);
    // Drawn on a picture of its own, though it has no settings that could be lost.
    expect(flatProject(film.view).clips.find(({ id }) => id === 'light')?.piece?.boxed).toBe(true);
    expect(losesSettings(group)).toBe(false);
  });

  it('is changed in one step with the transition into the clip', () => {
    const film = new Film();
    film.run(planCutTransition(film.view, 'p2', { type: 'dissolve', durationMs: 500 }));
    expect(film.clip('p1').fades).toBeUndefined();
    const sent = planBlend(film.view, 'p2', 'screen');
    expect(sent).toMatchObject({
      commands: [
        { kind: 'setClipBlend', clipId: 'p2', blend: 'screen' },
        { kind: 'setClipFades', clipId: 'p1', fades: { inMs: 0, outMs: 500 } },
      ],
    });
    film.run(sent);
    // Taken back with the rest of the appearance, and so is the fade it needed.
    const reset = inspect(film, 'p2');
    const section = screen.getByText('Appearance').closest('section')!;
    fireEvent.click(within(section).getByRole('button', { name: 'Reset' }));
    expect(reset()).toContainEqual({ kind: 'setClipFades', clipId: 'p1', fades: null });
  });

  it('lets a clip with nothing below it be grouped', () => {
    const film = new Film();
    const fills = (made: Film) => {
      const alone = planMakeGroup(made.view, ['p2'], 'Alone');
      if (!alone.ok) throw new Error(alone.reason);
      return made.run(alone).clip(alone.groupId).group?.full;
    };
    expect(fills(new Film())).toBe(true);
    // What lies below a blended clip can show through it.
    expect(fills(film.run(planBlend(film.view, 'p2', 'multiply')))).toBe(false);
  });
});
