import { useState } from 'react';
import { useI18n } from '../i18n/index.js';
import { DotsThreeIcon, HistoryIcon, PencilIcon, TrashIcon } from '../ui/icons.js';
import { Button, DropdownMenu, Input, Modal, Popover, SearchField } from '../ui/primitives.js';
import type { SavedChat } from './chat-history.js';
import { describeCheckpointTime } from './CheckpointList.js';

/** Below this many chats the list is quicker to read than to search. */
const SEARCH_FROM = 8;
const MAX_NAME = 80;

export interface ChatListProps {
  readonly chats: readonly SavedChat[];
  readonly shownId: string | null;
  /** The chat the agent is working in; it cannot be deleted meanwhile. */
  readonly workingId: string | null;
  /** The list opens: another window may have changed it. */
  readonly onRefresh: () => void;
  readonly onOpen: (id: string) => void;
  readonly onRename: (id: string, name: string) => void;
  readonly onDelete: (id: string) => void;
}

/** The history button of the agent panel: this project's chats, newest first. */
export function ChatList({
  chats,
  shownId,
  workingId,
  onRefresh,
  onOpen,
  onRename,
  onDelete,
}: ChatListProps) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [asking, setAsking] = useState<{
    readonly question: 'rename' | 'delete';
    readonly chat: SavedChat;
  } | null>(null);

  const now = Date.now();
  const today = new Date(now).toDateString();
  const wanted = query.trim().toLowerCase();
  const nameOf = (chat: SavedChat) => chat.name ?? (chat.title || t('agent.newChat'));
  const found = chats
    .filter((chat) => nameOf(chat).toLowerCase().includes(wanted))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const isToday = (chat: SavedChat) => new Date(chat.updatedAt).toDateString() === today;
  const groups = [
    { label: t('agent.chats.today'), chats: found.filter(isToday) },
    { label: t('agent.chats.earlier'), chats: found.filter((chat) => !isToday(chat)) },
  ].filter((group) => group.chats.length > 0);

  function ask(question: 'rename' | 'delete', chat: SavedChat) {
    setOpen(false);
    setAsking({ question, chat });
  }

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) {
            onRefresh();
            setQuery('');
          }
          setOpen(next);
        }}
        ariaLabel={t('agent.chats')}
        triggerLabel={<HistoryIcon />}
        triggerAriaLabel={t('agent.chats')}
        triggerTitle={t('agent.chats')}
        triggerVariant="ghost"
        triggerSize="sm"
        side="bottom"
        align="end"
        width={272}
        className="kator-chat-list"
      >
        {chats.length >= SEARCH_FROM ? (
          <SearchField
            ariaLabel={t('agent.chats.search')}
            placeholder={t('agent.chats.search')}
            size="sm"
            value={query}
            onValueChange={setQuery}
          />
        ) : null}
        {groups.map((group) => (
          <section key={group.label}>
            <h3>{group.label}</h3>
            <ul>
              {group.chats.map((chat) => {
                const name = nameOf(chat);
                return (
                  <li key={chat.id} data-current={chat.id === shownId || undefined}>
                    <button
                      type="button"
                      className="kator-chat-list__open"
                      title={name}
                      aria-current={chat.id === shownId || undefined}
                      onClick={() => {
                        setOpen(false);
                        onOpen(chat.id);
                      }}
                    >
                      <span>{name}</span>
                      <small>
                        {chat.id === workingId
                          ? t('agent.working')
                          : describeCheckpointTime(chat.updatedAt, now, locale)}
                      </small>
                    </button>
                    <DropdownMenu
                      ariaLabel={t('agent.chats.menuAria', { name })}
                      align="end"
                      triggerClassName="kator-btn--icon kator-chat-list__menu"
                      triggerLabel={<DotsThreeIcon size={16} />}
                      items={[
                        {
                          id: 'rename',
                          label: t('start.rename'),
                          icon: <PencilIcon size={16} />,
                          onSelect: () => ask('rename', chat),
                        },
                        {
                          id: 'delete',
                          label: t('agent.chats.delete'),
                          icon: <TrashIcon size={16} />,
                          disabled: chat.id === workingId,
                          onSelect: () => ask('delete', chat),
                        },
                      ]}
                    />
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {groups.length === 0 ? (
          <p className="kator-chat-model-picker__empty">{t('agent.chats.noMatches')}</p>
        ) : null}
      </Popover>
      {asking?.question === 'rename' ? (
        <RenameChat
          name={nameOf(asking.chat)}
          onRename={(name) => onRename(asking.chat.id, name)}
          onClose={() => setAsking(null)}
        />
      ) : null}
      {asking?.question === 'delete' ? (
        <Modal
          open
          size="sm"
          title={t('agent.chats.deleteTitle')}
          description={nameOf(asking.chat)}
          onClose={() => setAsking(null)}
          footer={
            <>
              <Button onClick={() => setAsking(null)}>{t('common.cancel')}</Button>
              <Button
                variant="danger"
                data-agent-confirm="Deletes this chat"
                onClick={() => {
                  onDelete(asking.chat.id);
                  setAsking(null);
                }}
              >
                {t('agent.chats.delete')}
              </Button>
            </>
          }
        >
          <p>{t('agent.chats.deleteHint')}</p>
        </Modal>
      ) : null}
    </>
  );
}

function RenameChat({
  name: current,
  onRename,
  onClose,
}: {
  readonly name: string;
  readonly onRename: (name: string) => void;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(current);
  const trimmed = name.trim();
  const ready = trimmed !== '' && [...trimmed].length <= MAX_NAME;
  function submit() {
    if (!ready) return;
    if (trimmed !== current) onRename(trimmed);
    onClose();
  }
  return (
    <Modal
      open
      size="sm"
      title={t('agent.chats.renameTitle')}
      initialFocus="input"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            disabled={!ready}
            data-agent-confirm="Renames this chat"
            onClick={submit}
          >
            {t('start.renameAction')}
          </Button>
        </>
      }
    >
      <form
        // Typing replaces the old name.
        onFocus={({ target }) => {
          if (target instanceof HTMLInputElement) target.select();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Input
          ariaLabel={t('start.column.name')}
          value={name}
          onValueChange={setName}
          size="md"
          className="kator-start__rename"
        />
      </form>
    </Modal>
  );
}
