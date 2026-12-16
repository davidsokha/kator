import { useState, type FormEvent } from 'react';
import type { LibraryResponse } from '../agent-client.js';
import { invokeDesktop, isDesktopShell } from '../desktop-native.js';
import { useI18n } from '../i18n/index.js';
import { FilmIcon, FolderOpenIcon } from '../ui/icons.js';
import { Button, InlineError, Input, Modal } from '../ui/primitives.js';
import { FileBrowser, type ListFolder } from './FileBrowser.js';

const FORMATS = [
  { id: 'reel', labelKey: 'start.format.reel', detail: '9:16', width: 1080, height: 1920 },
  { id: 'portrait', labelKey: 'start.format.portrait', detail: '4:5', width: 1080, height: 1350 },
  { id: 'square', labelKey: 'start.format.square', detail: '1:1', width: 1080, height: 1080 },
  { id: 'wide', labelKey: 'start.format.wide', detail: '16:9', width: 1920, height: 1080 },
] as const;

export interface ProjectStartProps {
  readonly library: LibraryResponse | null;
  readonly listFolder: ListFolder;
  readonly onCreate: (input: {
    readonly name: string;
    readonly width: number;
    readonly height: number;
  }) => Promise<void>;
  readonly onOpen: (path: string) => Promise<void>;
}

/** Creates a project or opens one: shown before any project is open, and from the project menu. */
export function ProjectStart({ library, listFolder, onCreate, onOpen }: ProjectStartProps) {
  const { t, formatDateTime } = useI18n();
  const [name, setName] = useState(() => t('start.defaultProjectName'));
  const [format, setFormat] = useState<(typeof FORMATS)[number]['id']>('reel');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);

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
    }
  }

  function create(event: FormEvent) {
    event.preventDefault();
    const chosen = FORMATS.find((item) => item.id === format)!;
    void run(() => onCreate({ name: name.trim(), width: chosen.width, height: chosen.height }));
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
  const desktopAvailable = isDesktopShell();

  return (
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

      <section className="kator-start__recent" aria-label={t('start.recentProjectsAria')}>
        <div className="kator-start__recent-head">
          <h2 className="kator-start__heading">{t('start.recent')}</h2>
          <div className="kator-start__recent-actions">
            {desktopAvailable ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={chooseNativeProject}>
                <FolderOpenIcon size={16} />
                <span>{t('start.chooseFolder')}</span>
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setBrowsing(true)}>
              <FolderOpenIcon size={16} />
              <span>{t('start.openFolder')}</span>
            </Button>
          </div>
        </div>
        {recent.length === 0 ? (
          <div className="kator-start__empty">
            <p className="kator-muted">{t('start.recentEmpty')}</p>
          </div>
        ) : (
          <ul className="kator-start__list">
            {recent.map((item) => (
              <li key={item.path}>
                <button
                  type="button"
                  className="kator-start__project"
                  disabled={busy || !item.available}
                  title={item.path}
                  onClick={() => void run(() => onOpen(item.path))}
                >
                  <span className="kator-start__project-icon" aria-hidden="true">
                    <FilmIcon size={16} />
                  </span>
                  <span className="kator-start__project-info">
                    <span className="kator-start__project-name">{item.name}</span>
                    <span className="kator-start__project-path kator-muted">{item.path}</span>
                  </span>
                  <span className="kator-muted kator-start__project-date">
                    {item.available ? openedLabel(item.openedAt) : t('start.folderNotFound')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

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
