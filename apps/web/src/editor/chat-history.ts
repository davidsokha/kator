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

function storageKey(projectId: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(projectId)}`;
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

/** Chat bubbles for one project, kept locally so a reload keeps the conversation visible. */
export function readChatHistory(
  projectId: string,
  storage: Storage | null = safeStorage(),
): ChatTurnMessage[] {
  if (!storage || !projectId) return [];
  try {
    const raw: unknown = JSON.parse(storage.getItem(storageKey(projectId)) ?? 'null');
    if (!Array.isArray(raw)) return [];
    return raw
      .map(parseMessage)
      .filter((message): message is ChatTurnMessage => message !== null)
      .slice(-MAX_STORED_MESSAGES);
  } catch {
    return [];
  }
}

export function saveChatHistory(
  projectId: string,
  messages: readonly ChatTurnMessage[],
  storage: Storage | null = safeStorage(),
): void {
  if (!storage || !projectId) return;
  try {
    if (messages.length === 0) {
      storage.removeItem(storageKey(projectId));
      return;
    }
    const kept = messages.slice(-MAX_STORED_MESSAGES).map((message) => ({
      ...message,
      text: message.text.slice(0, MAX_MESSAGE_TEXT),
    }));
    storage.setItem(storageKey(projectId), JSON.stringify(kept));
  } catch {
    // Storage can be unavailable or full; the conversation still works for this session.
  }
}

export function clearChatHistory(projectId: string, storage: Storage | null = safeStorage()): void {
  if (!storage || !projectId) return;
  try {
    storage.removeItem(storageKey(projectId));
  } catch {
    // Ignore unavailable storage.
  }
}
