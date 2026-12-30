import { useState } from 'react';
import type { LibraryProject } from '../agent-client.js';
import { invokeDesktop, isDesktopShell } from '../desktop-native.js';
import { useI18n } from '../i18n/index.js';
import {
  CloseIcon,
  CopyIcon,
  DotsThreeIcon,
  FolderOpenIcon,
  PencilIcon,
  TrashIcon,
} from '../ui/icons.js';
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

export type ProjectQuestion = 'rename' | 'remove' | 'delete';

export interface ProjectMenuOptions {
  readonly project: LibraryProject;
  /** Open in this window, so it stays in the list. */
  readonly isOpen: boolean;
  readonly disabled: boolean;
  readonly canDelete?: boolean | undefined;
  readonly onAsk: (question: ProjectQuestion) => void;
  readonly onDuplicate: () => void;
  readonly onShowFolder: (path: string) => void;
  readonly t: (key: import('../i18n/index.js').MessageKey) => string;
}

/** What a person can do with one project in the list, for its ⋯ button and its context menu. */
export function projectMenuItems({
  project,
  isOpen,
  disabled,
  canDelete,
  onAsk,
  onDuplicate,
  onShowFolder,
  t,
}: ProjectMenuOptions): ContextMenuEntry[] {
  if (disabled) return [];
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
    if (project.available && canDelete) {
      items.push({
        id: 'delete',
        label: t('start.delete'),
        icon: <TrashIcon size={16} />,
        tone: 'danger',
        agentConfirm: 'Permanently deletes this project from disk',
        onSelect: () => onAsk('delete'),
      });
    }
  }
  return items;
}

/** The ⋯ button of one project. Absent when nothing applies to the project. */
export function ProjectMenu(options: Omit<ProjectMenuOptions, 't'>) {
  const { t } = useI18n();
  const items = projectMenuItems({ ...options, disabled: false, t });
  if (items.length === 0) return null;
  return (
    <DropdownMenu
      ariaLabel={t('start.menuAria', { name: options.project.name })}
      align="end"
      disabled={options.disabled}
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
  onDelete,
  onClose,
}: {
  readonly question: ProjectQuestion;
  readonly project: LibraryProject;
  readonly onRename: (name: string) => Promise<void>;
  readonly onRemove: () => Promise<void>;
  readonly onDelete?: (() => Promise<void>) | undefined;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(project.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const renaming = question === 'rename';
  const deleting = question === 'delete';
  const trimmed = name.trim();
  const ready = !busy && (!renaming || (trimmed !== '' && [...trimmed].length <= 80));

  async function submit() {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      if (deleting) await onDelete?.();
      else if (!renaming) await onRemove();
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
      title={
        renaming
          ? t('start.renameTitle')
          : deleting
            ? t('start.deleteTitle', { name: project.name })
            : t('start.removeTitle', { name: project.name })
      }
      description={renaming ? undefined : deleting ? t('start.deleteHint') : t('start.removeHint')}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant={deleting ? 'danger' : 'primary'}
            disabled={!ready}
            data-agent-confirm={
              renaming
                ? 'Renames this project'
                : deleting
                  ? 'Permanently deletes this project from disk'
                  : 'Removes this project from the list'
            }
            onClick={() => void submit()}
          >
            {t(renaming ? 'start.renameAction' : deleting ? 'start.deleteAction' : 'common.remove')}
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
