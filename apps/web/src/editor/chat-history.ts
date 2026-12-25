import type { ProviderKind } from '@kator/contracts';
import { parseChatHandoffReceipt } from './chat-handoff.js';
import { TURN_NOTICES, type ChatTurnMessage } from './AgentChatPanel.js';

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
  const thinkingSteps = Array.isArray(record['thinkingSteps'])
    ? record['thinkingSteps'].filter((step): step is string => typeof step === 'string')
    : undefined;
  const toolCalls = Array.isArray(record['toolCalls'])
    ? (record['toolCalls'] as unknown[])
        .map((entry) => {
          if (!entry || typeof entry !== 'object') return null;
          const tool = entry as Record<string, unknown>;
          if (
            typeof tool['name'] !== 'string' ||
            typeof tool['seq'] !== 'number' ||
            typeof tool['timestamp'] !== 'string'
          ) {
            return null;
          }
          return { name: tool['name'], seq: tool['seq'], timestamp: tool['timestamp'] };
        })
        .filter(
          (entry): entry is { name: string; seq: number; timestamp: string } => entry !== null,
        )
    : undefined;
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
    text: text.slice(0, MAX_MESSAGE_TEXT),
    timestamp,
    ...(record['failed'] === true ? { failed: true } : {}),
    ...(notice ? { notice } : {}),
    ...(shared && typeof sharedWith === 'string'
      ? { sharedHistory: { ...shared, provider: sharedWith as ProviderKind } }
      : {}),
    ...(thinkingSteps && thinkingSteps.length > 0 ? { thinkingSteps } : {}),
    ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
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
