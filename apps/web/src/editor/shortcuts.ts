import type { RationalTime } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import type { WorkspaceAction, WorkspaceUiState } from './workspace-store.js';

export const SHORTCUT_GROUPS = ['playback', 'editing', 'clipboard', 'media', 'view'] as const;

/** Every editor shortcut, as shown in the shortcut list (docs/09-ux-ui-guidelines.md §5). */
export const EDITOR_SHORTCUTS = [
  { id: 'play_pause', group: 'playback', keys: ['Space'] },
  { id: 'clear_or_stop', group: 'playback', keys: ['Esc'] },
  { id: 'step_frame', group: 'playback', keys: ['←', '→'] },
  { id: 'step_second', group: 'playback', keys: ['Shift+←', 'Shift+→'] },
  { id: 'shuttle', group: 'playback', keys: ['J', 'K', 'L'] },
  { id: 'edit_points', group: 'playback', keys: ['↑', '↓'] },
  { id: 'markers', group: 'playback', keys: ['Shift+↑', 'Shift+↓'] },
  { id: 'seek_ends', group: 'playback', keys: ['Home', 'End'] },
  { id: 'split', group: 'editing', keys: ['S'] },
  { id: 'trim', group: 'editing', keys: ['Q', 'W'] },
  { id: 'ripple_trim', group: 'editing', keys: ['Shift+Q', 'Shift+W'] },
  { id: 'nudge', group: 'editing', keys: [',', '.'] },
  { id: 'nudge_second', group: 'editing', keys: ['Shift+,', 'Shift+.'] },
  { id: 'remove', group: 'editing', keys: ['Delete'] },
  { id: 'ripple_remove', group: 'editing', keys: ['Shift+Delete'] },
  { id: 'toggle_link', group: 'editing', keys: ['Shift+L'] },
  { id: 'group', group: 'editing', keys: ['Ctrl+G'] },
  { id: 'ungroup', group: 'editing', keys: ['Ctrl+Shift+G'] },
  { id: 'add_marker', group: 'editing', keys: ['M'] },
  { id: 'freeze_frame', group: 'editing', keys: ['Shift+F'] },
  { id: 'undo', group: 'editing', keys: ['Ctrl+Z'] },
  { id: 'redo', group: 'editing', keys: ['Ctrl+Shift+Z', 'Ctrl+Y'] },
  { id: 'select_all', group: 'clipboard', keys: ['Ctrl+A'] },
  { id: 'copy', group: 'clipboard', keys: ['Ctrl+C'] },
  { id: 'cut', group: 'clipboard', keys: ['Ctrl+X'] },
  { id: 'paste', group: 'clipboard', keys: ['Ctrl+V'] },
  { id: 'paste_settings', group: 'clipboard', keys: ['Ctrl+Alt+V'] },
  { id: 'duplicate', group: 'clipboard', keys: ['Ctrl+D'] },
  { id: 'insert_media', group: 'media', keys: ['I'] },
  { id: 'mark_source', group: 'media', keys: ['I', 'O'] },
  { id: 'add_source', group: 'media', keys: ['Shift+I'] },
  { id: 'zoom', group: 'view', keys: ['+', '-'] },
  { id: 'toggle_media', group: 'view', keys: ['['] },
  { id: 'toggle_inspector', group: 'view', keys: [']'] },
  { id: 'toggle_agent', group: 'view', keys: ['\\'] },
  { id: 'shortcuts', group: 'view', keys: ['?'] },
] as const satisfies readonly {
  readonly id: string;
  readonly group: (typeof SHORTCUT_GROUPS)[number];
  readonly keys: readonly string[];
}[];

/** Clip clipboard actions. Copying is transient; the others end in a planned edit. */
export type ClipboardIntent =
  | { readonly kind: 'copy' }
  | { readonly kind: 'cut' }
  | { readonly kind: 'paste' }
  | { readonly kind: 'duplicate' }
  | { readonly kind: 'paste_settings' };

/** A manual edit requested from the keyboard or toolbar. Planned by `planEditIntent`. */
export type EditIntent =
  | { readonly kind: 'split' }
  | { readonly kind: 'remove' }
  | { readonly kind: 'ripple_remove' }
  | { readonly kind: 'toggle_link' }
  | { readonly kind: 'insert_media' }
  | { readonly kind: 'add_marker' }
  | { readonly kind: 'freeze_frame' }
  | {
      readonly kind: 'trim_to_playhead';
      readonly edge: 'start' | 'end';
      /** Close the gap the trim leaves. */
      readonly ripple?: boolean;
    }
  | ClipboardIntent
  /** Makes one clip of the selected ones, takes it apart, or shows what is in it. */
  | { readonly kind: 'group' }
  | { readonly kind: 'ungroup' }
  | { readonly kind: 'open_group' }
  | { readonly kind: 'nudge'; readonly frames: number };

export interface ShortcutTargetLike {
  readonly tagName?: string;
  readonly isContentEditable?: boolean;
  getAttribute?(name: string): string | null;
  closest?(selector: string): unknown;
}

export interface ShortcutKeyEventLike {
  readonly key: string;
  readonly code?: string;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly isComposing?: boolean;
  readonly defaultPrevented?: boolean;
  readonly repeat?: boolean;
  readonly target?: EventTarget | ShortcutTargetLike | null;
}

export interface ShortcutContext {
  readonly state: WorkspaceUiState;
  readonly fpsNumerator: number;
  readonly fpsDenominator: number;
  readonly projectDuration: RationalTime;
}

const SUPPRESSED_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const INTERACTIVE_TAGS = new Set(['BUTTON', 'A']);
const INTERACTIVE_WIDGET_ROLES = new Set([
  'tab',
  'separator',
  'slider',
  'combobox',
  'listbox',
  'option',
  'button',
  'menuitem',
]);
const INTERACTIVE_WIDGET_SELECTOR =
  'button, a, [role="tab"], [role="separator"], [role="slider"], [role="combobox"], [role="listbox"], [role="option"], [role="button"], [role="menuitem"]';
const WIDGET_NAV_KEYS = new Set([
  ' ',
  'Space',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
]);
/**
 * A plain button uses only Space and Enter, yet keeps focus after a click, so the other keys still
 * move the playhead. Buttons inside a widget with its own arrow keys, or that open a menu, do not.
 */
const PLAIN_BUTTON = 'button:not([role]):not([aria-haspopup])';
const ARROW_KEY_WIDGET =
  '[role="tablist"], [role="radiogroup"], [role="listbox"], [role="grid"], [role="menubar"]';

function isPlainButton(element: ShortcutTargetLike): boolean {
  return Boolean(
    element.closest &&
    (element.closest('[data-clip-id]') ||
      (element.closest(PLAIN_BUTTON) && !element.closest(ARROW_KEY_WIDGET))),
  );
}

function asTargetLike(target: ShortcutKeyEventLike['target']): ShortcutTargetLike | null {
  if (!target || typeof target !== 'object') return null;
  return target as ShortcutTargetLike;
}

/**
 * Suppresses editing shortcuts inside form inputs, contenteditable elements, and dialogs
 * (while allowing Escape so users can dismiss or clear context).
 * Also suppresses Space/Arrow/Home/End navigation shortcuts when focus is on interactive widgets
 * such as tabs, split handles, buttons, or listbox options.
 */
export function shouldSuppressShortcut(
  target: ShortcutKeyEventLike['target'],
  key?: string,
): boolean {
  const element = asTargetLike(target);
  if (!element) return false;

  const tag = element.tagName?.toUpperCase() ?? '';
  if (SUPPRESSED_TAGS.has(tag)) {
    return true;
  }

  if (element.isContentEditable) {
    return true;
  }

  const contentEditableAttr = element.getAttribute?.('contenteditable');
  if (
    contentEditableAttr !== null &&
    contentEditableAttr !== undefined &&
    contentEditableAttr !== 'false'
  ) {
    return true;
  }

  if (typeof element.closest === 'function') {
    if (element.closest('[contenteditable=""], [contenteditable="true"]')) {
      return true;
    }
    if (key !== 'Escape' && element.closest('[role="dialog"], dialog, [role="menu"]')) {
      return true;
    }
  } else if (
    key !== 'Escape' &&
    (element.getAttribute?.('role') === 'dialog' || element.getAttribute?.('role') === 'menu')
  ) {
    return true;
  }

  const usesKey = key === ' ' || key === 'Space' || !isPlainButton(element);
  if (key && WIDGET_NAV_KEYS.has(key) && usesKey) {
    if (INTERACTIVE_TAGS.has(tag)) {
      return true;
    }
    const role = element.getAttribute?.('role');
    if (role && INTERACTIVE_WIDGET_ROLES.has(role)) {
      return true;
    }
    if (typeof element.closest === 'function' && element.closest(INTERACTIVE_WIDGET_SELECTOR)) {
      return true;
    }
  }

  return false;
}

const NON_TEXT_INPUT_TYPES = new Set([
  'range',
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'color',
  'file',
]);

/** True when the element takes typed text, so Space must type a space rather than play. */
export function isTextEntryTarget(target: ShortcutKeyEventLike['target']): boolean {
  const element = asTargetLike(target);
  if (!element) return false;
  const tag = element.tagName?.toUpperCase() ?? '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (element.getAttribute?.('type') ?? 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  if (element.isContentEditable) return true;
  const editable = element.getAttribute?.('contenteditable');
  if (editable !== null && editable !== undefined && editable !== 'false') return true;
  return (
    typeof element.closest === 'function' &&
    Boolean(element.closest('[contenteditable=""], [contenteditable="true"]'))
  );
}

/**
 * Space plays and pauses the preview wherever focus is (buttons, tabs, sliders, the timeline),
 * except in text fields and modal dialogs. Held-down repeats are ignored so it toggles once.
 */
export function isPlayPauseKey(
  event: ShortcutKeyEventLike & { readonly repeat?: boolean },
): boolean {
  if (event.key !== ' ' && event.code !== 'Space') return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  if (event.repeat) return false;
  if (isTextEntryTarget(event.target)) return false;
  const element = asTargetLike(event.target);
  if (
    typeof element?.closest === 'function' &&
    element.closest('[aria-modal="true"], dialog, [role="dialog"], [role="listbox"]')
  ) {
    return false;
  }
  return true;
}

function isLatinKey(key: string): boolean {
  return key.length === 1 && /^[\u0020-\u007e]$/.test(key);
}

/**
 * Resolves a physical keyboard code fallback when OS layouts (e.g. Khmer Unicode) emit non-Latin
 * characters outside text fields. Latin layouts keep `event.key` priority (QWERTZ/AZERTY safe).
 */
export function resolveLogicalKey(
  event: Pick<ShortcutKeyEventLike, 'key' | 'code' | 'shiftKey'>,
): string {
  if (isLatinKey(event.key) || event.key.length > 1) return event.key;
  switch (event.code) {
    case 'KeyC':
      return 'c';
    case 'KeyD':
      return 'd';
    case 'KeyO':
      return 'o';
    case 'KeyV':
      return 'v';
    case 'KeyX':
      return 'x';
    case 'KeyI':
      return 'i';
    case 'KeyF':
      return 'f';
    case 'KeyG':
      return 'g';
    case 'KeyJ':
      return 'j';
    case 'KeyK':
      return 'k';
    case 'KeyL':
      return 'l';
    case 'KeyM':
      return 'm';
    case 'KeyS':
      return 's';
    case 'KeyQ':
      return 'q';
    case 'KeyW':
      return 'w';
    case 'KeyZ':
      return 'z';
    case 'KeyY':
      return 'y';
    case 'BracketLeft':
      return '[';
    case 'BracketRight':
      return ']';
    case 'Backslash':
      return '\\';
    case 'Comma':
      return event.shiftKey ? '<' : ',';
    case 'Period':
      return event.shiftKey ? '>' : '.';
    case 'Equal':
      return '=';
    case 'Minus':
      return '-';
    default:
      return event.key;
  }
}

/** Resolves a keyboard event into a transient WorkspaceAction without overriding OS shortcuts. */
export function resolveEditorShortcut(
  event: ShortcutKeyEventLike,
  context: ShortcutContext,
): WorkspaceAction | null {
  if (event.defaultPrevented || event.isComposing) return null;
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  const logicalKey = resolveLogicalKey(event);
  const effectiveKey = event.code === 'Space' && event.key === ' ' ? 'Space' : logicalKey;
  if (shouldSuppressShortcut(event.target, effectiveKey)) return null;

  const { state, fpsNumerator, fpsDenominator, projectDuration } = context;
  const framesPerSecond = Math.max(1, Math.round(fpsNumerator / fpsDenominator));

  if (logicalKey === ' ' || event.code === 'Space') {
    return { type: 'toggle_playing' };
  }

  if (logicalKey === 'Escape') {
    if (state.isPlaying) {
      return { type: 'toggle_playing', playing: false };
    }
    if (state.activeSelectionContext !== null) {
      return { type: 'clear_active_selection' };
    }
    return null;
  }

  if (logicalKey === 'ArrowLeft') {
    return {
      type: 'step_playhead_frames',
      frames: event.shiftKey ? -framesPerSecond : -1,
      fpsNumerator,
      fpsDenominator,
      maxTime: projectDuration,
    };
  }

  if (logicalKey === 'ArrowRight') {
    return {
      type: 'step_playhead_frames',
      frames: event.shiftKey ? framesPerSecond : 1,
      fpsNumerator,
      fpsDenominator,
      maxTime: projectDuration,
    };
  }

  if (logicalKey === 'Home') {
    return {
      type: 'set_playhead',
      time: createRationalTime('0', fpsNumerator, fpsDenominator),
    };
  }

  if (logicalKey === 'End') {
    return {
      type: 'set_playhead',
      time: projectDuration,
    };
  }

  if (logicalKey === '[') {
    return { type: 'toggle_media_collapsed' };
  }

  if (logicalKey === ']') {
    return { type: 'toggle_inspector_collapsed' };
  }

  if (logicalKey === '\\') {
    return { type: 'toggle_agent_collapsed' };
  }

  if (logicalKey === '+' || logicalKey === '=') {
    return { type: 'step_timeline_zoom', delta: 12 };
  }

  if (logicalKey === '-' || logicalKey === '_') {
    return { type: 'step_timeline_zoom', delta: -12 };
  }

  return null;
}

/**
 * Resolves keys that request a manual edit. These create project revisions through the server,
 * so they are separate from the transient workspace shortcuts above. Alt+Arrow is left to the
 * browser, where it means back and forward.
 */
export function resolveEditShortcut(
  event: ShortcutKeyEventLike,
  fpsNumerator: number,
  fpsDenominator: number,
): EditIntent | null {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey) return null;
  const logicalKey = resolveLogicalKey(event);
  if (shouldSuppressShortcut(event.target, logicalKey)) return null;
  if (event.altKey) return null;
  if (logicalKey === 'Delete' || logicalKey === 'Backspace')
    return event.repeat ? null : { kind: event.shiftKey ? 'ripple_remove' : 'remove' };
  const second = Math.max(1, Math.round(fpsNumerator / fpsDenominator));
  // Comma and period nudge by a frame; with Shift they arrive as < and > and nudge by a second.
  if (logicalKey === ',') return { kind: 'nudge', frames: -1 };
  if (logicalKey === '.') return { kind: 'nudge', frames: 1 };
  if (logicalKey === '<') return { kind: 'nudge', frames: -second };
  if (logicalKey === '>') return { kind: 'nudge', frames: second };
  const key = logicalKey.toLowerCase();
  if (event.shiftKey) {
    if (event.repeat) return null;
    if (key === 'l') return { kind: 'toggle_link' };
    if (key === 'f') return { kind: 'freeze_frame' };
    if (key !== 'q' && key !== 'w') return null;
    return { kind: 'trim_to_playhead', edge: key === 'q' ? 'start' : 'end', ripple: true };
  }
  if (key === 'i') return { kind: 'insert_media' };
  if (key === 's') return { kind: 'split' };
  if (key === 'm') return event.repeat ? null : { kind: 'add_marker' };
  if (key === 'q') return { kind: 'trim_to_playhead', edge: 'start' };
  if (key === 'w') return { kind: 'trim_to_playhead', edge: 'end' };
  return null;
}

const CLIPBOARD_KEYS: Readonly<Record<string, 'copy' | 'cut' | 'paste' | 'duplicate'>> = {
  c: 'copy',
  x: 'cut',
  v: 'paste',
  d: 'duplicate',
};

/** Ctrl/Cmd+C, X, V and D for clips. Text fields and dialogs keep their own. */
export function resolveClipboardShortcut(event: ShortcutKeyEventLike): ClipboardIntent | null {
  if (event.defaultPrevented || event.isComposing || event.repeat) return null;
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey) return null;
  if (event.altKey) {
    // By its place on the keyboard: with Alt the key types another character on some layouts.
    const isV = event.code ? event.code === 'KeyV' : event.key.toLowerCase() === 'v';
    return isV && !shouldSuppressShortcut(event.target) ? { kind: 'paste_settings' } : null;
  }
  const kind = CLIPBOARD_KEYS[resolveLogicalKey(event).toLowerCase()];
  return kind && !shouldSuppressShortcut(event.target) ? { kind } : null;
}

/** Ctrl/Cmd+G groups the selected clips; with Shift it takes a group apart. */
export function resolveGroupShortcut(
  event: ShortcutKeyEventLike,
): Extract<EditIntent, { kind: 'group' | 'ungroup' }> | null {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey) return null;
  if (!(event.ctrlKey || event.metaKey)) return null;
  if (resolveLogicalKey(event).toLowerCase() !== 'g' || shouldSuppressShortcut(event.target)) {
    return null;
  }
  return { kind: event.shiftKey ? 'ungroup' : 'group' };
}

/** I, O and Shift+I while a source is open in the preview panel. */
export function resolveSourceShortcut(
  event: ShortcutKeyEventLike,
): 'mark_in' | 'mark_out' | 'insert' | null {
  if (event.defaultPrevented || event.isComposing || event.repeat) return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (shouldSuppressShortcut(event.target)) return null;
  const key = resolveLogicalKey(event).toLowerCase();
  if (key === 'i') return event.shiftKey ? 'insert' : 'mark_in';
  return key === 'o' && !event.shiftKey ? 'mark_out' : null;
}

/** Up and Down: the cut before or after the playhead; with Shift, the marker. */
export function resolveEditPointShortcut(
  event: ShortcutKeyEventLike,
): { readonly to: 'cut' | 'marker'; readonly direction: -1 | 1 } | null {
  if (event.defaultPrevented || event.isComposing) return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return null;
  if (shouldSuppressShortcut(event.target, event.key)) return null;
  return {
    to: event.shiftKey ? 'marker' : 'cut',
    direction: event.key === 'ArrowUp' ? -1 : 1,
  };
}

/** Speeds J and L step through, relative to normal playback. */
const SHUTTLE_RATES = [1, 2, 4] as const;

export type ShuttleKey = 'reverse' | 'stop' | 'forward';

/** J, K and L: play backwards, stop, play forwards. */
export function resolveShuttleShortcut(event: ShortcutKeyEventLike): ShuttleKey | null {
  if (event.defaultPrevented || event.isComposing || event.repeat) return null;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return null;
  if (shouldSuppressShortcut(event.target)) return null;
  const key = resolveLogicalKey(event).toLowerCase();
  return key === 'j' ? 'reverse' : key === 'k' ? 'stop' : key === 'l' ? 'forward' : null;
}

/**
 * The speed after J or L, negative when playing backwards and 0 when stopped. Another press goes
 * faster; the other key starts in its own direction at normal speed.
 */
export function nextShuttleRate(rate: number, key: ShuttleKey): number {
  if (key === 'stop') return 0;
  const sign = key === 'forward' ? 1 : -1;
  if (Math.sign(rate) !== sign) return sign;
  return sign * (SHUTTLE_RATES.find((step) => step > Math.abs(rate)) ?? Math.abs(rate));
}
