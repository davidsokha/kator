import { useEffect, useEffectEvent, useState } from 'react';
import type { MediaImportProgress } from '../agent-client.js';
import { invokeDesktop, isDesktopShell } from '../desktop-native.js';
import { useI18n } from '../i18n/index.js';
import { FolderOpenIcon } from '../ui/icons.js';
import { Button, CheckField, InlineError, Modal, Notice } from '../ui/primitives.js';
import { FileBrowser, type ListFolder } from './FileBrowser.js';

export interface ImportOutcome {
  /** File names that could not be read as video, sound or a picture. */
  readonly unreadable: readonly string[];
  /** How many of the chosen files were already in the project. */
  readonly alreadyThere: number;
}

export interface ImportDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly listFolder: ListFolder;
  /** True when the timeline has no clips, so placing the files is the likely next step. */
  readonly timelineEmpty: boolean;
  readonly progress: MediaImportProgress | null;
  readonly onImport: (paths: readonly string[], placeOnTimeline: boolean) => Promise<ImportOutcome>;
}

export function ImportDialog({
  open,
  onClose,
  listFolder,
  timelineEmpty,
  progress,
  onImport,
}: ImportDialogProps) {
  const { t, tPlural } = useI18n();
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [place, setPlace] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const placeOnTimeline = place ?? timelineEmpty;

  async function importPaths(paths: readonly string[]) {
    if (paths.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const outcome = await onImport(paths, placeOnTimeline);
      setSelected([]);
      if (outcome.unreadable.length === 0) {
        onClose();
        return;
      }
      setNotice(
        tPlural('import.unreadable', outcome.unreadable.length, {
          names: outcome.unreadable.join(', '),
        }),
      );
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
  const title = t('native.pickMediaTitle');
  const filterName = t('native.pickMediaFilter');
  useEffect(() => {
    if (!open || !desktopAvailable) return;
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
  }, [open, desktopAvailable, title, filterName]);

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
      description={t('import.description')}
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
          <span className="kator-spacer kator-import-dialog__status" role="status">
            {busy ? progressText : ''}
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
