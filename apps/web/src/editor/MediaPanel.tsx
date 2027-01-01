import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import type { AssetRegistryCategory, DrawnShapeKind, TitleTemplateId } from '@kator/core';
import { formatLength } from './clock.js';
import type { CaptionPreset, MusicTrackId, SoundEffectId } from '@kator/contracts';
import { useI18n } from '../i18n/index.js';
import {
  AlertTriangleIcon,
  ArrowUpIcon,
  AudioWaveformIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FilmIcon,
  FolderOpenIcon,
  FunnelIcon,
  ImageIcon,
  LayoutGridIcon,
  ListIcon,
  MicrophoneIcon,
  MusicIcon,
  PlayIcon,
  PlusIcon,
  SlidersIcon,
  StarFilledIcon,
  StarIcon,
  TextTIcon,
  ShapesIcon,
  TransitionsIcon,
} from '../ui/icons.js';
import {
  Button,
  ChipButton,
  ContextMenuGroup,
  ContextMenuTrigger,
  DropdownMenu,
  EmptyState,
  IconButton,
  SearchField,
  Segmented,
  StatusBadge,
  type ContextMenuEntry,
} from '../ui/primitives.js';
import {
  ASSET_CATEGORIES,
  ASSET_CATEGORY_LABEL_KEYS,
  ASSET_SCOPE_LABEL_KEYS,
  defaultScopeForCategory,
  loadFavoriteMediaIds,
  projectMediaInScope,
  saveFavoriteMediaIds,
  scopesForCategory,
  showsProjectMedia,
  type AssetCategoryId,
  type AssetScopeId,
} from './asset-library.js';
import { AssetBrowser } from './AssetBrowser.js';
import type { DubbingClient } from './dubbing-client.js';
import { AddVoiceDialog } from './AddVoiceDialog.js';
import type { LocalAiApi } from './local-models-store.js';
import { useVoiceList } from './voice-catalog.js';
import { SoundLibrary, type SoundLibraryApi } from './SoundLibrary.js';
import { MusicLibrary, type MusicLibraryApi } from './MusicLibrary.js';
import { allClips } from './group-view.js';
import { canInsertPart, type MediaParts, type PlannedEdit } from './edit-planning.js';
import type {
  MediaItemView,
  MediaViewMode,
  SelectionMode,
  WorkspaceProjectView,
} from './workspace-store.js';

export interface MediaPanelProps {
  readonly project: WorkspaceProjectView | null;
  readonly width?: number | undefined;
  readonly searchQuery: string;
  readonly viewMode: MediaViewMode;
  readonly selectedIds: readonly string[];
  readonly onSearchChange: (query: string) => void;
  readonly onViewModeChange: (mode: MediaViewMode) => void;
  readonly onSelectMedia: (
    id: string | undefined,
    mode: SelectionMode,
    orderedIds: readonly string[],
  ) => void;
  /** Clears both media and timeline selection from empty space in the bin. */
  readonly onClearSelection?: (() => void) | undefined;
  readonly onInsertMedia?: ((mediaId: string, parts?: MediaParts) => void) | undefined;
  /** Plays an item in the preview panel. */
  readonly onPreviewMedia?: ((mediaId: string) => void) | undefined;
  /** Starts pointer-driven dragging from a media card to the timeline. */
  readonly onMediaPointerDown?:
    ((mediaId: string, event: ReactPointerEvent<HTMLButtonElement>) => void) | undefined;
  readonly soundLibrary?: SoundLibraryApi | undefined;
  readonly onAddSound?: ((soundId: SoundEffectId) => Promise<void>) | undefined;
  readonly musicLibrary?: MusicLibraryApi | undefined;
  readonly onAddMusic?: ((trackId: MusicTrackId) => Promise<void>) | undefined;
  readonly onAddShape?: ((kind: DrawnShapeKind) => void) | undefined;
  readonly onAddTitle?: ((templateId: TitleTemplateId) => void) | undefined;
  readonly onApplyCaptionPreset?: ((preset: CaptionPreset) => Promise<void> | void) | undefined;
  readonly onOpenVoice?: ((voiceId: string) => void) | undefined;
  /** Knows the voices on this computer. */
  readonly dubbingClient?: DubbingClient | undefined;
  /** Gets a sample of a voice to listen to. */
  readonly localAiApi?: LocalAiApi | undefined;
  readonly onOpenModels?: (() => void) | undefined;
  readonly onOpenUpdates?: (() => void) | undefined;
  readonly onLoadVoice?: ((voiceId: string, signal: AbortSignal) => Promise<Blob>) | undefined;
  /** A category asked for elsewhere, to open once. */
  readonly requestedCategory?: AssetCategoryId | undefined;
  readonly onRequestedCategoryTaken?: (() => void) | undefined;
  readonly onOpenSubtitles?: (() => void) | undefined;
  /** Clips selected on the timeline, which transitions go to. */
  readonly timelineSelection?: readonly string[] | undefined;
  /** Absent while edits cannot be sent. */
  readonly onSubmitEdit?: ((plan: PlannedEdit) => Promise<unknown>) | undefined;
  /** Opens the import dialog. */
  readonly onImport?: (() => void) | undefined;
}

const NOTHING: readonly string[] = [];

type MediaKindFilter = 'all' | 'video' | 'image' | 'audio' | 'unused';
type MediaSortMode = 'default' | 'name' | 'duration' | 'type';

const MEDIA_FILTERS: readonly {
  readonly id: MediaKindFilter;
  readonly labelKey:
    | 'media.filter.all'
    | 'media.filter.video'
    | 'media.filter.image'
    | 'media.filter.audio'
    | 'media.filter.unused';
}[] = [
  { id: 'all', labelKey: 'media.filter.all' },
  { id: 'video', labelKey: 'media.filter.video' },
  { id: 'image', labelKey: 'media.filter.image' },
  { id: 'audio', labelKey: 'media.filter.audio' },
  { id: 'unused', labelKey: 'media.filter.unused' },
];

function getSelectionMode(event: MouseEvent<HTMLButtonElement>): SelectionMode {
  if (event.shiftKey) return 'range';
  if (event.ctrlKey || event.metaKey) return 'toggle';
  return 'replace';
}

function filterAndSortMedia(
  media: readonly MediaItemView[],
  query: string,
  kindFilter: MediaKindFilter,
  sortMode: MediaSortMode,
  usedMediaIds: ReadonlySet<string>,
): readonly MediaItemView[] {
  const normalized = query.trim().toLowerCase();
  const filtered = media.filter((item) => {
    if (kindFilter === 'unused') {
      if (usedMediaIds.has(item.id)) return false;
    } else if (kindFilter !== 'all' && item.kind !== kindFilter) {
      return false;
    }
    if (!normalized) return true;
    return (
      item.name.toLowerCase().includes(normalized) || item.kind.toLowerCase().includes(normalized)
    );
  });
  if (sortMode === 'default') return filtered;
  return [...filtered].sort((a, b) => {
    if (sortMode === 'name') return a.name.localeCompare(b.name);
    if (sortMode === 'duration') return b.durationSeconds - a.durationSeconds;
    return a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name);
  });
}

function CategoryIcon({ category }: { readonly category: AssetCategoryId }) {
  switch (category) {
    case 'media':
      return <FilmIcon size={16} />;
    case 'builtin':
      return <LayoutGridIcon size={16} />;
    case 'voices':
      return <MicrophoneIcon size={16} />;
    case 'templates':
      return <LayoutGridIcon size={16} />;
    case 'sounds':
      return <AudioWaveformIcon size={16} />;
    case 'music':
      return <MusicIcon size={16} />;
    case 'text':
      return <TextTIcon size={16} />;
    case 'shapes':
      return <ShapesIcon size={16} />;
    case 'stickers':
      return <ImageIcon size={16} />;
    case 'filters':
      return <FunnelIcon size={16} />;
    case 'effects':
      return <SlidersIcon size={16} />;
    case 'transitions':
      return <TransitionsIcon size={16} />;
  }
}

function MediaThumbIcon({ item }: { readonly item: MediaItemView }) {
  if (item.status !== 'ready') {
    return <AlertTriangleIcon size={16} />;
  }
  if (item.kind === 'audio') {
    return <AudioWaveformIcon size={16} />;
  }
  if (item.kind === 'image') {
    return <ImageIcon size={16} />;
  }
  return <FilmIcon size={16} />;
}

/**
 * The card's thumbnail, or its kind icon when there is none or it cannot be loaded (for example
 * a missing or unreadable original), so a failed frame never shows a broken image.
 */
function MediaThumb({ item }: { readonly item: MediaItemView }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = item.status === 'ready' ? item.thumbnailUrl : undefined;
  if (!url || failedUrl === url) {
    if (item.status === 'ready' && item.kind === 'audio') {
      return (
        <span className="kator-media-thumb__waveform" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
          <span />
          <span />
          <span />
        </span>
      );
    }
    return <MediaThumbIcon item={item} />;
  }
  return (
    <img
      src={url}
      alt=""
      className="kator-media-thumb__img"
      draggable={false}
      onError={() => setFailedUrl(url)}
    />
  );
}

/** Left-docked asset library supporting categories, scopes, search, favorites, and grid/list layout. */
export const MediaPanel = memo(function MediaPanel({
  project,
  width,
  searchQuery,
  viewMode,
  selectedIds,
  onSearchChange,
  onViewModeChange,
  onSelectMedia,
  onClearSelection,
  onInsertMedia,
  onPreviewMedia,
  onMediaPointerDown,
  soundLibrary,
  onAddSound,
  musicLibrary,
  onAddMusic,
  onAddShape,
  onAddTitle,
  onApplyCaptionPreset,
  onOpenVoice,
  dubbingClient,
  onLoadVoice,
  localAiApi,
  onOpenModels,
  onOpenUpdates,
  requestedCategory,
  onRequestedCategoryTaken,
  onOpenSubtitles,
  timelineSelection = NOTHING,
  onSubmitEdit,
  onImport,
}: MediaPanelProps) {
  const { t } = useI18n();
  const [category, setCategory] = useState<AssetCategoryId>('media');
  const [scope, setScope] = useState<AssetScopeId>('import');
  const [kindFilter, setKindFilter] = useState<MediaKindFilter>('all');
  const [sortMode, setSortMode] = useState<MediaSortMode>('default');
  const [categoryOverflow, setCategoryOverflow] = useState({ left: false, right: false });
  const categoriesRef = useRef<HTMLDivElement>(null);
  const categoryBtnRefs = useRef(new Map<AssetCategoryId, HTMLElement>());
  const [favorites, setFavorites] = useState<ReadonlySet<string>>(
    () => new Set(project ? loadFavoriteMediaIds(project.projectId) : []),
  );

  const projectId = project?.projectId;
  useEffect(() => {
    setFavorites(new Set(projectId ? loadFavoriteMediaIds(projectId) : []));
  }, [projectId]);

  useEffect(() => {
    const strip = categoriesRef.current;
    if (!strip) return;
    const update = () => {
      const left = strip.scrollLeft > 1;
      const right = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
      setCategoryOverflow((previous) =>
        previous.left === left && previous.right === right ? previous : { left, right },
      );
    };
    update();
    strip.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => update()) : null;
    observer?.observe(strip);
    return () => {
      strip.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      observer?.disconnect();
    };
  }, []);

  const allMedia = project?.media ?? [];
  const usedMediaIds = useMemo(
    () => new Set(project ? allClips(project).map((clip) => clip.mediaId) : []),
    [project],
  );
  const scopedMedia = useMemo(
    () => projectMediaInScope(allMedia, category, scope, favorites),
    [allMedia, category, scope, favorites],
  );
  const filtered = useMemo(
    () =>
      filterAndSortMedia(
        scopedMedia,
        searchQuery,
        category === 'media' ? kindFilter : 'all',
        sortMode,
        usedMediaIds,
      ),
    [scopedMedia, searchQuery, category, kindFilter, sortMode, usedMediaIds],
  );
  const orderedIds = filtered.map((item) => item.id);
  const projectBacked = showsProjectMedia(category, scope);
  const activeFilter =
    MEDIA_FILTERS.find((option) => option.id === kindFilter) ?? MEDIA_FILTERS[0]!;
  const categoryLabel = t(ASSET_CATEGORY_LABEL_KEYS[category]);
  const categoryText = categoryLabel.toLowerCase();

  function selectCategory(next: AssetCategoryId) {
    setCategory(next);
    setScope(defaultScopeForCategory(next));
    setKindFilter('all');
    categoryBtnRefs.current.get(next)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  useEffect(() => {
    if (!requestedCategory) return;
    selectCategory(requestedCategory);
    onRequestedCategoryTaken?.();
  }, [requestedCategory, onRequestedCategoryTaken]);

  function scrollCategories(direction: -1 | 1) {
    const strip = categoriesRef.current;
    if (!strip || typeof strip.scrollBy !== 'function') return;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    strip.scrollBy({
      left: direction * Math.max(120, strip.clientWidth * 0.6),
      behavior: reduced ? 'auto' : 'smooth',
    });
  }

  function toggleFavorite(mediaId: string) {
    if (!projectId) return;
    const next = new Set(favorites);
    if (next.has(mediaId)) next.delete(mediaId);
    else next.add(mediaId);
    setFavorites(next);
    saveFavoriteMediaIds(projectId, next);
  }

  const voiceList = useVoiceList(
    category === 'voices' || category === 'builtin' ? dubbingClient : undefined,
  );

  const [addingVoice, setAddingVoice] = useState(false);
  const managesVoices = category === 'voices' && dubbingClient !== undefined;
  const openAddVoice = managesVoices ? () => setAddingVoice(true) : undefined;

  const showsSounds = Boolean(
    project && soundLibrary && category === 'sounds' && scope !== 'import',
  );
  const showsMusic = Boolean(project && musicLibrary && category === 'music' && scope !== 'import');

  const browserCategories = useMemo<readonly AssetRegistryCategory[] | undefined>(() => {
    if (category === 'builtin') return undefined;
    if (category === 'text') return ['captions', 'titles'];
    if (category === 'shapes') return ['shapes'];
    if (category === 'transitions') return ['transitions'];
    if (category === 'voices') return ['voices'];
    return undefined;
  }, [category]);

  const showsAssetBrowser =
    (scope !== 'import' || managesVoices) &&
    (category === 'builtin' ||
      category === 'text' ||
      category === 'shapes' ||
      category === 'transitions' ||
      category === 'voices');

  let emptyState: ReactNode = null;
  if (!project) {
    emptyState = <EmptyState title={t('media.noProject')} description={t('media.noProjectDesc')} />;
  } else if (!projectBacked) {
    if (scope === 'library') {
      emptyState = (
        <EmptyState
          title={t('assets.libraryUnavailableTitle', { category: categoryLabel })}
          description={
            category === 'media'
              ? t('assets.mediaLibraryUnavailableDesc')
              : t('assets.libraryUnavailableDesc', { category: categoryText })
          }
        />
      );
    } else if (scope === 'favorites') {
      emptyState = (
        <EmptyState
          title={t('assets.favoritesUnavailableTitle', { category: categoryLabel })}
          description={t('assets.favoritesUnavailableDesc', { category: categoryText })}
        />
      );
    } else {
      emptyState = (
        <EmptyState
          title={t('assets.importUnavailableTitle', { category: categoryLabel })}
          description={t('assets.importUnavailableDesc', { category: categoryText })}
        />
      );
    }
  } else if (scopedMedia.length === 0) {
    if (scope === 'import') {
      emptyState = (
        <EmptyState
          title={t('media.empty')}
          description={t('media.emptyDesc')}
          action={
            onImport ? (
              <Button size="sm" variant="primary" onClick={onImport}>
                <FolderOpenIcon size={16} />
                <span>{t('header.importMedia')}</span>
              </Button>
            ) : undefined
          }
        />
      );
    } else {
      emptyState = (
        <EmptyState
          title={t('assets.empty.favoritesTitle')}
          description={t('assets.empty.favoritesDesc')}
        />
      );
    }
  } else if (filtered.length === 0) {
    emptyState = (
      <EmptyState
        title={t('media.noMatches')}
        description={
          searchQuery.trim()
            ? t('media.noMatchesQuery', { query: searchQuery })
            : t('media.noMatchesFilterType', {
                kind: t(activeFilter.labelKey).toLowerCase(),
              })
        }
      />
    );
  }

  return (
    <aside
      className="kator-side-panel kator-side-panel--left kator-asset-library"
      style={width !== undefined ? { width: `${width}px` } : undefined}
      aria-label={t('media.panelAria')}
    >
      {addingVoice && dubbingClient ? (
        <AddVoiceDialog client={dubbingClient} onClose={() => setAddingVoice(false)} />
      ) : null}
      <div className="kator-asset-categories-row">
        {categoryOverflow.left ? (
          <IconButton
            size="sm"
            variant="ghost"
            className="kator-asset-categories__more"
            aria-label={t('assets.previousCategories')}
            title={t('assets.previousCategories')}
            onClick={() => scrollCategories(-1)}
          >
            <ChevronLeftIcon size={16} />
          </IconButton>
        ) : null}
        <div
          ref={categoriesRef}
          className="kator-asset-categories"
          role="group"
          aria-label={t('assets.categoriesAria')}
        >
          {ASSET_CATEGORIES.map((id) => (
            <span
              key={id}
              ref={(node) => {
                if (node) categoryBtnRefs.current.set(id, node);
                else categoryBtnRefs.current.delete(id);
              }}
              className="kator-asset-category-wrap"
            >
              <ChipButton
                tone="soft"
                pressed={category === id}
                className="kator-asset-category"
                onPressedChange={() => selectCategory(id)}
              >
                <CategoryIcon category={id} />
                <span>{t(ASSET_CATEGORY_LABEL_KEYS[id])}</span>
              </ChipButton>
            </span>
          ))}
        </div>
        {categoryOverflow.right ? (
          <IconButton
            size="sm"
            variant="ghost"
            className="kator-asset-categories__more"
            aria-label={t('assets.moreCategories')}
            title={t('assets.moreCategories')}
            onClick={() => scrollCategories(1)}
          >
            <ChevronRightIcon size={16} />
          </IconButton>
        ) : null}
      </div>

      <div className="kator-asset-body">
        {category === 'builtin' ? null : (
          <div className="kator-asset-scope" role="group" aria-label={t('assets.scopesAria')}>
            {scopesForCategory().map((id) => (
              <ChipButton
                key={id}
                tone="soft"
                pressed={scope === id}
                className="kator-asset-scope__button"
                onPressedChange={() => setScope(id)}
              >
                {t(ASSET_SCOPE_LABEL_KEYS[id])}
              </ChipButton>
            ))}
          </div>
        )}

        <div className="kator-asset-content">
          <div className="kator-asset-toolbar">
            <SearchField
              size="sm"
              ariaLabel={t('media.searchAria')}
              placeholder={t('media.searchPlaceholder')}
              value={searchQuery}
              disabled={!project}
              onValueChange={onSearchChange}
            />
            {category === 'media' && onImport ? (
              <IconButton
                size="sm"
                variant="secondary"
                className="kator-media-import"
                aria-label={t('import.title')}
                title={t('media.importTitle')}
                onClick={onImport}
              >
                <FolderOpenIcon size={16} />
              </IconButton>
            ) : null}
            {openAddVoice ? (
              <IconButton
                size="sm"
                variant="secondary"
                aria-label={t('voices.add.title')}
                title={t('voices.add.title')}
                disabled={!project}
                onClick={openAddVoice}
              >
                <PlusIcon size={16} />
              </IconButton>
            ) : null}
            {category === 'media' ? (
              <>
                <DropdownMenu
                  ariaLabel={t('media.filterAria')}
                  title={`${t('media.filterAria')}: ${t(activeFilter.labelKey)}`}
                  variant="secondary"
                  size="sm"
                  triggerClassName="kator-btn--icon kator-media-filter-button"
                  disabled={!project}
                  triggerLabel={<FunnelIcon size={16} />}
                  items={MEDIA_FILTERS.map((option) => ({
                    id: `filter-${option.id}`,
                    label: t(option.labelKey),
                    disabled: kindFilter === option.id,
                    onSelect: () => setKindFilter(option.id),
                  }))}
                />
                <DropdownMenu
                  ariaLabel={t('media.sortAria')}
                  title={t('media.sortAria')}
                  variant="secondary"
                  size="sm"
                  triggerClassName="kator-btn--icon"
                  disabled={!project || scopedMedia.length < 2}
                  triggerLabel={<ArrowUpIcon size={16} />}
                  items={[
                    {
                      id: 'sort-default',
                      label: t('media.sort.default'),
                      disabled: sortMode === 'default',
                      onSelect: () => setSortMode('default'),
                    },
                    {
                      id: 'sort-name',
                      label: t('media.sort.name'),
                      disabled: sortMode === 'name',
                      onSelect: () => setSortMode('name'),
                    },
                    {
                      id: 'sort-duration',
                      label: t('media.sort.duration'),
                      disabled: sortMode === 'duration',
                      onSelect: () => setSortMode('duration'),
                    },
                    {
                      id: 'sort-type',
                      label: t('media.sort.type'),
                      disabled: sortMode === 'type',
                      onSelect: () => setSortMode('type'),
                    },
                  ]}
                />
              </>
            ) : null}
            {category === 'builtin' ? (
              <IconButton
                size="sm"
                variant="secondary"
                aria-pressed={scope === 'favorites'}
                aria-label={t('assetBrowser.favoritesOnly')}
                title={t('assets.scope.favorites')}
                onClick={() => setScope((prev) => (prev === 'favorites' ? 'library' : 'favorites'))}
              >
                {scope === 'favorites' ? <StarFilledIcon size={16} /> : <StarIcon size={16} />}
              </IconButton>
            ) : null}
            {showsSounds || showsMusic ? null : (
              <Segmented
                ariaLabel={t('media.viewAria')}
                size="sm"
                fit="content"
                value={viewMode}
                options={[
                  {
                    value: 'grid',
                    label: '',
                    ariaLabel: t('media.gridView'),
                    title: t('media.gridViewTitle'),
                    icon: <LayoutGridIcon size={16} />,
                  },
                  {
                    value: 'list',
                    label: '',
                    ariaLabel: t('media.listView'),
                    title: t('media.listViewTitle'),
                    icon: <ListIcon size={16} />,
                  },
                ]}
                onChange={onViewModeChange}
              />
            )}
          </div>

          <ContextMenuGroup<
            { readonly kind: 'item'; readonly item: MediaItemView } | { readonly kind: 'empty' }
          >
            items={(payload) => {
              if (!payload) return [];
              const viewEntries: ContextMenuEntry[] = [
                {
                  id: 'view-grid',
                  label: t('media.gridView'),
                  icon: <LayoutGridIcon size={16} />,
                  disabled: viewMode === 'grid',
                  onSelect: () => onViewModeChange('grid'),
                },
                {
                  id: 'view-list',
                  label: t('media.listView'),
                  icon: <ListIcon size={16} />,
                  disabled: viewMode === 'list',
                  onSelect: () => onViewModeChange('list'),
                },
              ];
              if (payload.kind === 'item') {
                const { item } = payload;
                const isFavorite = favorites.has(item.id);
                const partEntry = (part: 'video' | 'audio'): ContextMenuEntry => ({
                  id: `insert-${part}-only`,
                  label: t(part === 'video' ? 'media.insertVideoOnly' : 'media.insertAudioOnly'),
                  icon: part === 'video' ? <FilmIcon size={16} /> : <AudioWaveformIcon size={16} />,
                  disabled: !onInsertMedia || item.status !== 'ready' || !canInsertPart(item, part),
                  onSelect: () => onInsertMedia?.(item.id, part),
                });
                return [
                  ...(onPreviewMedia
                    ? [
                        {
                          id: 'preview-media',
                          label: t('media.previewItem'),
                          shortcut: 'Enter',
                          icon: <PlayIcon size={16} />,
                          disabled: item.status !== 'ready',
                          onSelect: () => onPreviewMedia(item.id),
                        },
                      ]
                    : []),
                  {
                    id: 'insert-media',
                    label: t('media.insertAtPlayhead'),
                    shortcut: 'I',
                    icon: <PlusIcon size={16} />,
                    disabled: !onInsertMedia || item.status !== 'ready',
                    onSelect: () => onInsertMedia?.(item.id),
                  },
                  ...(item.kind === 'video' ? [partEntry('video'), partEntry('audio')] : []),
                  {
                    id: 'toggle-favorite',
                    label: isFavorite
                      ? t('assets.favorite.removeTitle')
                      : t('assets.favorite.addTitle'),
                    icon: isFavorite ? <StarFilledIcon size={16} /> : <StarIcon size={16} />,
                    onSelect: () => toggleFavorite(item.id),
                  },
                  { type: 'separator', id: 'sep-media-item' },
                  ...viewEntries,
                ];
              }
              const emptyEntries: ContextMenuEntry[] = [];
              if (onImport) {
                emptyEntries.push(
                  {
                    id: 'import-media',
                    label: t('header.importMedia'),
                    icon: <FolderOpenIcon size={16} />,
                    onSelect: onImport,
                  },
                  { type: 'separator', id: 'sep-media-empty' },
                );
              }
              return [...emptyEntries, ...viewEntries];
            }}
          >
            <ContextMenuTrigger payload={{ kind: 'empty' }} disabled={!project}>
              <div
                className={`kator-media-scroll kator-asset-scroll${showsAssetBrowser ? ' kator-asset-scroll--browser' : ''}`}
                onClick={(event) => {
                  if (event.target === event.currentTarget) {
                    if (onClearSelection) onClearSelection();
                    else onSelectMedia(undefined, 'clear', orderedIds);
                  }
                }}
              >
                {showsSounds && soundLibrary ? (
                  <SoundLibrary
                    key={project?.projectId ?? ''}
                    load={soundLibrary.load}
                    query={searchQuery}
                    favoritesOnly={scope === 'favorites'}
                    onAdd={onAddSound}
                  />
                ) : showsMusic && musicLibrary ? (
                  <MusicLibrary
                    key={project?.projectId ?? ''}
                    load={musicLibrary.load}
                    query={searchQuery}
                    favoritesOnly={scope === 'favorites'}
                    onAdd={onAddMusic}
                  />
                ) : showsAssetBrowser ? (
                  <AssetBrowser
                    project={project}
                    allowedCategories={browserCategories}
                    query={searchQuery}
                    viewMode={viewMode}
                    favoritesOnly={scope === 'favorites'}
                    timelineSelection={timelineSelection}
                    playheadFrame={0}
                    canEdit={Boolean(onSubmitEdit)}
                    soundLibrary={soundLibrary}
                    onApplyCaptionPreset={onApplyCaptionPreset}
                    onAddTitle={onAddTitle}
                    onAddShape={onAddShape}
                    onAddSound={onAddSound}
                    onSubmitEdit={onSubmitEdit}
                    voiceList={voiceList}
                    ownVoicesOnly={managesVoices && scope === 'import'}
                    onAddVoice={openAddVoice}
                    onLoadVoice={onLoadVoice}
                    localAiApi={localAiApi}
                    onOpenModels={onOpenModels}
                    onOpenUpdates={onOpenUpdates}
                    onDeleteVoice={
                      dubbingClient ? (id) => dubbingClient.deleteUserVoice(id) : undefined
                    }
                    onOpenVoice={onOpenVoice}
                    onOpenSubtitles={onOpenSubtitles}
                    onClearSearch={() => onSearchChange('')}
                  />
                ) : (
                  (emptyState ??
                  (project ? (
                    <div
                      className={`kator-media-items kator-media-items--${viewMode}`}
                      role="listbox"
                      aria-label={t('media.listItemsAria')}
                      aria-multiselectable="true"
                      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
                        const target = event.target;
                        if (
                          !(target instanceof HTMLElement) ||
                          target.getAttribute('role') !== 'option'
                        ) {
                          return;
                        }
                        const options = [
                          ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                            'button[role="option"]',
                          ),
                        ];
                        const index = options.indexOf(target as HTMLButtonElement);
                        if (index < 0) return;
                        let nextIndex: number | null = null;
                        if (
                          event.key === 'ArrowDown' ||
                          (viewMode === 'grid' && event.key === 'ArrowRight')
                        ) {
                          nextIndex = Math.min(options.length - 1, index + 1);
                        } else if (
                          event.key === 'ArrowUp' ||
                          (viewMode === 'grid' && event.key === 'ArrowLeft')
                        ) {
                          nextIndex = Math.max(0, index - 1);
                        } else if (event.key === 'Home') {
                          nextIndex = 0;
                        } else if (event.key === 'End') {
                          nextIndex = options.length - 1;
                        }
                        if (nextIndex !== null) {
                          event.preventDefault();
                          options[nextIndex]?.focus();
                        }
                      }}
                      onClick={(event) => {
                        if (event.target === event.currentTarget) {
                          if (onClearSelection) onClearSelection();
                          else onSelectMedia(undefined, 'clear', orderedIds);
                        }
                      }}
                    >
                      {filtered.map((item) => {
                        const selected = selectedIds.includes(item.id);
                        const isFavorite = favorites.has(item.id);
                        const thumbClasses = [
                          'kator-media-thumb',
                          `kator-media-thumb--${item.kind}`,
                          item.status !== 'ready' ? 'kator-media-thumb--missing' : '',
                        ]
                          .filter(Boolean)
                          .join(' ');
                        const KindBadgeIcon =
                          item.kind === 'audio'
                            ? AudioWaveformIcon
                            : item.kind === 'image'
                              ? ImageIcon
                              : FilmIcon;
                        return (
                          <ContextMenuTrigger
                            key={item.id}
                            payload={{ kind: 'item', item }}
                            onContextMenu={(event) => {
                              event.stopPropagation();
                              if (!selectedIds.includes(item.id)) {
                                onSelectMedia(item.id, 'replace', orderedIds);
                              }
                            }}
                          >
                            <div className="kator-media-card-wrap">
                              <button
                                type="button"
                                role="option"
                                aria-selected={selected}
                                className="kator-media-card"
                                title={t('media.cardTitle')}
                                onPointerDown={(event) => {
                                  if (item.status === 'ready') {
                                    onMediaPointerDown?.(item.id, event);
                                  }
                                }}
                                onDragStart={(event) => event.preventDefault()}
                                onClick={(event) =>
                                  onSelectMedia(item.id, getSelectionMode(event), orderedIds)
                                }
                                onDoubleClick={() => {
                                  if (item.status === 'ready') onPreviewMedia?.(item.id);
                                }}
                                onKeyDown={(event) => {
                                  if (
                                    event.key !== 'Enter' ||
                                    !onPreviewMedia ||
                                    item.status !== 'ready'
                                  ) {
                                    return;
                                  }
                                  event.preventDefault();
                                  onSelectMedia(item.id, 'replace', orderedIds);
                                  onPreviewMedia(item.id);
                                }}
                              >
                                <div className={thumbClasses} aria-hidden="true">
                                  <MediaThumb item={item} />
                                  {viewMode === 'grid' && usedMediaIds.has(item.id) ? (
                                    <span className="kator-media-thumb__added">
                                      {t('media.added')}
                                    </span>
                                  ) : null}
                                  {viewMode === 'grid' && item.status === 'ready' ? (
                                    <span className="kator-num kator-media-thumb__duration">
                                      {formatLength(item.durationSeconds)}
                                    </span>
                                  ) : null}
                                </div>
                                <div className="kator-media-card__info">
                                  <div className="kator-media-card__row">
                                    {viewMode === 'list' ? (
                                      <KindBadgeIcon size={12} className="kator-media-card__kind" />
                                    ) : null}
                                    <span className="kator-media-card__name" title={item.name}>
                                      {item.name}
                                    </span>
                                    {viewMode === 'list' ? (
                                      <span className="kator-num kator-media-card__duration">
                                        {formatLength(item.durationSeconds)}
                                      </span>
                                    ) : null}
                                  </div>
                                  {item.status !== 'ready' ? (
                                    <StatusBadge
                                      tone="danger"
                                      icon={<AlertTriangleIcon size={12} />}
                                      label={
                                        item.status === 'missing'
                                          ? t('media.status.missing')
                                          : t('media.status.unreadable')
                                      }
                                    />
                                  ) : null}
                                </div>
                              </button>
                              <div className="kator-media-card__actions">
                                <IconButton
                                  size="sm"
                                  variant="ghost"
                                  className="kator-media-card__favorite"
                                  aria-label={
                                    isFavorite
                                      ? t('assets.favorite.remove', { name: item.name })
                                      : t('assets.favorite.add', { name: item.name })
                                  }
                                  title={
                                    isFavorite
                                      ? t('assets.favorite.removeTitle')
                                      : t('assets.favorite.addTitle')
                                  }
                                  aria-pressed={isFavorite}
                                  onClick={() => toggleFavorite(item.id)}
                                >
                                  {isFavorite ? (
                                    <StarFilledIcon size={12} />
                                  ) : (
                                    <StarIcon size={12} />
                                  )}
                                </IconButton>
                                {onInsertMedia && item.status === 'ready' ? (
                                  <IconButton
                                    size="sm"
                                    variant="ghost"
                                    className="kator-media-card__insert"
                                    aria-label={t('media.insertNamedAria', { name: item.name })}
                                    title={t('media.addTimelineTitle')}
                                    data-agent-confirm={`Adds ${item.name} to the timeline at the playhead`}
                                    onClick={() => onInsertMedia(item.id)}
                                  >
                                    <PlusIcon size={12} />
                                  </IconButton>
                                ) : null}
                              </div>
                            </div>
                          </ContextMenuTrigger>
                        );
                      })}
                    </div>
                  ) : null))
                )}
              </div>
            </ContextMenuTrigger>
          </ContextMenuGroup>
        </div>
      </div>
    </aside>
  );
});
