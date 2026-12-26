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
    activity: [
      { kind: 'note', seq: 1, text: 'I will read the project.' },
      { kind: 'tools', seq: 2, calls: [{ name: 'get_project_summary', seq: 2, state: 'done' }] },
    ],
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

  it('still shows the work in chats saved before it was kept in order', () => {
    const { activity: _, ...reply } = messages[1]!;
    const saved = {
      ...reply,
      thinkingSteps: ['Reading'],
      toolCalls: [{ name: 'find_shots', seq: 2, timestamp: '2026-12-16T10:00:01Z' }],
    };
    window.localStorage.setItem('kator.chat.history.proj-old', JSON.stringify([saved]));
    expect(readChatHistory('proj-old')[0]?.activity).toMatchObject([
      { kind: 'note', text: 'Reading' },
      { kind: 'tools', calls: [{ name: 'find_shots', state: 'done' }] },
    ]);
  });

  it('turns media references saved as text into attached media', () => {
    const text = 'Cut this\n\nAttached project media:\n- a (1).mp4 (asset-1)';
    window.localStorage.setItem(
      'kator.chat.history.proj-old',
      JSON.stringify([{ ...messages[0], text }]),
    );
    expect(readChatHistory('proj-old')[0]).toMatchObject({
      text: 'Cut this',
      media: [{ id: 'asset-1', name: 'a (1).mp4' }],
    });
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
