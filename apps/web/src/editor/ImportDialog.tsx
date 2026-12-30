import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { MediaImportProgress, MediaUploadProgress, RefusedLogo } from '../agent-client.js';
import { invokeDesktop, isDesktopShell } from '../desktop-native.js';
import { useI18n } from '../i18n/index.js';
import { FolderOpenIcon, UploadIcon } from '../ui/icons.js';
import { Button, CheckField, InlineError, Modal, Notice, Progress } from '../ui/primitives.js';
import { FileBrowser, type ListFolder } from './FileBrowser.js';
import { UPLOAD_ACCEPT, type InitialMedia } from './media-files.js';

export interface ImportOutcome {
  /** File names that could not be read as video, sound or a picture. */
  readonly unreadable: readonly string[];
  readonly refusedLogos?: readonly RefusedLogo[];
  /** SVG files that came in, but whose words may look different here. */
  readonly logosWithText?: readonly string[];
  /** How many of the chosen files were already in the project. */
  readonly alreadyThere: number;
  /** The chosen files that are in the project now, new or already there. */
  readonly mediaIds?: readonly string[];
  /** True when an upload was cancelled; files finished before it stay imported. */
  readonly cancelled?: boolean | undefined;
}

export interface ImportDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly listFolder: ListFolder;
  /** True when the timeline has no clips, so placing the files is the likely next step. */
  readonly timelineEmpty: boolean;
  readonly progress: MediaImportProgress | null;
  /** `matchShape` gives the project the shape of the first picture placed. */
  readonly onImport: (
    paths: readonly string[],
    placeOnTimeline: boolean,
    matchShape: boolean,
  ) => Promise<ImportOutcome>;
  /** Browser upload of files the page cannot see paths for; absent in the desktop app. */
  readonly onUpload?:
    | ((
        files: readonly File[],
        placeOnTimeline: boolean,
        matchShape: boolean,
      ) => Promise<ImportOutcome>)
    | undefined;
  readonly uploadProgress?: MediaUploadProgress | null | undefined;
  readonly onCancelUpload?: (() => void) | undefined;
  /** Media chosen before the dialog opened (a drop, or the start screen), imported at once. */
  readonly initialMedia?: InitialMedia | undefined;
  /** Called after an import or upload completes without being cancelled. */
  readonly onImported?: ((outcome: ImportOutcome) => void) | undefined;
}

export function ImportDialog({
  open,
  onClose,
  listFolder,
  timelineEmpty,
  progress,
  onImport,
  onUpload,
  uploadProgress,
  onCancelUpload,
  initialMedia,
  onImported,
}: ImportDialogProps) {
  const { t, tPlural, formatBytes } = useI18n();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [place, setPlace] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const matchShape = initialMedia?.matchShape ?? false;
  const placeOnTimeline = place ?? initialMedia?.place ?? timelineEmpty;

  async function importPaths(paths: readonly string[]) {
    if (paths.length === 0) return;
    await run(() => onImport(paths, placeOnTimeline, matchShape));
  }

  async function uploadFiles(files: readonly File[]) {
    if (files.length === 0 || !onUpload) return;
    setCancelRequested(false);
    await run(() => onUpload(files, placeOnTimeline, matchShape));
  }

  async function run(action: () => Promise<ImportOutcome>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const outcome = await action();
      setSelected([]);
      const { refusedLogos = [], logosWithText = [] } = outcome;
      const notes = [
        outcome.cancelled ? t('import.uploadCancelled') : '',
        outcome.unreadable.length > 0
          ? tPlural('import.unreadable', outcome.unreadable.length, {
              names: outcome.unreadable.join(', '),
            })
          : '',
        ...refusedLogos.map(({ name, reason }) => t(`import.logo.${reason}`, { name })),
        logosWithText.length > 0
          ? t('import.logosWithText', { names: logosWithText.join(', ') })
          : '',
      ].filter(Boolean);
      if (!outcome.cancelled) onImported?.(outcome);
      if (notes.length === 0) onClose();
      else setNotice(notes.join(' '));
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : String(err));
    } finally {
      setBusy(false);
    }
  }

  const count = selected.length;
  const desktopAvailable = isDesktopShell();
  const finishPick = useEffectEvent((paths: string[]) => {
    if (paths.length === 0) onClose();
    else void importPaths(paths);
  });
  const startInitial = useEffectEvent(() => {
    if (initialMedia?.kind === 'files') void uploadFiles(initialMedia.files);
    else if (initialMedia?.kind === 'paths') void importPaths(initialMedia.paths);
  });
  const initialStarted = useRef(false);
  useEffect(() => {
    if (!open || !initialMedia || initialStarted.current) return;
    initialStarted.current = true;
    // Defer past Strict Mode's setup/cleanup pass so the media is imported once.
    queueMicrotask(() => startInitial());
  }, [open, initialMedia]);
  const title = t('native.pickMediaTitle');
  const filterName = t('native.pickMediaFilter');
  useEffect(() => {
    if (!open || !desktopAvailable || initialMedia) return;
    let active = true;
    // Defer past Strict Mode's setup/cleanup pass so only one OS picker opens.
    queueMicrotask(async () => {
      if (!active) return;
      try {
        const paths = await invokeDesktop<string[]>('pick_media_files', { title, filterName });
        if (active) finishPick(paths);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : String(err));
      }
    });
    return () => {
      active = false;
    };
  }, [open, desktopAvailable, title, filterName, initialMedia]);

  const uploadPanel = uploadProgress ? (
    <div
      className="kator-import-dialog__upload"
      role="group"
      aria-label={t('import.uploadingAria')}
    >
      <Progress
        ariaLabel={t('import.uploadingAria')}
        label={
          uploadProgress.total > 1
            ? t('import.uploadingMany', {
                name: uploadProgress.name,
                done: uploadProgress.index + 1,
                total: uploadProgress.total,
              })
            : t('import.uploadingOne', { name: uploadProgress.name })
        }
        value={
          uploadProgress.sentBytes >= uploadProgress.totalBytes
            ? null
            : (100 * uploadProgress.sentBytes) / Math.max(1, uploadProgress.totalBytes)
        }
      />
      <span className="kator-settings__hint kator-num">
        {uploadProgress.sentBytes >= uploadProgress.totalBytes
          ? t('import.uploadReading')
          : t('import.uploadBytes', {
              sent: formatBytes(uploadProgress.sentBytes),
              total: formatBytes(uploadProgress.totalBytes),
            })}
      </span>
      {onCancelUpload ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={cancelRequested}
          onClick={() => {
            setCancelRequested(true);
            onCancelUpload();
          }}
        >
          {t('import.cancelUpload')}
        </Button>
      ) : null}
    </div>
  ) : null;

  const progressText = progress
    ? t('import.readingProgress', {
        name: progress.name,
        done: progress.done + 1,
        total: progress.total,
      })
    : t('import.importing');

  if (desktopAvailable) {
    if (!busy && !notice && !error) return null;
    return (
      <Modal
        open={open}
        title={t('import.title')}
        size="sm"
        onClose={() => {
          if (!busy) onClose();
        }}
      >
        {busy ? <span role="status">{progressText}</span> : null}
        {notice ? <Notice tone="warning">{notice}</Notice> : null}
        {error ? <InlineError>{error}</InlineError> : null}
      </Modal>
    );
  }

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={t('import.title')}
      description={t(onUpload ? 'import.descriptionUpload' : 'import.description')}
      size="lg"
      className="kator-browser-dialog kator-import-dialog"
      footer={
        <>
          <CheckField
            label={t('import.placeOnTimeline')}
            checked={placeOnTimeline}
            disabled={busy}
            onChange={setPlace}
          />
          {onUpload ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                accept={UPLOAD_ACCEPT}
                aria-hidden="true"
                tabIndex={-1}
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])];
                  event.target.value = '';
                  void uploadFiles(files);
                }}
              />
              <Button
                size="md"
                variant="secondary"
                disabled={busy}
                data-agent-confirm="Uploads chosen files as copies into Kator and imports them"
                onClick={() => fileInputRef.current?.click()}
              >
                <UploadIcon size={16} />
                {t('import.upload')}
              </Button>
            </>
          ) : null}
          <span className="kator-spacer kator-import-dialog__status" role="status">
            {busy && !uploadProgress ? progressText : ''}
          </span>
          <Button
            size="md"
            variant="primary"
            disabled={busy || count === 0}
            data-agent-confirm="Imports the selected media files into the project"
            onClick={() => void importPaths(selected)}
          >
            <FolderOpenIcon size={16} />
            {count === 0 ? t('import.action') : tPlural('import.actionCount', count)}
          </Button>
        </>
      }
    >
      {uploadPanel}
      <FileBrowser
        listFolder={listFolder}
        mode="media"
        selected={selected}
        onSelectedChange={setSelected}
        disabled={busy}
      />
      {notice ? <Notice tone="warning">{notice}</Notice> : null}
      {error ? <InlineError>{error}</InlineError> : null}
    </Modal>
  );
}
