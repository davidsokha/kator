// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DrawnShapeKind } from '@kator/core';
import { applyDraft, type WorkspaceDraft } from './clip-draft.js';
import { planAddShape, planShapeDesign, shapeDesign } from './drawn-shape-planning.js';
import { DrawnShapeSection } from './DrawnShapeSection.js';
import { planSplit, planTrimEdge } from './edit-planning.js';
import { Film, t } from './film-fixture.test-support.js';
import { clipAtPreviewPoint } from './preview-hit-test.js';
import { ShapeLibrary } from './ShapeLibrary.js';
import { TemplateOverlays } from './template-overlay.js';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/** A new shape at frame 24, which lasts 72 frames. */
function shaped(kind: DrawnShapeKind = 'rectangle') {
  const film = new Film();
  const plan = planAddShape(film.view, kind, 24);
  film.run(plan);
  const id = plan.clipId!;
  const design = () => shapeDesign(film.clip(id))!;
  const change = (props: Partial<ReturnType<typeof design>>) =>
    film.run(planShapeDesign(film.view, film.clip(id), { ...design(), ...props }));
  return { film, id, design, change };
}

function drawn(film: Film, id: string, frame: number) {
  const loadImage = vi.fn();
  const { container } = render(
    <TemplateOverlays project={film.view} playhead={t(frame)} loadImage={loadImage} />,
  );
  expect(loadImage).not.toHaveBeenCalled();
  return container.querySelector<SVGElement>(`[data-template-clip="${id}"]`);
}

describe('adding a shape', () => {
  it('takes a title track that is free, or a new one on top', () => {
    const { film, id } = shaped();
    expect(film.spans()[id]).toBe('t1 24-96');
    expect(film.clip(id).label).toBe('Box');
    expect(film.view.tracks.map((track) => track.id)).toEqual(['v1', 't1', 'a1', 'a2']);
    const later = planAddShape(film.view, 'line', 96);
    film.run(later);
    expect(film.spans()[later.clipId!]).toBe('t1 96-168');
    const over = planAddShape(film.view, 'arrow', 40);
    film.run(over);
    expect(film.spans()[over.clipId!]).toBe('t2 40-112');
  });

  it('is offered in the library, by name and by use', () => {
    const onAdd = vi.fn();
    const { rerender } = render(<ShapeLibrary query="" onAdd={onAdd} />);
    expect(
      screen.getAllByRole('button').map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Box', 'Circle', 'Line', 'Arrow'].map((name) => `Insert ${name} at playhead`));
    fireEvent.click(screen.getByRole('button', { name: 'Insert Arrow at playhead' }));
    expect(onAdd).toHaveBeenCalledWith('arrow');
    rerender(<ShapeLibrary query="underline" />);
    expect(screen.getByRole('button', { name: 'Insert Line at playhead' })).toHaveProperty(
      'disabled',
      true,
    );
    rerender(<ShapeLibrary query="star" onAdd={onAdd} />);
    expect(screen.getByText('No matching shapes')).toBeTruthy();
  });
});

describe('a shape in the preview', () => {
  it('is drawn without the server, with the fades and slide of its design', () => {
    const { film, id, change } = shaped();
    change({ color: 'D3EF8D', outline: 2, shadow: true, motion: 'slide_left' });
    const start = drawn(film, id, 24)!;
    expect(start.style.opacity).toBe('0');
    expect(start.style.transform).toMatch(/^translate\(2\.\d+%, 0%\)$/);
    expect([...start.querySelectorAll('path')].map((path) => path.getAttribute('fill'))).toEqual([
      'black',
      '#D3EF8D',
      '#000000',
    ]);
    cleanup();
    const later = drawn(film, id, 60)!;
    expect(later.style.opacity).toBe('1');
    expect(later.style.transform).toBe('');
    cleanup();
    expect(drawn(film, id, 96)).toBeNull();
  });

  it('draws itself frame by frame, without a fade in', () => {
    const { film, id, change } = shaped('arrow');
    change({ motion: 'draw' });
    const tip = (frame: number) => {
      const svg = drawn(film, id, frame)!;
      expect(svg.style.opacity).toBe('1');
      const xs = svg.querySelector('path')!.getAttribute('d')!.slice(1).split('L');
      cleanup();
      return Math.max(...xs.map((point) => Number(point.split(' ')[0])));
    };
    const [first, middle, done] = [tip(24), tip(32), tip(60)];
    expect(first).toBeLessThan(middle);
    expect(middle).toBeLessThan(done);
    // The exporter ends its entrance after as many frames: 0.8 seconds at 24 a second.
    expect(tip(42)).toBeLessThan(done);
    expect(tip(44)).toBe(done);
  });

  it('is clicked on its lines, not inside a frame', () => {
    const { film, id, change } = shaped();
    const at = (x: number, y: number) =>
      clipAtPreviewPoint(film.view, t(48), { x: x * 1920, y: y * 1080 })?.id;
    expect(at(0.5, 0.5)).toBe(id);
    change({ width: 1000, height: 100, filled: false, outline: 2 });
    expect(at(0.5, 0.5)).toBe('p1');
    expect(at(0.004, 0.5)).toBe(id);
  });
});

describe('changing a shape', () => {
  it('lasts as long as it is pulled, and keeps what was trimmed away', () => {
    const { film, id, change } = shaped();
    film.run(planTrimEdge(film.view, id, 'end', 48));
    expect(film.spans()[id]).toBe('t1 24-144');
    film.run(planTrimEdge(film.view, id, 'start', 12));
    change({ color: 'FF0000' });
    expect(film.spans()[id]).toBe('t1 36-144');
    expect(film.clip(id).sourceIn).toMatchObject({ ticks: '12' });
    expect(film.clip(id).template?.durationSeconds).toBe(5);
    film.run(planTrimEdge(film.view, id, 'end', -24));
    film.run(planTrimEdge(film.view, id, 'end', 12));
    expect(film.spans()[id]).toBe('t1 36-132');
    expect(film.clip(id).template?.durationSeconds).toBe(5);
  });

  it('shows both parts after a cut, before the server has read their file', () => {
    const { film, id } = shaped();
    film.run(planSplit(film.view, id, 60));
    const parts = film.view.clips.filter((clip) => clip.trackId === 't1');
    expect(parts).toHaveLength(2);
    for (const part of parts) expect(shapeDesign(part)?.shape).toBe('rectangle');
  });

  function open(kind: DrawnShapeKind) {
    const { film, id, design } = shaped(kind);
    let draft: WorkspaceDraft | null = null;
    const show = () => {
      const project = applyDraft(film.view, draft);
      return (
        <DrawnShapeSection
          project={project}
          clip={project.clips.find((clip) => clip.id === id)!}
          disabled={false}
          onDraft={(next) => {
            draft = next;
            view.rerender(show());
          }}
          onSubmitEdit={async (plan) => {
            film.run(plan);
          }}
        />
      );
    };
    const view = render(show());
    return { film, id, design, draft: () => draft };
  }

  it('follows a slider at once and saves when it is let go', () => {
    const { design, draft } = open('rectangle');
    const slider = screen.getByRole('slider', { name: 'Width' });
    fireEvent.change(slider, { target: { value: '80' } });
    expect(draft()).toMatchObject({ template: { props: { width: 80, height: 30 } } });
    expect(design().width).toBe(60);
    fireEvent.pointerUp(slider);
    expect(design().width).toBe(80);
    expect(draft()).toBeNull();
  });

  it('keeps a circle round until its sides may differ', () => {
    const { design } = open('ellipse');
    expect(screen.queryByRole('slider', { name: 'Height' })).toBeNull();
    const width = screen.getByRole('slider', { name: 'Width' });
    fireEvent.change(width, { target: { value: '70' } });
    fireEvent.pointerUp(width);
    expect(design()).toMatchObject({ width: 70, height: 70 });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Same width and height' }));
    expect(screen.getByRole('slider', { name: 'Height' })).toBeTruthy();
  });

  it('gets an outline when its inside is taken away', () => {
    const { design } = open('rectangle');
    fireEvent.click(screen.getByRole('switch', { name: 'Filled' }));
    expect(design()).toMatchObject({ filled: false, outline: 1 });
    expect(screen.queryByRole('group', { name: 'Fill color' })).toBeNull();
  });

  it('saves a colour once, when the picker is closed', () => {
    const { design, draft } = open('rectangle');
    const picker = screen.getByLabelText('Fill color: another color');
    fireEvent.input(picker, { target: { value: '#112233' } });
    expect(draft()).toMatchObject({ template: { props: { color: '112233' } } });
    expect(design().color).toBe('FFFFFF');
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    expect(design().color).toBe('112233');
  });

  it('becomes another kind in the same place', () => {
    const { design } = open('rectangle');
    const kinds = within(screen.getByRole('group', { name: 'Kind of shape' }));
    fireEvent.click(kinds.getByRole('button', { name: 'Arrow' }));
    // 60 % of the short side, across a wide stage.
    expect(design()).toMatchObject({ shape: 'arrow', x: 33.1, toX: 66.9, y: 50, toY: 50 });
    expect(screen.getByRole('slider', { name: 'Thickness' })).toBeTruthy();
    fireEvent.click(kinds.getByRole('button', { name: 'Circle' }));
    expect(design()).toMatchObject({ shape: 'ellipse', x: 50, y: 50 });
  });

  it('is offered only the entrances it can have, and loses one it can have no longer', () => {
    // The menu asks for its animations when it closes, which jsdom does not know.
    Element.prototype.getAnimations ??= () => [];
    const { design } = open('rectangle');
    const entrances = () => {
      fireEvent.click(screen.getByRole('combobox', { name: 'How the shape enters' }));
      return screen.getAllByRole('option', { hidden: true }).map((option) => option.textContent);
    };
    const offered = entrances();
    expect(offered).toContain('Open from the left');
    expect(offered).not.toContain('Draw the outline');
    fireEvent.click(screen.getByRole('option', { name: 'Open from the left', hidden: true }));
    expect(design().motion).toBe('open_right');
    const kinds = within(screen.getByRole('group', { name: 'Kind of shape' }));
    fireEvent.click(kinds.getByRole('button', { name: 'Circle' }));
    expect(design().motion).toBeUndefined();
    fireEvent.click(kinds.getByRole('button', { name: 'Line' }));
    expect(entrances()).toContain('Draw from start to end');
  });

  it('can be given a length', () => {
    const { film, id } = open('line');
    const field = screen.getByRole('textbox', { name: 'Shape duration' });
    fireEvent.change(field, { target: { value: '10' } });
    fireEvent.blur(field);
    expect(film.spans()[id]).toBe('t1 24-264');
  });
});
