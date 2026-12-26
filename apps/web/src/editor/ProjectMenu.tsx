import { useState } from 'react';
import type { LibraryProject } from '../agent-client.js';
import { invokeDesktop, isDesktopShell } from '../desktop-native.js';
import { useI18n } from '../i18n/index.js';
import { CloseIcon, CopyIcon, DotsThreeIcon, FolderOpenIcon, PencilIcon } from '../ui/icons.js';
import {
  Button,
  DropdownMenu,
  InlineError,
  Input,
  Modal,
  type ContextMenuEntry,
} from '../ui/primitives.js';

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : String(err);
}

export type ProjectQuestion = 'rename' | 'remove';

export interface ProjectMenuProps {
  readonly project: LibraryProject;
  /** Open in this window, so it stays in the list. */
  readonly isOpen: boolean;
  readonly disabled: boolean;
  readonly onAsk: (question: ProjectQuestion) => void;
  readonly onDuplicate: () => void;
  readonly onShowFolder: (path: string) => void;
}

/** The ⋯ button of one project on the home screen. Absent when nothing applies to the project. */
export function ProjectMenu({
  project,
  isOpen,
  disabled,
  onAsk,
  onDuplicate,
  onShowFolder,
}: ProjectMenuProps) {
  const { t } = useI18n();
  const items: ContextMenuEntry[] = [];
  if (project.available) {
    items.push(
      {
        id: 'rename',
        label: t('start.rename'),
        icon: <PencilIcon size={16} />,
        onSelect: () => onAsk('rename'),
      },
      {
        id: 'duplicate',
        label: t('start.duplicate'),
        icon: <CopyIcon size={16} />,
        agentConfirm: 'Creates a copy of this project in a new folder on disk',
        onSelect: onDuplicate,
      },
    );
    if (isDesktopShell()) {
      items.push({
        id: 'folder',
        label: t('start.showInFolder'),
        icon: <FolderOpenIcon size={16} />,
        onSelect: () => onShowFolder(project.path),
      });
    }
  }
  if (!isOpen) {
    if (items.length > 0) items.push({ type: 'separator', id: 'separator' });
    items.push({
      id: 'remove',
      label: t('start.remove'),
      icon: <CloseIcon size={16} />,
      onSelect: () => onAsk('remove'),
    });
  }
  if (items.length === 0) return null;
  return (
    <DropdownMenu
      ariaLabel={t('start.menuAria', { name: project.name })}
      align="end"
      disabled={disabled}
      triggerClassName="kator-btn--icon kator-start__menu"
      triggerLabel={<DotsThreeIcon size={18} />}
      items={items}
    />
  );
}

export function showProjectFolder(path: string): Promise<void> {
  return invokeDesktop('open_folder', { path });
}

/** Asks for a new name, or whether to take a project off the list. Stays open when it fails. */
export function ProjectQuestionDialog({
  question,
  project,
  onRename,
  onRemove,
  onClose,
}: {
  readonly question: ProjectQuestion;
  readonly project: LibraryProject;
  readonly onRename: (name: string) => Promise<void>;
  readonly onRemove: () => Promise<void>;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(project.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const renaming = question === 'rename';
  const trimmed = name.trim();
  const ready = !busy && (!renaming || (trimmed !== '' && [...trimmed].length <= 80));

  async function submit() {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      if (!renaming) await onRemove();
      else if (trimmed !== project.name) await onRename(trimmed);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      size="sm"
      initialFocus={renaming ? 'input' : undefined}
      title={renaming ? t('start.renameTitle') : t('start.removeTitle', { name: project.name })}
      description={renaming ? undefined : t('start.removeHint')}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!ready}
            data-agent-confirm={
              renaming ? 'Renames this project' : 'Removes this project from the list'
            }
            onClick={() => void submit()}
          >
            {t(renaming ? 'start.renameAction' : 'common.remove')}
          </Button>
        </>
      }
    >
      {renaming ? (
        <form
          // Typing replaces the old name.
          onFocus={({ target }) => {
            if (target instanceof HTMLInputElement) target.select();
          }}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Input
            ariaLabel={t('start.column.name')}
            value={name}
            onValueChange={setName}
            size="md"
            className="kator-start__rename"
            readOnly={busy}
          />
        </form>
      ) : (
        <p className="kator-start__path">{project.path}</p>
      )}
      {error ? <InlineError>{error}</InlineError> : null}
    </Modal>
  );
}
