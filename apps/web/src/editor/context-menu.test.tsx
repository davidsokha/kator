// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorShell, type EditorShellProps } from './EditorShell.js';
import type { WorkspaceProjectView } from './workspace-store.js';

const PROJECT: WorkspaceProjectView = {
  projectId: 'proj-ctx',
  projectName: 'Context Menu Cut',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  media: [
    {
      id: 'm1',
      name: 'intro.mp4',
      kind: 'video',
      durationSeconds: 6,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
    },
  ],
  tracks: [
    { id: 'v1', label: 'V1 Video', kind: 'video', locked: false, muted: false },
    { id: 'a1', label: 'A1 Audio', kind: 'audio', locked: true, muted: false },
  ],
  clips: [
    {
      id: 'c1',
      mediaId: 'm1',
      trackId: 'v1',
      label: 'Intro Clip',
      startTime: createRationalTime('0', 30, 1),
      durationTime: createRationalTime('180', 30, 1),
      locked: false,
      missing: false,
    },
    {
      id: 'c2',
      mediaId: 'm1',
      trackId: 'a1',
      label: 'Locked Audio',
      startTime: createRationalTime('0', 30, 1),
      durationTime: createRationalTime('180', 30, 1),
      locked: true,
      missing: false,
    },
  ],
};

describe('Timeline context menus', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.getAnimations = vi.fn(() => []);
  });

  afterEach(() => cleanup());

  it('opens clip context menu on right-click, selects the clip, and runs Remove', () => {
    const onSubmitEdit = vi.fn<NonNullable<EditorShellProps['onSubmitEdit']>>(async () => {});
    render(<EditorShell initialProject={PROJECT} onSubmitEdit={onSubmitEdit} />);

    const clip = screen.getByRole('button', { name: /Intro Clip/ });
    fireEvent.contextMenu(clip);

    const menu = screen.getByRole('menu', { hidden: true });
    expect(menu).toBeTruthy();
    expect(clip.getAttribute('aria-selected')).toBe('true');

    const removeItem = within(menu).getByRole('menuitem', { hidden: true, name: /Remove/ });
    fireEvent.click(removeItem);
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    expect(onSubmitEdit.mock.calls[0]?.[0]).toMatchObject({
      commands: [{ kind: 'removeClip', clipId: 'c1' }],
    });
  });

  it('splits at the playhead as it is when the menu opens, not where it was before', () => {
    const onSubmitEdit = vi.fn<NonNullable<EditorShellProps['onSubmitEdit']>>(async () => {});
    render(<EditorShell initialProject={PROJECT} onSubmitEdit={onSubmitEdit} />);
    const clip = screen.getByRole('button', { name: /Intro Clip/ });
    const split = () =>
      within(screen.getByRole('menu', { hidden: true })).getByRole('menuitem', {
        hidden: true,
        name: /Split at playhead/,
      });

    // At the clip's first frame there is nothing to split.
    fireEvent.contextMenu(clip);
    expect(split().getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(screen.getByRole('menu', { hidden: true }), { key: 'Escape' });

    for (let i = 0; i < 5; i += 1) fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.contextMenu(clip);
    expect(split().getAttribute('aria-disabled')).not.toBe('true');
    fireEvent.click(split());
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(onSubmitEdit.mock.calls[0]?.[0])).toContain('"ticks":"5"');
  });

  it('disables destructive clip actions on locked clips', () => {
    const onSubmitEdit = vi.fn(async () => {});
    render(<EditorShell initialProject={PROJECT} onSubmitEdit={onSubmitEdit} />);

    const lockedClip = screen.getByRole('button', { name: /Locked Audio/ });
    fireEvent.contextMenu(lockedClip);

    const menu = screen.getByRole('menu', { hidden: true });
    const removeItem = within(menu).getByRole('menuitem', { hidden: true, name: /Remove/ });
    expect(removeItem.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(removeItem);
    expect(onSubmitEdit).not.toHaveBeenCalled();
  });

  it('opens track header context menu and toggles track lock', () => {
    const onSubmitEdit = vi.fn(async () => {});
    render(<EditorShell initialProject={PROJECT} onSubmitEdit={onSubmitEdit} />);

    const trackBadge = screen.getByText('V1');
    fireEvent.contextMenu(trackBadge);

    const menu = screen.getByRole('menu', { hidden: true });
    const lockItem = within(menu).getByRole('menuitem', { hidden: true, name: 'Lock track' });
    fireEvent.click(lockItem);
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
  });

  it('selects every clip on a track from its menu, then removes them together', () => {
    const onSubmitEdit = vi.fn<NonNullable<EditorShellProps['onSubmitEdit']>>(async () => {});
    const project: WorkspaceProjectView = {
      ...PROJECT,
      clips: [
        ...PROJECT.clips,
        {
          id: 'c3',
          mediaId: 'm1',
          trackId: 'v1',
          label: 'Outro Clip',
          startTime: createRationalTime('180', 30, 1),
          durationTime: createRationalTime('90', 30, 1),
          locked: false,
          missing: false,
        },
      ],
    };
    render(<EditorShell initialProject={project} onSubmitEdit={onSubmitEdit} />);

    fireEvent.contextMenu(screen.getByText('V1'));
    const menu = screen.getByRole('menu', { hidden: true });
    fireEvent.click(
      within(menu).getByRole('menuitem', { hidden: true, name: 'Select all 2 clips on track' }),
    );
    const intro = screen.getByRole('button', { name: /Intro Clip/ });
    const outro = screen.getByRole('button', { name: /Outro Clip/ });
    expect(intro.getAttribute('aria-selected')).toBe('true');
    expect(outro.getAttribute('aria-selected')).toBe('true');

    fireEvent.contextMenu(outro);
    const clipMenu = screen.getByRole('menu', { hidden: true });
    fireEvent.click(
      within(clipMenu).getByRole('menuitem', { hidden: true, name: /Remove 2 clips/ }),
    );
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    expect(onSubmitEdit.mock.calls[0]?.[0]).toMatchObject({
      commands: expect.arrayContaining([
        expect.objectContaining({ kind: 'removeClip', clipId: 'c1' }),
        expect.objectContaining({ kind: 'removeClip', clipId: 'c3' }),
      ]),
    });
  });

  it('opens Media Bin item context menu and inserts at playhead', () => {
    const onSubmitEdit = vi.fn<NonNullable<EditorShellProps['onSubmitEdit']>>(async () => {});
    render(<EditorShell initialProject={PROJECT} onSubmitEdit={onSubmitEdit} />);

    const mediaItem = screen.getByRole('option', { name: /intro\.mp4/ });
    fireEvent.contextMenu(mediaItem);

    const menu = screen.getByRole('menu', { hidden: true });
    const insertItem = within(menu).getByRole('menuitem', {
      hidden: true,
      name: /Insert at playhead/,
    });
    fireEvent.click(insertItem);
    expect(onSubmitEdit).toHaveBeenCalledTimes(1);
    expect(onSubmitEdit.mock.calls[0]?.[0]).toMatchObject({
      // The only audio track is locked, so the linked sound gets a new one.
      commands: [
        { kind: 'addTrack', trackKind: 'audio' },
        { kind: 'insertClip', mediaId: 'm1', trackId: 'v1', embeddedAudio: false },
        { kind: 'insertClip', mediaId: 'm1' },
      ],
    });
  });

  it('keeps the custom clip menu open while desktop chrome suppresses the browser menu', () => {
    const invoke = vi.fn(async (command: string) =>
      command === 'window_is_maximized' ? false : null,
    );
    Object.defineProperty(window, '__TAURI__', {
      configurable: true,
      value: {
        core: { invoke },
        event: { listen: async () => () => {} },
      },
    });
    try {
      const onSubmitEdit = vi.fn<NonNullable<EditorShellProps['onSubmitEdit']>>(async () => {});
      render(<EditorShell initialProject={PROJECT} onSubmitEdit={onSubmitEdit} />);
      const clip = screen.getByRole('button', { name: /Intro Clip/ });
      fireEvent.contextMenu(clip);

      const menu = screen.getByRole('menu', { hidden: true });
      const removeItem = within(menu).getByRole('menuitem', { hidden: true, name: /Remove/ });
      fireEvent.click(removeItem);
      expect(onSubmitEdit).toHaveBeenCalledTimes(1);

      const nativeMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      document.body.dispatchEvent(nativeMenu);
      expect(nativeMenu.defaultPrevented).toBe(true);
    } finally {
      Reflect.deleteProperty(window, '__TAURI__');
    }
  });

  it('opens Preview Monitor context menu and toggles safe zones', () => {
    render(<EditorShell initialProject={PROJECT} />);

    const stage = screen.getByRole('region', { name: 'Preview monitor' });
    const viewport = stage.querySelector('.kator-preview-viewport')!;
    fireEvent.contextMenu(viewport);

    const menu = screen.getByRole('menu', { hidden: true });
    const safeItem = within(menu).getByRole('menuitem', {
      hidden: true,
      name: 'Show safe zones',
    });
    fireEvent.click(safeItem);
    expect(screen.getByText(/Title-safe guide/)).toBeTruthy();
  });
});
