import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { segmentKhmerGraphemes } from '@kator/core';
import type { LibraryProject, LibraryResponse, ProjectCover } from '../agent-client.js';
import { invokeDesktop, isDesktopShell } from '../desktop-native.js';
import { useI18n, type MessageKey } from '../i18n/index.js';
import { CheckIcon, ChevronDownIcon, FilmIcon, FolderOpenIcon, TerminalIcon } from '../ui/icons.js';
import {
  Button,
  ContextMenuGroup,
  ContextMenuTrigger,
  DropdownMenu,
  EmptyState,
  Modal,
  Notice,
  SearchField,
} from '../ui/primitives.js';
import { FileBrowser, type ListFolder } from './FileBrowser.js';
import { formatLength } from './clock.js';
import {
  ProjectQuestionDialog,
  errorText,
  projectMenuItems,
  showProjectFolder,
  type ProjectQuestion,
} from './ProjectMenu.js';

const MAX_NAME = 80;

function shorten(text: string, max: number): string {
  let name = '';
  let length = 0;
  for (const part of segmentKhmerGraphemes(text.trim())) {
    length += [...part].length;
    if (length > max) break;
    name += part;
  }
  return name.trim();
}

const folderName = (path: string) => path.split(/[\\/]/).pop() ?? path;

const COLUMNS = [
  { id: 'name', labelKey: 'start.column.name' },
  { id: 'shape', labelKey: 'start.column.shape' },
  { id: 'length', labelKey: 'start.column.length' },
  { id: 'opened', labelKey: 'start.column.opened' },
] as const satisfies readonly { readonly id: string; readonly labelKey: MessageKey }[];
type SortKey = (typeof COLUMNS)[number]['id'];

interface HomePreferences {
  readonly sort: SortKey;
  readonly descending: boolean;
}

const PREFERENCES_KEY = 'kator.home.projects.v1';
const startsDescending = (sort: SortKey) => sort === 'opened';

function readPreferences(): HomePreferences {
  let saved: Partial<Record<keyof HomePreferences, unknown>> = {};
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(PREFERENCES_KEY) ?? '{}');
    if (raw && typeof raw === 'object') saved = raw;
  } catch {
    // Unreadable or unavailable storage: the defaults apply.
  }
  const sort = COLUMNS.find((column) => column.id === saved.sort)?.id ?? 'opened';
  return {
    sort,
    descending: typeof saved.descending === 'boolean' ? saved.descending : startsDescending(sort),
  };
}

function sortProjects(
  projects: readonly LibraryProject[],
  { sort, descending }: HomePreferences,
  openPath: string | null | undefined,
): LibraryProject[] {
  const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const number = (item: LibraryProject): number | undefined =>
    sort === 'length'
      ? item.durationSeconds
      : sort === 'shape'
        ? item.width && item.height && item.width / item.height
        : Date.parse(item.openedAt);
  return [...projects].sort((a, b) => {
    if (a.path === openPath || b.path === openPath) return a.path === openPath ? -1 : 1;
    const direction = descending ? -1 : 1;
    if (sort === 'name') return direction * byName.compare(a.name, b.name);
    const [left, right] = [number(a), number(b)];
    if (left === undefined || right === undefined) {
      return Number(left === undefined) - Number(right === undefined);
    }
    return direction * (left - right);
  });
}

function RecentCover({
  project,
  covers,
  loadCover,
}: {
  readonly project: LibraryProject;
  readonly covers: Map<string, ProjectCover>;
  readonly loadCover: ProjectsSidebarProps['loadCover'];
}) {
  const kept = covers.get(project.path);
  const [cover, setCover] = useState<ProjectCover | null>(kept ?? null);
  const [fresh] = useState(!kept);
  const load = useEffectEvent((path: string) => loadCover?.(path));
  const { path, available, width = 16, height = 9 } = project;
  useEffect(() => {
    if (!available || covers.has(path)) return;
    let current = true;
    load(path)?.then(
      (loaded) => {
        covers.set(path, loaded);
        if (current) setCover(loaded);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [path, available, covers]);

  return (
    <span className="kator-start__cover" aria-hidden="true">
      {cover?.image ? (
        <img
          className="kator-start__cover-image"
          data-fresh={fresh || undefined}
          src={cover.image}
          alt=""
          decoding="sync"
          draggable={false}
        />
      ) : (
        <span
          className="kator-start__cover-blank"
          data-wide={width / height > 1.5 || undefined}
          style={{ aspectRatio: `${String(width)} / ${String(height)}` }}
        >
          <FilmIcon size={16} />
        </span>
      )}
    </span>
  );
}

export interface ProjectsSidebarProps {
  readonly library: LibraryResponse | null;
  readonly search?: string | undefined;
  readonly onSearchChange?: ((value: string) => void) | undefined;
  readonly listFolder: ListFolder;
  readonly loadCover?: ((path: string) => Promise<ProjectCover>) | undefined;
  readonly busy?: boolean | undefined;
  readonly onError?: ((message: string | null) => void) | undefined;
  readonly onOpen: (path: string) => Promise<void>;
  readonly onRename?: ((path: string, name: string) => Promise<void>) | undefined;
  readonly onDuplicate?: ((path: string, name: string) => Promise<void>) | undefined;
  readonly onRemove?: ((path: string) => Promise<void>) | undefined;
  readonly onDelete?: ((path: string) => Promise<void>) | undefined;
  /** Per-project agent turn status ('working' | 'done') for the sidebar indicator. */
  readonly agentStatusByPath?: Readonly<Record<string, 'working' | 'waiting' | 'done'>> | undefined;
  /** Active workspace panel ('agent' | 'media') when a project is open. */
  readonly activePanel?: 'agent' | 'media' | undefined;
  readonly onSelectPanel?: ((panel: 'agent' | 'media') => void) | undefined;
}

export function ProjectsSidebar({
  library,
  search,
  onSearchChange,
  listFolder,
  loadCover,
  busy: externalBusy = false,
  onError,
  onOpen,
  onRename,
  onDuplicate,
  onRemove,
  onDelete,
  agentStatusByPath,
  activePanel,
  onSelectPanel,
}: ProjectsSidebarProps) {
  const { t, formatDay } = useI18n();
  const [preferences, setPreferences] = useState(readPreferences);
  const [covers] = useState(() => new Map<string, ProjectCover>());
  const [localBusy, setLocalBusy] = useState(false);
  const busy = externalBusy || localBusy;
  const [browsing, setBrowsing] = useState(false);
  const [asking, setAsking] = useState<{
    readonly question: ProjectQuestion;
    readonly project: LibraryProject;
  } | null>(null);
  const [hovered, setHovered] = useState<{
    readonly project: LibraryProject;
    readonly top: number;
    readonly left: number;
  } | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const clearHover = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHovered(null);
  };
  useEffect(() => clearHover, []);
  const [copied, setCopied] = useState('');
  const [localSearch, setLocalSearch] = useState('');
  const searchValue = search ?? localSearch;
  const setSearchValue = onSearchChange ?? setLocalSearch;
  const rowsRef = useRef(new Map<string, HTMLButtonElement>());
  const headingRef = useRef<HTMLHeadingElement>(null);

  function updatePreferences(change: Partial<HomePreferences>) {
    const next = { ...preferences, ...change };
    setPreferences(next);
    try {
      window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify(next));
    } catch {
      // Storage can be unavailable; the choice still applies until the page closes.
    }
  }

  const [localError, setLocalError] = useState<string | null>(null);

  async function run(action: () => Promise<void>) {
    if (localBusy) return;
    setLocalBusy(true);
    setLocalError(null);
    onError?.(null);
    try {
      await action();
    } catch (err) {
      const message = errorText(err);
      if (onError) onError(message);
      else setLocalError(message);
    } finally {
      setLocalBusy(false);
    }
  }

  function openOther() {
    if (!isDesktopShell()) {
      setBrowsing(true);
      return;
    }
    void run(async () => {
      const path = await invokeDesktop<string | null>('pick_project_folder', {
        title: t('native.pickProjectTitle'),
      });
      if (path) await onOpen(path);
    });
  }

  const recent = library?.projects ?? [];
  const isOpen = (item: LibraryProject) => item.path === library?.projectPath;
  const query = searchValue.trim().toLowerCase();
  const shown = sortProjects(
    recent.filter(
      (item) => item.name.toLowerCase().includes(query) || item.path.toLowerCase().includes(query),
    ),
    preferences,
    library?.projectPath,
  );
  const sharesName = (item: LibraryProject) =>
    folderName(item.path) !== item.name &&
    recent.filter((other) => other.name === item.name).length > 1;
  const lengthOf = (item: LibraryProject) =>
    item.durationSeconds === undefined
      ? null
      : item.durationSeconds > 0
        ? formatLength(item.durationSeconds)
        : t('start.emptyProject');
  const openedOf = (item: LibraryProject) =>
    item.available ? formatDay(item.openedAt) : t('start.folderNotFound');
  const open = (item: LibraryProject) => void run(() => onOpen(item.path));

  function duplicate(item: LibraryProject) {
    const room = MAX_NAME - [...t('start.copyName', { name: '' })].length;
    const name = t('start.copyName', { name: shorten(item.name, room) });
    setCopied('');
    void run(async () => {
      await onDuplicate?.(item.path, name);
      setCopied(name);
    });
  }

  const menuActions = (item: LibraryProject) => ({
    canDelete: Boolean(onDelete),
    onAsk: (question: ProjectQuestion) => setAsking({ question, project: item }),
    onDuplicate: () => duplicate(item),
    onShowFolder: (path: string) => void run(() => showProjectFolder(path)),
  });
  const canManageProjects = Boolean(onRename && onDuplicate && onRemove);
  const sortLabel = t(COLUMNS.find((column) => column.id === preferences.sort)!.labelKey);

  return (
    <>
      <aside className="kator-start__sidebar" aria-label={t('start.recentProjectsAria')}>
        {onSelectPanel ? (
          <nav
            className="kator-start__sidebar-nav"
            role="tablist"
            aria-label={t('header.toggleSidebar')}
          >
            <button
              id="tab-agent"
              type="button"
              role="tab"
              className="kator-start__nav-item"
              data-active={activePanel === 'agent' || undefined}
              aria-selected={activePanel === 'agent'}
              onClick={() => onSelectPanel('agent')}
            >
              <TerminalIcon size={16} />
              <span>{t('shell.tab.agent')}</span>
            </button>
            <button
              id="tab-media"
              type="button"
              role="tab"
              className="kator-start__nav-item"
              data-active={activePanel === 'media' || undefined}
              aria-selected={activePanel === 'media'}
              onClick={() => onSelectPanel('media')}
            >
              <FilmIcon size={16} />
              <span>{t('shell.tab.media')}</span>
            </button>
          </nav>
        ) : null}

        {localError ? (
          <div className="kator-start__sidebar-error" role="alert">
            {localError}
          </div>
        ) : null}

        <div className="kator-start__recent-head">
          <h2 ref={headingRef} tabIndex={-1} className="kator-sr-only">
            {t('header.projectsTitle')}
          </h2>
          {recent.length > 0 ? (
            <>
              <SearchField
                className="kator-start__search"
                ariaLabel={t('start.searchRecentAria')}
                placeholder={t('start.searchProjects')}
                value={searchValue}
                onValueChange={setSearchValue}
              />
              <DropdownMenu
                ariaLabel={t('start.sortAria', { column: sortLabel })}
                align="end"
                size="sm"
                triggerLabel={
                  <>
                    <span>{sortLabel}</span>
                    <ChevronDownIcon size={12} />
                  </>
                }
                items={COLUMNS.map((column) => ({
                  id: column.id,
                  label: t(column.labelKey),
                  onSelect: () =>
                    updatePreferences({
                      sort: column.id,
                      descending:
                        column.id === preferences.sort
                          ? !preferences.descending
                          : startsDescending(column.id),
                    }),
                }))}
              />
            </>
          ) : (
            <span className="kator-start__heading">{t('header.projectsTitle')}</span>
          )}
        </div>

        <p className="kator-sr-only" role="status">
          {copied ? t('start.duplicated', { name: copied }) : ''}
        </p>
        {library?.recentDamaged ? <Notice tone="warning">{t('start.recentDamaged')}</Notice> : null}

        <div className="kator-start__recent-body" onScroll={clearHover}>
          {recent.length === 0 ? (
            <EmptyState title={t('start.recentEmpty')} />
          ) : shown.length === 0 ? (
            <EmptyState title={t('start.noMatchingProjects')} />
          ) : (
            <ContextMenuGroup<LibraryProject>
              items={(item) =>
                item && canManageProjects
                  ? projectMenuItems({
                      project: item,
                      isOpen: isOpen(item),
                      disabled: busy,
                      ...menuActions(item),
                      t,
                    })
                  : []
              }
            >
              <ul className="kator-start__list" onMouseLeave={clearHover}>
                {shown.map((item) => (
                  <ContextMenuTrigger key={item.path} payload={item}>
                    <li
                      data-open={isOpen(item) || undefined}
                      onContextMenu={clearHover}
                      onMouseEnter={(event) => {
                        const rect = event.currentTarget.getBoundingClientRect();
                        const sidebarRect = event.currentTarget
                          .closest('.kator-start__sidebar')
                          ?.getBoundingClientRect();
                        const next = {
                          project: item,
                          top: Math.min(rect.top, window.innerHeight - 260),
                          left: (sidebarRect?.right ?? rect.right) + 8,
                        };
                        if (hoverTimerRef.current !== null) {
                          window.clearTimeout(hoverTimerRef.current);
                        }
                        if (hovered) {
                          setHovered(next);
                        } else {
                          hoverTimerRef.current = window.setTimeout(() => {
                            hoverTimerRef.current = null;
                            setHovered(next);
                          }, 220);
                        }
                      }}
                    >
                      <button
                        type="button"
                        ref={(row) => {
                          if (row) rowsRef.current.set(item.path, row);
                          else rowsRef.current.delete(item.path);
                        }}
                        className="kator-start__project"
                        disabled={busy || !item.available}
                        title={item.path}
                        aria-current={isOpen(item) || undefined}
                        onClick={() => {
                          clearHover();
                          open(item);
                        }}
                      >
                        <RecentCover project={item} covers={covers} loadCover={loadCover} />
                        <span className="kator-start__project-info">
                          <span className="kator-start__title-row">
                            <span className="kator-start__name">{item.name}</span>
                            {agentStatusByPath?.[item.path] === 'working' ? (
                              <span className="kator-start__agent-status" data-status="working">
                                <span className="kator-start__spinner" aria-hidden="true" />
                                <span>{t('start.agentWorking')}</span>
                              </span>
                            ) : agentStatusByPath?.[item.path] === 'waiting' ? (
                              <span className="kator-start__agent-status" data-status="waiting">
                                {t('start.agentWaiting')}
                              </span>
                            ) : agentStatusByPath?.[item.path] === 'done' ? (
                              <span className="kator-start__agent-status" data-status="done">
                                <CheckIcon size={12} />
                                <span>{t('start.agentDone')}</span>
                              </span>
                            ) : null}
                          </span>
                          <span className="kator-start__meta-row">
                            <span className="kator-start__detail kator-num">
                              {[sharesName(item) ? folderName(item.path) : null, lengthOf(item)]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                            <span className="kator-start__time kator-num">{openedOf(item)}</span>
                          </span>
                        </span>
                      </button>
                    </li>
                  </ContextMenuTrigger>
                ))}
              </ul>
            </ContextMenuGroup>
          )}
        </div>

        <div className="kator-start__sidebar-footer">
          <Button
            size="sm"
            variant="ghost"
            className="kator-start__open-other"
            disabled={busy}
            onClick={openOther}
          >
            <FolderOpenIcon size={16} />
            <span>{t('start.openOther')}</span>
          </Button>
        </div>
      </aside>

      {hovered ? (
        <div
          className="kator-start__preview-card"
          style={{
            top: `${String(Math.max(12, hovered.top))}px`,
            left: `${String(hovered.left)}px`,
          }}
          aria-hidden="true"
        >
          <div className="kator-start__preview-cover">
            <RecentCover
              key={hovered.project.path}
              project={hovered.project}
              covers={covers}
              loadCover={loadCover}
            />
          </div>
          <div className="kator-start__preview-title">{hovered.project.name}</div>
          <div className="kator-start__preview-meta kator-num">
            {[
              hovered.project.width && hovered.project.height
                ? `${String(hovered.project.width)}×${String(hovered.project.height)}`
                : null,
              lengthOf(hovered.project),
              openedOf(hovered.project),
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
          <div className="kator-start__preview-path">{hovered.project.path}</div>
        </div>
      ) : null}

      {asking ? (
        <ProjectQuestionDialog
          question={asking.question}
          project={asking.project}
          onRename={async (name) => onRename?.(asking.project.path, name)}
          onRemove={async () => {
            await onRemove?.(asking.project.path);
            window.setTimeout(() => headingRef.current?.focus());
          }}
          onDelete={async () => {
            await onDelete?.(asking.project.path);
            window.setTimeout(() => headingRef.current?.focus());
          }}
          onClose={() => {
            setAsking(null);
            // The menu that asked is gone; a removed project has no row, and the heading is next.
            window.setTimeout(() => rowsRef.current.get(asking.project.path)?.focus());
          }}
        />
      ) : null}

      <Modal
        open={browsing}
        onClose={() => setBrowsing(false)}
        title={t('start.openProjectFolderTitle')}
        size="lg"
        className="kator-browser-dialog"
      >
        {browsing ? (
          <FileBrowser
            listFolder={listFolder}
            mode="project"
            disabled={busy}
            onOpenProject={(path) => {
              setBrowsing(false);
              void run(() => onOpen(path));
            }}
          />
        ) : null}
      </Modal>
    </>
  );
}
