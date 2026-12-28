// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRationalTime } from '@kator/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSET_FAVORITES_STORAGE_KEY,
  defaultScopeForCategory,
  loadFavoriteMediaIds,
  saveFavoriteMediaIds,
  scopesForCategory,
} from './asset-library.js';
import { DubbingClient } from './dubbing-client.js';
import { MediaPanel } from './MediaPanel.js';
import type { WorkspaceProjectView } from './workspace-store.js';

const PROJECT: WorkspaceProjectView = {
  projectId: 'proj-assets',
  projectName: 'Asset test',
  revision: 'rev-0001',
  fpsNumerator: 30,
  fpsDenominator: 1,
  media: [
    {
      id: 'v1',
      name: 'intro.mp4',
      kind: 'video',
      durationSeconds: 6,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
    },
    {
      id: 'i1',
      name: 'still.png',
      kind: 'image',
      durationSeconds: 3,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
    },
    {
      id: 'a1',
      name: 'tone.wav',
      kind: 'audio',
      durationSeconds: 4,
      timebaseNumerator: 30,
      timebaseDenominator: 1,
      status: 'ready',
    },
  ],
  tracks: [],
  clips: [
    {
      id: 'c1',
      mediaId: 'v1',
      trackId: 'v1',
      label: 'intro.mp4',
      startTime: createRationalTime('0', 30, 1),
      durationTime: createRationalTime('180', 30, 1),
      locked: false,
      missing: false,
    },
  ],
};

function renderPanel(overrides: Partial<Parameters<typeof MediaPanel>[0]> = {}) {
  return render(
    <MediaPanel
      project={PROJECT}
      searchQuery=""
      viewMode="grid"
      selectedIds={[]}
      onSearchChange={vi.fn()}
      onViewModeChange={vi.fn()}
      onSelectMedia={vi.fn()}
      onInsertMedia={vi.fn()}
      onImport={vi.fn()}
      {...overrides}
    />,
  );
}

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('asset library helpers', () => {
  it('resolves category scopes and defaults', () => {
    expect(scopesForCategory()).toEqual(['import', 'favorites', 'library']);
    expect(defaultScopeForCategory('media')).toBe('import');
    expect(defaultScopeForCategory('text')).toBe('library');
  });

  it('stores favorites per project and tolerates corrupt or unavailable storage', () => {
    window.localStorage.setItem(ASSET_FAVORITES_STORAGE_KEY, '{bad json');
    expect([...loadFavoriteMediaIds(PROJECT.projectId)]).toEqual([]);

    saveFavoriteMediaIds(PROJECT.projectId, ['i1', 'v1']);
    saveFavoriteMediaIds('other-project', ['x1']);
    expect([...loadFavoriteMediaIds(PROJECT.projectId)].sort()).toEqual(['i1', 'v1']);
    expect([...loadFavoriteMediaIds('other-project')]).toEqual(['x1']);

    saveFavoriteMediaIds(PROJECT.projectId, []);
    expect([...loadFavoriteMediaIds(PROJECT.projectId)]).toEqual([]);
    expect([...loadFavoriteMediaIds('other-project')]).toEqual(['x1']);

    expect(() => saveFavoriteMediaIds(PROJECT.projectId, ['v1'], null)).not.toThrow();
    expect([...loadFavoriteMediaIds(PROJECT.projectId, null)]).toEqual([]);
  });
});

describe('MediaPanel asset library shell', () => {
  it('renders category and scope strips plus the compact toolbar', () => {
    renderPanel();

    expect(screen.getByRole('complementary', { name: 'Asset library' })).toBeTruthy();
    for (const category of [
      'Media',
      'Built-in',
      'Voices',
      'Templates',
      'Sounds',
      'Music',
      'Text',
      'Shapes',
      'Stickers',
      'Filters',
      'Effects',
      'Transitions',
    ]) {
      expect(screen.getByRole('button', { name: category })).toBeTruthy();
    }
    for (const scope of ['Import', 'Favorites', 'Library']) {
      expect(screen.getByRole('button', { name: scope })).toBeTruthy();
    }
    expect(screen.getByRole('searchbox', { name: 'Search assets' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Import media' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Filter assets by type' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sort media' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Grid view' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'List view' })).toBeTruthy();
    expect(screen.getAllByRole('option')).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Media' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Import' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('favorites media cards, persists them per project, and filters the Favorites scope', () => {
    const first = renderPanel();
    const addFavorite = screen.getByRole('button', { name: 'Add intro.mp4 to favorites' });
    fireEvent.click(addFavorite);
    const removeFavorite = screen.getByRole('button', { name: 'Remove intro.mp4 from favorites' });
    expect(removeFavorite.getAttribute('aria-pressed')).toBe('true');
    expect([...loadFavoriteMediaIds(PROJECT.projectId)]).toEqual(['v1']);

    fireEvent.click(screen.getByRole('button', { name: 'Favorites' }));
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: /intro\.mp4/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(screen.getAllByRole('option')).toHaveLength(3);
    first.unmount();

    renderPanel();
    expect(
      screen
        .getByRole('button', { name: 'Remove intro.mp4 from favorites' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('shows previous and next overflow cues as the category strip scrolls', () => {
    const { container } = renderPanel();
    const strip = container.querySelector<HTMLElement>('.kator-asset-categories')!;
    Object.defineProperty(strip, 'scrollWidth', { value: 600, configurable: true });
    Object.defineProperty(strip, 'clientWidth', { value: 200, configurable: true });
    Object.defineProperty(strip, 'scrollLeft', {
      value: 0,
      writable: true,
      configurable: true,
    });
    const scrollBy = vi.fn();
    strip.scrollBy = scrollBy;

    fireEvent.scroll(strip);
    expect(screen.queryByRole('button', { name: 'Previous asset categories' })).toBeNull();
    const more = screen.getByRole('button', { name: 'More asset categories' });
    fireEvent.click(more);
    expect(scrollBy).toHaveBeenLastCalledWith(expect.objectContaining({ left: 120 }));

    strip.scrollLeft = 100;
    fireEvent.scroll(strip);
    const previous = screen.getByRole('button', { name: 'Previous asset categories' });
    expect(screen.getByRole('button', { name: 'More asset categories' })).toBeTruthy();
    fireEvent.click(previous);
    expect(scrollBy).toHaveBeenLastCalledWith(expect.objectContaining({ left: -120 }));

    strip.scrollLeft = 400;
    fireEvent.scroll(strip);
    expect(screen.getByRole('button', { name: 'Previous asset categories' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'More asset categories' })).toBeNull();
  });

  it('switches categories with contextual scopes, derived voices, and honest unavailable states', () => {
    renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Voices' }));
    expect(screen.getByRole('button', { name: 'Library' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getAllByRole('option').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Favorites' }));
    expect(screen.getByText('No favorite assets yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(screen.getByText('No imported Voices yet')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Templates' }));
    expect(screen.getByRole('button', { name: 'Library' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getByText('Templates library is not available yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Favorites' }));
    expect(screen.getByText('No favorite Templates yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(screen.getByText('No imported Templates yet')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Media' }));
    expect(screen.getAllByRole('option')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    expect(screen.getByText('Media library is not available yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Favorites' }));
    expect(screen.getByText('No favorite media yet')).toBeTruthy();
  });

  it('opens Voices when asked, with saved voices under Import and a way to add one', async () => {
    const client = new DubbingClient({ baseUrl: '' });
    vi.spyOn(client, 'listVoices').mockResolvedValue({ presets: [], userPresets: [] });
    const taken = vi.fn();
    renderPanel({
      dubbingClient: client,
      requestedCategory: 'voices',
      onRequestedCategoryTaken: taken,
    });
    expect(taken).toHaveBeenCalledOnce();
    expect(await screen.findByRole('option', { name: /Warm Narrator/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(screen.queryByRole('option')).toBeNull();
    expect(screen.getByText('No saved voices yet')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Add voice' })[0]!);
    expect(screen.getByRole('button', { name: 'Save voice', hidden: true })).toBeTruthy();
  });

  it('filters media by kind, including unused media, from the compact filter menu', () => {
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.getAnimations = vi.fn(() => []);
    renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Filter assets by type' }));
    const menu = screen.getByRole('menu', { hidden: true });
    fireEvent.click(within(menu).getByRole('menuitem', { hidden: true, name: 'Unused' }));
    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(screen.queryByRole('option', { name: /intro\.mp4/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Filter assets by type' }));
    fireEvent.click(
      within(screen.getByRole('menu', { hidden: true })).getByRole('menuitem', {
        hidden: true,
        name: 'Video',
      }),
    );
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: /intro\.mp4/ })).toBeTruthy();
  });

  it('keeps media search and empty states honest when no project is open', () => {
    renderPanel({ project: null });
    expect(screen.getByText('No project open')).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Search assets' })).toHaveProperty(
      'disabled',
      true,
    );
    expect(screen.getByRole('button', { name: 'Filter assets by type' })).toHaveProperty(
      'disabled',
      true,
    );
  });
});
