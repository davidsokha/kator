// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClipShape } from '@kator/contracts';
import { shapeGeometry } from '@kator/core';
import { applyDraft } from './clip-draft.js';
import { ClipInspector } from './ClipInspector.js';
import { copyClips, planPaste } from './clipboard-planning.js';
import { planFraming, planMasks } from './edit-planning.js';
import { Film, t } from './film-fixture.test-support.js';
import { keyframedPlan, planShape, planToggleKeyframe, projectAtTime } from './keyframe-view.js';
import { framedPictureStyle, isOnPicture, pictureRect, shapeMaskId } from './picture-layout.js';
import { dragShape, scaleShape } from './PreviewTransform.js';
import { ShapeMasks, type ShapeTextLoader } from './ShapeMasks.js';
import { stageOf } from './workspace-store.js';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const BOX: ClipShape = { kind: 'rectangle', x: 0.5, y: 0.5, width: 0.5, height: 0.5 };
const CIRCLE: ClipShape = { kind: 'ellipse', x: 0.5, y: 0.5, width: 0.4 };
const TEXT: ClipShape = {
  kind: 'text',
  x: 0.5,
  y: 0.5,
  width: 0.8,
  text: 'Kator',
  font: 'sans',
  weight: 'heavy',
};
const shaped = (shape: ClipShape) => {
  const film = new Film();
  return film.run(planShape(film.clip('p2'), shape));
};
const mediaOf = (film: Film, id = 'p2') =>
  film.view.media.find((item) => item.id === film.clip(id).mediaId)!;

/** The Inspector with the playhead on a frame; p2 starts on frame 96. */
function open(film: Film, frame = 96) {
  let at = frame;
  const onDraft = vi.fn();
  const show = () => {
    const shown = projectAtTime(film.view, ['p2'], t(at))!;
    return (
      <ClipInspector
        project={shown}
        clip={shown.clips.find((clip) => clip.id === 'p2')!}
        disabled={false}
        onDraft={onDraft}
        keyframeTools={{
          saved: null,
          playhead: t(at),
          readPlayhead: () => t(at),
          onSeek: vi.fn(),
          isPlaying: false,
        }}
        onSubmitEdit={async (plan) => {
          film.run(keyframedPlan(film.view, plan, t(at)));
          view.rerender(show());
        }}
      />
    );
  };
  const view = render(show());
  return {
    onDraft,
    pick: (name: string) =>
      fireEvent.click(within('Mask shape').querySelector(`button:nth-child(${NTH[name]!})`)!),
    enter: (name: string, value: string) => {
      const field = screen.getByRole('textbox', { name });
      fireEvent.change(field, { target: { value } });
      fireEvent.blur(field);
    },
    goTo: (next: number) => {
      at = next;
      view.rerender(show());
    },
  };
}
const NTH: Readonly<Record<string, number>> = { None: 1, Box: 2, Circle: 3, Text: 4 };
const within = (name: string) => screen.getByRole('group', { name });

describe('the mask of a clip in the Inspector', () => {
  it('changes from none to a box, a circle and a text, and back to none', () => {
    const film = new Film();
    const { pick, enter } = open(film);
    fireEvent.click(screen.getByRole('button', { name: 'Mask' }));
    pick('Box');
    expect(film.clip('p2').shape).toEqual({ ...BOX, width: 0.6, height: 0.6 });
    enter('Mask position across, percent', '25');
    enter('Mask angle, degrees', '30');
    pick('Circle');
    expect(film.clip('p2').shape).toEqual({
      kind: 'ellipse',
      x: 0.25,
      y: 0.5,
      width: 0.6,
      height: 0.6,
      angle: 30,
    });
    pick('Text');
    expect(film.clip('p2').shape).toEqual({ ...TEXT, x: 0.25, angle: 30, text: 'TEXT' });
    enter('Mask text', 'ខ្មែរ');
    expect(film.clip('p2').shape?.text).toBe('ខ្មែរ');
    pick('None');
    expect(film.clip('p2').shape).toBeFalsy();
  });

  it('says what is wrong with a text and keeps the last good one', () => {
    const film = shaped(TEXT);
    const { enter } = open(film);
    enter('Mask text', '{b}');
    expect(screen.getByText(/without \{ \}/)).toBeTruthy();
    enter('Mask text', ' ');
    expect(film.clip('p2').shape?.text).toBe('Kator');
  });

  it('starts a circle that is round in the picture', () => {
    const film = new Film();
    const { pick } = open(film);
    fireEvent.click(screen.getByRole('button', { name: 'Mask' }));
    pick('Circle');
    const { width, height } = shapeGeometry(film.clip('p2').shape!, mediaOf(film) as never);
    expect(width).toBeCloseTo(height);
  });

  it('records a change at the playhead once the mask has a keyframe', () => {
    const film = shaped(BOX);
    const { enter, goTo } = open(film);
    fireEvent.click(screen.getByRole('button', { name: 'Add a keyframe: Mask' }));
    expect(film.clip('p2').keyframes).toEqual([
      {
        atMs: 1000,
        shapeX: 0.5,
        shapeY: 0.5,
        shapeWidth: 0.5,
        shapeHeight: 0.5,
        shapeAngle: 0,
        shapeOpen: 0,
      },
    ]);
    goTo(120);
    enter('Mask width, percent', '100');
    enter('Mask height, percent', '80');
    expect(film.clip('p2').keyframes?.[1]).toEqual({ atMs: 2000, shapeWidth: 1, shapeHeight: 0.8 });
    expect(film.clip('p2').shape).toEqual(BOX);
    const between = projectAtTime(film.view, ['p2'], t(108))!.clips.find((c) => c.id === 'p2')!;
    expect(between.shape).toMatchObject({ width: 0.75, height: 0.65 });

    // Equal sides leave no height to change, so its keyframes go and the others stay.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Same width and height' }));
    expect(film.clip('p2').shape?.height).toBeUndefined();
    expect(film.clip('p2').keyframes?.map((item) => item.shapeHeight)).toEqual([
      undefined,
      undefined,
    ]);
    expect(film.clip('p2').keyframes?.[1]).toEqual({ atMs: 2000, shapeWidth: 1 });
    film.run(planShape(film.clip('p2'), null));
    expect(film.clip('p2').keyframes).toBeFalsy();
  });

  it('opens over time until the whole picture shows', () => {
    const film = shaped(BOX);
    const { goTo } = open(film);
    fireEvent.click(screen.getByRole('button', { name: 'Add a keyframe: Mask' }));
    goTo(120);
    const slider = screen.getByRole('slider', { name: 'Show the rest' });
    fireEvent.change(slider, { target: { value: '100' } });
    fireEvent.pointerUp(slider);
    expect(film.clip('p2').keyframes?.[1]).toEqual({ atMs: 2000, shapeOpen: 100 });
    expect(film.clip('p2').shape).toEqual(BOX);
    const at = (frame: number) =>
      projectAtTime(film.view, ['p2'], t(frame))!.clips.find((c) => c.id === 'p2')!;
    expect(at(108).shape?.open).toBeCloseTo(50);
    const rect = pictureRect(at(120), mediaOf(film), stageOf(film.view))!;
    expect(isOnPicture(at(120), rect, { x: rect.x + 1, y: rect.y + 1 })).toBe(true);
  });

  it('takes equal sides while the mask spins past a full turn', () => {
    const film = shaped(BOX);
    const keyframes = [{ atMs: 1000, shapeHeight: 0.5, shapeAngle: 400 }];
    film.run({
      ok: true,
      commands: [{ kind: 'setKeyframes', clipId: 'p2', keyframes }],
      preview: { start: 0, length: 0 },
      summary: '',
    });
    open(film);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Same width and height' }));
    expect(film.clip('p2').shape).toMatchObject({ width: 0.5, angle: 40 });
    expect(film.clip('p2').shape?.height).toBeUndefined();
    expect(film.clip('p2').keyframes).toEqual([{ atMs: 1000, shapeAngle: 400 }]);
  });
});

describe('a mask in the preview', () => {
  const stage = stageOf(new Film().view);
  const styleOf = (film: Film) => framedPictureStyle(film.clip('p2'), mediaOf(film), stage)!;

  it('names the mask of the clip, and picks the clip only where it shows', () => {
    const film = shaped(CIRCLE);
    expect(styleOf(film).mask).toBe(`url("#${shapeMaskId('p2')}")`);
    const rect = pictureRect(film.clip('p2'), mediaOf(film), stage)!;
    const hit = (x: number, y: number) => isOnPicture(film.clip('p2'), rect, { x, y });
    expect(hit(stage.width / 2, stage.height / 2)).toBe(true);
    expect(hit(stage.width * 0.1, stage.height / 2)).toBe(false);
    film.run(planShape(film.clip('p2'), null));
    film.run(planFraming(['p2'], { mode: 'fit', zoom: 0.5, x: 0, y: 0 }));
    expect(styleOf(film).mask).toBeUndefined();
  });

  it('draws one mask for the picture and one for each covered area', async () => {
    const film = shaped({ ...TEXT, feather: 10 });
    film.run(planFraming(['p2'], { mode: 'fit', zoom: 0.5, x: 0, y: 0 }));
    film.run(planMasks(['p2'], [{ x: 0.1, y: 0.1, width: 0.2, height: 0.2, mode: 'blur' }]));
    const load = vi.fn<ShapeTextLoader>(async () => new Blob());
    URL.createObjectURL = () => 'blob:text';
    URL.revokeObjectURL = () => undefined;
    const { container } = render(
      <ShapeMasks
        pictures={[{ clip: film.clip('p2'), media: mediaOf(film) }]}
        clips={film.view.clips}
        stage={stage}
        loadText={load}
      />,
    );
    const ids = [...container.querySelectorAll('mask')].map((mask) => mask.id);
    expect(ids).toEqual([shapeMaskId('p2'), shapeMaskId('p2', 0)]);
    await waitFor(() => expect(container.querySelectorAll('image')).toHaveLength(2));
    // Both masks and the texts kept ready ask for the letters once.
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0]![0]).toEqual({ text: 'Kator', font: 'sans', weight: 'heavy' });
    expect(container.querySelectorAll('filter')).toHaveLength(2);
  });

  it.each([false, true])('lets the hidden part through as far as it is open (%s)', (invert) => {
    const film = shaped({ ...CIRCLE, invert, open: 40 });
    const { container } = render(
      <ShapeMasks
        pictures={[{ clip: film.clip('p2'), media: mediaOf(film) }]}
        clips={film.view.clips}
        stage={stage}
      />,
    );
    const sheet = container.querySelector('mask > g > :last-child')!;
    expect(sheet.tagName).toBe('rect');
    expect([sheet.getAttribute('fill'), sheet.getAttribute('opacity')]).toEqual(['white', '0.4']);
  });

  it('says when the letters could not be drawn', async () => {
    const film = shaped(TEXT);
    render(
      <ShapeMasks
        pictures={[{ clip: film.clip('p2'), media: mediaOf(film) }]}
        clips={film.view.clips}
        stage={stage}
        loadText={() => Promise.reject(new Error('no font'))}
      />,
    );
    expect(await screen.findByText('The mask text could not be drawn')).toBeTruthy();
  });

  it('moves with its grip and grows from the middle at its corners', () => {
    const picture = { width: 1000, height: 500 };
    expect(dragShape(BOX, 0.2, -0.1)).toEqual({ ...BOX, x: 0.7, y: 0.4 });
    expect(dragShape({ ...BOX, x: 0.4 }, 0.098, 0).x).toBe(0.5);
    expect(scaleShape(BOX, 'se', { x: 50, y: 25 }, picture)).toEqual({
      ...BOX,
      width: 0.6,
      height: 0.6,
    });
    expect(scaleShape(BOX, 'nw', { x: 50, y: 25 }, picture)).toMatchObject({
      width: 0.4,
      height: 0.4,
    });
    // A circle stays round, whichever way its corner is pulled.
    const circle = scaleShape(CIRCLE, 'ne', { x: 100, y: 0 }, picture);
    expect(circle).toEqual({ ...CIRCLE, width: 0.5 });
  });

  it('shows a drag at once, over the keyframes', () => {
    const film = shaped(BOX);
    const plan = planToggleKeyframe(film.view, film.clip('p2'), 'shape', t(96));
    film.run(plan);
    const drafted = applyDraft(film.view, {
      kind: 'clip',
      clipId: 'p2',
      shape: { ...BOX, x: 0.9 },
    });
    const shown = projectAtTime(drafted, ['p2'], t(100))!;
    expect(shown.clips.find((clip) => clip.id === 'p2')?.shape?.x).toBe(0.9);
  });

  it('goes along with a copy of the clip', () => {
    const film = shaped(CIRCLE);
    const copied = copyClips(film.view, ['p2'])!;
    const before = new Set(film.view.clips.map((clip) => clip.id));
    film.run(planPaste(film.view, copied, 400));
    const added = film.view.clips.filter((clip) => !before.has(clip.id) && clip.shape);
    expect(added.map((clip) => clip.shape)).toEqual([CIRCLE]);
  });
});
