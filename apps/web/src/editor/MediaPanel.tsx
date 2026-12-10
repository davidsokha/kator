import { memo, useState, type MouseEvent } from 'react';
import {
  AlertTriangleIcon,
  AudioWaveformIcon,
  FilmIcon,
  ImageIcon,
  LayoutGridIcon,
  ListIcon,
  SearchIcon,
} from '../ui/icons.js';
import { EmptyState, Input, PanelHeader, StatusBadge, ToggleButton } from '../ui/primitives.js';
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
}

type MediaKindFilter = 'all' | 'video' | 'image' | 'audio';

const MEDIA_FILTERS: readonly { readonly id: MediaKindFilter; readonly label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'video', label: 'Video' },
  { id: 'image', label: 'Image' },
  { id: 'audio', label: 'Audio' },
];

function getSelectionMode(event: MouseEvent<HTMLButtonElement>): SelectionMode {
  if (event.shiftKey) return 'range';
  if (event.ctrlKey || event.metaKey) return 'toggle';
  return 'replace';
}

function filterMedia(
  media: readonly MediaItemView[],
  query: string,
  kindFilter: MediaKindFilter,
): readonly MediaItemView[] {
  const normalized = query.trim().toLowerCase();
  return media.filter((item) => {
    if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
    if (!normalized) return true;
    return (
      item.name.toLowerCase().includes(normalized) || item.kind.toLowerCase().includes(normalized)
    );
  });
}

function MediaThumbIcon({ item }: { readonly item: MediaItemView }) {
  if (item.status !== 'ready') {
    return <AlertTriangleIcon size={18} />;
  }
  if (item.kind === 'audio') {
    return <AudioWaveformIcon size={18} />;
  }
  if (item.kind === 'image') {
    return <ImageIcon size={18} />;
  }
  return <FilmIcon size={18} />;
}

/**
 * The card's thumbnail, or its kind icon when there is none or it cannot be loaded (for example
 * a missing or unreadable original), so a failed frame never shows a broken image.
 */
function MediaThumb({ item }: { readonly item: MediaItemView }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = item.status === 'ready' ? item.thumbnailUrl : undefined;
  if (!url || failedUrl === url) return <MediaThumbIcon item={item} />;
  return (
    <img src={url} alt="" className="kator-media-thumb__img" onError={() => setFailedUrl(url)} />
  );
}

/** Left-docked project media bin supporting search, grid/list layout, and multi-select. */
export const MediaPanel = memo(function MediaPanel({
  project,
  width,
  searchQuery,
  viewMode,
  selectedIds,
  onSearchChange,
  onViewModeChange,
  onSelectMedia,
}: MediaPanelProps) {
  const [kindFilter, setKindFilter] = useState<MediaKindFilter>('all');
  const allMedia = project?.media ?? [];
  const filtered = filterMedia(allMedia, searchQuery, kindFilter);
  const orderedIds = filtered.map((item) => item.id);

  return (
    <aside
      className="kator-side-panel kator-side-panel--left"
      style={width !== undefined ? { width: `${width}px` } : undefined}
      aria-label="Media panel"
    >
      <PanelHeader
        title="Media"
        subtitle={project ? `${allMedia.length}` : '0'}
        actions={
          <>
            <ToggleButton
              variant="ghost"
              className="kator-btn--icon"
              pressed={viewMode === 'grid'}
              aria-label="Grid view"
              title="Display media items as grid"
              onClick={() => onViewModeChange('grid')}
            >
              <LayoutGridIcon size={16} />
            </ToggleButton>
            <ToggleButton
              variant="ghost"
              className="kator-btn--icon"
              pressed={viewMode === 'list'}
              aria-label="List view"
              title="Display media items as list"
              onClick={() => onViewModeChange('list')}
            >
              <ListIcon size={16} />
            </ToggleButton>
          </>
        }
      />

      <div className="kator-media-panel-body">
        <div className="kator-media-toolbar">
          <div className="kator-media-controls">
            <div className="kator-search-field">
              <span className="kator-search-field__icon" aria-hidden="true">
                <SearchIcon size={16} />
              </span>
              <Input
                type="search"
                className="kator-search-field__input"
                ariaLabel="Search media"
                placeholder="Search media..."
                value={searchQuery}
                disabled={!project}
                onValueChange={onSearchChange}
              />
            </div>
          </div>

          {project && allMedia.length > 0 ? (
            <div className="kator-media-filters" role="group" aria-label="Filter media by type">
              {MEDIA_FILTERS.map((f) => {
                const count =
                  f.id === 'all' ? allMedia.length : allMedia.filter((m) => m.kind === f.id).length;
                if (f.id !== 'all' && count === 0) return null;
                return (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={kindFilter === f.id}
                    className="kator-media-filter"
                    onClick={() => setKindFilter(f.id)}
                  >
                    {f.label} <span className="kator-mono">{count}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        <div
          className="kator-media-scroll"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              onSelectMedia(undefined, 'clear', orderedIds);
            }
          }}
        >
          {!project ? (
            <EmptyState
              title="No project open"
              description="Open or create a project through the local server to inspect and import source clips."
            />
          ) : allMedia.length === 0 ? (
            <EmptyState
              title="No media imported"
              description="Import video, audio, or still assets to populate the project media bin."
            />
          ) : filtered.length === 0 ? (
            <EmptyState
              title="No search matches"
              description={
                searchQuery.trim()
                  ? `No media items match "${searchQuery}".`
                  : `No ${kindFilter} items in project.`
              }
            />
          ) : (
            <div
              className={`kator-media-items kator-media-items--${viewMode}`}
              role="listbox"
              aria-label="Project media items"
              aria-multiselectable="true"
              onClick={(event) => {
                if (event.target === event.currentTarget) {
                  onSelectMedia(undefined, 'clear', orderedIds);
                }
              }}
            >
              {filtered.map((item) => {
                const selected = selectedIds.includes(item.id);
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
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className="kator-media-card"
                    title="Drag to a compatible timeline track, or select and press I to insert at the playhead."
                    draggable={item.status === 'ready'}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(
                        'application/x-kator-media',
                        JSON.stringify({ projectId: project.projectId, mediaId: item.id }),
                      );
                      event.dataTransfer.effectAllowed = 'copy';
                    }}
                    onClick={(event) => onSelectMedia(item.id, getSelectionMode(event), orderedIds)}
                  >
                    <div className={thumbClasses} aria-hidden="true">
                      <MediaThumb item={item} />
                      {viewMode === 'grid' && item.status === 'ready' ? (
                        <span className="kator-mono kator-media-thumb__duration">
                          <KindBadgeIcon size={10} />
                          {item.durationSeconds.toFixed(1)}s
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
                          <span className="kator-mono kator-media-card__duration">
                            {item.durationSeconds.toFixed(2)}s
                          </span>
                        ) : null}
                      </div>
                      {item.status !== 'ready' ? (
                        <StatusBadge
                          tone="danger"
                          icon={<AlertTriangleIcon size={12} />}
                          label={item.status === 'missing' ? 'Missing' : 'Unreadable'}
                        />
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
});
