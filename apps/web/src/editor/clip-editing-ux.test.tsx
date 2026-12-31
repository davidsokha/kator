// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorShell, type EditorShellProps } from './EditorShell.js';
import { resolveClipboardShortcut, resolveEditShortcut } from './shortcuts.js';
import type { WorkspaceProjectView } from './workspace-store.js';

const t = (frames: number) => createRationalTime(String(frames), 30, 1);

const PROJECT: WorkspaceProjectView = {
  projectId: 'proj-ux',
  projectName: 'Clip editing',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  media: [
    {
      id: 'ep',
      name: 'episode.mp4',
      kind: 'video',
      durationSeconds: 10,
      durationTime: t(300),
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
      width: 1920,
      height: 1080,
      previewUrl: 'http://localhost/ep.mp4',
      hasAudio: true,
    },
    {
      id: 'mute',
      name: 'silent.mp4',
      kind: 'video',
      durationSeconds: 4,
      durationTime: t(120),
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
      previewUrl: 'http://localhost/mute.mp4',
      hasAudio: false,
    },
  ],
  tracks: [
    { id: 'v1', label: 'V1', kind: 'video', locked: false, muted: false },
    { id: 'a1', label: 'A1', kind: 'audio', locked: false, muted: false },
  ],
  clips: [
    {
      id: 'pic',
      mediaId: 'ep',
      trackId: 'v1',
      label: 'Scene',
      startTime: t(0),
      durationTime: t(90),
      sourceIn: t(0),
      sourceOut: t(90),
      linkId: 'k1',
      embeddedAudio: false,
      locked: false,
      missing: false,
    },
    {
      id: 'snd',
      mediaId: 'ep',
      trackId: 'a1',
      label: 'Scene sound',
      startTime: t(0),
      durationTime: t(90),
      sourceIn: t(0),
      sourceOut: t(90),
      linkId: 'k1',
      locked: false,
      missing: false,
    },
    {
      id: 'next',
      mediaId: 'ep',
      trackId: 'v1',
      label: 'Next',
      startTime: t(90),
      durationTime: t(60),
      sourceIn: t(120),
      sourceOut: t(180),
      locked: false,
      missing: false,
    },
  ],
};

let agent: ReturnType<typeof createAgent>;

beforeAll(() => {
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  document.elementFromPoint = () => null;
  Element.prototype.checkVisibility = () => true;
  agent = createAgent({ allow: (step) => !step.confirm });
});

beforeEach(() => {
  window.localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    Object.defineProperty(this, 'paused', { configurable: true, value: false });
    fireEvent.play(this);
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    Object.defineProperty(this, 'paused', { configurable: true, value: true });
    fireEvent.pause(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function open() {
  const onSubmitEdit = vi.fn<NonNullable<EditorShellProps['onSubmitEdit']>>(async () => {});
  render(<EditorShell initialProject={PROJECT} onSubmitEdit={onSubmitEdit} />);
  return {
    onSubmitEdit,
    commands: () => onSubmitEdit.mock.calls.at(-1)?.[0].commands,
  };
}

const mediaCard = (name: RegExp) => screen.getByRole('option', { name });
const timelineClip = (name: RegExp) => screen.getByRole('button', { name });
const source = () => screen.queryByRole('region', { name: /Source preview/ });
const menuItem = (name: RegExp) =>
  within(screen.getByRole('menu', { hidden: true })).getByRole('menuitem', { hidden: true, name });

describe('previewing media from the asset library', () => {
  it('keeps the panel buttons above whichever preview is shown', () => {
    open();
    const bar = () => screen.getByRole('toolbar', { name: 'Side panels' });
    fireEvent.doubleClick(mediaCard(/episode\.mp4/));
    expect(source()!.contains(bar())).toBe(true);
    const subtitles = within(bar()).getByRole('button', { name: 'Subtitles' });
    if (subtitles.getAttribute('aria-pressed') !== 'true') fireEvent.click(subtitles);
    expect(screen.getByRole('region', { name: 'Subtitles' })).toBeTruthy();
    expect(source()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close source preview' }));
    expect(screen.getByRole('region', { name: 'Preview monitor' }).contains(bar())).toBe(true);
  });

  it('opens on double-click without an edit, plays with Space and closes with Escape', async () => {
    const { onSubmitEdit } = open();
    fireEvent.doubleClick(mediaCard(/episode\.mp4/));
    const region = source()!;
    expect(region.querySelector('video')?.getAttribute('src')).toContain('ep.mp4');
    expect(document.activeElement).toBe(region);

    await act(async () => void fireEvent.keyDown(region, { key: ' ', code: 'Space' }));
    expect(within(region).getByRole('button', { name: 'Pause source' })).toBeTruthy();
    // The timeline underneath does not start.
    expect(screen.queryByRole('button', { name: 'Pause preview' })).toBeNull();

    fireEvent.keyDown(region, { key: 'ArrowRight' });
    expect(region.querySelector('video')?.currentTime).toBeCloseTo(1 / 30, 3);

    fireEvent.keyDown(region, { key: 'Escape' });
    expect(source()).toBeNull();
    expect(onSubmitEdit).not.toHaveBeenCalled();
  });

  it('opens with Enter and gives way when a timeline clip is selected', () => {
    open();
    fireEvent.keyDown(mediaCard(/episode\.mp4/), { key: 'Enter' });
    expect(source()).not.toBeNull();
    fireEvent.click(timelineClip(/^Next on V1/));
    expect(source()).toBeNull();
  });

  it('says so when the file cannot be played', () => {
    open();
    fireEvent.doubleClick(mediaCard(/episode\.mp4/));
    fireEvent.error(source()!.querySelector('video')!);
    // A proxy may fail first and fall back to the original.
    const again = source()!.querySelector('video');
    if (again) fireEvent.error(again);
    expect(within(source()!).getByText('Media unavailable')).toBeTruthy();
  });

  it('is named for agents, which cannot add to the timeline alone', async () => {
    const { onSubmitEdit } = open();
    fireEvent.doubleClick(mediaCard(/episode\.mp4/));
    const labels = JSON.stringify(agent.snapshot());
    for (const name of ['Close source preview', 'Play source', 'Add to timeline']) {
      expect(labels).toContain(name);
    }
    const add = within(source()!).getByRole('button', { name: 'Add to timeline' });
    expect(add.closest('[data-agent-confirm]')).not.toBeNull();
    expect(onSubmitEdit).not.toHaveBeenCalled();
  });
});

describe('adding one part of a video', () => {
  it('adds only the picture or only the sound from the media menu', () => {
    const { commands } = open();
    fireEvent.contextMenu(mediaCard(/episode\.mp4/));
    fireEvent.click(menuItem(/Add video only/));
    expect(commands()).toMatchObject([
      { kind: 'insertClip', mediaId: 'ep', trackId: 'v1', embeddedAudio: false },
    ]);
    expect(commands()?.[0]).not.toHaveProperty('linkId');

    fireEvent.contextMenu(mediaCard(/episode\.mp4/));
    fireEvent.click(menuItem(/Add audio only/));
    const inserts = commands()?.filter((command) => command.kind === 'insertClip');
    expect(inserts).toHaveLength(1);
    expect(inserts?.[0]).toMatchObject({ mediaId: 'ep', trackId: expect.stringMatching(/^a/) });
  });

  it('offers no sound for a silent video', () => {
    open();
    fireEvent.contextMenu(mediaCard(/silent\.mp4/));
    expect(menuItem(/Add audio only/).getAttribute('aria-disabled')).toBe('true');
    expect(menuItem(/Add video only/).getAttribute('aria-disabled')).not.toBe('true');
  });
});

describe('linked clips on the timeline', () => {
  it('shows the link and highlights the partner of the selected clip', () => {
    open();
    fireEvent.click(timelineClip(/^Scene on V1/));
    const sound = timelineClip(/^Scene sound on A1, linked/);
    expect(sound.dataset['linkedSelected']).toBe('true');
    expect(sound.getAttribute('aria-selected')).toBe('false');
  });

  it('unlinks from the toolbar, the key and the menu', () => {
    const { commands, onSubmitEdit } = open();
    fireEvent.click(timelineClip(/^Scene on V1/));
    fireEvent.click(screen.getByRole('button', { name: 'Unlink selected clips' }));
    fireEvent.keyDown(window, { key: 'L', shiftKey: true });
    fireEvent.contextMenu(timelineClip(/^Scene on V1/));
    fireEvent.click(menuItem(/Unlink clips/));
    expect(onSubmitEdit).toHaveBeenCalledTimes(3);
    for (const [plan] of onSubmitEdit.mock.calls) {
      expect(plan.commands).toEqual([{ kind: 'setLink', clipIds: ['pic', 'snd'], linkId: null }]);
    }
    expect(commands()).toBeDefined();
  });

  it('ripple deletes with Shift+Delete', () => {
    const { commands } = open();
    fireEvent.click(timelineClip(/^Scene on V1/));
    fireEvent.keyDown(window, { key: 'Delete', shiftKey: true });
    expect(commands()).toEqual([
      { kind: 'removeClip', clipId: 'pic' },
      { kind: 'removeClip', clipId: 'snd' },
      { kind: 'shiftClips', clipIds: ['next'], delta: t(-90) },
    ]);
  });
});

describe('selecting in the preview', () => {
  it('selects the clip under the click and clears beside the stage', () => {
    open();
    const stage = document.querySelector<HTMLElement>('.kator-preview-stage')!;
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 960,
      height: 540,
    } as DOMRect);
    fireEvent.click(stage, { clientX: 480, clientY: 270 });
    expect(timelineClip(/^Scene on V1/).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(document.querySelector('.kator-preview-viewport')!);
    expect(timelineClip(/^Scene on V1/).getAttribute('aria-selected')).toBe('false');
  });
});

describe('hovering in the preview', () => {
  it('outlines what a click would select, until it is selected or left', () => {
    open();
    const stage = document.querySelector<HTMLElement>('.kator-preview-stage')!;
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 960,
      height: 540,
    } as DOMRect);
    const hovered = () =>
      document.querySelector('[data-hover-clip]')?.getAttribute('data-hover-clip') ?? null;
    const hover = (init: object = {}) =>
      fireEvent(
        stage,
        new MouseEvent('pointermove', { bubbles: true, clientX: 480, clientY: 270, ...init }),
      );
    hover();
    expect(hovered()).toBe('pic');
    hover({ buttons: 1 });
    expect(hovered()).toBeNull();
    hover();
    fireEvent(stage, new MouseEvent('pointerleave'));
    expect(hovered()).toBeNull();
    hover();
    fireEvent.click(stage, { clientX: 480, clientY: 270 });
    expect(hovered()).toBeNull();
  });
});

describe('dragging in the preview', () => {
  const small = (id: string, x: number, locked = false) => ({
    ...PROJECT.clips[2]!,
    id,
    label: id,
    trackId: id === 'left' ? 'v2' : 'v3',
    startTime: t(0),
    framing: { mode: 'fit' as const, zoom: 0.2, x, y: 0 },
    locked,
  });
  /** Two small pictures, at a quarter and three quarters of the frame's width. */
  const start = (locked = false) => {
    const onSubmitEdit = vi.fn<NonNullable<EditorShellProps['onSubmitEdit']>>(async () => {});
    const project = {
      ...PROJECT,
      tracks: [
        ...PROJECT.tracks,
        { id: 'v2', label: 'V2', kind: 'video' as const, locked: false, muted: false },
        { id: 'v3', label: 'V3', kind: 'video' as const, locked: false, muted: false },
      ],
      clips: [...PROJECT.clips, small('left', -0.25), small('right', 0.25, locked)],
    };
    render(<EditorShell initialProject={project} onSubmitEdit={onSubmitEdit} />);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 960,
      height: 540,
    } as DOMRect);
    const boxed = () =>
      document.querySelector('[data-transform-clip]')?.getAttribute('data-transform-clip') ?? null;
    const send = (type: string, x: number, target: EventTarget, buttons = 1) =>
      fireEvent(
        target as Element,
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: 270,
          buttons,
        }),
      );
    /** Presses at `from`, on whatever takes presses there, and lets go at `to`. */
    const drag = (from: number, to: number, end = 'pointerup') => {
      const target =
        document.querySelector('.kator-transform') ??
        document.querySelector('.kator-preview-stage')!;
      send('pointerdown', from, target);
      if (to !== from) send('pointermove', to, document.body);
      if (end === 'Escape') fireEvent.keyDown(window, { key: 'Escape' });
      send('pointerup', to, document.body, 0);
      send('click', to, document.querySelector('.kator-preview-stage')!, 0);
    };
    return { drag, boxed, onSubmitEdit };
  };

  it('selects and moves the clip under the pointer, not the selected one', () => {
    const { drag, boxed, onSubmitEdit } = start();
    drag(240, 336);
    expect(boxed()).toBe('left');
    expect(onSubmitEdit.mock.lastCall?.[0].commands).toEqual([
      { kind: 'setFraming', clipId: 'left', framing: { mode: 'fit', zoom: 0.2, x: -0.15, y: 0 } },
    ]);
    drag(720, 624);
    expect(boxed()).toBe('right');
    expect(onSubmitEdit).toHaveBeenCalledTimes(2);
    expect(onSubmitEdit.mock.lastCall?.[0].commands).toEqual([
      { kind: 'setFraming', clipId: 'right', framing: { mode: 'fit', zoom: 0.2, x: 0.15, y: 0 } },
    ]);
  });

  it('only selects without a drag, and Escape puts it back', () => {
    const { drag, boxed, onSubmitEdit } = start();
    drag(240, 240);
    expect(boxed()).toBe('left');
    drag(720, 720);
    expect(boxed()).toBe('right');
    drag(240, 336, 'Escape');
    expect(onSubmitEdit).not.toHaveBeenCalled();
  });

  it('does not move a locked clip, or the selected one instead of it', () => {
    const { drag, onSubmitEdit } = start(true);
    drag(240, 240);
    drag(720, 624);
    expect(onSubmitEdit).not.toHaveBeenCalled();
  });
});

describe('speed and duration in the inspector', () => {
  const enter = (name: string, value: string) => {
    const field = screen.getByRole('textbox', { name });
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  };

  it('sets both linked clips and moves the clip behind', () => {
    const { commands } = open();
    fireEvent.click(timelineClip(/^Scene on V1/));
    enter('Clip speed, percent', '200');
    expect(commands()).toEqual([
      { kind: 'setSpeed', clipId: 'pic', speed: 2 },
      { kind: 'setSpeed', clipId: 'snd', speed: 2 },
      { kind: 'shiftClips', clipIds: ['next'], delta: t(-45) },
    ]);
    enter('Clip duration, seconds', '6');
    expect(commands()?.[0]).toEqual({ kind: 'setSpeed', clipId: 'pic', speed: 0.5 });
  });

  it('explains why a slower clip does not fit when later clips stay', () => {
    const { onSubmitEdit } = open();
    fireEvent.click(timelineClip(/^Scene on V1/));
    fireEvent.click(screen.getByLabelText('Move later clips'));
    enter('Clip speed, percent', '50');
    expect(onSubmitEdit).not.toHaveBeenCalled();
    expect(screen.getByText(/would cover the next one/)).toBeTruthy();
  });
});

describe('shortcuts', () => {
  it('tells ripple delete from delete and takes Shift+L on a Khmer keyboard', () => {
    const key = (init: object) => resolveEditShortcut({ key: '', ...init }, 30, 1);
    expect(key({ key: 'Delete' })).toEqual({ kind: 'remove' });
    expect(key({ key: 'Backspace', shiftKey: true })).toEqual({ kind: 'ripple_remove' });
    expect(key({ key: 'ឡ', code: 'KeyL', shiftKey: true })).toEqual({ kind: 'toggle_link' });
    expect(key({ key: 'l', ctrlKey: true })).toBeNull();
  });
});

/** Marks frames 30 to 59 of the open source, with the buttons' shortcuts. */
function markSource() {
  const video = source()!.querySelector('video')!;
  video.currentTime = 1;
  fireEvent.keyDown(document.body, { key: 'i' });
  video.currentTime = 59 / 30;
  fireEvent.keyDown(document.body, { key: 'o' });
  return video;
}

describe('marking a part of a source', () => {
  it('adds only the marked part, and clears the marks', () => {
    const { commands, onSubmitEdit } = open();
    fireEvent.doubleClick(mediaCard(/episode/));
    markSource();
    expect(onSubmitEdit).not.toHaveBeenCalled();
    const marked = within(source()!).getByRole('group', { name: 'Marked part' });
    expect(marked.textContent).toContain('00:00:01.000');

    fireEvent.keyDown(document.body, { key: 'I', shiftKey: true });
    expect(commands()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'insertClip', sourceIn: t(30), sourceOut: t(60) }),
      ]),
    );
    fireEvent.click(within(marked).getByRole('button', { name: 'Clear the marks' }));
    expect(marked.textContent).not.toContain('00:00:01.000');
  });

  it('keeps the marks while the source is closed, and plays them again from the start', () => {
    open();
    fireEvent.doubleClick(mediaCard(/episode/));
    markSource();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.doubleClick(mediaCard(/episode/));
    expect(within(source()!).getByRole('button', { name: 'Clear the marks' })).toBeTruthy();
    const video = source()!.querySelector('video')!;
    video.currentTime = 59 / 30;
    fireEvent.click(within(source()!).getByRole('button', { name: 'Play source' }));
    expect(video.currentTime).toBe(1);
  });

  it('drops a mark that ends up on the wrong side', () => {
    open();
    fireEvent.doubleClick(mediaCard(/episode/));
    const video = markSource();
    video.currentTime = 5;
    fireEvent.click(within(source()!).getByRole('button', { name: 'Mark in' }));
    // From 5 s to the end of the 10 s source.
    expect(source()!.textContent).toContain('00:00:05.000');
  });
});

describe('clipboard', () => {
  /** The shell with a project that takes the edits' inserted clips, as the server would. */
  function openLive() {
    const onSubmitEdit = vi.fn<NonNullable<EditorShellProps['onSubmitEdit']>>(async () => {});
    const view = render(<EditorShell initialProject={PROJECT} onSubmitEdit={onSubmitEdit} />);
    return { onSubmitEdit, view };
  }

  it('copies and pastes at the playhead without an edit for the copy', () => {
    const { onSubmitEdit } = openLive();
    fireEvent.keyDown(document.body, { key: 'v', ctrlKey: true });
    fireEvent.click(timelineClip(/^Next/));
    fireEvent.keyDown(document.body, { key: 'c', ctrlKey: true });
    expect(onSubmitEdit).not.toHaveBeenCalled();
    // The clicked clip keeps the focus; the playhead keys work from there.
    fireEvent.keyDown(timelineClip(/^Next/), { key: 'End' });
    fireEvent.keyDown(document.body, { key: 'v', metaKey: true });
    expect(onSubmitEdit.mock.calls[0]![0].commands).toEqual([
      expect.objectContaining({ kind: 'insertClip', trackId: 'v1', at: t(150) }),
    ]);
  });

  it('cuts with a removal and leaves copied text on the page alone', () => {
    const { onSubmitEdit } = openLive();
    fireEvent.click(timelineClip(/^Next/));
    const selection = vi
      .spyOn(window, 'getSelection')
      .mockReturnValue({ toString: () => 'text' } as Selection);
    // fireEvent returns false when the default was prevented.
    expect(fireEvent.keyDown(document.body, { key: 'c', ctrlKey: true })).toBe(true);
    selection.mockRestore();
    expect(fireEvent.keyDown(document.body, { key: 'x', ctrlKey: true })).toBe(false);
    expect(onSubmitEdit.mock.calls[0]![0].commands).toEqual([
      { kind: 'removeClip', clipId: 'next' },
    ]);
  });

  it('duplicates from the menu, after the clip', () => {
    const { onSubmitEdit } = openLive();
    fireEvent.contextMenu(timelineClip(/^Next/));
    expect(menuItem(/^Paste at playhead/).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(menuItem(/^Duplicate/));
    expect(onSubmitEdit.mock.calls[0]![0].commands).toEqual([
      expect.objectContaining({ kind: 'insertClip', trackId: 'v1', at: t(150) }),
    ]);
  });

  it('leaves the keys alone in a text field', () => {
    const input = document.createElement('input');
    document.body.append(input);
    expect(
      resolveClipboardShortcut({ key: 'v', ctrlKey: true, target: input } as never),
    ).toBeNull();
    input.remove();
    expect(resolveClipboardShortcut({ key: 'អ', code: 'KeyV', ctrlKey: true } as never)).toEqual({
      kind: 'paste',
    });
  });
});

describe('dragging on the timeline', () => {
  const drag = async (element: HTMLElement, byPx: number) => {
    const at = (clientX: number) => ({ button: 0, pointerId: 1, clientX, clientY: 0 });
    fireEvent.pointerDown(element, at(500));
    fireEvent.pointerMove(element, at(500 + byPx));
    fireEvent.pointerUp(element, at(500 + byPx));
    // The next drag waits for this edit's answer.
    await act(async () => {});
  };

  it('moves every selected clip together, and an unselected one alone', async () => {
    const { onSubmitEdit } = open();
    fireEvent.click(timelineClip(/^Next/));
    await drag(timelineClip(/^Next/), 200);
    expect(onSubmitEdit.mock.calls[0]![0].commands).toEqual([
      expect.objectContaining({ clipId: 'next' }),
    ]);
    // The drag's own click is swallowed.
    fireEvent.click(timelineClip(/^Next/));
    fireEvent.click(timelineClip(/^Scene on/), { ctrlKey: true });
    await drag(timelineClip(/^Next/), 200);
    const command = onSubmitEdit.mock.calls.at(-1)![0].commands[0]!;
    expect(command.kind).toBe('shiftClips');
    expect(command.kind === 'shiftClips' && [...command.clipIds].sort()).toEqual([
      'next',
      'pic',
      'snd',
    ]);
  });

  it('closes the gap behind a dragged edge when ripple trim is on', async () => {
    const { onSubmitEdit, commands } = open();
    const toggle = screen.getByRole('button', { name: 'Ripple trim' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    const edge = () =>
      timelineClip(/^Scene on/).querySelector<HTMLElement>('[data-trim-edge="end"]')!;
    await drag(edge(), -60);
    expect(commands()!.every((command) => command.kind === 'trim')).toBe(true);
    fireEvent.click(toggle);
    expect(window.localStorage.getItem('kator.timeline.rippleTrim')).toBe('on');
    await drag(edge(), -60);
    expect(onSubmitEdit).toHaveBeenCalledTimes(2);
    expect(commands()).toContainEqual(
      expect.objectContaining({ kind: 'shiftClips', clipIds: ['next'] }),
    );
  });

  it('ripple trims to the playhead from the keyboard', () => {
    expect(resolveEditShortcut({ key: 'Q', shiftKey: true } as never, 30, 1)).toEqual({
      kind: 'trim_to_playhead',
      edge: 'start',
      ripple: true,
    });
  });
});
