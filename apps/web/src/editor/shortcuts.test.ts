import { describe, expect, it } from 'vitest';
import { createRationalTime } from '@kator/core';
import {
  isTextEntryTarget,
  resolveEditShortcut,
  resolveEditorShortcut,
  shouldSuppressShortcut,
} from './shortcuts.js';
import { createInitialWorkspaceState, workspaceReducer } from './workspace-store.js';

function createContext() {
  return {
    state: createInitialWorkspaceState('client-1'),
    fpsNumerator: 30000,
    fpsDenominator: 1001,
    projectDuration: createRationalTime('300', 30000, 1001),
  };
}

describe('editor keyboard shortcuts', () => {
  it('maps Space, Escape, Arrow navigation, Shift+Arrow, Home/End, panel toggles, and zoom', () => {
    const ctx = createContext();

    expect(resolveEditorShortcut({ key: ' ', code: 'Space' }, ctx)).toEqual({
      type: 'toggle_playing',
    });

    expect(resolveEditorShortcut({ key: 'ArrowRight' }, ctx)).toEqual({
      type: 'step_playhead_frames',
      frames: 1,
      fpsNumerator: 30000,
      fpsDenominator: 1001,
      maxTime: ctx.projectDuration,
    });

    expect(resolveEditorShortcut({ key: 'ArrowLeft', shiftKey: true }, ctx)).toEqual({
      type: 'step_playhead_frames',
      frames: -30,
      fpsNumerator: 30000,
      fpsDenominator: 1001,
      maxTime: ctx.projectDuration,
    });

    expect(resolveEditorShortcut({ key: 'Home' }, ctx)).toEqual({
      type: 'set_playhead',
      time: createRationalTime('0', 30000, 1001),
    });

    expect(resolveEditorShortcut({ key: 'End' }, ctx)).toEqual({
      type: 'set_playhead',
      time: ctx.projectDuration,
    });

    expect(resolveEditorShortcut({ key: '[' }, ctx)).toEqual({
      type: 'toggle_media_collapsed',
    });
    expect(resolveEditorShortcut({ key: ']' }, ctx)).toEqual({
      type: 'toggle_inspector_collapsed',
    });
    expect(resolveEditorShortcut({ key: '+' }, ctx)).toEqual({
      type: 'step_timeline_zoom',
      delta: 12,
    });
    expect(resolveEditorShortcut({ key: '-' }, ctx)).toEqual({
      type: 'step_timeline_zoom',
      delta: -12,
    });

    const playingState = workspaceReducer(ctx.state, { type: 'toggle_playing', playing: true });
    expect(resolveEditorShortcut({ key: 'Escape' }, { ...ctx, state: playingState })).toEqual({
      type: 'toggle_playing',
      playing: false,
    });
  });

  it('suppresses shortcuts in text inputs, textareas, selects, contentEditable, and modifier combos', () => {
    const ctx = createContext();

    expect(shouldSuppressShortcut({ tagName: 'INPUT' }, ' ')).toBe(true);
    expect(shouldSuppressShortcut({ tagName: 'TEXTAREA' }, 'ArrowLeft')).toBe(true);
    expect(shouldSuppressShortcut({ tagName: 'SELECT' }, '[')).toBe(true);
    expect(shouldSuppressShortcut({ tagName: 'DIV', isContentEditable: true }, ' ')).toBe(true);
    expect(
      shouldSuppressShortcut(
        {
          tagName: 'DIV',
          getAttribute: (name) => (name === 'role' ? 'dialog' : null),
        },
        ' ',
      ),
    ).toBe(true);
    expect(
      shouldSuppressShortcut(
        {
          tagName: 'DIV',
          getAttribute: (name) => (name === 'role' ? 'dialog' : null),
        },
        'Escape',
      ),
    ).toBe(false);

    expect(resolveEditorShortcut({ key: ' ', target: { tagName: 'INPUT' } }, ctx)).toBeNull();
    expect(resolveEditorShortcut({ key: 'z', ctrlKey: true }, ctx)).toBeNull();
    expect(resolveEditorShortcut({ key: 'ArrowLeft', metaKey: true }, ctx)).toBeNull();
  });

  it('tells text fields from checkboxes and sliders, which must not swallow undo', () => {
    const input = (type: string) => ({
      tagName: 'INPUT',
      getAttribute: (name: string) => (name === 'type' ? type : null),
    });
    expect(isTextEntryTarget(input('checkbox'))).toBe(false);
    expect(isTextEntryTarget(input('range'))).toBe(false);
    expect(isTextEntryTarget(input('text'))).toBe(true);
  });

  it('suppresses Space and navigation keys when focus is on tabs, split handles, buttons, or options', () => {
    const ctx = createContext();
    const widgetTargets = [
      { tagName: 'BUTTON' },
      { tagName: 'A' },
      { tagName: 'BUTTON', getAttribute: (name: string) => (name === 'role' ? 'tab' : null) },
      { tagName: 'DIV', getAttribute: (name: string) => (name === 'role' ? 'separator' : null) },
      { tagName: 'BUTTON', getAttribute: (name: string) => (name === 'role' ? 'combobox' : null) },
      { tagName: 'BUTTON', getAttribute: (name: string) => (name === 'role' ? 'option' : null) },
    ];

    for (const target of widgetTargets) {
      for (const key of [' ', 'ArrowLeft', 'ArrowRight', 'Home', 'End']) {
        expect(shouldSuppressShortcut(target, key)).toBe(true);
        expect(resolveEditorShortcut({ key, target }, ctx)).toBeNull();
      }
      expect(shouldSuppressShortcut(target, '[')).toBe(false);
    }
  });
});

it('scopes insert/remove shortcuts to editable workspace contexts and ignores held Delete', () => {
  expect(resolveEditShortcut({ key: 'Delete' }, 30, 1)).toEqual({ kind: 'remove' });
  expect(resolveEditShortcut({ key: 'Delete', repeat: true }, 30, 1)).toBeNull();
  expect(resolveEditShortcut({ key: 'i' }, 30, 1)).toEqual({ kind: 'insert_media' });
  for (const key of ['Delete', 'Backspace', 'i']) {
    expect(resolveEditShortcut({ key, target: { tagName: 'INPUT' } }, 30, 1)).toBeNull();
    expect(resolveEditShortcut({ key, target: { closest: () => ({}) } }, 30, 1)).toBeNull();
    expect(resolveEditShortcut({ key, ctrlKey: true }, 30, 1)).toBeNull();
  }
});

it('falls back to physical event.code when OS keyboard layout is Khmer Unicode', () => {
  const ctx = createContext();

  expect(resolveEditShortcut({ key: 'ស', code: 'KeyS' }, 30, 1)).toEqual({ kind: 'split' });
  expect(resolveEditShortcut({ key: 'ិ', code: 'KeyI' }, 30, 1)).toEqual({ kind: 'insert_media' });
  expect(resolveEditShortcut({ key: 'ឆ', code: 'KeyQ' }, 30, 1)).toEqual({
    kind: 'trim_to_playhead',
    edge: 'start',
  });
  expect(resolveEditShortcut({ key: 'ឹ', code: 'KeyW' }, 30, 1)).toEqual({
    kind: 'trim_to_playhead',
    edge: 'end',
  });
  expect(resolveEditorShortcut({ key: 'ស', code: 'KeyS', isComposing: true }, ctx)).toBeNull();
  expect(resolveEditorShortcut({ key: 'ស', code: 'BracketLeft' }, ctx)).toEqual({
    type: 'toggle_media_collapsed',
  });
  expect(
    resolveEditShortcut({ key: 'ស', code: 'KeyS', target: { tagName: 'INPUT' } }, 30, 1),
  ).toBeNull();
});
