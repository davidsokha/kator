import {
  memo,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  AlertTriangleIcon,
  AudioWaveformIcon,
  FilmIcon,
  FolderOpenIcon,
  ImageIcon,
  LayoutGridIcon,
  ListIcon,
  PlusIcon,
} from '../ui/icons.js';
import {
  Button,
  ContextMenuGroup,
  ContextMenuTrigger,
  EmptyState,
  IconButton,
  PanelHeader,
  SearchField,
  Segmented,
  StatusBadge,
  ToggleButton,
  type ContextMenuEntry,
} from '../ui/primitives.js';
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
  readonly onInsertMedia?: ((mediaId: string) => void) | undefined;
  /** Starts pointer-driven dragging from a media card to the timeline. */
  readonly onMediaPointerDown?:
    ((mediaId: string, event: ReactPointerEvent<HTMLButtonElement>) => void) | undefined;
  /** Opens the import dialog. */
  readonly onImport?: (() => void) | undefined;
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
  if (!url || failedUrl === url) return <MediaThumbIcon item={item} />;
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
  onInsertMedia,
  onMediaPointerDown,
  onImport,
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
          onImport ? (
            <Button
              size="sm"
              variant="secondary"
              className="kator-media-import"
              aria-label="Import media"
              title="Import video, sound or pictures"
              onClick={onImport}
            >
              <FolderOpenIcon size={16} />
              Import
            </Button>
          ) : null
        }
      />

      <div className="kator-media-panel-body">
        <div className="kator-media-toolbar">
          <div className="kator-media-controls">
            <SearchField
              size="sm"
              ariaLabel="Search media"
              placeholder="Search media..."
              value={searchQuery}
              disabled={!project}
              onValueChange={onSearchChange}
            />
            <Segmented
              ariaLabel="Media view"
              size="md"
              fit="content"
              value={viewMode}
              options={[
                {
                  value: 'grid',
                  label: '',
                  ariaLabel: 'Grid view',
                  title: 'Display media items as grid',
                  icon: <LayoutGridIcon size={16} />,
                },
                {
                  value: 'list',
                  label: '',
                  ariaLabel: 'List view',
                  title: 'Display media items as list',
                  icon: <ListIcon size={16} />,
                },
              ]}
              onChange={onViewModeChange}
            />
          </div>

          {project && allMedia.length > 0 ? (
            <div className="kator-media-filters" role="group" aria-label="Filter media by type">
              {MEDIA_FILTERS.map((f) => {
                const count =
                  f.id === 'all' ? allMedia.length : allMedia.filter((m) => m.kind === f.id).length;
                if (f.id !== 'all' && count === 0) return null;
                return (
                  <ToggleButton
                    key={f.id}
                    size="sm"
                    variant="ghost"
                    className="kator-media-filter"
                    pressed={kindFilter === f.id}
                    onPressedChange={() => setKindFilter(f.id)}
                  >
                    {f.label} <span className="kator-num">{count}</span>
                  </ToggleButton>
                );
              })}
            </div>
          ) : null}
        </div>

        <ContextMenuGroup<
          { readonly kind: 'item'; readonly item: MediaItemView } | { readonly kind: 'empty' }
        >
          items={(payload) => {
            if (!payload) return [];
            const viewEntries: ContextMenuEntry[] = [
              {
                id: 'view-grid',
                label: 'Grid view',
                icon: <LayoutGridIcon size={16} />,
                disabled: viewMode === 'grid',
                onSelect: () => onViewModeChange('grid'),
              },
              {
                id: 'view-list',
                label: 'List view',
                icon: <ListIcon size={16} />,
                disabled: viewMode === 'list',
                onSelect: () => onViewModeChange('list'),
              },
            ];
            if (payload.kind === 'item') {
              const { item } = payload;
              return [
                {
                  id: 'insert-media',
                  label: 'Insert at playhead',
                  shortcut: 'I',
                  icon: <PlusIcon size={16} />,
                  disabled: !onInsertMedia || item.status !== 'ready',
                  onSelect: () => onInsertMedia?.(item.id),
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
                  label: 'Import media…',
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
                  description="Media appears here once a project is open."
                />
              ) : allMedia.length === 0 ? (
                <EmptyState
                  title="No media yet"
                  description="Import the episode, voiceover, music or pictures you want to use."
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
                            title="Drag to the timeline, or select and press I to add it."
                            onPointerDown={(event) => {
                              if (item.status === 'ready') {
                                onMediaPointerDown?.(item.id, event);
                              }
                            }}
                            onDragStart={(event) => event.preventDefault()}
                            onClick={(event) =>
                              onSelectMedia(item.id, getSelectionMode(event), orderedIds)
                            }
                          >
                            <div className={thumbClasses} aria-hidden="true">
                              <MediaThumb item={item} />
                              {viewMode === 'grid' && item.status === 'ready' ? (
                                <span className="kator-num kator-media-thumb__duration">
                                  <KindBadgeIcon size={12} />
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
                                  <span className="kator-num kator-media-card__duration">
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
                          {onInsertMedia && item.status === 'ready' ? (
                            <IconButton
                              size="sm"
                              variant="ghost"
                              className="kator-media-card__insert"
                              aria-label={`Insert ${item.name} at playhead`}
                              title="Add to timeline (I)"
                              data-agent-confirm={`Adds ${item.name} to the timeline at the playhead`}
                              onClick={() => onInsertMedia(item.id)}
                            >
                              <PlusIcon size={12} />
                            </IconButton>
                          ) : null}
                        </div>
                      </ContextMenuTrigger>
                    );
                  })}
                </div>
              )}
            </div>
          </ContextMenuTrigger>
        </ContextMenuGroup>
      </div>
    </aside>
  );
});
