import {
  CHAT_HANDOFF_MAX_BYTES,
  CHAT_HANDOFF_MAX_TOOLS,
  CHAT_HANDOFF_TOOL_RE,
  chatHandoffBytes,
  type AgentEventRecord,
  type ChatHandoff,
  type ChatHandoffMessage,
  type ChatHandoffReceipt,
} from '@kator/contracts';
import type { ChatTurnMessage } from './AgentChatPanel.js';
import { withAttachedMedia } from './ChatMedia.js';
import { activityToolNames } from './turn-activity.js';

/** What a provider that has not seen the chat needs of a message; null when it says nothing. */
function toHandoffMessage(message: ChatTurnMessage): ChatHandoffMessage | null {
  if (!message.text.trim()) return null;
  const tools = [...new Set(activityToolNames(message.activity ?? []))]
    .filter((name) => CHAT_HANDOFF_TOOL_RE.test(name))
    .slice(0, CHAT_HANDOFF_MAX_TOOLS);
  return {
    role: message.role,
    text: withAttachedMedia(message.text, message.media ?? []),
    ...(tools.length > 0 ? { tools } : {}),
    ...(message.failed ? { failed: true } : {}),
  };
}

/**
 * The earlier messages to share when a message starts a new provider session. Messages are kept
 * whole or left out. The latest request, the latest reply and the first request come first, then
 * the rest from the newest back (the order T3 Code uses).
 */
export function selectChatHandoff(
  messages: readonly ChatTurnMessage[],
  maxBytes = CHAT_HANDOFF_MAX_BYTES,
): ChatHandoff | null {
  const items = messages.map(toHandoffMessage).filter((item) => item !== null);
  const selected = new Set<number>();
  let remaining = maxBytes;
  const tryAdd = (index: number) => {
    const item = items[index];
    if (!item || selected.has(index)) return;
    const bytes = chatHandoffBytes(item);
    if (bytes > remaining) return;
    selected.add(index);
    remaining -= bytes;
  };
  tryAdd(items.findLastIndex(({ role }) => role === 'user'));
  tryAdd(items.findLastIndex(({ role }) => role === 'assistant'));
  tryAdd(items.findIndex(({ role }) => role === 'user'));
  for (let index = items.length - 1; index >= 0; index--) tryAdd(index);
  if (selected.size === 0) return null;
  return {
    messages: items.filter((_, index) => selected.has(index)),
    omitted: items.length - selected.size,
  };
}

/** What the server says it gave the provider, so the chat never claims more. */
export function chatHandoffReceipt(events: readonly AgentEventRecord[]): ChatHandoffReceipt | null {
  const raw = events.find(({ type }) => type === 'session.started')?.payload['handoff'];
  return parseChatHandoffReceipt(raw);
}

export function parseChatHandoffReceipt(raw: unknown): ChatHandoffReceipt | null {
  if (!raw || typeof raw !== 'object') return null;
  const { included, omitted } = raw as Record<string, unknown>;
  return typeof included === 'number' && included > 0 && typeof omitted === 'number'
    ? { included, omitted }
    : null;
}
