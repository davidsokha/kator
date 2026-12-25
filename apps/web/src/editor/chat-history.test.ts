// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { ChatTurnMessage } from './AgentChatPanel.js';
import { clearChatHistory, readChatHistory, saveChatHistory } from './chat-history.js';

const messages: ChatTurnMessage[] = [
  { id: 'u1', role: 'user', text: 'Trim the intro', timestamp: '2026-12-16T10:00:00Z' },
  {
    id: 'a1',
    role: 'assistant',
    text: 'Done.',
    timestamp: '2026-12-16T10:00:02Z',
    durationMs: 2000,
    thinkingSteps: ['Read the project'],
    toolCalls: [{ name: 'get_project_summary', seq: 2, timestamp: '2026-12-16T10:00:01Z' }],
    proposalId: 'prop-1',
  },
  {
    id: 'u2',
    role: 'user',
    text: 'And the outro',
    timestamp: '2026-12-16T10:01:00Z',
    sharedHistory: { included: 2, omitted: 0, provider: 'antigravity' },
  },
];

describe('chat history', () => {
  it('round-trips messages per project and clears only that project', () => {
    window.localStorage.clear();
    saveChatHistory('proj-1', messages);
    saveChatHistory('proj-2', [messages[0]!]);
    expect(readChatHistory('proj-1')).toEqual(messages);
    expect(readChatHistory('proj-2')).toHaveLength(1);
    clearChatHistory('proj-1');
    expect(readChatHistory('proj-1')).toEqual([]);
    expect(readChatHistory('proj-2')).toHaveLength(1);
  });

  it('ignores malformed entries and removes empty history', () => {
    window.localStorage.clear();
    window.localStorage.setItem(
      'kator.chat.history.proj-1',
      JSON.stringify([
        { id: 1, role: 'user', text: 'bad' },
        { id: 'u1', role: 'user', text: 'ok', timestamp: 'now' },
      ]),
    );
    expect(readChatHistory('proj-1')).toEqual([
      { id: 'u1', role: 'user', text: 'ok', timestamp: 'now' },
    ]);
    saveChatHistory('proj-1', []);
    expect(window.localStorage.getItem('kator.chat.history.proj-1')).toBeNull();
    expect(readChatHistory('proj-1')).toEqual([]);
  });
});
