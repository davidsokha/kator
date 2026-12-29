// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlignControls } from './AlignControls.js';
import { alignableClips, planAlign, type Alignment } from './align-planning.js';
import { Film } from './film-fixture.test-support.js';
import { pictureRect } from './picture-layout.js';
import { stageOf, type WorkspaceProjectView } from './workspace-store.js';

afterEach(cleanup);

const rectOf = (view: WorkspaceProjectView, id: string) => {
  const clip = view.clips.find((item) => item.id === id)!;
  return pictureRect(
    clip,
    view.media.find((item) => item.id === clip.mediaId),
    stageOf(view),
  )!;
};
const zoomed = (zoom: number, ...ids: string[]) =>
  new Film().run({
    ok: true,
    commands: ids.map((clipId) => ({
      kind: 'setFraming',
      clipId,
      framing: { mode: 'fit', zoom, x: 0.1234, y: 0.0777 },
    })),
    preview: { start: 0, length: 0 },
    summary: 'zoom',
  });

describe('aligning pictures', () => {
  // A small picture, an odd zoom, and one larger than the frame.
  it.each([0.5, 0.333, 1.7])('meets the frame edges exactly at zoom %s', (zoom) => {
    const film = zoomed(zoom, 'p1');
    const { width, height } = stageOf(film.view);
    const align = (alignment: Alignment) => {
      film.run(planAlign(film.view, ['p1'], alignment));
      return rectOf(film.view, 'p1');
    };
    const before = rectOf(film.view, 'p1');
    expect(align('left')).toMatchObject({ x: 0, y: before.y, width: before.width });
    const right = align('right');
    expect(right.x + right.width).toBe(width);
    const center = align('center');
    expect(center.x * 2 + center.width).toBe(width);
    expect(align('top').y).toBe(0);
    const bottom = align('bottom');
    expect(bottom.y + bottom.height).toBe(height);
    const middle = align('middle');
    expect(middle.y * 2 + middle.height).toBe(height);
    expect(film.clip('p1').framing).toEqual({ mode: 'fit', zoom, x: 0, y: 0 });
  });

  it('aligns several pictures by their own size and leaves sound out', () => {
    const film = zoomed(0.5, 'p1', 'p2');
    expect(alignableClips(film.view, ['p1', 'p2', 's1', 'music']).map((c) => c.id)).toEqual([
      'p1',
      'p2',
    ]);
    film.run(planAlign(film.view, ['p1', 'p2', 's1'], 'left'));
    expect([rectOf(film.view, 'p1').x, rectOf(film.view, 'p2').x]).toEqual([0, 0]);
  });

  it('refuses locked pictures and a selection without any', () => {
    const film = zoomed(0.5, 'p1');
    const locked = {
      ...film.view,
      clips: film.view.clips.map((clip) => ({ ...clip, locked: true })),
    };
    expect(planAlign(locked, ['p1'], 'left')).toMatchObject({ ok: false });
    expect(planAlign(film.view, ['music'], 'left')).toMatchObject({ ok: false });
  });
});

describe('alignment buttons', () => {
  it('send one edit for the direction chosen', () => {
    const onAlign = vi.fn();
    const { view } = zoomed(0.5, 'p1');
    render(<AlignControls project={view} clipIds={['p1']} disabled={false} onAlign={onAlign} />);
    fireEvent.click(screen.getByRole('button', { name: 'Align bottom' }));
    expect(onAlign).toHaveBeenCalledTimes(1);
    expect(onAlign.mock.calls[0]![0].commands).toEqual([
      { kind: 'setFraming', clipId: 'p1', framing: { mode: 'fit', zoom: 0.5, x: 0.1234, y: 0.25 } },
    ]);
  });

  it('are disabled with a tooltip explaining why when the picture fits the frame', () => {
    const onAlign = vi.fn();
    const { view } = new Film();
    const fitted = { ...view, stage: { width: 1920, height: 1080 } };
    const { container } = render(
      <AlignControls project={fitted} clipIds={['p1']} disabled={false} onAlign={onAlign} />,
    );
    expect(container.querySelector('.kator-inspector-hint')).toBeNull();
    const alignLeft = screen.getByRole<HTMLButtonElement>('button', { name: 'Align left' });
    expect(alignLeft.getAttribute('aria-disabled')).toBe('true');
    const describedBy = alignLeft.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const tooltip = document.getElementById(describedBy!);
    expect(tooltip?.getAttribute('role')).toBe('tooltip');
    expect(tooltip?.textContent).toMatch(/already fills the frame/);
    fireEvent.click(alignLeft);
    expect(onAlign).not.toHaveBeenCalled();
  });
});
