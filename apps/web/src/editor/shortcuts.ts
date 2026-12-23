import type { RationalTime } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import type { WorkspaceAction, WorkspaceUiState } from './workspace-store.js';

export interface ShortcutBinding {
  readonly id: string;
  readonly keys: string;
  readonly description: string;
}

/** Documented Phase 0 transient editor shortcuts (docs/09-ux-ui-guidelines.md §5). */
export const EDITOR_SHORTCUTS: readonly ShortcutBinding[] = [
  { id: 'play_pause', keys: 'Space', description: 'Toggle preview playback' },
  { id: 'clear_or_stop', keys: 'Escape', description: 'Stop playback or clear active selection' },
  { id: 'step_back_frame', keys: 'ArrowLeft', description: 'Step backward 1 frame' },
  { id: 'step_forward_frame', keys: 'ArrowRight', description: 'Step forward 1 frame' },
  { id: 'step_back_second', keys: 'Shift+ArrowLeft', description: 'Step backward 1 second' },
  { id: 'step_forward_second', keys: 'Shift+ArrowRight', description: 'Step forward 1 second' },
  { id: 'seek_start', keys: 'Home', description: 'Jump playhead to start' },
  { id: 'seek_end', keys: 'End', description: 'Jump playhead to timeline end' },
  { id: 'toggle_media', keys: '[', description: 'Toggle media panel' },
  { id: 'toggle_inspector', keys: ']', description: 'Toggle inspector panel' },
  { id: 'toggle_agent', keys: '\\', description: 'Toggle agent panel' },
  { id: 'zoom_in', keys: '+ / =', description: 'Zoom in timeline' },
  { id: 'zoom_out', keys: '-', description: 'Zoom out timeline' },
  {
    id: 'split',
    keys: 'S',
    description: 'Split the selected clip (or the clip under the playhead)',
  },
  { id: 'trim_start', keys: 'Q', description: 'Trim the clip start to the playhead' },
  { id: 'trim_end', keys: 'W', description: 'Trim the clip end to the playhead' },
  { id: 'nudge_back', keys: 'Alt+ArrowLeft', description: 'Move the selected clip back 1 frame' },
  {
    id: 'nudge_forward',
    keys: 'Alt+ArrowRight',
    description: 'Move the selected clip forward 1 frame',
  },
  {
    id: 'insert_media',
    keys: 'I',
    description: 'Insert selected media at the playhead on the first compatible unlocked track',
  },
  {
    id: 'remove',
    keys: 'Delete / Backspace',
    description: 'Remove selected timeline clips, leaving gaps',
  },
  {
    id: 'ripple_remove',
    keys: 'Shift+Delete / Shift+Backspace',
    description: 'Remove selected timeline clips and close the gap',
  },
  {
    id: 'toggle_link',
    keys: 'L',
    description: 'Link the selected video and audio clips, or unlink them',
  },
  {
    id: 'select_all',
    keys: 'Ctrl+A',
    description: 'Select every clip on the timeline (with the timeline focused)',
  },
  { id: 'undo', keys: 'Ctrl+Z', description: 'Undo the last accepted edit' },
  { id: 'redo', keys: 'Ctrl+Shift+Z / Ctrl+Y', description: 'Redo' },
];

/** A manual edit requested from the keyboard or toolbar. Planned by `planEditIntent`. */
export type EditIntent =
  | { readonly kind: 'split' }
  | { readonly kind: 'remove' }
  | { readonly kind: 'ripple_remove' }
  | { readonly kind: 'toggle_link' }
  | { readonly kind: 'insert_media' }
  | { readonly kind: 'trim_to_playhead'; readonly edge: 'start' | 'end' }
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
const WIDGET_NAV_KEYS = new Set([' ', 'Space', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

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

  if (key && WIDGET_NAV_KEYS.has(key)) {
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
    case 'KeyI':
      return 'i';
    case 'KeyL':
      return 'l';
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
  if (event.shiftKey) return null;
  const key = logicalKey.toLowerCase();
  if (key === 'i') return { kind: 'insert_media' };
  if (key === 's') return { kind: 'split' };
  if (key === 'l') return event.repeat ? null : { kind: 'toggle_link' };
  if (key === 'q') return { kind: 'trim_to_playhead', edge: 'start' };
  if (key === 'w') return { kind: 'trim_to_playhead', edge: 'end' };
  return null;
}
