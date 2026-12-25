import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { FolderEntry, FolderListing } from '../agent-client.js';
import { useI18n } from '../i18n/index.js';
import {
  AudioWaveformIcon,
  CaptionsIcon,
  CheckIcon,
  ChevronRightIcon,
  CaretUpIcon,
  FilmIcon,
  FolderIcon,
  FolderOpenIcon,
  ImageIcon,
} from '../ui/icons.js';
import { Button, IconButton, InlineError, Select } from '../ui/primitives.js';

export type ListFolder = (dir?: string, files?: 'media' | 'subtitle') => Promise<FolderListing>;

export interface FileBrowserProps {
  readonly listFolder: ListFolder;
  /** `media` picks files; `subtitle` picks one subtitle file; `project` opens a project folder; `folder` chooses a folder. */
  readonly mode: 'media' | 'project' | 'subtitle' | 'folder';
  /** Chosen file paths, in the order they were chosen. */
  readonly selected?: readonly string[] | undefined;
  readonly onSelectedChange?: ((paths: readonly string[]) => void) | undefined;
  readonly onOpenProject?: ((path: string) => void) | undefined;
  /** Called with the folder currently shown, including when it changes. */
  readonly onFolderChange?: ((path: string) => void) | undefined;
  readonly disabled?: boolean | undefined;
}

// The folder last shown, so the next import starts there. Kept for this page only.
const lastFolder: Record<FileBrowserProps['mode'], string | undefined> = {
  media: undefined,
  project: undefined,
  subtitle: undefined,
  folder: undefined,
};

/** Whether a folder is a root or inside it, for both kinds of path separator. */
function isInside(folder: string, root: string): boolean {
  const base = root.replace(/[\\/]+$/, '');
  return folder.startsWith(base) && /^([\\/]|$)/.test(folder.slice(base.length));
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
  const mb = bytes / (1024 * 1024);
  return mb < 1024 ? `${mb.toFixed(mb < 10 ? 1 : 0)} MB` : `${(mb / 1024).toFixed(1)} GB`;
}

function EntryIcon({ entry }: { readonly entry: FolderEntry }) {
  if (entry.type === 'project') return <FolderOpenIcon size={16} />;
  if (entry.type === 'folder') return <FolderIcon size={16} />;
  if (entry.kind === 'subtitle') return <CaptionsIcon size={16} />;
  if (entry.kind === 'audio') return <AudioWaveformIcon size={16} />;
  if (entry.kind === 'image') return <ImageIcon size={16} />;
  return <FilmIcon size={16} />;
}

/** Browses the folders the local server offers: the home folder and connected drives. */
export function FileBrowser({
  listFolder,
  mode,
  selected = [],
  onSelectedChange,
  onOpenProject,
  onFolderChange,
  disabled = false,
}: FileBrowserProps) {
  const { t, formatBytes: formatFileBytes } = useI18n();
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const requestRef = useRef(0);
  const anchorRef = useRef<string | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);

  const open = (dir?: string) => {
    const request = ++requestRef.current;
    setLoading(true);
    listFolder(dir, mode === 'subtitle' ? 'subtitle' : 'media')
      .then((next) => {
        if (requestRef.current !== request) return;
        lastFolder[mode] = next.path;
        anchorRef.current = null;
        setListing(next);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (requestRef.current !== request) return;
        // A remembered folder can be gone, for example an unplugged drive.
        if (dir && dir === lastFolder[mode] && !listing) {
          lastFolder[mode] = undefined;
          open();
          return;
        }
        setError(err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : String(err));
        setLoading(false);
      });
  };
  useEffect(() => {
    open(lastFolder[mode]);
    return () => {
      requestRef.current += 1;
    };
  }, []);
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [listing?.path]);
  useEffect(() => {
    if (listing) onFolderChange?.(listing.path);
  }, [listing?.path]);

  const entries = (listing?.entries ?? []).filter((entry) => {
    if (mode === 'project') return entry.type !== 'media';
    if (mode === 'folder') return entry.type !== 'media';
    return true;
  });
  const files = entries.filter((entry) => entry.type === 'media').map((entry) => entry.path);
  const allChosen = files.length > 0 && files.every((path) => selected.includes(path));

  function toggle(path: string, event: MouseEvent) {
    if (mode === 'subtitle') {
      // One subtitle file at a time.
      onSelectedChange?.(selected.includes(path) ? [] : [path]);
      return;
    }
    if (event.shiftKey && anchorRef.current && files.includes(anchorRef.current)) {
      const a = files.indexOf(anchorRef.current);
      const b = files.indexOf(path);
      const range = files.slice(Math.min(a, b), Math.max(a, b) + 1);
      onSelectedChange?.([...selected, ...range.filter((item) => !selected.includes(item))]);
      return;
    }
    anchorRef.current = path;
    onSelectedChange?.(
      selected.includes(path) ? selected.filter((item) => item !== path) : [...selected, path],
    );
  }

  const currentRoot =
    listing?.roots
      .filter((root) => isInside(listing.path, root.path))
      .sort((a, b) => b.path.length - a.path.length)[0]?.path ?? '';

  return (
    <div className="kator-browser">
      <div className="kator-browser__bar">
        {listing && listing.roots.length > 1 ? (
          <Select
            ariaLabel={t('browser.drive')}
            size="sm"
            value={currentRoot}
            options={listing.roots.map((root) => ({ value: root.path, label: root.name }))}
            onChange={(root) => open(root)}
            disabled={disabled}
          />
        ) : null}
        <IconButton
          size="sm"
          variant="ghost"
          aria-label={t('browser.upOneFolder')}
          title={t('browser.upOneFolder')}
          disabled={disabled || !listing?.parent}
          onClick={() => listing?.parent && open(listing.parent)}
        >
          <CaretUpIcon size={16} />
        </IconButton>
        <span className="kator-browser__path" title={listing?.path}>
          {listing ? <bdi>{listing.path}</bdi> : t('browser.location')}
        </span>
        {mode === 'media' && files.length > 1 ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() =>
              onSelectedChange?.(
                allChosen
                  ? selected.filter((path) => !files.includes(path))
                  : [...selected, ...files.filter((path) => !selected.includes(path))],
              )
            }
          >
            {allChosen ? t('browser.clear') : t('browser.selectAll')}
          </Button>
        ) : null}
      </div>
      {error ? <InlineError>{error}</InlineError> : null}
      <ul
        ref={listRef}
        className="kator-browser__list"
        aria-label={
          listing ? t('browser.contentsOf', { name: listing.name }) : t('browser.folderContents')
        }
        aria-busy={loading}
      >
        {!listing && loading ? (
          <li className="kator-browser__empty">{t('browser.openingFolder')}</li>
        ) : null}
        {entries.map((entry) => {
          const order = selected.indexOf(entry.path);
          const isFile = entry.type === 'media';
          return (
            <li key={entry.path} className="kator-browser__row">
              <button
                type="button"
                className="kator-browser__entry"
                data-type={entry.type}
                disabled={disabled}
                {...(isFile ? { 'aria-pressed': order >= 0 } : {})}
                onClick={(event) => {
                  if (isFile) toggle(entry.path, event);
                  else if (entry.type === 'project' && mode === 'project')
                    onOpenProject?.(entry.path);
                  else open(entry.path);
                }}
              >
                <EntryIcon entry={entry} />
                <span className="kator-browser__name">{entry.name}</span>
                {isFile && entry.sizeBytes !== undefined ? (
                  <span className="kator-num kator-muted">{formatFileBytes(entry.sizeBytes)}</span>
                ) : null}
                {isFile ? (
                  <span className="kator-browser__check" aria-hidden="true">
                    {order >= 0 ? <CheckIcon size={12} /> : null}
                  </span>
                ) : entry.type === 'project' && mode === 'project' ? (
                  <span className="kator-muted">{t('browser.openProject')}</span>
                ) : (
                  <ChevronRightIcon size={16} />
                )}
              </button>
            </li>
          );
        })}
        {listing && !loading && entries.length === 0 ? (
          <li className="kator-browser__empty">
            {mode === 'media'
              ? t('browser.emptyMedia')
              : mode === 'subtitle'
                ? t('browser.emptySubtitle')
                : t('browser.emptyProject')}
          </li>
        ) : null}
      </ul>
      {listing?.truncated ? (
        <p className="kator-muted">{t('browser.truncated', { count: entries.length })}</p>
      ) : null}
    </div>
  );
}
