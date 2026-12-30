import type { ProviderKind } from '@kator/contracts';
import { parseChatHandoffReceipt } from './chat-handoff.js';
import { TURN_NOTICES, type ChatTurnMessage } from './AgentChatPanel.js';
import { splitAttachedMedia } from './ChatMedia.js';
import { parseTurnActivity } from './turn-activity.js';

const STORAGE_PREFIX = 'kator.chat.history.';
const MAX_STORED_MESSAGES = 160;
const MAX_MESSAGE_TEXT = 16_000;

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The chat a project had before it could have several. It keeps its old storage key, so nothing
 * has to be copied or converted.
 */
export const FIRST_CHAT = 'first';

function storageKey(projectId: string, chatId: string): string {
  const key = `${STORAGE_PREFIX}${encodeURIComponent(projectId)}`;
  return chatId === FIRST_CHAT ? key : `${key}/${encodeURIComponent(chatId)}`;
}

function parseMessage(raw: unknown): ChatTurnMessage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const id = record['id'];
  const role = record['role'];
  const text = record['text'];
  const timestamp = record['timestamp'];
  if (
    typeof id !== 'string' ||
    (role !== 'user' && role !== 'assistant') ||
    typeof text !== 'string' ||
    typeof timestamp !== 'string'
  ) {
    return null;
  }
  const activity = parseTurnActivity(record);
  const legacy = role === 'user' ? splitAttachedMedia(text) : { text, media: [] };
  const media = Array.isArray(record['media'])
    ? (record['media'] as unknown[]).flatMap((entry) => {
        const { id, name } = (entry ?? {}) as Record<string, unknown>;
        return typeof id === 'string' && typeof name === 'string' ? [{ id, name }] : [];
      })
    : legacy.media;
  const shared = parseChatHandoffReceipt(record['sharedHistory']);
  const sharedWith = shared && (record['sharedHistory'] as Record<string, unknown>)['provider'];
  const notice = TURN_NOTICES.find((key) => key === record['notice']);
  const durationMs =
    typeof record['durationMs'] === 'number' && Number.isFinite(record['durationMs'])
      ? record['durationMs']
      : undefined;
  return {
    id,
    role,
    text: legacy.text.slice(0, MAX_MESSAGE_TEXT),
    timestamp,
    ...(media.length > 0 ? { media } : {}),
    ...(record['failed'] === true ? { failed: true } : {}),
    ...(notice ? { notice } : {}),
    ...(shared && typeof sharedWith === 'string'
      ? { sharedHistory: { ...shared, provider: sharedWith as ProviderKind } }
      : {}),
    ...(activity.length > 0 ? { activity } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(typeof record['proposalId'] === 'string' ? { proposalId: record['proposalId'] } : {}),
  };
}

/** The messages of one chat, kept locally so a reload keeps the conversation visible. */
export function readChatHistory(
  projectId: string,
  chatId: string = FIRST_CHAT,
  storage: Storage | null = safeStorage(),
): ChatTurnMessage[] {
  if (!storage || !projectId) return [];
  try {
    const raw: unknown = JSON.parse(storage.getItem(storageKey(projectId, chatId)) ?? 'null');
    if (!Array.isArray(raw)) return [];
    return raw
      .map(parseMessage)
      .filter((message): message is ChatTurnMessage => message !== null)
      .slice(-MAX_STORED_MESSAGES);
  } catch {
    return [];
  }
}

/** One chat in the project's list. Its messages are stored apart. */
export interface SavedChat {
  readonly id: string;
  /** Given by the person; otherwise `title` is shown. */
  readonly name?: string;
  /** The first line of the first message, or of the draft before one is sent. */
  readonly title: string;
  readonly updatedAt: string;
  /** The provider session to continue, and the last of its events shown in the chat. */
  readonly session?: { readonly id: string; readonly seq: number };
  readonly draft?: string;
  readonly draftMedia?: readonly string[];
}

export interface SavedChats {
  /** The chat shown last. It is not in `chats` while it is empty. */
  readonly activeId: string | null;
  readonly chats: readonly SavedChat[];
}

function indexKey(projectId: string): string {
  return `kator.chat.index.${encodeURIComponent(projectId)}`;
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0]!.slice(0, 80);
}

export function chatTitle(messages: readonly ChatTurnMessage[], draft = ''): string {
  return firstLine(messages.find(({ role }) => role === 'user')?.text ?? draft);
}

function parseChat(raw: unknown): SavedChat | null {
  if (!raw || typeof raw !== 'object') return null;
  const { id, name, title, updatedAt, session, draft, draftMedia } = raw as Record<string, unknown>;
  if (typeof id !== 'string' || typeof title !== 'string') return null;
  if (typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt))) return null;
  const { id: sessionId, seq } = (session ?? {}) as Record<string, unknown>;
  return {
    id,
    title,
    updatedAt,
    ...(typeof name === 'string' && name ? { name } : {}),
    ...(typeof sessionId === 'string' && typeof seq === 'number'
      ? { session: { id: sessionId, seq } }
      : {}),
    ...(typeof draft === 'string' && draft ? { draft } : {}),
    ...(Array.isArray(draftMedia) && draftMedia.length > 0
      ? { draftMedia: draftMedia.filter((item): item is string => typeof item === 'string') }
      : {}),
  };
}

export function readChats(projectId: string, storage: Storage | null = safeStorage()): SavedChats {
  if (!storage || !projectId) return { activeId: null, chats: [] };
  let activeId: string | null = null;
  let chats: SavedChat[] = [];
  try {
    const raw = JSON.parse(storage.getItem(indexKey(projectId)) ?? '{}') as Record<string, unknown>;
    if (typeof raw['activeId'] === 'string') activeId = raw['activeId'];
    if (Array.isArray(raw['chats'])) {
      chats = raw['chats'].map(parseChat).filter((chat) => chat !== null);
    }
  } catch {
    // An unreadable list still leaves the first chat below.
  }
  if (!chats.some(({ id }) => id === FIRST_CHAT)) {
    const messages = readChatHistory(projectId, FIRST_CHAT, storage);
    const last = messages.at(-1);
    if (last) {
      const at = Number.isFinite(Date.parse(last.timestamp)) ? last.timestamp : new Date(0);
      chats.push({
        id: FIRST_CHAT,
        title: chatTitle(messages),
        updatedAt: new Date(at).toISOString(),
      });
      activeId ??= FIRST_CHAT;
    }
  }
  return { activeId, chats };
}

/** Reads the list again first, so chats saved by another window are kept. */
function changeChats(
  projectId: string,
  change: (saved: SavedChats) => SavedChats,
  storage: Storage | null,
): boolean {
  if (!storage || !projectId) return false;
  try {
    storage.setItem(indexKey(projectId), JSON.stringify(change(readChats(projectId, storage))));
    return true;
  } catch {
    return false;
  }
}

/** Saves the messages of a chat. Returns false when the browser has no room for them. */
export function saveChatHistory(
  projectId: string,
  messages: readonly ChatTurnMessage[],
  chatId: string = FIRST_CHAT,
  storage: Storage | null = safeStorage(),
): boolean {
  if (!storage || !projectId || messages.length === 0) return true;
  try {
    const kept = messages.slice(-MAX_STORED_MESSAGES).map((message) => ({
      ...message,
      text: message.text.slice(0, MAX_MESSAGE_TEXT),
    }));
    storage.setItem(storageKey(projectId, chatId), JSON.stringify(kept));
    return true;
  } catch {
    return false;
  }
}

/** Keeps a chat's place in the list current. A chat with nothing in it is not listed. */
export function saveChat(
  projectId: string,
  chatId: string,
  state: {
    readonly messages: readonly ChatTurnMessage[];
    readonly draft: string;
    readonly draftMedia: readonly string[];
    /** Undefined keeps the session already saved. */
    readonly session?: SavedChat['session'];
  },
  storage: Storage | null = safeStorage(),
): boolean {
  return changeChats(
    projectId,
    ({ chats }) => {
      const old = chats.find(({ id }) => id === chatId);
      const others = chats.filter(({ id }) => id !== chatId);
      const { messages, draft, draftMedia } = state;
      if (messages.length === 0 && !draft.trim() && draftMedia.length === 0)
        return { activeId: chatId, chats: others };
      const session = state.session ?? old?.session;
      const chat: SavedChat = {
        id: chatId,
        ...(old?.name ? { name: old.name } : {}),
        title: chatTitle(messages, draft),
        updatedAt: messages.at(-1)?.timestamp ?? old?.updatedAt ?? new Date().toISOString(),
        ...(session ? { session } : {}),
        ...(draft.trim() ? { draft } : {}),
        ...(draftMedia.length > 0 ? { draftMedia } : {}),
      };
      return { activeId: chatId, chats: [...others, chat] };
    },
    storage,
  );
}

/** Links a chat that is not on screen to the session that answers it. */
export function saveChatSession(
  projectId: string,
  chatId: string,
  session: NonNullable<SavedChat['session']>,
  storage: Storage | null = safeStorage(),
): boolean {
  return changeChats(
    projectId,
    ({ activeId, chats }) => ({
      activeId,
      chats: chats.map((chat) => (chat.id === chatId ? { ...chat, session } : chat)),
    }),
    storage,
  );
}

export function renameChat(
  projectId: string,
  chatId: string,
  name: string,
  storage: Storage | null = safeStorage(),
): boolean {
  return changeChats(
    projectId,
    ({ activeId, chats }) => ({
      activeId,
      chats: chats.map((chat) => (chat.id === chatId ? { ...chat, name } : chat)),
    }),
    storage,
  );
}

export function deleteChat(
  projectId: string,
  chatId: string,
  storage: Storage | null = safeStorage(),
): void {
  try {
    // The messages first: the first chat is listed for as long as it has any.
    storage?.removeItem(storageKey(projectId, chatId));
  } catch {
    // Unavailable storage has nothing to delete.
  }
  changeChats(
    projectId,
    ({ activeId, chats }) => ({
      activeId: activeId === chatId ? null : activeId,
      chats: chats.filter(({ id }) => id !== chatId),
    }),
    storage,
  );
}
