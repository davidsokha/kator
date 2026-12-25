import { useEffect, useEffectEvent, useRef, useState, type DragEvent, type FormEvent } from 'react';
import type { LibraryProject, LibraryResponse, ProjectCover } from '../agent-client.js';
import { invokeDesktop, isDesktopShell, onNativeDrop } from '../desktop-native.js';
import { useI18n } from '../i18n/index.js';
import { FilmIcon, FolderOpenIcon, PlusIcon } from '../ui/icons.js';
import { Button, InlineError, Input, Modal, Notice, SearchField } from '../ui/primitives.js';
import { FileBrowser, type ListFolder } from './FileBrowser.js';
import { UPLOAD_ACCEPT, isImportableName, type InitialMedia } from './media-files.js';

const FORMATS = [
  { id: 'reel', labelKey: 'start.format.reel', detail: '9:16', width: 1080, height: 1920 },
  { id: 'portrait', labelKey: 'start.format.portrait', detail: '4:5', width: 1080, height: 1350 },
  { id: 'square', labelKey: 'start.format.square', detail: '1:1', width: 1080, height: 1080 },
  { id: 'wide', labelKey: 'start.format.wide', detail: '16:9', width: 1920, height: 1080 },
] as const;

const TEMPLATES = [
  {
    id: 'quick-reel',
    labelKey: 'start.template.quickReel',
    ratio: '9:16',
    width: 1080,
    height: 1920,
    kind: 'reel',
  },
  {
    id: 'vlog-cut',
    labelKey: 'start.template.vlogCut',
    ratio: '16:9',
    width: 1920,
    height: 1080,
    kind: 'wave',
  },
  {
    id: 'square-ad',
    labelKey: 'start.template.squareAd',
    ratio: '1:1',
    width: 1080,
    height: 1080,
    kind: 'square',
  },
] as const;

export interface ProjectStartProps {
  readonly library: LibraryResponse | null;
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
}

/** The first picture of a project. Decorative: the card has its name. */
function RecentCover({
  project,
  loadCover,
}: {
  readonly project: LibraryProject;
  readonly loadCover: ProjectStartProps['loadCover'];
}) {
  const [cover, setCover] = useState<ProjectCover | null>(null);
  const load = useEffectEvent((path: string) => loadCover?.(path));
  const { path, available } = project;
  useEffect(() => {
    if (!available) return;
    let current = true;
    load(path)?.then(
      (loaded) => {
        if (current) setCover(loaded);
      },
      () => {
        // The icon stays; the project itself can still be opened.
      },
    );
    return () => {
      current = false;
    };
  }, [path, available]);

  return (
    <span className="kator-start__cover" aria-hidden="true">
      {cover?.image ? (
        <img className="kator-start__cover-image" src={cover.image} alt="" draggable={false} />
      ) : (
        <FilmIcon size={24} />
      )}
    </span>
  );
}

const folderName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** Creates a project or opens one: shown before any project is open, and from the project menu. */
export function ProjectStart({
  library,
  listFolder,
  loadCover,
  onCreate,
  onCreateWithMedia,
  onOpen,
}: ProjectStartProps) {
  const { t, formatDateTime } = useI18n();
  const [name, setName] = useState(() => t('start.defaultProjectName'));
  const [format, setFormat] = useState<(typeof FORMATS)[number]['id']>('reel');
  const [search, setSearch] = useState('');
  const [dropActive, setDropActive] = useState(false);
  const [droppingName, setDroppingName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function openedLabel(iso: string): string {
    return formatDateTime(iso, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : String(err));
    } finally {
      setBusy(false);
      setDroppingName(null);
    }
  }

  function create(event: FormEvent) {
    event.preventDefault();
    const chosen = FORMATS.find((item) => item.id === format)!;
    void run(() => onCreate({ name: name.trim(), width: chosen.width, height: chosen.height }));
  }

  function createFromMedia(media: InitialMedia) {
    if (busy) return;
    const names =
      media.kind === 'files'
        ? media.files.map((file) => file.name)
        : media.paths.map((item) => item.split(/[\\/]/).pop() ?? item);
    const first = names.find(isImportableName);
    if (!first) {
      if (names.length > 0) setError(t('start.unsupportedMedia'));
      return;
    }
    const cleanName = first.replace(/\.[^/.]+$/, '').trim() || t('start.defaultProjectName');
    const chosen = FORMATS.find((item) => item.id === format)!;
    setDroppingName(first);
    void run(() =>
      onCreateWithMedia({ name: cleanName, width: chosen.width, height: chosen.height }, media),
    );
  }

  const handleNativeDrop = useEffectEvent((paths: readonly string[]) =>
    createFromMedia({ kind: 'paths', paths }),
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

  /** Desktop picks real paths; a browser page only ever gets file contents. */
  function browseMedia() {
    if (busy) return;
    if (!isDesktopShell()) {
      fileInputRef.current?.click();
      return;
    }
    void run(async () => {
      const paths = await invokeDesktop<string[]>('pick_media_files', {
        title: t('native.pickMediaTitle'),
        filterName: t('native.pickMediaFilter'),
      });
      const first = paths[0]?.split(/[\\/]/).pop();
      if (!first) return;
      const chosen = FORMATS.find((item) => item.id === format)!;
      await onCreateWithMedia(
        {
          name: first.replace(/\.[^/.]+$/, '').trim() || t('start.defaultProjectName'),
          width: chosen.width,
          height: chosen.height,
        },
        { kind: 'paths', paths },
      );
    });
  }

  function handleDrag(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    // The project list can sit over an open project, which must not take this drop.
    event.stopPropagation();
    if (!busy) setDropActive(true);
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    event.stopPropagation();
    setDropActive(false);
    createFromMedia({ kind: 'files', files: [...event.dataTransfer.files] });
  }

  function chooseNativeProject() {
    void run(async () => {
      const path = await invokeDesktop<string | null>('pick_project_folder', {
        title: t('native.pickProjectTitle'),
      });
      if (path) await onOpen(path);
    });
  }

  const recent = library?.projects.filter((item) => item.path !== library.projectPath) ?? [];
  const isFtux = recent.length === 0;
  const query = search.trim().toLowerCase();
  const filteredRecent = query
    ? recent.filter(
        (item) =>
          item.name.toLowerCase().includes(query) || item.path.toLowerCase().includes(query),
      )
    : recent;
  const sameName = (name: string) => recent.filter((item) => item.name === name).length > 1;
  const desktopAvailable = isDesktopShell();

  return (
    <div
      className={['kator-start-shell', dropActive ? 'kator-start-shell--drop' : '']
        .filter(Boolean)
        .join(' ')}
      onDragEnter={handleDrag}
      onDragOver={handleDrag}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropActive(false);
      }}
      onDrop={handleDrop}
    >
      {isFtux ? (
        <section
          className={['kator-start__dropzone', dropActive ? 'kator-start__dropzone--active' : '']
            .filter(Boolean)
            .join(' ')}
          onClick={browseMedia}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept={UPLOAD_ACCEPT}
            multiple
            hidden
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              event.target.value = '';
              createFromMedia({ kind: 'files', files });
            }}
          />
          <div className="kator-start__dropzone-lead">
            <span className="kator-start__dropzone-icon" aria-hidden="true">
              <PlusIcon size={18} />
            </span>
            <span className="kator-start__dropzone-label">
              {droppingName
                ? t('start.openingMedia', { name: droppingName })
                : t('start.dropMedia')}
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation();
              browseMedia();
            }}
          >
            <FolderOpenIcon size={14} />
            <span>{t('start.browseMedia')}</span>
          </Button>
        </section>
      ) : null}

      <div className="kator-start">
        <form className="kator-start__new" onSubmit={create}>
          <h2 className="kator-start__heading">{t('start.newProject')}</h2>
          <label className="kator-start__field">
            <span className="kator-section-label">{t('start.name')}</span>
            <Input
              ariaLabel={t('start.projectNameAria')}
              size="md"
              placeholder={t('start.projectNamePlaceholder')}
              value={name}
              disabled={busy}
              onValueChange={setName}
            />
          </label>
          <fieldset className="kator-start__formats" disabled={busy}>
            <legend className="kator-section-label">{t('start.format')}</legend>
            {FORMATS.map((item) => (
              <label key={item.id} className="kator-start__format">
                <input
                  type="radio"
                  name="kator-project-format"
                  value={item.id}
                  checked={format === item.id}
                  onChange={() => setFormat(item.id)}
                />
                <span
                  className="kator-start__shape"
                  style={{ aspectRatio: `${String(item.width)} / ${String(item.height)}` }}
                  aria-hidden="true"
                />
                <span>{t(item.labelKey)}</span>
                <span className="kator-num kator-muted">{item.detail}</span>
              </label>
            ))}
          </fieldset>
          <Button
            type="submit"
            size="md"
            variant="primary"
            disabled={busy || !name.trim()}
            data-agent-confirm="Creates a new project folder on disk"
          >
            {t('start.createProject')}
          </Button>
          {library ? (
            <p className="kator-muted kator-start__where">
              {t('start.savedIn', { dir: library.projectsDir })}
            </p>
          ) : null}
          {error ? <InlineError>{error}</InlineError> : null}
        </form>

        <section
          className="kator-start__recent"
          aria-label={isFtux ? t('start.templates') : t('start.recentProjectsAria')}
        >
          <div className="kator-start__recent-head">
            <h2 className="kator-start__heading">
              {isFtux ? t('start.templates') : t('start.recent')}
            </h2>
            <div className="kator-start__recent-actions">
              {!isFtux ? (
                <SearchField
                  size="sm"
                  className="kator-start__search"
                  ariaLabel={t('start.searchRecentAria')}
                  placeholder={t('start.searchRecentPlaceholder')}
                  value={search}
                  onValueChange={setSearch}
                />
              ) : null}
              {desktopAvailable ? (
                <Button size="sm" variant="secondary" disabled={busy} onClick={chooseNativeProject}>
                  <FolderOpenIcon size={14} />
                  <span>{t('start.chooseFolder')}</span>
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => setBrowsing(true)}
              >
                <FolderOpenIcon size={14} />
                <span>{t('start.openFolder')}</span>
              </Button>
            </div>
          </div>

          {library?.recentDamaged ? (
            <Notice tone="warning">{t('start.recentDamaged')}</Notice>
          ) : null}

          {isFtux ? (
            <div className="kator-start__templates">
              {TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  className="kator-start__template"
                  disabled={busy}
                  data-agent-confirm="Creates a new project folder on disk"
                  onClick={() =>
                    void run(() =>
                      onCreate({
                        name: t(tpl.labelKey),
                        width: tpl.width,
                        height: tpl.height,
                      }),
                    )
                  }
                >
                  <span
                    className="kator-start__template-preview"
                    data-kind={tpl.kind}
                    aria-hidden="true"
                  >
                    {tpl.kind === 'wave' ? (
                      <span className="kator-start__template-bars">
                        <span />
                        <span />
                        <span />
                        <span />
                        <span />
                      </span>
                    ) : (
                      <span className="kator-start__template-frame">
                        <span className="kator-start__template-line" />
                        <span className="kator-start__template-line kator-start__template-line--accent" />
                      </span>
                    )}
                    <span className="kator-start__template-playhead" />
                  </span>
                  <span className="kator-start__template-meta">
                    <span className="kator-start__template-title">{t(tpl.labelKey)}</span>
                    <span className="kator-start__template-ratio kator-num">{tpl.ratio}</span>
                  </span>
                </button>
              ))}
            </div>
          ) : filteredRecent.length === 0 ? (
            <div className="kator-start__empty">
              <p className="kator-muted">{t('start.noMatchingProjects')}</p>
            </div>
          ) : (
            <ul className="kator-start__list">
              {filteredRecent.map((item) => (
                <li key={item.path}>
                  <button
                    type="button"
                    className="kator-start__project"
                    disabled={busy || !item.available}
                    title={item.path}
                    onClick={() => void run(() => onOpen(item.path))}
                  >
                    <RecentCover project={item} loadCover={loadCover} />
                    <span className="kator-start__project-info">
                      <span className="kator-start__project-name">{item.name}</span>
                      {sameName(item.name) ? (
                        <span className="kator-start__project-path kator-muted">
                          {folderName(item.path)}
                        </span>
                      ) : null}
                      <span className="kator-start__project-date kator-muted">
                        {item.available ? openedLabel(item.openedAt) : t('start.folderNotFound')}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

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
