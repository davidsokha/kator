// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EditCommand } from '@kator/contracts';
import { copyClips, planPaste } from './clipboard-planning.js';
import { EditorShell } from './EditorShell.js';
import {
  planEditIntent,
  planFraming,
  planMove,
  planPlaceMedia,
  planPlaceSound,
  planSplit,
  toFrames,
  type EditPlan,
  type PlannedEdit,
} from './edit-planning.js';
import { Film, t } from './film-fixture.test-support.js';
import {
  inOpenGroup,
  losesSettings,
  planMakeGroup,
  planNameGroup,
  planUngroup,
} from './group-planning.js';
import { allClips, groupOf, openGroup } from './group-view.js';
import { ontoSheet } from './picture-layout.js';
import { clipAtPreviewPoint } from './preview-hit-test.js';
import { selectionReference } from './selection-reference.js';
import { resolveGroupShortcut } from './shortcuts.js';
import {
  cutTransition,
  planCutTransition,
  planTransitionType,
  transitionWarning,
} from './transition-planning.js';
import type { WorkspaceProjectView } from './workspace-store.js';

beforeAll(() => {
  Object.assign(URL, { createObjectURL: () => 'blob:title', revokeObjectURL: () => undefined });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

const edit = (...commands: EditCommand[]): PlannedEdit => ({
  ok: true,
  commands,
  preview: { start: 0, length: 0 },
  summary: '',
});
const shape = (clipId: string, trackId: string, at: number, x: number): EditCommand => ({
  kind: 'applyTemplate',
  clipId,
  trackId,
  at: t(at),
  duration: t(48),
  templateId: 'shape',
  version: 1,
  props: { shape: 'rectangle', width: 20, height: 20, x, y: 50 },
});
/** Two boxes over p1: `left` from frame 24 to 72 and `right`, above it, from 36 to 84. */
function boxes() {
  const film = new Film();
  return film.run(
    edit(
      { kind: 'addTrack', trackId: 't1', trackKind: 'overlay' },
      { kind: 'addTrack', trackId: 't2', trackKind: 'overlay' },
      shape('left', 't1', 24, 20),
      shape('right', 't2', 36, 40),
    ),
  );
}
function grouped(film = boxes()) {
  const plan = planMakeGroup(film.view, ['left', 'right'], 'Card');
  film.run(plan);
  if (!plan.ok) throw new Error(plan.reason);
  const id = plan.groupId;
  const inside = () => openGroup(film.view, id)!;
  return { film, id, inside };
}
const reason = (plan: EditPlan) => (plan.ok ? null : plan.reason);
const spansOf = (view: WorkspaceProjectView) =>
  Object.fromEntries(
    view.clips.map((clip) => {
      const start = toFrames(clip.startTime, view);
      return [clip.id, `${String(start)}-${String(start + toFrames(clip.durationTime, view))}`];
    }),
  );

describe('making a group', () => {
  it('turns the pieces into one clip in their place, around their middle', () => {
    const { film, id, inside } = grouped();
    expect(film.clip(id)).toMatchObject({ label: 'Card' });
    expect(film.spans()[id]).toBe('t2 24-84');
    expect(film.view.clips.map((clip) => clip.id)).not.toContain('left');
    expect(spansOf(inside())).toEqual({ left: '24-72', right: '36-84' });
    const { middle, box } = film.clip(id).group!;
    expect(middle.x / 1920).toBeGreaterThan(0.2);
    expect(middle.x / 1920).toBeLessThan(0.4);
    expect(middle.y).toBeCloseTo(540, 0);
    expect(box.x + box.width / 2).toBeCloseTo(middle.x, 1);
  });

  it('finds the same middle as Kator does for an agent', () => {
    const film = boxes();
    const turned = { mode: 'fit', zoom: 1.2, x: 0.1, y: -0.05, angle: 20 } as const;
    film.run(edit({ kind: 'setFraming', clipId: 'left', framing: turned }));
    const plan = planMakeGroup(film.view, ['left', 'right'], 'Card');
    if (!plan.ok) throw new Error(plan.reason);
    const make = plan.commands[0]!;
    if (make.kind !== 'makeGroup') throw new Error(make.kind);
    const { middle, ...sent } = make;
    film.run(edit(sent));
    const own = film.clip(plan.groupId).group!.middle;
    expect(own.x / 1920).toBeCloseTo(middle!.x, 4);
    expect(own.y / 1080).toBeCloseTo(middle!.y, 4);
    expect(middle!.x).toBeGreaterThan(0.3);
  });

  it('says why when it cannot be made', () => {
    const { film, id, inside } = grouped();
    const make = (view: WorkspaceProjectView, ...ids: string[]) =>
      reason(planMakeGroup(view, ids, 'Group'));
    expect(make(film.view, id, 'p2')).toContain('Card is already a group');
    expect(make(inside(), 'left')).toContain('cannot hold another group');
    expect(make(film.view, 'music')).toContain('can be seen');
    expect(make(film.view)).toContain('Select the clips');
    const spread = boxes();
    expect(make(spread.view, 'p1', 'right')).toMatch(/lies between these clips/);
    expect(reason(planSplit(film.view, id, 48))).toContain('Open it');
  });

  it('goes back to its pieces, and knows when that loses something', () => {
    const { film, id } = grouped();
    expect(losesSettings(film.clip(id))).toBe(false);
    film.run(planFraming([id], { mode: 'fit', zoom: 1.5, x: 0, y: 0 }));
    expect(losesSettings(film.clip(id))).toBe(true);
    const plan = planUngroup(film.view, [id]);
    expect(plan.ok && plan.pieceIds).toEqual(['left', 'right']);
    film.run(plan);
    // The emptied first track went away with the pieces, so its clip has a new one under the other.
    expect(film.spans()).toMatchObject({ left: 't3 24-72', right: 't2 36-84' });
    expect(film.view.tracks.map((track) => track.id)).toEqual(['v1', 't3', 't2', 'a1', 'a2']);
    expect(film.view.groups).toBeUndefined();
  });

  it('is renamed only when the name is another one', () => {
    const { film, id } = grouped();
    expect(reason(planNameGroup(film.clip(id), ' Card '))).toBe('No change.');
    film.run(planNameGroup(film.clip(id), ' Offer '));
    expect(film.clip(id).label).toBe('Offer');
  });
});

describe('edits in an open group', () => {
  it('move a piece, but not before the group starts', () => {
    const { film, inside } = grouped();
    film.run(inOpenGroup(inside(), planMove(inside(), 'right', 12)));
    expect(spansOf(inside())).toEqual({ left: '24-72', right: '48-96' });
    film.run(inOpenGroup(inside(), planMove(inside(), 'right', -100)));
    expect(spansOf(inside())['right']).toBe('24-72');
    expect(reason(inOpenGroup(inside(), planPlaceMedia(inside(), 'one', 0, 'video')))).toContain(
      'before the group',
    );
  });

  it('put new clips, tracks and sounds in the group', () => {
    const { film, id, inside } = grouped();
    film.run(inOpenGroup(inside(), planPlaceMedia(inside(), 'silent', 30, 'video')));
    expect(inside().tracks.map((track) => track.kind)).toContain('video');
    expect(inside().clips.some((clip) => clip.mediaId === 'silent')).toBe(true);
    film.run(planPlaceSound(film.view, 'two', 40, { groupId: id, volume: 50 }));
    expect(inside().clips.find((clip) => clip.mediaId === 'two')).toMatchObject({ volume: 50 });
    // Track and clip IDs are the film's, so none is used twice.
    const ids = allClips(film.view).map((clip) => clip.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('are described to the agent with the group they are in', () => {
    const { film, id, inside } = grouped();
    expect(selectionReference(film.view, 'timeline', [id], [])).toMatch(
      new RegExp(`^Selected on the timeline:\\n- group ${id} "Card" on track t2[^\\n]*$`),
    );
    expect(selectionReference(inside(), 'timeline', ['left'], [])).toContain(`in group ${id}`);
  });
});

describe('copying a group', () => {
  it('makes another with new pieces and the same settings', () => {
    const { film, id, inside } = grouped();
    film.run(planFraming([id], { mode: 'fit', zoom: 1.5, x: 0.1, y: 0 }));
    const copied = copyClips(film.view, [id])!;
    const plan = planPaste(film.view, copied, copied.end);
    film.run(plan);
    if (!plan.ok) throw new Error(plan.reason);
    const [copy] = plan.pastedClipIds as [string];
    expect(film.spans()).toMatchObject({ [id]: 't2 24-84', [copy]: 't2 84-144' });
    expect(film.clip(copy)).toMatchObject({
      label: 'Card',
      framing: { mode: 'fit', zoom: 1.5, x: 0.1, y: 0 },
      group: film.clip(id).group,
    });
    expect(Object.values(spansOf(openGroup(film.view, copy)!)).sort()).toEqual([
      '84-132',
      '96-144',
    ]);
    // The tracks used on the way are gone again.
    expect(film.view.tracks.map((track) => track.id)).toEqual(['v1', 't2', 'a1', 'a2']);
    expect(reason(planPaste(inside(), copied, 40))).toContain('cannot hold another group');
  });

  it('keeps what a trim hides', () => {
    const { film, id } = grouped();
    film.run(planEditIntent(film.view, { kind: 'trim_to_playhead', edge: 'start' }, t(30), [id]));
    film.run(planEditIntent(film.view, { kind: 'trim_to_playhead', edge: 'end' }, t(80), [id]));
    expect(film.spans()[id]).toBe('t2 30-80');
    const copied = copyClips(film.view, [id])!;
    const plan = planPaste(film.view, copied, 100);
    film.run(plan);
    const copy = plan.ok ? plan.pastedClipIds[0]! : '';
    expect(film.spans()[copy]).toBe('t2 100-150');
    expect(film.clip(copy).sourceIn).toEqual(t(6));
    expect(Object.values(spansOf(openGroup(film.view, copy)!)).sort()).toEqual([
      '106-154',
      '94-142',
    ]);
  });

  it('lets pieces be pasted into the film, in the same order and on top', () => {
    const { film, inside } = grouped();
    const copied = copyClips(inside(), ['left', 'right'])!;
    const plan = planPaste(film.view, copied, 24);
    film.run(plan);
    if (!plan.ok) throw new Error(plan.reason);
    const level = (id: string) =>
      film.view.tracks.findIndex((track) => track.id === film.clip(id).trackId);
    const [low, high] = plan.pastedClipIds as [string, string];
    expect(level(low)).toBeGreaterThan(film.view.tracks.findIndex(({ id }) => id === 't2'));
    expect(level(high)).toBeGreaterThan(level(low));
  });
});

describe('a group in the preview', () => {
  const at = (view: WorkspaceProjectView, x: number, open: string | null = null) =>
    clipAtPreviewPoint(view, t(48), { x: x * 1920, y: 540 }, open)?.id;

  it('is picked as one, and its pieces only when it is open', async () => {
    const { film, id } = grouped();
    const { flatProject } = await import('./group-view.js');
    const flat = flatProject(film.view);
    expect(at(flat, 0.2)).toBe(id);
    expect(at(flat, 0.4)).toBe(id);
    expect(at(flat, 0.2, id)).toBe('left');
    expect(at(flat, 0.4, id)).toBe('right');
  });

  it('is found where it is after it moved', async () => {
    const { film, id } = grouped();
    film.run(planFraming([id], { mode: 'fit', zoom: 1, x: 0.4, y: 0 }));
    const { flatProject } = await import('./group-view.js');
    const flat = flatProject(film.view);
    expect(at(flat, 0.8, id)).toBe('right');
    expect(at(flat, 0.2, id)).not.toBe('left');
    const inner = ontoSheet(film.clip(id), { width: 1920, height: 1080 }, { x: 1536, y: 540 });
    expect(inner.x).toBeCloseTo(768, 0);
  });
});

it('Ctrl+G groups and Ctrl+Shift+G ungroups, also on a Khmer keyboard', () => {
  expect(resolveGroupShortcut({ key: 'g', ctrlKey: true })).toEqual({ kind: 'group' });
  expect(resolveGroupShortcut({ key: 'G', metaKey: true, shiftKey: true })).toEqual({
    kind: 'ungroup',
  });
  expect(resolveGroupShortcut({ key: 'ថ', code: 'KeyG', ctrlKey: true })).toEqual({
    kind: 'group',
  });
  expect(resolveGroupShortcut({ key: 'g' })).toBeNull();
  expect(
    resolveGroupShortcut({ key: 'g', ctrlKey: true, target: document.createElement('input') }),
  ).toBeNull();
});

/** Two groups of one box each that meet at frame 60; a `full` box fills the frame without fades. */
function scenes(full = false) {
  const film = new Film();
  const box = (id: string, at: number) => ({
    ...(shape(id, 't1', at, 50) as Extract<EditCommand, { kind: 'applyTemplate' }>),
    ...(full ? { props: { shape: 'rectangle', width: 1000, height: 1000 } } : {}),
  });
  film.run(edit({ kind: 'addTrack', trackId: 't1', trackKind: 'overlay' }, box('x', 12)));
  film.run(edit(box('y', 60)));
  if (full) {
    const keyframes = [{ atMs: 0, opacity: 100 }];
    film.run(
      edit(...['x', 'y'].map((clipId) => ({ kind: 'setKeyframes', clipId, keyframes }) as const)),
    );
  }
  const [a, b] = ['x', 'y'].map((id) => {
    const plan = planMakeGroup(film.view, [id], id.toUpperCase());
    film.run(plan);
    if (!plan.ok) throw new Error(plan.reason);
    return plan.groupId;
  }) as [string, string];
  return { film, a, b };
}

describe('transitions of groups', () => {
  it('overlap the two, and can be changed and removed', () => {
    const { film, a, b } = scenes();
    expect(cutTransition(film.view, b)).toMatchObject({ beforeId: a, transition: null });
    // Only the group moves; the footage below it goes on, so the film is as long as before.
    expect(transitionWarning(film.view, b)).toBeNull();
    const footage = film.spans();
    film.run(planTransitionType(film.view, b, 'push'));
    expect(film.spans()[a]).toMatch(/ 12-60$/);
    expect(film.spans()[b]).toMatch(/ 48-96$/);
    expect(film.clip(b).trackId).not.toBe(film.clip(a).trackId);
    expect(film.spans()).toMatchObject({ p2: footage['p2'], music: footage['music'] });
    film.run(planTransitionType(film.view, b, 'wipe'));
    expect(cutTransition(film.view, b)?.transition?.type).toBe('wipe');
    // The pieces are still in there, as they were.
    expect(spansOf(openGroup(film.view, b)!)).toEqual({ y: '48-96' });
    film.run(planTransitionType(film.view, b, null));
    expect(cutTransition(film.view, b)?.transition).toBeNull();
    expect([a, b].map((id) => losesSettings(film.clip(id)))).toEqual([false, false]);
  });

  it('do not let two full pictures get darker', () => {
    const outOf = ({ film, a, b }: ReturnType<typeof scenes>) => {
      film.run(planCutTransition(film.view, b, { type: 'dissolve', durationMs: 1000 }));
      return [film.clip(a).fades?.outMs ?? 0, film.clip(b).fades?.inMs];
    };
    expect(outOf(scenes(true))).toEqual([0, 1000]);
    expect(outOf(scenes())).toEqual([500, 1000]);
  });
});

describe('groups in the editor', () => {
  function open(film: Film) {
    const sent = vi.fn();
    function Shell() {
      const [view, setView] = useState(film.view);
      return (
        <EditorShell
          initialProject={view}
          onSubmitEdit={(plan) => {
            sent(plan.commands);
            film.run(plan);
            setView(film.view);
            return Promise.resolve();
          }}
        />
      );
    }
    render(<Shell />);
    return sent;
  }
  const clipButton = (id: string) => document.querySelector<HTMLElement>(`[data-clip-id="${id}"]`);
  const shown = () =>
    [...document.querySelectorAll('[data-clip-id]')].map((node) =>
      node.getAttribute('data-clip-id'),
    );
  const press = (key: string, options = {}) =>
    act(async () => {
      fireEvent.keyDown(window, { key, ...options });
    });

  it('groups with the keyboard, opens, changes a piece and goes back', async () => {
    const film = boxes();
    const sent = open(film);
    fireEvent.click(clipButton('left')!);
    fireEvent.click(clipButton('right')!, { ctrlKey: true });
    await press('g', { ctrlKey: true });
    const id = film.view.groups![0]!.id;
    expect(film.clip(id).label).toBe('Group 1');
    expect(clipButton(id)!.getAttribute('aria-selected')).toBe('true');
    expect(clipButton(id)!.getAttribute('aria-label')).toContain('group');

    fireEvent.doubleClick(clipButton(id)!);
    expect(shown().sort()).toEqual(['left', 'right']);
    const strip = screen.getByRole('group', { name: 'The group that is open' });
    expect(strip.textContent).toContain('Group 1');
    // Opening it changes nothing in the project.
    expect(sent).toHaveBeenCalledTimes(1);

    fireEvent.click(clipButton('right')!);
    await press('.');
    expect(spansOf(openGroup(film.view, id)!)).toEqual({ left: '24-72', right: '37-85' });
    await press('Escape');
    expect(shown()).not.toContain(id);
    await press('Escape');
    expect(shown()).toContain(id);
    expect(clipButton(id)!.getAttribute('aria-selected')).toBe('true');
  });

  it('offers a transition in the Inspector of a group', async () => {
    const { film, b } = scenes();
    film.run(planTransitionType(film.view, b, 'slide'));
    open(film);
    fireEvent.click(clipButton(b)!);
    const panel = document.getElementById('panel-inspector')!;
    expect(within(panel).getByRole('combobox', { name: 'Transition' })).toBeTruthy();
    const sides = within(panel).getByRole('group', { name: 'Side the next picture comes from' });
    await act(async () => {
      fireEvent.click(within(sides).getByRole('button', { name: 'Left' }));
    });
    expect(cutTransition(film.view, b)?.transition).toMatchObject({ type: 'slide', from: 'left' });
  });

  it('leaves the group when the last piece is removed', async () => {
    const { film, id } = grouped();
    open(film);
    fireEvent.doubleClick(clipButton(id)!);
    fireEvent.click(clipButton('left')!);
    fireEvent.click(clipButton('right')!, { ctrlKey: true });
    await press('Delete');
    expect(groupOf(film.view, id)).toBeUndefined();
    expect(screen.queryByRole('button', { name: 'Back to film' })).toBeNull();
    expect(shown()).toContain('p1');
  });

  it('asks before the settings of a group are lost, and names every control', async () => {
    const { film, id } = grouped();
    film.run(planFraming([id], { mode: 'fit', zoom: 1.5, x: 0, y: 0 }));
    const sent = open(film);
    fireEvent.click(clipButton(id)!);
    const panel = document.getElementById('panel-inspector')!;
    expect(within(panel).getByRole('textbox', { name: 'Group name' })).toHaveProperty(
      'value',
      'Card',
    );
    expect(within(panel).getByRole('button', { name: 'Open group' })).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Ungroup' }));
    expect(sent).not.toHaveBeenCalled();
    // jsdom has no layout, so the open dialog counts as hidden and has no name there.
    const dialog = screen.getByText('Ungroup this?').closest<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Card');
    const confirm = within(dialog).getByText('Ungroup').closest('button')!;
    expect(confirm.getAttribute('data-agent-confirm')).toBeTruthy();
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(film.spans()).toMatchObject({ left: 't3 24-72', right: 't2 36-84' });
    expect(clipButton('left')!.getAttribute('aria-selected')).toBe('true');
    expect(clipButton('right')!.getAttribute('aria-selected')).toBe('true');
  });
});
