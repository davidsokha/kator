import type { MediaItemView } from './workspace-store.js';

export const ASSET_CATEGORIES = [
  'media',
  'builtin',
  'voices',
  'templates',
  'sounds',
  'music',
  'text',
  'shapes',
  'stickers',
  'filters',
  'effects',
  'transitions',
] as const;

export type AssetCategoryId = (typeof ASSET_CATEGORIES)[number];

export const ASSET_SCOPES = ['import', 'favorites', 'library'] as const;
export type AssetScopeId = (typeof ASSET_SCOPES)[number];

export function scopesForCategory(): readonly AssetScopeId[] {
  return ASSET_SCOPES;
}

export function defaultScopeForCategory(category: AssetCategoryId): AssetScopeId {
  return category === 'media' ? 'import' : 'library';
}

/** Only Media → Import and Media → Favorites show linked project media in this build. */
export function showsProjectMedia(category: AssetCategoryId, scope: AssetScopeId): boolean {
  return category === 'media' && (scope === 'import' || scope === 'favorites');
}

export function projectMediaInScope(
  media: readonly MediaItemView[],
  category: AssetCategoryId,
  scope: AssetScopeId,
  favorites: ReadonlySet<string>,
): readonly MediaItemView[] {
  if (!showsProjectMedia(category, scope)) return [];
  return scope === 'favorites' ? media.filter((item) => favorites.has(item.id)) : media;
}

export const ASSET_CATEGORY_LABEL_KEYS = {
  media: 'assets.category.media',
  builtin: 'assets.category.builtin',
  voices: 'assets.category.voices',
  templates: 'assets.category.templates',
  sounds: 'assets.category.sounds',
  music: 'assets.category.music',
  text: 'assets.category.text',
  shapes: 'assets.category.shapes',
  stickers: 'assets.category.stickers',
  filters: 'assets.category.filters',
  effects: 'assets.category.effects',
  transitions: 'assets.category.transitions',
} as const;

export const ASSET_SCOPE_LABEL_KEYS = {
  import: 'assets.scope.import',
  favorites: 'assets.scope.favorites',
  library: 'assets.scope.library',
} as const;

/** Favorite sound effects are the same in every project, so they are kept under their own key. */
export const SOUND_FAVORITES_ID = 'library:sounds';

/** Favorite music tracks are the same in every project, so they are kept under their own key. */
export const MUSIC_FAVORITES_ID = 'library:music';

export const ASSET_FAVORITES_STORAGE_KEY = 'kator.asset-library.favorites';

type FavoritesStorage = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): FavoritesStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readFavoritesMap(storage: FavoritesStorage | null): Record<string, unknown> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(ASSET_FAVORITES_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** User-scoped local media favorites, grouped by project id so ids never collide across projects. */
export function loadFavoriteMediaIds(
  projectId: string,
  storage: FavoritesStorage | null = defaultStorage(),
): ReadonlySet<string> {
  const entry = readFavoritesMap(storage)[projectId];
  if (!Array.isArray(entry)) return new Set();
  return new Set(entry.filter((id): id is string => typeof id === 'string'));
}

export function saveFavoriteMediaIds(
  projectId: string,
  ids: Iterable<string>,
  storage: FavoritesStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    const map = readFavoritesMap(storage);
    const next = [...ids].sort();
    if (next.length === 0) delete map[projectId];
    else map[projectId] = next;
    storage.setItem(ASSET_FAVORITES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Storage can be unavailable or full; favorites still apply for this session.
  }
}
