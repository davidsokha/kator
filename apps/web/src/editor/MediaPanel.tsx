import type { MouseEvent } from 'react';
import {
  EmptyState,
  IconButton,
  PanelHeader,
  StatusBadge,
  ToggleButton,
} from '../ui/primitives.js';
import type {
  MediaItemView,
  MediaViewMode,
  SelectionMode,
  WorkspaceProjectView,
} from './workspace-store.js';

export interface MediaPanelProps {
  readonly project: WorkspaceProjectView | null;
  readonly width: number;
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
  readonly onCollapse: () => void;
}

function getSelectionMode(event: MouseEvent<HTMLButtonElement>): SelectionMode {
  if (event.shiftKey) return 'range';
  if (event.ctrlKey || event.metaKey) return 'toggle';
  return 'replace';
}

function filterMedia(media: readonly MediaItemView[], query: string): readonly MediaItemView[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return media;
  return media.filter(
    (item) =>
      item.name.toLowerCase().includes(normalized) || item.kind.toLowerCase().includes(normalized),
  );
}

/** Left-docked project media bin supporting search, grid/list layout, and multi-select. */
export function MediaPanel({
  project,
  width,
  searchQuery,
  viewMode,
  selectedIds,
  onSearchChange,
  onViewModeChange,
  onSelectMedia,
  onCollapse,
}: MediaPanelProps) {
  const allMedia = project?.media ?? [];
  const filtered = filterMedia(allMedia, searchQuery);
  const orderedIds = filtered.map((item) => item.id);

  return (
    <aside
      className="kator-side-panel kator-side-panel--left"
      style={{ width: `${width}px` }}
      aria-label="Media panel"
    >
      <PanelHeader
        title="Media"
        subtitle={project ? `${allMedia.length}` : '0'}
        actions={
          <>
            <ToggleButton
              pressed={viewMode === 'grid'}
              aria-label="Grid view"
              title="Display media items as grid"
              onClick={() => onViewModeChange('grid')}
            >
              Grid
            </ToggleButton>
            <ToggleButton
              pressed={viewMode === 'list'}
              aria-label="List view"
              title="Display media items as list"
              onClick={() => onViewModeChange('list')}
            >
              List
            </ToggleButton>
            <IconButton
              aria-label="Collapse media panel"
              title="Collapse media panel ([)"
              onClick={onCollapse}
            >
              &lsaquo;
            </IconButton>
          </>
        }
      />

      <div
        className="kator-panel-body"
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            onSelectMedia(undefined, 'clear', orderedIds);
          }
        }}
      >
        <div className="kator-media-controls">
          <input
            type="search"
            className="kator-input kator-media-controls__search"
            aria-label="Search media"
            placeholder="Search media..."
            value={searchQuery}
            disabled={!project}
            onChange={(event) => onSearchChange(event.target.value)}
          />
        </div>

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
            description={`No media items match "${searchQuery}".`}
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
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className="kator-media-card"
                  onClick={(event) => onSelectMedia(item.id, getSelectionMode(event), orderedIds)}
                >
                  <span className="kator-media-card__name">{item.name}</span>
                  <span className="kator-media-card__meta">
                    <span>{item.kind.toUpperCase()}</span>
                    <span className="kator-mono">{item.durationSeconds.toFixed(2)}s</span>
                    {item.status !== 'ready' ? (
                      <StatusBadge
                        tone="danger"
                        label={item.status === 'missing' ? 'Missing' : 'Unreadable'}
                      />
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
