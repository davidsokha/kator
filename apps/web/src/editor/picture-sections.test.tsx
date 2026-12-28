// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClipFraming } from '@kator/contracts';
import { shownPicture } from '@kator/core';
import { planAlign } from './align-planning.js';
import { ClipInspector } from './ClipInspector.js';
import { clipFrames, planFraming, planSlip } from './edit-planning.js';
import { Film } from './film-fixture.test-support.js';
import { planTurn } from './look-planning.js';
import { framedPictureStyle, isOnPicture, pictureRect, tidyAngle } from './picture-layout.js';
import { dragAngle, dragCrop } from './PreviewTransform.js';
import { cropToRatio, tidyFraming } from './PictureSections.js';
import { stageOf } from './workspace-store.js';

afterEach(cleanup);

const PLACE: ClipFraming = { mode: 'fit', zoom: 1, x: 0, y: 0 };
const CROP = { top: 0.1, right: 0.2, bottom: 0.3, left: 0.4 };
const framed = (change: Partial<ClipFraming>) =>
  new Film().run(planFraming(['p1'], { ...PLACE, ...change }));
const mediaOf = (film: Film) =>
  film.view.media.find((item) => item.id === film.clip('p1').mediaId)!;
const rectOf = (film: Film) => pictureRect(film.clip('p1'), mediaOf(film), stageOf(film.view))!;

function open(film: Film) {
  const sent = vi.fn();
  const show = () => (
    <ClipInspector
      project={film.view}
      clip={film.clip('p1')}
      disabled={false}
      onDraft={vi.fn()}
      onSubmitEdit={async (plan) => {
        sent(plan);
        film.run(plan);
        view.rerender(show());
      }}
    />
  );
  const view = render(show());
  const enter = (name: string, value: string) => {
    const field = screen.getByRole('textbox', { name });
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  };
  return { sent, enter };
}

describe('position and size', () => {
  it('takes pixels of the frame and keeps the proportions', () => {
    const film = new Film();
    const { enter } = open(film);
    enter('Picture width, pixels', '960');
    expect(rectOf(film)).toMatchObject({ width: 960, height: 540 });
    enter('Left–right, exact value', '37');
    enter('Up–down, exact value', '-20');
    expect(rectOf(film)).toEqual({ x: 37, y: -20, width: 960, height: 540 });
    enter('Angle, degrees clockwise', '270');
    expect(film.clip('p1').framing?.angle).toBe(-90);
    fireEvent.click(screen.getAllByRole('button', { name: 'Reset' })[0]!);
    expect(film.clip('p1').framing).toBeFalsy();
  });

  it('aligns what a crop and an angle leave', () => {
    const film = framed({ zoom: 0.5, angle: 30, crop: CROP });
    film.run(planAlign(film.view, ['p1'], 'left')).run(planAlign(film.view, ['p1'], 'bottom'));
    const { bounds } = shownPicture(film.clip('p1').framing!, rectOf(film));
    expect(Math.abs(bounds.x)).toBeLessThan(1);
    expect(Math.abs(bounds.y + bounds.height - 1080)).toBeLessThan(1);
  });

  it('is picked only where it shows', () => {
    const film = framed({ zoom: 0.5, angle: 90, crop: { ...CROP, left: 0.5, right: 0 } });
    const hit = (x: number, y: number) => isOnPicture(film.clip('p1'), rectOf(film), { x, y });
    expect(hit(960, 700)).toBe(true);
    expect(hit(960, 400)).toBe(false);
  });

  it('gives angles one name and drops what changes nothing', () => {
    expect([0, 190, -190, 360, 180, -180].map(tidyAngle)).toEqual([0, -170, 170, 0, 180, 180]);
    expect(
      tidyFraming({ ...PLACE, angle: 0, crop: { top: 0, right: 0, bottom: 0, left: 0 } }),
    ).toBe(null);
  });
});

describe('handles on the picture', () => {
  it('crop one side, settle at its edge and leave part of the picture', () => {
    const start = { ...PLACE, crop: CROP };
    expect(dragCrop(start, 'left', 0.1, 0.5).crop).toEqual({ ...CROP, left: 0.5 });
    expect(dragCrop(start, 'right', 0.1, 0).crop).toEqual({ ...CROP, right: 0.1 });
    expect(dragCrop(start, 'top', 0, -0.095).crop).toEqual({ ...CROP, top: 0 });
    expect(dragCrop(start, 'bottom', 0, -5).crop).toEqual({ ...CROP, bottom: 0.85 });
    expect(dragCrop(PLACE, 'left', 0.25, 0).crop).toMatchObject({ left: 0.25, right: 0 });
  });

  it('turn with the pointer, hold at upright and step with Shift', () => {
    const above = { x: 0, y: -100 };
    const to = (degrees: number, step = false) => {
      const turn = (degrees * Math.PI) / 180;
      const at = { x: 100 * Math.sin(turn), y: -100 * Math.cos(turn) };
      return dragAngle(PLACE, above, { x: at.x - above.x, y: at.y - above.y }, step).angle;
    };
    expect(to(37)).toBe(37);
    expect(to(-120)).toBe(-120);
    expect(to(91.5)).toBe(90);
    expect(to(1)).toBe(0);
    expect(to(37, true)).toBe(30);
  });
});

describe('crop', () => {
  it('goes along with turns and flips', () => {
    const film = framed({ crop: CROP });
    const turn = (how: Parameters<typeof planTurn>[1]) =>
      film.run(planTurn(film.clip('p1'), how)).clip('p1').framing!.crop;
    expect(turn('clockwise')).toEqual({ top: 0.4, right: 0.1, bottom: 0.2, left: 0.3 });
    // On the element, which is laid out as recorded, the same edges are hidden.
    const inset = String(
      framedPictureStyle(film.clip('p1'), mediaOf(film), stageOf(film.view))!.clipPath,
    );
    const sides = [...inset.matchAll(/([\d.]+)%/g)].map((match) => Number(match[1]));
    [10, 20, 30, 40].forEach((side, i) => expect(Math.abs(sides[i]! - side)).toBeLessThan(0.4));
    for (let i = 0; i < 3; i += 1) turn('clockwise');
    expect(turn('flipX')).toEqual({ ...CROP, left: 0.2, right: 0.4 });
  });

  it('to proportions is the largest one, and can be moved over the picture', () => {
    expect(cropToRatio({ width: 1920, height: 1080 }, 1)).toEqual({
      top: 0,
      right: 0.2187,
      bottom: 0,
      left: 0.2188,
    });
    const film = new Film();
    const { enter } = open(film);
    // A 16:9 source already matches Original, so 16:9 is not repeated.
    expect(screen.queryByRole('button', { name: '16:9' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '9:16' }));
    const { crop } = film.clip('p1').framing!;
    expect((1920 * (1 - crop!.left - crop!.right)) / 1080).toBeCloseTo(9 / 16, 2);
    expect(screen.getByRole('button', { name: '9:16' }).getAttribute('aria-pressed')).toBe('true');
    enter('Crop position, left to right, percent', '0');
    expect(film.clip('p1').framing!.crop).toMatchObject({ left: 0 });
    expect(screen.getByRole('button', { name: '9:16' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Original' }));
    expect(film.clip('p1').framing).toBeFalsy();
  });
});

describe('source part', () => {
  it('slips picture and sound together, within the source, in the same place', () => {
    const film = new Film();
    const before = ['p1', 's1'].map((id) => clipFrames(film.clip(id), film.view));
    const plan = planSlip(film.view, 'p1', 5);
    expect(plan.ok).toBe(true);
    film.run(plan);
    ['p1', 's1'].forEach((id, i) => {
      const now = clipFrames(film.clip(id), film.view);
      expect(now.start).toBe(before[i]!.start);
      expect(now.sourceIn).toBe(before[i]!.sourceIn + 5);
      expect(now.sourceOut).toBe(before[i]!.sourceOut + 5);
    });
    film.run(planSlip(film.view, 'p1', -9999));
    expect(clipFrames(film.clip('p1'), film.view).sourceIn).toBe(0);
    expect(planSlip(film.view, 'p1', -1).ok).toBe(false);
  });
});
