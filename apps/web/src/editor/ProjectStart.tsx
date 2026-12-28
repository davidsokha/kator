import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
} from 'react';
import { segmentKhmerGraphemes } from '@kator/core';
import type { LibraryProject, LibraryResponse, ProjectCover } from '../agent-client.js';
import { invokeDesktop, isDesktopShell, onNativeDrag, onNativeDrop } from '../desktop-native.js';
import { useI18n, type MessageKey } from '../i18n/index.js';
import {
  CaptionsIcon,
  CaretUpIcon,
  ChevronDownIcon,
  FilmIcon,
  LayoutGridIcon,
  ListIcon,
  MicrophoneIcon,
  NewChatIcon,
  PlusIcon,
} from '../ui/icons.js';
import {
  Button,
  Chip,
  DropdownMenu,
  EmptyState,
  InlineError,
  Modal,
  Notice,
  Segmented,
} from '../ui/primitives.js';
import type { EditMode } from './auto-edit.js';
import { FileBrowser, type ListFolder } from './FileBrowser.js';
import { formatLength } from './clock.js';
import {
  ProjectMenu,
  ProjectQuestionDialog,
  errorText,
  showProjectFolder,
  type ProjectQuestion,
} from './ProjectMenu.js';
import { StartHeroVisual } from './StartHeroVisual.js';
import {
  UPLOAD_ACCEPT,
  isImportableName,
  type InitialMedia,
  type StartTaskTarget,
} from './media-files.js';
import {
  EMPTY_MENU_SHAPES,
  PROJECT_SHAPES,
  nearestShape,
  type ProjectShape,
} from './project-shapes.js';

export interface ProjectStartProps {
  readonly library: LibraryResponse | null;
  /** Typed in the title bar; narrows the projects by name or folder. */
  readonly search?: string | undefined;
  /** Active AI edit mode, so the AI task description stays accurate. */
  readonly editMode?: EditMode | undefined;
  readonly listFolder: ListFolder;
  /** Loads the picture of a recent project; without it, cards show an icon. */
  readonly loadCover?: ((path: string) => Promise<ProjectCover>) | undefined;
  readonly onCreate: (input: {
    readonly name: string;
    readonly width: number;
    readonly height: number;
  }) => Promise<void>;
  /** Creates a project, then imports the chosen media into it. */
  readonly onCreateWithMedia: (
    input: { readonly name: string; readonly width: number; readonly height: number },
    media: InitialMedia,
  ) => Promise<void>;
  readonly onOpen: (path: string) => Promise<void>;
  /** Changing listed projects; without these, projects have no menu. */
  readonly onRename?: ((path: string, name: string) => Promise<void>) | undefined;
  readonly onDuplicate?: ((path: string, name: string) => Promise<void>) | undefined;
  /** Takes a project off the list; its files stay. */
  readonly onRemove?: ((path: string) => Promise<void>) | undefined;
}

/** The server's limit, in code points. */
const MAX_NAME = 80;

/** Cuts a name between whole characters when it is longer than `max` code points. */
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

const projectNameFrom = (fileName: string) => shorten(fileName.replace(/\.[^/.]+$/, ''), MAX_NAME);

const folderName = (path: string) => path.split(/[\\/]/).pop() ?? path;

const COLUMNS = [
  { id: 'name', labelKey: 'start.column.name' },
  { id: 'shape', labelKey: 'start.column.shape' },
  { id: 'length', labelKey: 'start.column.length' },
  { id: 'opened', labelKey: 'start.column.opened' },
] as const satisfies readonly { readonly id: string; readonly labelKey: MessageKey }[];
type SortKey = (typeof COLUMNS)[number]['id'];

interface HomePreferences {
  readonly view: 'grid' | 'list';
  readonly sort: SortKey;
  readonly descending: boolean;
}

const PREFERENCES_KEY = 'kator.home.projects.v1';
/** Newest first by date; every other column starts from the low end. */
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
    view: saved.view === 'list' ? 'list' : 'grid',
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
    // The open project leads in every order.
    if (a.path === openPath || b.path === openPath) return a.path === openPath ? -1 : 1;
    const direction = descending ? -1 : 1;
    if (sort === 'name') return direction * byName.compare(a.name, b.name);
    const [left, right] = [number(a), number(b)];
    // Projects that could not be read go last either way.
    if (left === undefined || right === undefined) {
      return Number(left === undefined) - Number(right === undefined);
    }
    return direction * (left - right);
  });
}

/** The first picture of a project, in the project's shape. Decorative: the project has a name. */
function RecentCover({
  project,
  covers,
  loadCover,
}: {
  readonly project: LibraryProject;
  /** Pictures loaded since the page opened, so the other view shows them at once. */
  readonly covers: Map<string, ProjectCover>;
  readonly loadCover: ProjectStartProps['loadCover'];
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
      () => {
        // The icon stays; the project itself can still be opened.
      },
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

/** Aimed length of a dash with its gap, and the part of it that is drawn. */
const DASH_PERIOD = 24;
const DASH = 14 / 24;

/**
 * The dashed edge of the drop area. Each side, from the middle of one corner to the next, holds a
 * whole number of dashes, so every corner is the same solid curve at any size. CSS cannot do that.
 */
function DropDashes() {
  const ref = useRef<SVGSVGElement>(null);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    // Fractions count: a rounded size would clip the far edges.
    const measure = () => {
      const box = svg.getBoundingClientRect();
      setSize({ width: box.width, height: box.height });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);

  const radius = 8;
  const inset = 1.5;
  const bendTo = (point: string) => `A${radius} ${radius} 0 0 1 ${point}`;
  const bend = radius * (1 - Math.SQRT1_2);
  const [left, top, right, bottom] = [inset, inset, width - inset, height - inset];
  const arc = (x: number, y: number) => bendTo(`${x} ${y}`);
  const corners = {
    topLeft: `${left + bend} ${top + bend}`,
    topRight: `${right - bend} ${top + bend}`,
    bottomRight: `${right - bend} ${bottom - bend}`,
    bottomLeft: `${left + bend} ${bottom - bend}`,
  };
  const across = width - 2 * (inset + radius) + (Math.PI * radius) / 2;
  const down = height - 2 * (inset + radius) + (Math.PI * radius) / 2;
  const sides = [
    [
      across,
      `M${corners.topLeft}${arc(left + radius, top)}H${right - radius}${bendTo(corners.topRight)}`,
    ],
    [
      down,
      `M${corners.topRight}${arc(right, top + radius)}V${bottom - radius}${bendTo(corners.bottomRight)}`,
    ],
    [
      across,
      `M${corners.bottomRight}${arc(right - radius, bottom)}H${left + radius}${bendTo(corners.bottomLeft)}`,
    ],
    [
      down,
      `M${corners.bottomLeft}${arc(left, bottom - radius)}V${top + radius}${bendTo(corners.topLeft)}`,
    ],
  ] as const;
  const bends = [
    `M${left} ${top + radius}${arc(left + radius, top)}`,
    `M${right - radius} ${top}${arc(right, top + radius)}`,
    `M${right} ${bottom - radius}${arc(right - radius, bottom)}`,
    `M${left + radius} ${bottom}${arc(left, bottom - radius)}`,
  ].join('');
  return (
    <svg ref={ref} className="kator-start__dashes" aria-hidden="true">
      {width > 0 && height > 0 ? (
        <>
          {sides.map(([length, d], side) => (
            <path
              key={side}
              d={d}
              // Counted in dashes, with half a dash at either end.
              pathLength={Math.max(1, Math.round(length / DASH_PERIOD))}
              strokeDasharray={`${DASH} ${1 - DASH}`}
              strokeDashoffset={DASH / 2}
            />
          ))}
          {/* Covers the hairline where two half dashes meet. */}
          <path d={bends} />
        </>
      ) : null}
    </svg>
  );
}

/** Small proportional frame icon for each blank shape in the "Start empty" menu. */
function ShapeGlyph({ shape }: { readonly shape: ProjectShape }) {
  const max = 14;
  const width = shape.width >= shape.height ? max : Math.round((max * shape.width) / shape.height);
  const height = shape.height >= shape.width ? max : Math.round((max * shape.height) / shape.width);
  return (
    <span className="kator-start__shape-glyph" aria-hidden="true">
      <span style={{ width: `${String(width)}px`, height: `${String(height)}px` }} />
    </span>
  );
}

/** The home screen: start a project from media, a task or a blank shape, or open a recent one. */
export function ProjectStart({
  library,
  search = '',
  editMode,
  listFolder,
  loadCover,
  onCreate,
  onCreateWithMedia,
  onOpen,
  onRename,
  onDuplicate,
  onRemove,
}: ProjectStartProps) {
  const { t, formatDay } = useI18n();
  const [preferences, setPreferences] = useState(readPreferences);
  const [dropActive, setDropActive] = useState(false);
  const [covers] = useState(() => new Map<string, ProjectCover>());
  const [creating, setCreating] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [asking, setAsking] = useState<{
    readonly question: ProjectQuestion;
    readonly project: LibraryProject;
  } | null>(null);
  const [copied, setCopied] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingTargetRef = useRef<StartTaskTarget | undefined>(undefined);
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

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
      setCreating(null);
    }
  }

  async function createFromMedia(media: InitialMedia) {
    const names =
      media.kind === 'files' ? media.files.map((file) => file.name) : media.paths.map(folderName);
    const first = names.find(isImportableName);
    if (!first) {
      if (names.length > 0) throw new Error(t('start.unsupportedMedia'));
      return;
    }
    const name = projectNameFrom(first) || t('start.defaultProjectName');
    setCreating(first);
    // A placeholder: placing the first picture gives the project its shape.
    const { width, height } = PROJECT_SHAPES[0];
    await onCreateWithMedia({ name, width, height }, media);
  }

  function dropMedia(media: InitialMedia) {
    if (!busy) void run(() => createFromMedia(media));
  }

  const handleNativeDrop = useEffectEvent((paths: readonly string[]) =>
    dropMedia({ kind: 'paths', paths }),
  );
  const handleDropRefused = useEffectEvent(() => setError(t('shell.dropFailed')));
  useEffect(
    () =>
      onNativeDrop(
        (paths) => handleNativeDrop(paths),
        () => handleDropRefused(),
      ),
    [],
  );
  useEffect(() => onNativeDrag(setDropActive), []);

  /** Desktop picks real paths; a browser page only ever gets file contents. */
  function chooseMedia(targetPanel?: StartTaskTarget) {
    if (!isDesktopShell()) {
      pendingTargetRef.current = targetPanel;
      fileInputRef.current?.click();
      return;
    }
    void run(async () => {
      const paths = await invokeDesktop<string[]>('pick_media_files', {
        title: t('native.pickMediaTitle'),
        filterName: t('native.pickMediaFilter'),
      });
      await createFromMedia({
        kind: 'paths',
        paths,
        ...(targetPanel ? { targetPanel } : {}),
      });
    });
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

  function handleDrag(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    // The home screen can sit over an open project, which must not take this drop.
    event.stopPropagation();
    if (!busy) setDropActive(true);
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    event.stopPropagation();
    setDropActive(false);
    dropMedia({ kind: 'files', files: [...event.dataTransfer.files] });
  }

  const recent = library?.projects ?? [];
  const isOpen = (item: LibraryProject) => item.path === library?.projectPath;
  const query = search.trim().toLowerCase();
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
  const shapeOf = ({ width, height }: LibraryProject) => {
    if (!width || !height) return null;
    const named = nearestShape(width, height);
    return Math.abs(named.width / named.height - width / height) < 0.01
      ? `${t(named.labelKey)} ${named.ratio}`
      : `${String(width)} × ${String(height)}`;
  };
  const createEmpty = (item: ProjectShape) =>
    void run(() => onCreate({ name: t(item.labelKey), width: item.width, height: item.height }));
  const openChip = (item: LibraryProject) =>
    isOpen(item) ? <Chip variant="subtle">{t('start.openNow')}</Chip> : null;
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
  const menuFor = (item: LibraryProject) =>
    onRename && onDuplicate && onRemove ? (
      <ProjectMenu
        project={item}
        isOpen={isOpen(item)}
        disabled={busy}
        onAsk={(question) => setAsking({ question, project: item })}
        onDuplicate={() => duplicate(item)}
        onShowFolder={(path) => void run(() => showProjectFolder(path))}
      />
    ) : null;
  const sortLabel = t(COLUMNS.find((column) => column.id === preferences.sort)!.labelKey);

  const compact = library === null || recent.length > 0;
  const aiDescKey: MessageKey =
    editMode && editMode !== 'propose' ? 'start.task.ai.descAuto' : 'start.task.ai.desc';
  const tasks = [
    {
      id: 'subtitles',
      target: 'transcript' as const,
      icon: <CaptionsIcon size={16} />,
      title: t('start.task.subtitles.title'),
      desc: t('start.task.subtitles.desc'),
      setup: t('start.task.subtitles.setup'),
    },
    {
      id: 'voiceover',
      target: 'voice' as const,
      icon: <MicrophoneIcon size={16} />,
      title: t('start.task.voiceover.title'),
      desc: t('start.task.voiceover.desc'),
      setup: t('start.task.voiceover.setup'),
    },
    {
      id: 'ai',
      target: 'agent' as const,
      icon: <NewChatIcon size={16} />,
      title: t('start.task.ai.title'),
      desc: t(aiDescKey),
      setup: t('start.task.ai.setup'),
    },
  ] as const;

  return (
    <div
      className="kator-start"
      onDragEnter={handleDrag}
      onDragOver={handleDrag}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropActive(false);
      }}
      onDrop={handleDrop}
    >
      <section
        className="kator-start__new"
        // With projects to return to, they get the room. Null means one is open but not listed yet.
        data-compact={compact || undefined}
        aria-label={t('start.newProject')}
      >
        <div className="kator-start__drop" data-active={dropActive || undefined}>
          <DropDashes />
          <div className="kator-start__drop-body">
            <h1 className="kator-start__title">{t('start.dropTitle')}</h1>
            <p className="kator-start__hint" role="status">
              {creating
                ? t('start.openingMedia', { name: creating })
                : dropActive
                  ? t('start.dropRelease')
                  : t('start.dropSubtitle')}
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept={UPLOAD_ACCEPT}
              multiple
              hidden
              onChange={(event) => {
                const files = [...(event.target.files ?? [])];
                const targetPanel = pendingTargetRef.current;
                pendingTargetRef.current = undefined;
                event.target.value = '';
                dropMedia({
                  kind: 'files',
                  files,
                  ...(targetPanel ? { targetPanel } : {}),
                });
              }}
            />
            <div className="kator-start__actions">
              <Button
                size="md"
                variant="primary"
                disabled={busy}
                data-agent-confirm="Creates a new project folder on disk from chosen files"
                onClick={() => chooseMedia()}
              >
                <PlusIcon size={16} />
                {t('start.chooseFiles')}
              </Button>
              <DropdownMenu
                variant="secondary"
                size="md"
                ariaLabel={t('start.startEmptyAria')}
                disabled={busy}
                triggerLabel={
                  <>
                    <span>{t('start.startEmpty')}</span>
                    <ChevronDownIcon size={12} />
                  </>
                }
                items={EMPTY_MENU_SHAPES.map((item) => ({
                  id: item.id,
                  label: t(item.menuLabelKey),
                  shortcut: item.ratio,
                  icon: <ShapeGlyph shape={item} />,
                  agentConfirm: 'Creates a new project folder on disk',
                  onSelect: () => createEmpty(item),
                }))}
              />
            </div>
          </div>
          <StartHeroVisual compact={compact} dragActive={dropActive} />
        </div>
      </section>

      <section
        className="kator-start__tasks"
        data-compact={compact || undefined}
        aria-label={t('start.tasksHeading')}
      >
        <div className="kator-start__tasks-head">
          <h2 className="kator-start__tasks-title">{t('start.tasksHeading')}</h2>
          <p className="kator-start__tasks-sub">{t('start.tasksHint')}</p>
        </div>
        <div className="kator-start__task-grid">
          {tasks.map((task) => (
            <button
              key={task.id}
              type="button"
              className="kator-start__task"
              disabled={busy}
              data-agent-confirm="Creates a new project folder on disk from chosen files"
              onClick={() => chooseMedia(task.target)}
            >
              <span className="kator-start__task-top">
                {task.icon}
                <span>{task.title}</span>
              </span>
              <span className="kator-start__task-desc">{task.desc}</span>
              <span className="kator-start__task-setup">{task.setup}</span>
            </button>
          ))}
        </div>
      </section>

      {error ? <InlineError>{error}</InlineError> : null}

      <section className="kator-start__recent" aria-label={t('start.recentProjectsAria')}>
        <div className="kator-start__recent-head">
          <h2 ref={headingRef} tabIndex={-1} className="kator-start__heading">
            {t('header.projectsTitle')}
          </h2>
          {recent.length > 0 ? (
            <>
              {preferences.view === 'grid' ? (
                <DropdownMenu
                  ariaLabel={t('start.sortAria', { column: sortLabel })}
                  align="end"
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
                        descending: startsDescending(column.id),
                      }),
                  }))}
                />
              ) : null}
              <Segmented
                ariaLabel={t('start.viewAria')}
                fit="content"
                value={preferences.view}
                options={[
                  {
                    value: 'grid',
                    label: '',
                    ariaLabel: t('start.cardView'),
                    title: t('start.cardView'),
                    icon: <LayoutGridIcon size={16} />,
                  },
                  {
                    value: 'list',
                    label: '',
                    ariaLabel: t('start.listView'),
                    title: t('start.listView'),
                    icon: <ListIcon size={16} />,
                  },
                ]}
                onChange={(view) => updatePreferences({ view })}
              />
            </>
          ) : null}
          <Button size="sm" variant="ghost" disabled={busy} onClick={openOther}>
            {t('start.openOther')}
          </Button>
        </div>

        <p className="kator-sr-only" role="status">
          {copied ? t('start.duplicated', { name: copied }) : ''}
        </p>
        {library?.recentDamaged ? <Notice tone="warning">{t('start.recentDamaged')}</Notice> : null}

        <div className="kator-start__recent-body">
          {recent.length === 0 ? (
            <EmptyState title={t('start.recentEmpty')} />
          ) : shown.length === 0 ? (
            <EmptyState title={t('start.noMatchingProjects')} />
          ) : preferences.view === 'grid' ? (
            <ul className="kator-start__list">
              {shown.map((item) => (
                <li key={item.path}>
                  <button
                    type="button"
                    className="kator-start__project"
                    disabled={busy || !item.available}
                    title={item.path}
                    onClick={() => open(item)}
                  >
                    <RecentCover project={item} covers={covers} loadCover={loadCover} />
                    <span className="kator-start__title-row">
                      <span className="kator-start__name">{item.name}</span>
                      {openChip(item)}
                    </span>
                    {sharesName(item) ? (
                      <span className="kator-start__detail">{folderName(item.path)}</span>
                    ) : null}
                    <span className="kator-start__detail kator-num">
                      {[lengthOf(item), openedOf(item)].filter(Boolean).join(' · ')}
                    </span>
                  </button>
                  {menuFor(item)}
                </li>
              ))}
            </ul>
          ) : (
            <table className="kator-start__table">
              <thead>
                <tr>
                  {COLUMNS.map((column) => {
                    const current = column.id === preferences.sort;
                    return (
                      <th
                        key={column.id}
                        scope="col"
                        aria-sort={
                          current
                            ? preferences.descending
                              ? 'descending'
                              : 'ascending'
                            : undefined
                        }
                      >
                        <button
                          type="button"
                          onClick={() =>
                            updatePreferences({
                              sort: column.id,
                              descending: current
                                ? !preferences.descending
                                : startsDescending(column.id),
                            })
                          }
                        >
                          {t(column.labelKey)}
                          {current ? (
                            preferences.descending ? (
                              <ChevronDownIcon size={12} />
                            ) : (
                              <CaretUpIcon size={12} />
                            )
                          ) : null}
                        </button>
                      </th>
                    );
                  })}
                  <th scope="col">
                    <span className="kator-sr-only">{t('start.menuColumn')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((item) => (
                  <tr key={item.path}>
                    <th scope="row">
                      <button
                        type="button"
                        className="kator-start__row"
                        disabled={busy || !item.available}
                        title={item.path}
                        onClick={() => open(item)}
                      >
                        <RecentCover project={item} covers={covers} loadCover={loadCover} />
                        <span className="kator-start__name">{item.name}</span>
                        {openChip(item)}
                        {sharesName(item) ? (
                          <span className="kator-start__detail">{folderName(item.path)}</span>
                        ) : null}
                      </button>
                    </th>
                    <td>{shapeOf(item)}</td>
                    <td className="kator-num">{lengthOf(item)}</td>
                    <td>{openedOf(item)}</td>
                    <td>{menuFor(item)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {asking ? (
        <ProjectQuestionDialog
          question={asking.question}
          project={asking.project}
          onRename={async (name) => onRename?.(asking.project.path, name)}
          onRemove={async () => {
            await onRemove?.(asking.project.path);
            // Its menu button, which would get the focus back, is gone.
            window.setTimeout(() => headingRef.current?.focus());
          }}
          onClose={() => setAsking(null)}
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
    </div>
  );
}
