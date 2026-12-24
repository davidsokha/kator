// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditCommand } from '@kator/contracts';
import { DEFAULT_LOOK } from '@kator/core';
import { copyClips, planPaste } from './clipboard-planning.js';
import { planSeparateAudio } from './edit-planning.js';
import { Film, t } from './film-fixture.test-support.js';
import {
  nextEditPoint,
  planFades,
  planDissolve,
  planLook,
  planPasteSettings,
  planTurn,
} from './look-planning.js';
import { ClipInspector } from './ClipInspector.js';
import { FadeSection, TurnButtons } from './LookSections.js';
import { ShortcutsDialog } from './ShortcutsDialog.js';
import { framedPictureStyle } from './picture-layout.js';
import {
  EDITOR_SHORTCUTS,
  resolveClipboardShortcut,
  resolveEditPointShortcut,
} from './shortcuts.js';

afterEach(cleanup);

const MASK = { x: 0.1, y: 0.2, width: 0.3, height: 0.4, mode: 'blur' as const };
const plan = (...commands: EditCommand[]) => ({
  ok: true as const,
  commands,
  preview: { start: 0, length: 0 },
  summary: 'test',
});
const key = (init: KeyboardEventInit, target: EventTarget = document.body) => {
  const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
  Object.defineProperty(event, 'target', { value: target });
  return event;
};

describe('turning a picture', () => {
  it('turns what is shown clockwise, also when it is flipped', () => {
    const film = new Film();
    const turn = (how: Parameters<typeof planTurn>[1]) =>
      film.run(planTurn(film.clip('p1'), how)).clip('p1').look;
    expect(turn('clockwise')).toEqual({ ...DEFAULT_LOOK, rotate: 90 });
    expect(turn('flipX')).toEqual({ ...DEFAULT_LOOK, rotate: 90, flipX: true });
    expect(turn('clockwise')).toEqual({ ...DEFAULT_LOOK, rotate: 0, flipX: true });
    expect(turn('flipX')).toBeFalsy();
  });

  it('takes covered areas along, and four turns bring them back', () => {
    const film = new Film().run(plan({ kind: 'setMasks', clipId: 'p1', masks: [MASK] }));
    const turn = (how: Parameters<typeof planTurn>[1]) =>
      film.run(planTurn(film.clip('p1'), how)).clip('p1').masks![0];
    expect(turn('clockwise')).toMatchObject({ x: 0.4, y: 0.1, width: 0.4, height: 0.3 });
    turn('clockwise');
    turn('clockwise');
    expect(turn('clockwise')).toEqual(MASK);
    expect(turn('flipX')).toMatchObject({ x: 0.6, y: 0.2 });
    expect(turn('flipY')).toMatchObject({ x: 0.6, y: 0.4 });
  });

  it('is drawn around the middle of where the turned picture lies', () => {
    const film = new Film();
    film.run(planTurn(film.clip('p1'), 'clockwise')).run(planTurn(film.clip('p1'), 'flipX'));
    const style = framedPictureStyle(film.clip('p1'), film.view.media[0], {
      width: 1920,
      height: 1080,
    })!;
    // 1080 × 1920 fitted to 1080 high is 607.5 wide; the element itself is 1080 × 607.5.
    expect(style).toMatchObject({ transform: 'scaleX(-1) rotate(90deg)' });
    expect(parseFloat(String(style.width))).toBeCloseTo((1080 / 1920) * 100, 1);
    expect(parseFloat(String(style.height))).toBeCloseTo((607.5 / 1080) * 100, 1);
  });
});

describe('copying settings', () => {
  const styled = () =>
    new Film().run(
      plan(
        { kind: 'setClipLook', clipId: 'p1', look: { ...DEFAULT_LOOK, contrast: 25 } },
        { kind: 'setFraming', clipId: 'p1', framing: { mode: 'fill', zoom: 1.5, x: 0, y: 0 } },
        { kind: 'setClipFades', clipId: 'p1', fades: { inMs: 400, outMs: 0 } },
        { kind: 'setClipFades', clipId: 's1', fades: { inMs: 0, outMs: 900 } },
        { kind: 'setClipAudio', clipId: 's1', volume: 40, duckOthers: null },
      ),
    );

  it('go along with a pasted copy and with separated sound', () => {
    const film = styled();
    film.run(planPaste(film.view, copyClips(film.view, ['p1'])!, 200));
    const copies = film.view.clips.filter((c) => !['p1', 'p2', 's1', 'music'].includes(c.id));
    expect(copies.map((c) => [c.look?.contrast, c.fades])).toEqual([
      [25, { inMs: 400, outMs: 0 }],
      [undefined, { inMs: 0, outMs: 900 }],
    ]);
    film.run(planFades([film.clip('p2')], { inMs: 300, outMs: 0 }));
    const before = new Set(film.view.clips.map((c) => c.id));
    film.run(planSeparateAudio(film.view, 'p2'));
    expect(film.view.clips.find((c) => !before.has(c.id))?.fades).toEqual({ inMs: 300, outMs: 0 });
  });

  it('paste onto pictures and sound by kind, and leave timing alone', () => {
    const film = styled();
    const spans = film.spans();
    const board = copyClips(film.view, ['p1'])!;
    film.run(planPasteSettings(film.view, board, ['p2', 'music']));
    expect(film.clip('p2')).toMatchObject({
      look: { contrast: 25 },
      framing: { zoom: 1.5 },
      fades: { inMs: 400, outMs: 0 },
      volume: 40,
    });
    expect(film.clip('music')).toMatchObject({ fades: { inMs: 0, outMs: 900 }, volume: 40 });
    expect(film.clip('music').framing).toBeFalsy();
    expect(film.spans()).toEqual(spans);
  });

  it('refuse locked clips and the copied clip itself', () => {
    const film = styled();
    const board = copyClips(film.view, ['p1'])!;
    expect(planPasteSettings(film.view, board, ['p1'])).toMatchObject({ ok: false });
    const locked = {
      ...film.view,
      clips: film.view.clips.map((c) => (c.id === 'p2' ? { ...c, locked: true } : c)),
    };
    expect(planPasteSettings(locked, board, ['p2'])).toMatchObject({ ok: false });
  });
});

describe('dissolving between clips', () => {
  it('lengthens the first clip under the second and moves neither cut', () => {
    const film = new Film();
    film.run(planDissolve(film.view, 'p2'));
    expect(film.spans()).toMatchObject({
      p1: 'v1 0-120',
      s1: 'a1 0-96',
      p2: 'v2 96-144',
      music: 'a2 168-192',
    });
    expect(film.clip('p2').fades).toEqual({ inMs: 1000, outMs: 0 });
  });

  it('starts the second clip earlier when the first has no footage left', () => {
    const film = new Film();
    film.run(plan({ kind: 'trim', clipId: 'p1', sourceIn: t(24), sourceOut: t(120) }));
    film.run(planDissolve(film.view, 'p2'));
    expect(film.spans()).toMatchObject({ p1: 'v1 0-96', p2: 'v2 72-144' });
    expect(film.clip('p2').sourceIn).toEqual(t(0));
  });

  it('goes back down to the first track for the next clip', () => {
    const film = new Film();
    film.run(planDissolve(film.view, 'p2'));
    film.run(planPaste(film.view, copyClips(film.view, ['music'])!, 300));
    const p3 = {
      kind: 'insertClip' as const,
      clipId: 'p3',
      mediaId: 'one',
      trackId: 'v1',
      at: t(144),
      sourceIn: t(0),
      sourceOut: t(48),
    };
    film.run(plan(p3)).run(planDissolve(film.view, 'p3'));
    // The upper clip fades out over the lower one, so no third track is needed.
    expect(film.spans()).toMatchObject({ p2: 'v2 96-168', p3: 'v1 144-192' });
    expect(film.clip('p2').fades).toEqual({ inMs: 1000, outMs: 1000 });
    expect(film.clip('p3').fades).toBeFalsy();
  });

  it('says why it cannot', () => {
    const film = new Film();
    expect(planDissolve(film.view, 'p1')).toMatchObject({ ok: false });
    expect(planDissolve(film.view, 's1')).toMatchObject({ ok: false });
    film.run(
      plan(
        { kind: 'trim', clipId: 'p1', sourceIn: t(24), sourceOut: t(120) },
        { kind: 'trim', clipId: 'p2', sourceIn: t(0), sourceOut: t(48) },
      ),
    );
    expect(planDissolve(film.view, 'p2')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('spare footage'),
    });
  });
});

describe('several clips', () => {
  it('change one fade and keep the other of each', () => {
    const film = new Film().run(
      plan({ kind: 'setClipFades', clipId: 'p1', fades: { inMs: 0, outMs: 700 } }),
    );
    film.run(planFades([film.clip('p1'), film.clip('p2')], { inMs: 200 }));
    expect([film.clip('p1').fades, film.clip('p2').fades]).toEqual([
      { inMs: 200, outMs: 700 },
      { inMs: 200, outMs: 0 },
    ]);
  });
});

describe('the shortcut list', () => {
  it('names every shortcut once', async () => {
    render(<ShortcutsDialog onClose={vi.fn()} />);
    expect(await screen.findByRole('dialog', { hidden: true })).toBeDefined();
    expect(screen.getByText('Keyboard shortcuts')).toBeDefined();
    expect(document.querySelectorAll('.kator-shortcuts__row')).toHaveLength(
      EDITOR_SHORTCUTS.length,
    );
    expect(new Set(EDITOR_SHORTCUTS.flatMap((item) => item.keys)).size).toBeGreaterThan(30);
  });
});

describe('keys', () => {
  it('Ctrl+Alt+V pastes settings by the place of the key', () => {
    expect(
      resolveClipboardShortcut(key({ key: '√', code: 'KeyV', ctrlKey: true, altKey: true })),
    ).toEqual({ kind: 'paste_settings' });
    expect(
      resolveClipboardShortcut(key({ key: 'c', code: 'KeyC', ctrlKey: true, altKey: true })),
    ).toBeNull();
    const field = document.createElement('input');
    expect(
      resolveClipboardShortcut(key({ key: 'v', code: 'KeyV', ctrlKey: true, altKey: true }, field)),
    ).toBeNull();
  });

  it('Up and Down go from cut to cut, except inside a slider', () => {
    expect(resolveEditPointShortcut(key({ key: 'ArrowUp' }))).toEqual({ to: 'cut', direction: -1 });
    expect(resolveEditPointShortcut(key({ key: 'ArrowDown' }))).toEqual({
      to: 'cut',
      direction: 1,
    });
    const slider = document.createElement('div');
    slider.setAttribute('role', 'slider');
    expect(resolveEditPointShortcut(key({ key: 'ArrowDown' }, slider))).toBeNull();
    const { view } = new Film();
    expect([0, 96, 100, 168].map((frame) => nextEditPoint(view, frame, 1))).toEqual([
      96,
      144,
      144,
      expect.toSatisfy((v) => v === null || v > 168),
    ]);
    expect([0, 96, 100].map((frame) => nextEditPoint(view, frame, -1))).toEqual([null, 0, 96]);
  });
});

describe('Inspector sections', () => {
  it('send one edit per change, and seconds as milliseconds', () => {
    const onSend = vi.fn();
    const film = new Film();
    const clip = film.clip('p1');
    render(
      <>
        <TurnButtons clip={clip} disabled={false} onSend={onSend} />
        <FadeSection clips={[clip]} disabled={false} onSend={onSend} />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Rotate 90° clockwise' }));
    const field = screen.getByRole('textbox', { name: 'Fade in, seconds' });
    fireEvent.change(field, { target: { value: '1.5' } });
    fireEvent.blur(field);
    expect(onSend.mock.calls.map(([sent]) => sent.commands)).toEqual([
      [{ kind: 'setClipLook', clipId: 'p1', look: { ...DEFAULT_LOOK, rotate: 90 } }],
      [{ kind: 'setClipFades', clipId: 'p1', fades: { inMs: 1500, outMs: 0 } }],
    ]);
  });

  it('offer a sound clip fades and volume but nothing about a picture', () => {
    const { view } = new Film();
    const show = (id: string) =>
      render(
        <ClipInspector
          project={view}
          clip={view.clips.find((clip) => clip.id === id)!}
          disabled={false}
          onDraft={vi.fn()}
          onSubmitEdit={vi.fn()}
        />,
      );
    show('s1');
    expect(screen.getByText('Fades')).toBeDefined();
    expect(screen.queryByText('Position and size')).toBeNull();
    expect(screen.queryByText('Color')).toBeNull();
    expect(screen.queryByText('Covered areas')).toBeNull();
    cleanup();
    show('p1');
    for (const title of [
      'Position and size',
      'Fades',
      'Crop and fill',
      'Appearance',
      'Color',
      'Covered areas',
      'Timing',
    ]) {
      expect(screen.getByText(title)).toBeDefined();
    }
  });

  it('store nothing for a look or fades that change nothing', () => {
    expect(planLook('p1', DEFAULT_LOOK)).toMatchObject({ commands: [{ look: null }] });
    expect(planFades([new Film().clip('p1')], { inMs: 0, outMs: 0 })).toMatchObject({
      commands: [{ fades: null }],
    });
  });
});
