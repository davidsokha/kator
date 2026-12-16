import { useState } from 'react';
import type { MediaImportProgress } from '../agent-client.js';
import { invokeDesktop, isDesktopShell } from '../desktop-native.js';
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
        `Not imported, because Kator could not read ${outcome.unreadable.length === 1 ? 'it' : 'them'}: ${outcome.unreadable.join(', ')}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function chooseNativeFiles() {
    setBusy(true);
    setError(null);
    try {
      const paths = await invokeDesktop<string[]>('pick_media_files');
      setBusy(false);
      await importPaths(paths);
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : String(err));
    }
  }

  const count = selected.length;
  const desktopAvailable = isDesktopShell();
  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title="Import media"
      description="Link video, audio, and images from your computer. Originals stay in place."
      size="lg"
      className="kator-browser-dialog kator-import-dialog"
      footer={
        <>
          <CheckField
            label="Place on the timeline, in the order chosen"
            checked={placeOnTimeline}
            disabled={busy}
            onChange={setPlace}
          />
          <span className="kator-spacer kator-import-dialog__status" role="status">
            {busy && progress
              ? `Reading ${progress.name} (${String(progress.done + 1)} of ${String(progress.total)})`
              : busy
                ? 'Importing…'
                : ''}
          </span>
          {desktopAvailable ? (
            <Button
              size="md"
              variant="secondary"
              disabled={busy}
              onClick={() => void chooseNativeFiles()}
            >
              <FolderOpenIcon size={16} />
              Choose files
            </Button>
          ) : null}
          <Button
            size="md"
            variant="primary"
            disabled={busy || count === 0}
            data-agent-confirm="Imports the selected media files into the project"
            onClick={() => void importPaths(selected)}
          >
            <FolderOpenIcon size={16} />
            {count === 0 ? 'Import' : `Import ${String(count)} ${count === 1 ? 'file' : 'files'}`}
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
