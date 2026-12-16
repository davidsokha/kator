import { useState, type FormEvent } from 'react';
import type { LibraryResponse } from '../agent-client.js';
import { invokeDesktop, isDesktopShell } from '../desktop-native.js';
import { FilmIcon, FolderOpenIcon } from '../ui/icons.js';
import { Button, InlineError, Input, Modal } from '../ui/primitives.js';
import { FileBrowser, type ListFolder } from './FileBrowser.js';

const FORMATS = [
  { id: 'reel', label: 'Reel', detail: '9:16', width: 1080, height: 1920 },
  { id: 'portrait', label: 'Feed post', detail: '4:5', width: 1080, height: 1350 },
  { id: 'square', label: 'Square', detail: '1:1', width: 1080, height: 1080 },
  { id: 'wide', label: 'Widescreen', detail: '16:9', width: 1920, height: 1080 },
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

function openedLabel(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Creates a project or opens one: shown before any project is open, and from the project menu. */
export function ProjectStart({ library, listFolder, onCreate, onOpen }: ProjectStartProps) {
  const [name, setName] = useState('New Project 01');
  const [format, setFormat] = useState<(typeof FORMATS)[number]['id']>('reel');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);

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
      const path = await invokeDesktop<string | null>('pick_project_folder');
      if (path) await onOpen(path);
    });
  }

  const recent = library?.projects.filter((item) => item.path !== library.projectPath) ?? [];
  const desktopAvailable = isDesktopShell();

  return (
    <div className="kator-start">
      <form className="kator-start__new" onSubmit={create}>
        <h2 className="kator-start__heading">New project</h2>
        <label className="kator-start__field">
          <span className="kator-section-label">Name</span>
          <Input
            ariaLabel="Project name"
            size="md"
            placeholder="Episode 1 reel"
            value={name}
            disabled={busy}
            onValueChange={setName}
          />
        </label>
        <fieldset className="kator-start__formats" disabled={busy}>
          <legend className="kator-section-label">Format</legend>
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
              <span>{item.label}</span>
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
          Create project
        </Button>
        {library ? (
          <p className="kator-muted kator-start__where">Saved in {library.projectsDir}</p>
        ) : null}
        {error ? <InlineError>{error}</InlineError> : null}
      </form>

      <section className="kator-start__recent" aria-label="Recent projects">
        <div className="kator-start__recent-head">
          <h2 className="kator-start__heading">Recent</h2>
          <div className="kator-start__recent-actions">
            {desktopAvailable ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={chooseNativeProject}>
                <FolderOpenIcon size={16} />
                <span>Choose folder</span>
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setBrowsing(true)}>
              <FolderOpenIcon size={16} />
              <span>Open folder</span>
            </Button>
          </div>
        </div>
        {recent.length === 0 ? (
          <div className="kator-start__empty">
            <p className="kator-muted">Projects you open are listed here.</p>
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
                    {item.available ? openedLabel(item.openedAt) : 'Folder not found'}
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
        title="Open a project folder"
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
