import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type DragEvent,
} from 'react';
import { segmentKhmerGraphemes } from '@kator/core';
import type { LibraryResponse, ProjectCover } from '../agent-client.js';
import { invokeDesktop, isDesktopShell, onNativeDrag, onNativeDrop } from '../desktop-native.js';
import { useI18n } from '../i18n/index.js';
import {
  CaptionsIcon,
  ChevronDownIcon,
  MicrophoneIcon,
  PlusIcon,
} from '../ui/icons.js';
import {
  Button,
  DropdownMenu,
  InlineError,
} from '../ui/primitives.js';
import type { ListFolder } from './FileBrowser.js';
import { errorText } from './ProjectMenu.js';
import { ProjectsSidebar } from './ProjectsSidebar.js';
import type { AgentSettingsConfig } from './SettingsDialog.js';
import { StartComposer, type StartAttachment } from './StartComposer.js';
import { StartStarters } from './StartStarters.js';
import {
  UPLOAD_ACCEPT,
  isImportableName,
  type InitialMedia,
  type StartTaskTarget,
} from './media-files.js';
import {
  EMPTY_MENU_SHAPES,
  PROJECT_SHAPES,
  PROMPT_SHAPES,
  type ProjectShape,
} from './project-shapes.js';

export interface ProjectStartProps {
  readonly library: LibraryResponse | null;
  /** Narrows the projects by name or folder. */
  readonly search?: string | undefined;
  readonly onSearchChange?: ((value: string) => void) | undefined;
  /** The provider, model and edit mode the prompt is sent with; shared with the chat. */
  readonly agent?: AgentSettingsConfig | undefined;
  readonly onOpenAgentSettings?: (() => void) | undefined;
  readonly listFolder: ListFolder;
  /** Loads the picture of a recent project; without it, cards show an icon. */
  readonly loadCover?: ((path: string) => Promise<ProjectCover>) | undefined;
  /** Loads a thumbnail for an attached local media file. */
  readonly loadThumb?: ((path: string) => Promise<ProjectCover>) | undefined;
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
  /** Creates a project and sends the prompt in its chat. Without it there is no prompt. */
  readonly onCreateFromPrompt?:
    | ((
        input: { readonly name: string; readonly width: number; readonly height: number },
        prompt: string,
        media: InitialMedia | undefined,
      ) => Promise<void>)
    | undefined;
  readonly onOpen: (path: string) => Promise<void>;
  /** Changing listed projects; without these, projects have no menu. */
  readonly onRename?: ((path: string, name: string) => Promise<void>) | undefined;
  readonly onDuplicate?: ((path: string, name: string) => Promise<void>) | undefined;
  /** Takes a project off the list; its files stay. */
  readonly onRemove?: ((path: string) => Promise<void>) | undefined;
  /** Permanently deletes a project folder from disk and removes it from the list. */
  readonly onDelete?: ((path: string) => Promise<void>) | undefined;
  /** True when the shell already mounts ProjectsSidebar beside this page. */
  readonly hideSidebar?: boolean | undefined;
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

/** Long enough to recognize a project by, short enough for a card. */
const MAX_PROMPT_NAME = 40;

/** The first words of a prompt. Khmer has no spaces between words, so it is cut by character. */
export function projectNameFromPrompt(prompt: string): string {
  const text = prompt.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  const name = shorten(text, MAX_PROMPT_NAME);
  if (name.length === text.length || text[name.length] === ' ') return name;
  // Does not end inside a word that a space shows the start of.
  const lastSpace = name.lastIndexOf(' ');
  return lastSpace > 0 ? name.slice(0, lastSpace) : name;
}

const folderName = (path: string) => path.split(/[\\/]/).pop() ?? path;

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
  search,
  onSearchChange,
  agent,
  onOpenAgentSettings,
  listFolder,
  loadCover,
  loadThumb,
  onCreate,
  onCreateWithMedia,
  onCreateFromPrompt,
  onOpen,
  onRename,
  onDuplicate,
  onRemove,
  onDelete,
  hideSidebar = false,
}: ProjectStartProps) {
  const { t } = useI18n();
  const [dropActive, setDropActive] = useState(false);
  const [creating, setCreating] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingTargetRef = useRef<StartTaskTarget | 'prompt' | undefined>(undefined);
  const [prompt, setPrompt] = useState('');
  const [attachments, setAttachments] = useState<readonly StartAttachment[]>([]);
  const [shape, setShape] = useState<ProjectShape>(PROMPT_SHAPES[0]!);
  // With the prompt composer on Home, dropped files attach to it instead of creating a project at once.
  const attaching = Boolean(onCreateFromPrompt);
  // At once, not on the next render: Enter can repeat before the page shows that it is busy.
  const running = useRef(false);

  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    } finally {
      running.current = false;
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

  /** Adds files to the prompt, each once. Files Kator cannot import are left out and said so. */
  function attach(media: InitialMedia) {
    const chosen: StartAttachment[] =
      media.kind === 'files'
        ? media.files.map((file) => ({
            key: `${file.name}:${String(file.size)}:${String(file.lastModified)}`,
            name: file.name,
            file,
          }))
        : media.paths.map((path) => ({ key: path, name: folderName(path), path }));
    const usable = chosen.filter(({ name }) => isImportableName(name));
    setError(usable.length < chosen.length ? t('start.unsupportedMedia') : null);
    setAttachments((current) => [
      ...new Map([...current, ...usable].map((item) => [item.key, item])).values(),
    ]);
  }

  function createFromPrompt() {
    const text = prompt.trim();
    if (!text || !agent?.provider || !onCreateFromPrompt) return;
    const name = projectNameFromPrompt(text) || t('start.defaultProjectName');
    const paths = attachments.flatMap(({ path }) => (path === undefined ? [] : [path]));
    const files = attachments.flatMap(({ file }) => (file ? [file] : []));
    // The desktop app only gives paths, and a browser page only files.
    const media: InitialMedia | undefined =
      paths.length > 0
        ? { kind: 'paths', paths }
        : files.length > 0
          ? { kind: 'files', files }
          : undefined;
    void run(async () => {
      setCreating(name);
      await onCreateFromPrompt({ name, width: shape.width, height: shape.height }, text, media);
      setPrompt('');
      setAttachments([]);
    });
  }

  function dropMedia(media: InitialMedia) {
    if (busy) return;
    if (attaching) attach(media);
    else void run(() => createFromMedia(media));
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
  function chooseMedia(target?: StartTaskTarget | 'prompt') {
    if (!isDesktopShell()) {
      pendingTargetRef.current = target;
      fileInputRef.current?.click();
      return;
    }
    void run(async () => {
      const paths = await invokeDesktop<string[]>('pick_media_files', {
        title: t('native.pickMediaTitle'),
        filterName: t('native.pickMediaFilter'),
      });
      if (target === 'prompt') attach({ kind: 'paths', paths });
      else {
        await createFromMedia({
          kind: 'paths',
          paths,
          ...(target ? { targetPanel: target } : {}),
        });
      }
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

  const createEmpty = (item: ProjectShape) =>
    void run(() => onCreate({ name: t(item.labelKey), width: item.width, height: item.height }));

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
      {!hideSidebar ? (
        <ProjectsSidebar
          library={library}
          search={search}
          onSearchChange={onSearchChange}
          listFolder={listFolder}
          loadCover={loadCover}
          busy={busy}
          onError={setError}
          onOpen={onOpen}
          onRename={onRename}
          onDuplicate={onDuplicate}
          onRemove={onRemove}
          onDelete={onDelete}
        />
      ) : null}

      <div className="kator-start__main" data-active={dropActive || undefined}>
        {dropActive ? (
          <div className="kator-start__drop-overlay" role="status">
            <div className="kator-start__drop-badge">
              <PlusIcon size={20} />
              <span>{t(attaching ? 'start.prompt.dropRelease' : 'start.dropRelease')}</span>
            </div>
          </div>
        ) : null}
        <div className="kator-start__center">
          <section className="kator-start__new" aria-label={t('start.newProject')}>
            <div className="kator-start__hero-head">
              <h1 className="kator-start__title">{t('start.dropTitle')}</h1>
              <p className="kator-start__hint" role="status">
                {creating ? t('start.openingMedia', { name: creating }) : t('start.dropSubtitle')}
              </p>
            </div>
            {onCreateFromPrompt ? (
              <StartStarters
                disabled={busy}
                selectedPrompt={prompt}
                onSelect={(starter) => {
                  setPrompt(starter.prompt);
                  const nextShape = PROMPT_SHAPES.find((s) => s.id === starter.shapeId);
                  if (nextShape) setShape(nextShape);
                }}
              />
            ) : null}
            {onCreateFromPrompt ? (
              <StartComposer
                prompt={prompt}
                onPromptChange={setPrompt}
                attachments={attachments}
                loadThumb={loadThumb}
                onAttach={() => chooseMedia('prompt')}
                onRemoveAttachment={(key) =>
                  setAttachments((current) => current.filter((item) => item.key !== key))
                }
                shape={shape}
                onShapeChange={setShape}
                agent={agent}
                agentKnown={library !== null || agent?.connected === true}
                onOpenAgentSettings={onOpenAgentSettings}
                busy={busy}
                onCreate={createFromPrompt}
              />
            ) : null}
            <input
              ref={fileInputRef}
              type="file"
              accept={UPLOAD_ACCEPT}
              multiple
              hidden
              onChange={(event) => {
                const files = [...(event.target.files ?? [])];
                const target = pendingTargetRef.current;
                pendingTargetRef.current = undefined;
                event.target.value = '';
                if (target === 'prompt') attach({ kind: 'files', files });
                else {
                  void run(() =>
                    createFromMedia({
                      kind: 'files',
                      files,
                      ...(target ? { targetPanel: target } : {}),
                    }),
                  );
                }
              }}
            />
            <div className="kator-start__actions">
              <Button
                size="md"
                variant={onCreateFromPrompt ? 'secondary' : 'primary'}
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
          </section>

          {error ? <InlineError>{error}</InlineError> : null}

          <section className="kator-start__tasks" aria-label={t('start.tasksHeading')}>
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
        </div>
      </div>
    </div>
  );
}
