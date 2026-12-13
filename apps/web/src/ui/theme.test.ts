// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_THEME_PREFERENCE,
  THEME_STORAGE_KEY,
  applyResolvedTheme,
  parseThemePreference,
  readThemePreference,
  resolveTheme,
  useThemePreference,
  writeThemePreference,
} from './theme.js';

function createMatchMediaStub(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const mql = {
    get matches() {
      return matches;
    },
    media: '(prefers-color-scheme: light)',
    onchange: null,
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.delete(listener);
    },
    addListener: (listener: (event: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    },
    removeListener: (listener: (event: MediaQueryListEvent) => void) => {
      listeners.delete(listener);
    },
    dispatchEvent: () => true,
    trigger(nextMatches: boolean) {
      matches = nextMatches;
      const event = { matches: nextMatches, media: mql.media } as MediaQueryListEvent;
      for (const listener of listeners) {
        listener(event);
      }
    },
  };
  return mql;
}

describe('theme preference utilities', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset['theme'];
    document.documentElement.style.colorScheme = '';
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('defaults to dark for missing or invalid stored values', () => {
    expect(DEFAULT_THEME_PREFERENCE).toBe('dark');
    expect(parseThemePreference(null)).toBe('dark');
    expect(parseThemePreference('')).toBe('dark');
    expect(parseThemePreference('sepia')).toBe('dark');
    expect(parseThemePreference('light')).toBe('light');
    expect(parseThemePreference('system')).toBe('system');
  });

  it('resolves explicit and system preferences', () => {
    expect(resolveTheme('dark', true)).toBe('dark');
    expect(resolveTheme('light', false)).toBe('light');
    expect(resolveTheme('system', true)).toBe('light');
    expect(resolveTheme('system', false)).toBe('dark');
  });

  it('handles storage read/write failures without throwing', () => {
    const brokenStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(readThemePreference(brokenStorage)).toBe('dark');
    expect(writeThemePreference('light', brokenStorage)).toBe(false);
  });

  it('applies data-theme and colorScheme to the root element', () => {
    applyResolvedTheme('light', document.documentElement);
    expect(document.documentElement.dataset['theme']).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
  });

  it('follows OS changes when set to system and ignores them when overridden', () => {
    const media = createMatchMediaStub(false);
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => media),
    );

    const { result } = renderHook(() => useThemePreference());
    expect(result.current.preference).toBe('dark');
    expect(result.current.resolvedTheme).toBe('dark');
    expect(document.documentElement.dataset['theme']).toBe('dark');

    act(() => {
      result.current.setPreference('system');
    });
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');
    expect(result.current.resolvedTheme).toBe('dark');

    act(() => {
      media.trigger(true);
    });
    expect(result.current.resolvedTheme).toBe('light');
    expect(document.documentElement.dataset['theme']).toBe('light');

    act(() => {
      result.current.setPreference('dark');
    });
    expect(result.current.resolvedTheme).toBe('dark');
    expect(document.documentElement.dataset['theme']).toBe('dark');
  });

  it('syncs across tabs via storage events', () => {
    const media = createMatchMediaStub(false);
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => media),
    );

    const { result } = renderHook(() => useThemePreference());
    expect(result.current.preference).toBe('dark');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'light' }),
      );
    });
    expect(result.current.preference).toBe('light');
    expect(document.documentElement.dataset['theme']).toBe('light');
  });
});
